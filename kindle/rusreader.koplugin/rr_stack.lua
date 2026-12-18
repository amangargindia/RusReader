-- RusReader for KOReader: KindleStack, all on the Kindle (no KOReader code, tested on a computer).
--   • Notes: reads the Kindle's "My Clippings.txt" (highlights, notes, bookmarks), keeps each clipping once.
--   • Flashcards: a highlight becomes a fill-in-the-blank card; a note written "question :: answer" becomes a
--     question/answer card. Reviewed here with spaced repetition (SM-2).
--   • Sync with the owner's other apps (the Android app "Singular Goals"): notes and cards live in the shared cloud
--     document "stack" in RusReader's Supabase (format: docs/kindlestack-sync.md). Each side merges by id; the
--     newest change of an item wins. Same sign-in as the rest of RusReader (the PIN), no server of your own.
--   • Newsletters: signs in to your mailbox over IMAP from the Kindle itself and saves each newsletter as an EPUB
--     in the library (rr_mail.lua, rr_epub.lua). The mail password stays on the Kindle.

local Stack = {}
Stack.__index = Stack

local GRADES = { again = 0, hard = 3, good = 4, easy = 5 }
local STOPWORDS = {}
for w in ([[a about above after again all also am an and any are as at be because been before being below between both but by
can did do does doing down during each few for from further had has have having he her here hers him his how i if in into is
it its just me more most my no nor not now of off on once only or other our out over own same she should so some such than
that the their them then there these they this those through to too under until up very was we were what when where which
while who whom why will with would you your]]):gmatch("%a+") do STOPWORDS[w] = true end

local function trim(s) return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", "")) end
local function utf8_len(s) return select(2, s:gsub("[^\128-\191]", "")) end
local function iso(t) return os.date("!%Y-%m-%dT%H:%M:%SZ", t) end

-- ctx = { dir, documents_dir, read_file, write_file, json_encode, json_decode, rename, remove, mkdir, exists,
--         Errors, Epub, Mail, hash(str) -> hex, now() -> seconds, connect(host, port) -> conn | nil, err,
--         cloud() -> { get, put } | nil (locked), info, warn }
function Stack.new(ctx)
    local self = setmetatable({ ctx = ctx, cfg = {}, data = { notes = {}, cards = {} } }, Stack)
    self:load()
    return self
end

function Stack:path(name) return self.ctx.dir .. "/" .. name end

function Stack:now() return (self.ctx.now or os.time)() end

-- ---- files ---------------------------------------------------------------------------------------------------
local function read_json(self, name)
    local raw = self.ctx.read_file(self:path(name))
    if not raw or raw == "" then return nil end
    return self.ctx.json_decode(raw)
end

local function write_json(self, name, value)
    local c = self.ctx
    local s = c.json_encode(value)
    local tmp = self:path(name .. ".tmp")
    if not (s and c.write_file(tmp, s) and c.rename(tmp, self:path(name))) then
        c.warn("KindleStack: could not save " .. name)
        return false
    end
    return true
end

function Stack:load()
    local v = read_json(self, "stack.json")
    if type(v) == "table" then
        self.cfg = type(v.cfg) == "table" and v.cfg or {}
    end
    local d = read_json(self, "stack_data.json")
    if type(d) == "table" then
        self.data = { notes = type(d.notes) == "table" and d.notes or {}, cards = type(d.cards) == "table" and d.cards or {},
            stamp = d.stamp }
    end
    self.cfg.mail = type(self.cfg.mail) == "table" and self.cfg.mail or {}
    self.cfg.last = type(self.cfg.last) == "table" and self.cfg.last or {}
    if self.cfg.auto == nil then self.cfg.auto = true end
end

function Stack:save() return write_json(self, "stack.json", { v = 2, cfg = self.cfg }) end
function Stack:save_data() return write_json(self, "stack_data.json", { v = 1, notes = self.data.notes, cards = self.data.cards, stamp = self.data.stamp }) end

function Stack:documents_dir() return self.ctx.documents_dir end
function Stack:news_dir() return self.cfg.news_dir or (self.ctx.documents_dir .. "/Newsletters") end
function Stack:deck_dir() return self.cfg.deck_dir or (self.ctx.documents_dir .. "/KindleStack") end
function Stack:notes_dir() return self.cfg.notes_dir or (self.ctx.documents_dir .. "/KindleStack") end

-- kind: "news" | "deck" | "notes"; dir nil = back to the standard folder
function Stack:set_folder(kind, dir)
    local key = ({ news = "news_dir", deck = "deck_dir", notes = "notes_dir" })[kind]
    if not key then return nil, self.ctx.Errors.new("RR-BUG-01", "folder kind " .. tostring(kind)) end
    dir = dir and trim(dir):gsub("/+$", "") or nil
    self.cfg[key] = (dir and dir ~= "") and dir or nil
    return self:save()
end
function Stack:clippings_path() return self.cfg.clippings or (self.ctx.documents_dir .. "/My Clippings.txt") end

function Stack:remember(what, text)
    self.cfg.last[what] = { at = self:now(), text = text }
    self:save()
end

function Stack:last_line(what)
    local l = self.cfg.last[what]
    if not l then return nil end
    local age = self:now() - (l.at or 0)
    local ago = age < 90 and "just now" or age < 5400 and (math.floor(age / 60 + 0.5) .. " min ago")
        or age < 172800 and (math.floor(age / 3600 + 0.5) .. " h ago") or (math.floor(age / 86400) .. " days ago")
    return tostring(l.text) .. " (" .. ago .. ")"
end

-- ---- My Clippings.txt -----------------------------------------------------------------------------------------
-- Returns a list of { book, author, kind = "h"|"n"|"b", page, ls, le, added, text }
function Stack.parse_clippings(text)
    local out = {}
    text = text:gsub("^\239\187\191", ""):gsub("\r\n", "\n"):gsub("\r", "\n")
    for block in (text .. "\n"):gmatch("(.-)==========[ \t]*\n") do
        local lines = {}
        for line in (block .. "\n"):gmatch("(.-)\n") do lines[#lines + 1] = line end
        while lines[1] and not lines[1]:find("%S") do table.remove(lines, 1) end
        if #lines >= 2 then
            local title = trim(lines[1]:gsub("^\239\187\191", ""))
            local book, author = title:match("^(.-)%s*%(([^()]*)%)$")
            if not book or book == "" then book, author = title, "" end
            local meta = lines[2]
            local kind_word = meta:match("[Yy]our%s+(%a+)")
            local kind = kind_word and ({ highlight = "h", note = "n", bookmark = "b" })[kind_word:lower()]
            if kind then
                local body = trim(table.concat(lines, "\n", 3))
                if kind == "b" or body ~= "" then
                    local ls, le = meta:match("[Ll]ocation%s+(%d+)%-?(%d*)")
                    out[#out + 1] = {
                        book = trim(book), author = trim(author), kind = kind, page = meta:match("[Pp]age%s+([%w%-]+)") or "",
                        ls = tonumber(ls), le = tonumber(le) or tonumber(ls), added = trim(meta:match("Added on%s+(.*)$") or ""), text = body,
                    }
                end
            end
        end
    end
    return out
end

-- Adds clippings not seen before. Returns how many were new.
function Stack:add_clippings(list)
    local c, new = self.ctx, 0
    local ts = iso(self:now())
    for _i, cl in ipairs(list) do
        local key = table.concat({ cl.book, cl.kind, tostring(cl.ls), tostring(cl.le), cl.text }, "|")
        local id = "k:" .. (c.hash and c.hash(key) or key)
        if not self.data.notes[id] then
            self.data.notes[id] = { b = cl.book, a = cl.author, k = cl.kind, p = cl.page, l = { cl.ls, cl.le }, t = cl.text,
                at = cl.added, src = "kindle", ts = ts }
            new = new + 1
        end
    end
    return new
end

-- ---- flashcards ---------------------------------------------------------------------------------------------------
-- The longest non-stopword of at least 4 letters (the last one wins a tie)
function Stack.pick_cloze_word(text)
    local best, best_len
    for w in text:gmatch("[%w\128-\255][%w\128-\255'%-]*") do
        local n = utf8_len(w)
        if n >= 4 and not STOPWORDS[w:lower()] and not w:match("^%d+$") and (not best or n >= best_len) then best, best_len = w, n end
    end
    return best
end

function Stack.make_cloze(text)
    local word = Stack.pick_cloze_word(text)
    if not word then return nil end
    local from = 1
    while true do
        local s, e = text:find(word, from, true)
        if not s then return nil end
        local before, after = text:sub(s - 1, s - 1), text:sub(e + 1, e + 1)
        if (s == 1 or not before:match("[%w\128-\255]")) and (after == "" or not after:match("[%w\128-\255]")) then
            return text:sub(1, s - 1) .. "_____" .. text:sub(e + 1), word
        end
        from = e + 1
    end
end

function Stack.card_for_note(text)
    local q, a = text:match("^(.-)%s*::%s*(.+)$")
    if q and trim(q) ~= "" and trim(a) ~= "" then return trim(q), trim(a) end
    return nil
end

-- Makes a card for every highlight and "question :: answer" note that has none yet. Returns how many were made.
function Stack:generate_cards()
    local made, today = 0, os.date("%Y-%m-%d", self:now())
    local ts = iso(self:now())
    local ids = {}
    for id in pairs(self.data.notes) do ids[#ids + 1] = id end
    table.sort(ids)
    for _i, id in ipairs(ids) do
        local n = self.data.notes[id]
        local cid = "c:" .. id
        if not n.x and not self.data.cards[cid] and (n.k == "h" or n.k == "n") then
            local front, back
            if n.k == "n" then
                front, back = Stack.card_for_note(n.t)
            else
                local cloze, word = Stack.make_cloze(n.t)
                if cloze then
                    front, back = cloze, word .. "\n\n" .. n.t
                    -- a note written at the same place is shown with the answer
                    for _j, oid in ipairs(ids) do
                        local o = self.data.notes[oid]
                        if o.k == "n" and o.b == n.b and o.l and n.l and o.l[1] and n.l[1] and o.l[1] >= n.l[1] and o.l[1] <= (n.l[2] or n.l[1])
                            and not o.t:find("::", 1, true) then
                            back = back .. "\n\nNote: " .. o.t
                            break
                        end
                    end
                end
            end
            if front then
                self.data.cards[cid] = { b = n.b, f = front, k = back, n = 2.5, i = 0, r = 0, d = today, nid = id, ts = ts, src = "kindle" }
                made = made + 1
            end
        end
    end
    return made
end

-- SuperMemo-2: grade 0..5 → ease, interval (days), reps
function Stack.sm2(ease, interval, reps, grade)
    if grade < 3 then return math.max(1.3, ease - 0.2), 1, 0 end   -- a failed recall also makes the card harder
    ease = math.max(1.3, ease + 0.1 - (5 - grade) * (0.08 + (5 - grade) * 0.02))
    if reps == 0 then interval = 1
    elseif reps == 1 then interval = 6
    else interval = math.max(1, math.floor(interval * ease + 0.5)) end
    return ease, interval, reps + 1
end

function Stack:due_cards(limit)
    local today = os.date("%Y-%m-%d", self:now())
    local list = {}
    for id, c in pairs(self.data.cards) do
        if not c.x and (c.d or today) <= today then list[#list + 1] = { id = id, b = c.b, f = c.f, k = c.k, d = c.d } end
    end
    table.sort(list, function(a, b) if (a.d or "") ~= (b.d or "") then return (a.d or "") < (b.d or "") end return a.id < b.id end)
    while #list > (limit or 50) do table.remove(list) end
    return list
end

function Stack:counts()
    local today, due, total = os.date("%Y-%m-%d", self:now()), 0, 0
    for _id, c in pairs(self.data.cards) do
        if not c.x then total = total + 1; if (c.d or today) <= today then due = due + 1 end end
    end
    local notes = 0
    for _id, n in pairs(self.data.notes) do if not n.x then notes = notes + 1 end end
    return { due = due, cards = total, notes = notes }
end

-- Grades one card. Returns true or nil, error.
function Stack:grade(id, grade)
    local c = self.data.cards[id]
    local g = GRADES[grade]
    if not c or not g then return nil, self.ctx.Errors.new("RR-BUG-01", "bad card or grade " .. tostring(id) .. "/" .. tostring(grade)) end
    local ease, interval, reps = Stack.sm2(tonumber(c.n) or 2.5, tonumber(c.i) or 0, tonumber(c.r) or 0, g)
    c.n, c.i, c.r = ease, interval, reps
    c.d = os.date("%Y-%m-%d", self:now() + interval * 86400)
    -- The answer log: the phone replays these answers through its own scheduler (FSRS).
    c.h = Stack.log_answer(c.h, self:now(), g)
    c.ts = iso(self:now())
    c.src = "kindle"
    if not self:save_data() then return nil, self.ctx.Errors.new("RR-STACK-07", "stack_data.json") end
    return true
end

-- Answer log of a card: { {unix seconds, grade 0..5}, ... }, oldest first, at most LOG_MAX entries.
local LOG_MAX = 40

function Stack.log_answer(h, at, grade)
    local out = {}
    for _, e in ipairs(type(h) == "table" and h or {}) do out[#out + 1] = e end
    out[#out + 1] = { at, grade }
    while #out > LOG_MAX do table.remove(out, 1) end
    return out
end

-- Both logs together, each answer once, in time order (newest LOG_MAX kept).
function Stack.union_log(a, b)
    local seen, out = {}, {}
    for _, h in ipairs({ a or {}, b or {} }) do
        for _, e in ipairs(type(h) == "table" and h or {}) do
            if type(e) == "table" and tonumber(e[1]) and tonumber(e[2]) then
                local k = tostring(e[1]) .. "/" .. tostring(e[2])
                if not seen[k] then seen[k] = true; out[#out + 1] = { tonumber(e[1]), tonumber(e[2]), #out } end
            end
        end
    end
    -- In time order; answers in the same second keep the order they were given.
    table.sort(out, function(x, y) if x[1] ~= y[1] then return x[1] < y[1] end return x[3] < y[3] end)
    for _, e in ipairs(out) do e[3] = nil end
    while #out > LOG_MAX do table.remove(out, 1) end
    return #out > 0 and out or nil
end

-- ---- merging with the cloud ----------------------------------------------------------------------------------------
local function merge_map(a, b, logs)
    local out = {}
    for id, v in pairs(a or {}) do out[id] = v end
    for id, v in pairs(b or {}) do
        local mine = out[id]
        if type(v) == "table" and (not mine or tostring(v.ts or "") > tostring(mine.ts or "")) then
            -- The newer copy wins, but no answer is lost: a card answered on both sides keeps both logs.
            if logs and type(mine) == "table" and (mine.h or v.h) then
                local w = {}
                for k, x in pairs(v) do w[k] = x end
                w.h = Stack.union_log(mine.h, v.h)
                v = w
            end
            out[id] = v
        elseif logs and type(v) == "table" and type(mine) == "table" and (mine.h or v.h) then
            local w = {}
            for k, x in pairs(mine) do w[k] = x end
            w.h = Stack.union_log(mine.h, v.h)
            out[id] = w
        end
    end
    return out
end

-- Both sides are { notes = {id -> note}, cards = {id -> card} }; the newest "ts" of each id wins
function Stack.merge(a, b)
    return { notes = merge_map(a and a.notes, b and b.notes), cards = merge_map(a and a.cards, b and b.cards, true) }
end

local function loglen(v) return type(v) == "table" and type(v.h) == "table" and #v.h or 0 end

local function same(a, b)
    -- A merged answer log counts as a change even when the time stamp stayed the same.
    for id, v in pairs(a) do if not b[id] or tostring(b[id].ts) ~= tostring(v.ts) or loglen(b[id]) ~= loglen(v) then return false end end
    for id in pairs(b) do if not a[id] then return false end end
    return true
end

-- Pushes and pulls through the shared cloud document. Returns { pulled, pushed } or nil, error.
-- Not signed in (no PIN yet): returns nil, nil (the caller says it only worked locally).
function Stack:sync_cloud()
    local c = self.ctx
    local cloud = c.cloud and c.cloud()
    if not cloud then return nil, nil end
    for _attempt = 1, 3 do
        local content, stamp, err = cloud.get("stack")
        if err then return nil, err end
        local remote = type(content) == "table" and { notes = content.notes, cards = content.cards } or { notes = {}, cards = {} }
        local merged = Stack.merge(self.data, remote)
        local pulled = 0
        for id, v in pairs(merged.notes) do if not self.data.notes[id] or self.data.notes[id].ts ~= v.ts then pulled = pulled + 1 end end
        for id, v in pairs(merged.cards) do if not self.data.cards[id] or self.data.cards[id].ts ~= v.ts then pulled = pulled + 1 end end
        self.data.notes, self.data.cards = merged.notes, merged.cards
        self:generate_cards()   -- cards for notes the other app added
        if same(self.data.notes, remote.notes or {}) and same(self.data.cards, remote.cards or {}) then
            self.data.stamp = stamp
            self:save_data()
            return { pulled = pulled, pushed = false }
        end
        local ok, perr = cloud.put("stack", { v = 1, notes = self.data.notes, cards = self.data.cards }, stamp)
        if ok then
            self.data.stamp = type(ok) == "string" and ok or stamp
            self:save_data()
            return { pulled = pulled, pushed = true }
        end
        if not (perr and perr.code == "RR-SYNC-409") then return nil, perr end   -- 409: someone wrote first, merge again
    end
    return nil, c.Errors.new("RR-SYNC-409", "stack")
end

-- ---- the three things the menu does ---------------------------------------------------------------------------------
-- Reads My Clippings.txt, makes cards, syncs with the cloud when signed in.
-- Returns { parsed, new, new_cards, cloud = { pulled, pushed } | nil, cloud_error = err | nil, signed_in = bool }
function Stack:sync_notes()
    local c = self.ctx
    local text = c.read_file(self:clippings_path())
    local res = { parsed = 0, new = 0, new_cards = 0 }
    if text then
        local list = Stack.parse_clippings(text)
        res.parsed, res.new = #list, self:add_clippings(list)
        res.new_cards = self:generate_cards()
        if not self:save_data() then return nil, c.Errors.new("RR-STACK-07", "stack_data.json") end
    elseif next(self.data.notes) == nil then
        -- nothing on this Kindle yet and no file: still worth pulling what the other app has
        local cl, cerr = self:sync_cloud()
        if cl == nil and cerr == nil then return nil, c.Errors.new("RR-STACK-02", self:clippings_path()) end
        res.cloud, res.cloud_error, res.signed_in = cl, cerr, true
        res.new_cards = self:generate_cards()
        self:save_data()
        self:remember("notes", string.format("synced with the cloud (%d notes)", self:counts().notes))
        return res
    end
    local cl, cerr = self:sync_cloud()
    res.signed_in = cl ~= nil or cerr ~= nil
    res.cloud, res.cloud_error = cl, cerr
    local n = self:counts()
    self:remember("notes", string.format("%d clippings read, %d new, %d flashcards%s", res.parsed, res.new, n.cards,
        cl and ", synced" or ""))
    return res
end

function Stack:deck_epub()
    local c = self.ctx
    local by_book, books = {}, {}
    local ids = {}
    for id, card in pairs(self.data.cards) do if not card.x then ids[#ids + 1] = id end end
    table.sort(ids)
    for _i, id in ipairs(ids) do
        local card = self.data.cards[id]
        local b = card.b or "KindleStack"
        if not by_book[b] then by_book[b] = {}; books[#books + 1] = b end
        table.insert(by_book[b], card)
    end
    table.sort(books)
    local chapters = {}
    for _i, b in ipairs(books) do
        local parts = {}
        for n, card in ipairs(by_book[b]) do
            parts[#parts + 1] = "<h3>Card " .. n .. "</h3>" .. c.Epub.text_to_xhtml(card.f) .. "<p><strong>Answer:</strong></p>" .. c.Epub.text_to_xhtml(card.k) .. "<hr/>"
        end
        chapters[#chapters + 1] = { b, table.concat(parts) }
    end
    if #chapters == 0 then chapters = { { "No cards yet", "<p>Sync your notes first.</p>" } } end
    return c.Epub.build("KindleStack Flashcards", "KindleStack", chapters, "kindlestack-deck", iso(self:now()))
end

function Stack:save_deck()
    local c = self.ctx
    local data = self:deck_epub()
    c.mkdir(self:deck_dir())
    local final = self:deck_dir() .. "/Flashcards.epub"
    if not (c.write_file(final .. ".tmp", data) and c.rename(final .. ".tmp", final)) then
        return nil, c.Errors.new("RR-STACK-07", final)
    end
    self:remember("deck", "deck saved (" .. math.floor(#data / 1024) .. " KB)")
    return final
end


-- ---- browsing and editing notes on the Kindle ----------------------------------------------------------------------
-- Notebooks: "Your notes" (written in the app or here, kind "a"), then one per book (highlights and notes).
local MY_NOTES = "Your notes"
Stack.MY_NOTES = MY_NOTES

local function first_line(s) return (tostring(s or ""):match("^%s*([^\n]*)") or ""):sub(1, 80) end

function Stack.note_title(n)
    if n.k == "a" then
        local b = trim(n.b)
        return b ~= "" and b or (first_line(n.t) ~= "" and first_line(n.t) or "Untitled")
    end
    local where = (n.l and n.l[1]) and ("loc " .. n.l[1]) or ((n.p or "") ~= "" and ("p. " .. n.p)) or nil
    local words = first_line(n.t):sub(1, 60)
    return (where and (where .. "  ") or "") .. words
end

function Stack:notebook_of(n) return n.k == "a" and MY_NOTES or (trim(n.b) ~= "" and trim(n.b) or "Kindle") end

-- { { name, count } } with "Your notes" first, books after in order; bookmarks are left out
function Stack:notebooks()
    local count = {}
    for _id, n in pairs(self.data.notes) do
        if not n.x and n.k ~= "b" then
            local nb = self:notebook_of(n)
            count[nb] = (count[nb] or 0) + 1
        end
    end
    local list = {}
    for name, c in pairs(count) do list[#list + 1] = { name = name, count = c } end
    table.sort(list, function(a, b)
        if (a.name == MY_NOTES) ~= (b.name == MY_NOTES) then return a.name == MY_NOTES end
        return a.name:lower() < b.name:lower()
    end)
    return list
end

-- Notes of one notebook: { id, title, text, kind, ts }. Your notes newest first; a book in reading order.
function Stack:notes_in(name)
    local out = {}
    for id, n in pairs(self.data.notes) do
        if not n.x and n.k ~= "b" and self:notebook_of(n) == name then
            out[#out + 1] = { id = id, title = Stack.note_title(n), text = n.t or "", kind = n.k, ts = n.ts or "", loc = n.l and n.l[1] or 0 }
        end
    end
    if name == MY_NOTES then
        table.sort(out, function(a, b) if a.ts ~= b.ts then return a.ts > b.ts end return a.id < b.id end)
    else
        table.sort(out, function(a, b) if a.loc ~= b.loc then return (a.loc or 0) < (b.loc or 0) end return a.id < b.id end)
    end
    return out
end

-- Changes a note's text (and, for your own notes, its title). The cloud copy follows on the next sync.
function Stack:edit_note(id, title, text)
    local n = self.data.notes[id]
    if not n or n.x then return nil, self.ctx.Errors.new("RR-BUG-01", "no note " .. tostring(id)) end
    n.t = tostring(text or "")
    if n.k == "a" and title ~= nil then n.b = trim(title) end
    n.ts, n.src = iso(self:now()), "kindle"
    if not self:save_data() then return nil, self.ctx.Errors.new("RR-STACK-07", "stack_data.json") end
    return true
end

-- A new note written on the Kindle; it shows up in the app as a normal note. Returns its id.
-- task (optional): { tid, tk, hb, ph } of the task notebook it was written in, so the app files it under that task.
function Stack:new_note(title, text, task)
    local c = self.ctx
    local ts = iso(self:now())
    local seed = table.concat({ tostring(title), tostring(text), ts, tostring(math.random(1, 1e9)) }, "|")
    local id = "k:a:" .. (c.hash and c.hash(seed) or tostring(os.time()) .. math.random(1000, 9999))
    local n = { b = trim(title), k = "a", t = tostring(text or ""), src = "kindle", ts = ts }
    if type(task) == "table" and task.tid then n.tid, n.tk, n.hb, n.ph = task.tid, task.tk, task.hb, task.ph end
    self.data.notes[id] = n
    if not self:save_data() then return nil, c.Errors.new("RR-STACK-07", "stack_data.json") end
    return id
end

-- ---- notes by task (the app's Project > Phase > Habit > Task), with Markdown and [[links]] ---------------------------
-- Groups for the notes screen: one per task (notes from the app carry tid/tk/hb/ph), then "Notes not on a task"
-- (your notes without a task), then one per book (highlights). Each: { key, name, sub, count, task = {...} | nil }.
Stack.LOOSE = "Notes not on a task"

local function group_key(n)
    if n.k == "a" then
        if n.tid and n.tid ~= "" then return "t:" .. n.tid end
        return "loose"
    end
    return "b:" .. (trim(n.b) ~= "" and trim(n.b) or "Kindle")
end

function Stack:note_groups()
    local groups, order = {}, {}
    for _id, n in pairs(self.data.notes) do
        if not n.x and n.k ~= "b" then
            local key = group_key(n)
            local g = groups[key]
            if not g then
                g = { key = key, count = 0 }
                if key == "loose" then g.name, g.rank = Stack.LOOSE, 2
                elseif key:sub(1, 2) == "t:" then g.rank = 1
                else g.name, g.rank = key:sub(3), 3 end
                groups[key] = g
                order[#order + 1] = g
            end
            g.count = g.count + 1
            if g.rank == 1 and (not g.ts or tostring(n.ts or "") > g.ts) then
                -- the newest note names the task (it was renamed in the app if the names differ)
                g.ts = tostring(n.ts or "")
                g.name = trim(n.tk) ~= "" and trim(n.tk) or "Task"
                g.task = { tid = n.tid, tk = n.tk, hb = n.hb, ph = n.ph }
                local where = {}
                if trim(n.ph) ~= "" then where[#where + 1] = trim(n.ph) end
                if trim(n.hb) ~= "" then where[#where + 1] = trim(n.hb) end
                g.sub = table.concat(where, " · ")
            end
        end
    end
    table.sort(order, function(a, b)
        if a.rank ~= b.rank then return a.rank < b.rank end
        if (a.sub or "") ~= (b.sub or "") then return (a.sub or ""):lower() < (b.sub or ""):lower() end
        return (a.name or ""):lower() < (b.name or ""):lower()
    end)
    for _i, g in ipairs(order) do g.rank, g.ts = nil, nil end
    return order
end

local function note_row(id, n)
    return { id = id, title = Stack.note_title(n), text = n.t or "", kind = n.k, ts = n.ts or "", loc = n.l and n.l[1] or 0 }
end

-- Notes of one group (see note_groups): newest first; a book in reading order.
function Stack:notes_in_group(key)
    local out = {}
    for id, n in pairs(self.data.notes) do
        if not n.x and n.k ~= "b" and group_key(n) == key then out[#out + 1] = note_row(id, n) end
    end
    if key:sub(1, 2) == "b:" then
        table.sort(out, function(a, b) if a.loc ~= b.loc then return (a.loc or 0) < (b.loc or 0) end return a.id < b.id end)
    else
        table.sort(out, function(a, b) if a.ts ~= b.ts then return a.ts > b.ts end return a.id < b.id end)
    end
    return out
end

-- One note as a row, or nil
function Stack:note(id)
    local n = self.data.notes[id]
    if not n or n.x then return nil end
    return note_row(id, n)
end

-- The id of your note with this title (as written in [[Title]]), ignoring case; nil when there is none
function Stack:find_note(title)
    local want = trim(title):lower()
    if want == "" then return nil end
    local best, best_ts
    for id, n in pairs(self.data.notes) do
        if not n.x and n.k == "a" and Stack.note_title(n):lower() == want and (not best_ts or tostring(n.ts or "") > best_ts) then
            best, best_ts = id, tostring(n.ts or "")
        end
    end
    return best
end

-- Notes whose title or text has every word of the query; title matches first
function Stack:search_notes(query)
    local words = {}
    for w in tostring(query or ""):lower():gmatch("%S+") do words[#words + 1] = w end
    if #words == 0 then return {} end
    local out = {}
    for id, n in pairs(self.data.notes) do
        if not n.x and n.k ~= "b" then
            local title, text = Stack.note_title(n):lower(), tostring(n.t or ""):lower()
            local all, in_title = true, true
            for _i, w in ipairs(words) do
                local t = title:find(w, 1, true) ~= nil
                if not t and not text:find(w, 1, true) then all = false break end
                in_title = in_title and t
            end
            if all then local r = note_row(id, n); r.rank = in_title and 0 or 1; out[#out + 1] = r end
        end
    end
    table.sort(out, function(a, b) if a.rank ~= b.rank then return a.rank < b.rank end return a.ts > b.ts end)
    return out
end

-- Markdown as simple HTML for KOReader's HTML viewer. Headings, bold, italic, strike, ==highlight==, `code`,
-- code blocks, quotes, lists and to-dos, rules, links (shown, not followed), #tags, and [[note links]]:
-- link(title) returns a note id when that note exists, and the link then points to "note:<id>".
local function esc(s) return (tostring(s):gsub("&", "&amp;"):gsub("<", "&lt;"):gsub(">", "&gt;"):gsub('"', "&quot;")) end

local function inline(s, link)
    s = esc(s)
    local codes = {}
    s = s:gsub("`([^`]+)`", function(c) codes[#codes + 1] = c; return "\1" .. #codes .. "\1" end)
    s = s:gsub("!%[([^%]]*)%]%(([^%)]*)%)", function(alt) return "<i>[picture" .. (alt ~= "" and alt ~= "picture" and (": " .. alt) or "") .. "]</i>" end)
    s = s:gsub("%[%[([^%]]+)%]%]", function(inner)
        local target, shown = inner:match("^(.-)|(.+)$")
        target = target or inner
        shown = shown or inner
        local id = link and link(target:gsub("&amp;", "&"):gsub("&lt;", "<"):gsub("&gt;", ">"):gsub("&quot;", '"'))
        if id then return '<a href="note:' .. esc(id) .. '">' .. shown .. "</a>" end
        return '<span class="missing">' .. shown .. "</span>"
    end)
    s = s:gsub("%[([^%]]+)%]%(([^%)]+)%)", "<u>%1</u>")
    s = s:gsub("%*%*(.-)%*%*", "<b>%1</b>")
    s = s:gsub("__(.-)__", "<b>%1</b>")
    s = s:gsub("~~(.-)~~", "<s>%1</s>")
    s = s:gsub("==(.-)==", '<span class="mark">%1</span>')
    s = s:gsub("%*([^%*%s][^%*]-)%*", "<i>%1</i>")
    s = (" " .. s):gsub("([%s%(])#(%a[%w_%-]*)", '%1<span class="tag">#%2</span>'):sub(2)
    s = s:gsub("\1(%d+)\1", function(i) return "<code>" .. codes[tonumber(i)] .. "</code>" end)
    return s
end
Stack.inline_html = inline

-- Pipe tables: "| a | b |" rows, the second line "|---|:-:|" gives the columns and their alignment.
local function cells(line)
    line = line:gsub("^%s*|", ""):gsub("|%s*$", "")
    local out = {}
    for c in (line .. "|"):gmatch("(.-)|") do out[#out + 1] = c:match("^%s*(.-)%s*$") end
    return out
end
local function table_rule(line)
    if not line or not line:find("-", 1, true) then return nil end
    local aligns = {}
    for _i, c in ipairs(cells(line)) do
        if not c:match("^:?%-%-+:?$") then return nil end
        aligns[#aligns + 1] = (c:match("^:.*:$") and "center") or (c:match(":$") and "right") or (c:match("^:") and "left") or nil
    end
    return #aligns > 0 and aligns or nil
end
local function table_html(head, aligns, rows, link)
    local n = #aligns
    local function row(cs, tag)
        local o = {}
        for i = 1, n do
            local a = aligns[i] and (' style="text-align: ' .. aligns[i] .. '"') or ""
            o[#o + 1] = "<" .. tag .. a .. ">" .. inline(cs[i] or "", link) .. "</" .. tag .. ">"
        end
        return "<tr>" .. table.concat(o) .. "</tr>"
    end
    local out = { "<table>", row(head, "th") }
    for _i, r in ipairs(rows) do out[#out + 1] = row(r, "td") end
    out[#out + 1] = "</table>"
    return table.concat(out, "\n")
end

function Stack.md_to_html(text, link)
    local out, para, list = {}, {}, nil
    local function flush()
        if #para > 0 then out[#out + 1] = "<p>" .. table.concat(para, "<br/>") .. "</p>"; para = {} end
        if list then out[#out + 1] = "</" .. list .. ">"; list = nil end
    end
    local function open_list(kind)
        if #para > 0 then out[#out + 1] = "<p>" .. table.concat(para, "<br/>") .. "</p>"; para = {} end
        if list ~= kind then if list then out[#out + 1] = "</" .. list .. ">" end; out[#out + 1] = "<" .. kind .. ">"; list = kind end
    end
    local code = nil
    local lines = {}
    for line in (tostring(text or "") .. "\n"):gmatch("([^\n]*)\n") do lines[#lines + 1] = (line:gsub("\r$", "")) end
    local i = 0
    while i < #lines do
        i = i + 1
        local line = lines[i]
        local aligns = not code and line:find("|", 1, true) and table_rule(lines[i + 1])
        if aligns then
            flush()
            local head, rows = cells(line), {}
            i = i + 1
            while lines[i + 1] and lines[i + 1]:find("|", 1, true) and not lines[i + 1]:match("^%s*$") do
                i = i + 1; rows[#rows + 1] = cells(lines[i])
            end
            out[#out + 1] = table_html(head, aligns, rows, link)
        elseif code then
            if line:match("^%s*```") then out[#out + 1] = "<pre>" .. table.concat(code, "\n") .. "</pre>"; code = nil
            else code[#code + 1] = esc(line) end
        elseif line:match("^%s*```") then flush(); code = {}
        elseif line:match("^%s*$") then flush()
        else
            local hashes, h = line:match("^(#+)%s+(.*)$")
            local box, done_text = line:match("^%s*[-*+]%s+%[([ xX])%]%s*(.*)$")
            local bullet = line:match("^%s*[-*+]%s+(.*)$")
            local num = line:match("^%s*%d+[.)]%s+(.*)$")
            local quote = line:match("^%s*>%s?(.*)$")
            if hashes and #hashes <= 6 then flush(); out[#out + 1] = "<h" .. #hashes .. ">" .. inline(h, link) .. "</h" .. #hashes .. ">"
            elseif line:match("^%s*([-*_])%s*%1%s*%1[%s%-%*_]*$") then flush(); out[#out + 1] = "<hr/>"
            elseif box then
                open_list("ul")
                local checked = box ~= " "
                out[#out + 1] = '<li class="todo">' .. (checked and "[x] <s>" or "[ ] ") .. inline(done_text, link) .. (checked and "</s>" or "") .. "</li>"
            elseif bullet then open_list("ul"); out[#out + 1] = "<li>" .. inline(bullet, link) .. "</li>"
            elseif num then open_list("ol"); out[#out + 1] = "<li>" .. inline(num, link) .. "</li>"
            elseif quote then flush(); out[#out + 1] = "<blockquote>" .. inline(quote, link) .. "</blockquote>"
            else
                if list then out[#out + 1] = "</" .. list .. ">"; list = nil end
                para[#para + 1] = inline(line, link)
            end
        end
    end
    if code then out[#out + 1] = "<pre>" .. table.concat(code, "\n") .. "</pre>" end
    flush()
    return table.concat(out, "\n")
end

Stack.NOTE_CSS = [[
body { line-height: 1.4; }
h1 { font-size: 1.5em; margin: 0.6em 0 0.3em 0; }
h2 { font-size: 1.3em; margin: 0.6em 0 0.3em 0; }
h3, h4, h5, h6 { font-size: 1.1em; margin: 0.5em 0 0.2em 0; }
p { margin: 0.4em 0; }
li { margin: 0.15em 0; }
blockquote { margin: 0.4em 0 0.4em 1em; padding-left: 0.6em; border-left: 3px solid #888; font-style: italic; }
pre, code { font-family: monospace; }
pre { margin: 0.4em 0; padding: 0.4em; border: 1px solid #aaa; white-space: pre-wrap; }
table { border-collapse: collapse; margin: 0.5em 0; }
th, td { border: 1px solid #666; padding: 0.2em 0.5em; vertical-align: top; }
th { font-weight: bold; background-color: #ddd; }
a { font-weight: bold; text-decoration: underline; }
.missing { text-decoration: underline; color: #666; }
.mark { background-color: #ddd; }
.tag { color: #444; font-style: italic; }
]]

-- Deletes a note everywhere (a tombstone), and the card made from it
function Stack:delete_note(id)
    local n = self.data.notes[id]
    if not n then return nil, self.ctx.Errors.new("RR-BUG-01", "no note " .. tostring(id)) end
    local ts = iso(self:now())
    n.x, n.ts, n.src = true, ts, "kindle"
    local card = self.data.cards["c:" .. id]
    if card and not card.x then card.x, card.ts, card.src = true, ts, "kindle" end
    if not self:save_data() then return nil, self.ctx.Errors.new("RR-STACK-07", "stack_data.json") end
    return true
end

-- All notes as one book: a chapter per notebook
function Stack:notes_epub()
    local c = self.ctx
    local chapters = {}
    for _i, nb in ipairs(self:notebooks()) do
        local parts = {}
        for _j, n in ipairs(self:notes_in(nb.name)) do
            local head = nb.name == MY_NOTES and ("<h3>" .. c.Epub.text_to_xhtml(n.title):gsub("</?p>", "") .. "</h3>") or ""
            parts[#parts + 1] = head .. c.Epub.text_to_xhtml(n.text) .. "<hr/>"
        end
        chapters[#chapters + 1] = { nb.name, table.concat(parts) }
    end
    if #chapters == 0 then chapters = { { "No notes yet", "<p>Sync your notes first.</p>" } } end
    return c.Epub.build("KindleStack Notes", "KindleStack", chapters, "kindlestack-notes", iso(self:now()))
end

function Stack:save_notes_book()
    local c = self.ctx
    local data = self:notes_epub()
    c.mkdir(self:notes_dir())
    local final = self:notes_dir() .. "/Notes.epub"
    if not (c.write_file(final .. ".tmp", data) and c.rename(final .. ".tmp", final)) then
        return nil, c.Errors.new("RR-STACK-07", final)
    end
    return final
end

-- Newsletters already saved: { { name, path, title, at } } newest first (ctx.list_dir gives { name, mtime })
function Stack:newsletters()
    local c = self.ctx
    local out = {}
    for _i, f in ipairs(c.list_dir and c.list_dir(self:news_dir()) or {}) do
        if f.name:lower():match("%.epub$") then
            local title = f.name:gsub("%-%d+%.epub$", ""):gsub("%.epub$", ""):gsub("%-", " ")
            out[#out + 1] = { name = f.name, path = self:news_dir() .. "/" .. f.name, title = title, at = f.mtime or 0 }
        end
    end
    table.sort(out, function(a, b) if a.at ~= b.at then return a.at > b.at end return a.name < b.name end)
    return out
end

-- ---- newsletters ------------------------------------------------------------------------------------------------------
function Stack:mail_configured()
    local m = self.cfg.mail
    return (m.host or "") ~= "" and (m.user or "") ~= "" and (m.pass or "") ~= ""
end

-- email + password; host is guessed from the address when not given
function Stack:set_mail(email, password, host, senders)
    local Mail = self.ctx.Mail
    email, host = trim(email), trim(host)
    local m = self.cfg.mail
    if email ~= m.user or trim(password) ~= m.pass then m.last_uid, m.seen = nil, nil end   -- another account: start fresh
    m.user, m.pass = email, trim(password)
    m.host = host ~= "" and host or Mail.guess_host(email) or ""
    m.port = tonumber(m.port) or 993
    m.folder = m.folder or "INBOX"
    if senders ~= nil then
        m.senders = {}
        for s in tostring(senders):gmatch("[^,;%s]+") do m.senders[#m.senders + 1] = s end
    end
    return self:save()
end

function Stack:clear_mail()
    self.cfg.mail = {}
    return self:save()
end

local function slug(s)
    s = s:gsub("[^%w]+", "-"):gsub("^%-+", ""):gsub("%-+$", "")
    if s == "" then s = "newsletter" end
    return s:sub(1, 50)
end

local MONTHS = { "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec" }
local function imap_date(t)
    local d = os.date("*t", t)
    return string.format("%d-%s-%d", d.day, MONTHS[d.month], d.year)
end

-- Checks the mailbox and saves new newsletters as EPUB files. Returns { downloaded, files, checked, skipped } or nil, error.
function Stack:sync_newsletters()
    local c = self.ctx
    local E, Mail = c.Errors, c.Mail
    local m = self.cfg.mail
    if not self:mail_configured() then return nil, E.new("RR-STACK-01") end
    local conn, cerr = c.connect(m.host, m.port or 993)
    if not conn then return nil, E.new("RR-STACK-03", cerr) end
    local imap = Mail.Imap.new(conn)
    local function fail(kind, detail)
        imap:logout()
        if kind == "login" then return nil, E.new("RR-STACK-04", detail) end
        if kind == "server" then return nil, E.new("RR-STACK-05", detail) end
        return nil, E.new("RR-STACK-03", detail)
    end
    local ok, kind, detail = imap:login(m.user, m.pass)
    if not ok then return fail(kind, detail) end
    ok, kind, detail = imap:select(m.folder or "INBOX")
    if not ok then return fail(kind, detail) end

    -- which messages: the first time the last 14 days; afterwards only ones newer than the last one looked at
    local since = m.last_uid and (" UID " .. (m.last_uid + 1) .. ":*") or (" SINCE " .. imap_date(self:now() - 14 * 86400))
    local uids = {}
    local senders = m.senders or {}
    if #senders > 0 then
        local seen_uid = {}
        for _i, s in ipairs(senders) do
            local list, k, d = imap:search("FROM \"" .. s:gsub('"', "") .. "\"" .. since)
            if not list then return fail(k, d) end
            for _j, u in ipairs(list) do if not seen_uid[u] then seen_uid[u] = true; uids[#uids + 1] = u end end
        end
        table.sort(uids)
    else
        local list, k, d = imap:search("ALL" .. since)
        if not list then return fail(k, d) end
        uids = list
    end
    local fresh = {}
    for _i, u in ipairs(uids) do if m.last_uid == nil or u > m.last_uid then fresh[#fresh + 1] = u end end
    while #fresh > 15 do table.remove(fresh, 1) end   -- the 15 newest per check

    local out = { downloaded = 0, files = {}, checked = #fresh, skipped = 0 }
    m.seen = type(m.seen) == "table" and m.seen or {}
    c.mkdir(self:news_dir())
    for _i, uid in ipairs(fresh) do
        local raw, k, d = imap:fetch(uid)
        if raw == nil and k then return fail(k, d) end
        if raw then
            local msg = Mail.parse(raw)
            local id = msg.message_id ~= "" and msg.message_id or (msg.from .. "|" .. msg.date .. "|" .. msg.subject)
            if Mail.is_newsletter(msg, senders) and not m.seen[id] then
                local title, _author, data = Mail.to_epub(msg, iso(self:now()))
                if data then
                    local name = slug(title) .. "-" .. uid .. ".epub"
                    local final = self:news_dir() .. "/" .. name
                    if not (c.write_file(final .. ".tmp", data) and c.rename(final .. ".tmp", final)) then
                        c.remove(final .. ".tmp")
                        imap:logout()
                        return nil, E.new("RR-STACK-07", final)
                    end
                    m.seen[id] = self:now()
                    out.downloaded = out.downloaded + 1
                    out.files[#out.files + 1] = name
                else
                    out.skipped = out.skipped + 1
                end
            else
                out.skipped = out.skipped + 1
            end
        end
    end
    if #uids > 0 then m.last_uid = math.max(m.last_uid or 0, uids[#uids]) end   -- nothing found: look at 14 days again next time
    -- forget old message ids (keep the newest 500)
    local keys = {}
    for k2, t in pairs(m.seen) do keys[#keys + 1] = { k2, t } end
    if #keys > 500 then
        table.sort(keys, function(x, y) return x[2] > y[2] end)
        m.seen = {}
        for i = 1, 500 do m.seen[keys[i][1]] = keys[i][2] end
    end
    imap:logout()
    self:remember("newsletters", string.format("%d new newsletters", out.downloaded))
    return out
end

-- True when the Kindle should check the mailbox by itself (it just got Wi-Fi): set up, switched on, not checked for 3 hours
function Stack:auto_due()
    if not (self.cfg.auto and self:mail_configured()) then return false end
    local l = self.cfg.last.newsletters
    return not l or self:now() - (l.at or 0) > 3 * 3600
end

function Stack:set_auto(on)
    self.cfg.auto = on and true or false
    return self:save()
end

return Stack
