-- RusReader for KOReader: the reader's logic in plain Lua (no KOReader modules, so it is tested off the device).
-- It mirrors the website (src/js/lemma.js, reader.js, readerstore.js):
--   • every word form of a story maps to a dictionary word through the story's own table (story.f, made by
--     pymorphy3 in the GitHub job) and your corrections ("not this word", reader doc fix);
--   • status lives on the dictionary word: new (dotted line) / learning (solid line) / known / ignored;
--   • a tap on a NEW word makes it LEARNING, tapping the same word again cycles LEARNING → KNOWN → NEW;
--   • turning the page can make every NEW word on the page you leave KNOWN unless you tapped it (LingQ-style; the
--     synced setting readerAutoKnown, off by default).
-- What the Kindle changes is written only to its own outbox, the cloud doc "kobox" (a list of events). The website
-- and the GitHub story job apply those events to your word list (sync.js applyKindleBox) and record their ids in
-- the data doc (kindleApplied), so the Kindle never rewrites your word list itself.
local Core = {}

Core.CYCLE = { new = "learning", learning = "known", known = "new", ignored = "new" }
Core.LABEL = { new = "New", learning = "Learning", known = "Known", ignored = "Ignore" }
Core.KEEP_APPLIED_DAYS = 3     -- applied events stay in the outbox this long (other Kindles still see them)
Core.KEEP_MAX_DAYS = 90        -- nothing older than this is kept
Core.MAX_EVENTS = 6000

-- ---- the website's settings (buildRulesPayload / applyRemoteRules in src/js/sync.js) ----------------------------
-- type: int (min, max, step), choice (choices = { {value, label} }), bool, text. default = the website's default.
local EFFORTS = { { "none", "None" }, { "low", "Low" }, { "medium", "Medium" }, { "high", "High" }, { "xhigh", "Extra high" }, { "max", "Max" } }
Core.SETTINGS = {
    { group = "story", key = "promptNewCount", label = "New words per story", type = "int", min = 0, max = 20, step = 1, default = 5 },
    { group = "story", key = "storyLengthWords", label = "Story length (words)", type = "int", min = 50, max = 1500, step = 50, default = 250 },
    { group = "story", key = "promptTopic", label = "Topic", type = "text", default = "", help = "Empty = any topic." },
    { group = "story", key = "llmEffort", label = "AI effort", type = "choice", choices = EFFORTS, default = "medium", help = "Higher costs more." },
    { group = "story", key = "proofread", label = "Proofread each story", type = "bool", default = true },
    { group = "story", key = "proofreadEffort", label = "Proofread effort", type = "choice", choices = EFFORTS, default = "medium" },
    { group = "reader", key = "readerBuffer", label = "Stories kept ready", type = "int", min = 1, max = 10, step = 1, default = 4 },
    { group = "reader", key = "readerTarget", label = "Known words a story needs (%)", type = "int", min = 50, max = 100, step = 1, default = 95 },
    { group = "reader", key = "readerAutoKnown", label = "Turning the page makes untapped new words known", type = "bool", default = false, help = "Off: a word is known only when you mark it." },
    { group = "tuning", key = "promptKnownCount", label = "Known words sent with each story", type = "int", min = 1, max = 200, step = 5, default = 35 },
    { group = "tuning", key = "promptTargetPct", label = "New words in the text (%)", type = "int", min = 1, max = 30, step = 1, default = 7 },
    { group = "tuning", key = "promptKnownMode", label = "Which known words", type = "choice", default = "rotate",
      choices = { { "rotate", "Rotate through all" }, { "lowest", "Least used first" }, { "random", "Random" } } },
    { group = "tuning", key = "promptCaching", label = "Prompt caching (cheaper)", type = "bool", default = true },
    { group = "learning", key = "learningCap", label = "Words learning at once", type = "int", min = 1, max = 500, step = 1, default = 10 },
    { group = "learning", key = "gradReps", label = "Reviews before a word is known", type = "int", min = 1, max = 50, step = 1, default = 3 },
    { group = "learning", key = "vocabLimit", label = "Word list size (0 = all)", type = "int", min = 0, max = 100000, step = 100, default = 1000 },
}
Core.SETTING = {}
for _i, d in ipairs(Core.SETTINGS) do Core.SETTING[d.key] = d end

-- A value as the website would store it (clamped and checked), or nil if it is not usable
function Core.clean_setting(key, v)
    local d = Core.SETTING[key]
    if not d then return nil end
    if d.type == "int" then
        local n = tonumber(v)
        if not n then return nil end
        n = math.floor(n + 0.5)
        return math.max(d.min, math.min(d.max, n))
    elseif d.type == "bool" then
        if type(v) == "boolean" then return v end
        return nil
    elseif d.type == "choice" then
        for _j, c in ipairs(d.choices) do if c[1] == v then return v end end
        if key == "llmEffort" and v == "minimal" then return "none" end
        return nil
    elseif d.type == "text" then
        if type(v) ~= "string" then return nil end
        return (v:gsub("^%s+", ""):gsub("%s+$", "")):sub(1, 300)
    end
    return nil
end

function Core.setting_label(key, v)
    local d = Core.SETTING[key]
    if not d then return tostring(v) end
    if d.type == "bool" then return v and "on" or "off" end
    if d.type == "choice" then for _j, c in ipairs(d.choices) do if c[1] == v then return c[2] end end end
    if d.type == "text" then return (v == nil or v == "") and "any" or tostring(v) end
    return tostring(v)
end

-- ---- text -----------------------------------------------------------------------------------------------
-- Length in bytes of the Russian letter at i (А-Я, а-я, Ё, ё: the same letters as RU_WORD_SRC in lemma.js), else nil
local function ru_letter(s, i)
    local b1, b2 = s:byte(i, i + 1)
    if not b2 then return nil end
    if b1 == 0xD0 then
        if b2 == 0x81 or (b2 >= 0x90 and b2 <= 0xBF) then return 2 end
    elseif b1 == 0xD1 then
        if (b2 >= 0x80 and b2 <= 0x8F) or b2 == 0x91 then return 2 end
    end
    return nil
end
Core.ru_letter = ru_letter

-- Every Russian word of a text, hyphenated words kept whole (кто-то): { {form, i, j}, ... } (byte positions)
function Core.tokenize(text)
    local out, i, n = {}, 1, #text
    while i <= n do
        local l = ru_letter(text, i)
        if l then
            local j = i
            while true do
                while j <= n and ru_letter(text, j) do j = j + 2 end
                if text:byte(j) == 0x2D and ru_letter(text, j + 1) then j = j + 1 else break end
            end
            out[#out + 1] = { form = text:sub(i, j - 1), i = i, j = j - 1 }
            i = j
        else
            i = i + 1
        end
    end
    return out
end

-- Lower case, ё → е, no stress marks, trimmed (normForm in lemma.js)
function Core.norm(s)
    s = tostring(s or "")
    local out, i, n = {}, 1, #s
    while i <= n do
        local b1, b2 = s:byte(i, i + 1)
        if b1 == 0xD0 and b2 then
            if b2 == 0x81 then out[#out + 1] = "\208\181"                                   -- Ё → е
            elseif b2 >= 0x90 and b2 <= 0x9F then out[#out + 1] = string.char(0xD0, b2 + 0x20)   -- А-П → а-п
            elseif b2 >= 0xA0 and b2 <= 0xAF then out[#out + 1] = string.char(0xD1, b2 - 0x20)   -- Р-Я → р-я
            else out[#out + 1] = s:sub(i, i + 1) end
            i = i + 2
        elseif b1 == 0xD1 and b2 then
            if b2 == 0x91 then out[#out + 1] = "\208\181" else out[#out + 1] = s:sub(i, i + 1) end   -- ё → е
            i = i + 2
        elseif b1 == 0xCC and b2 == 0x81 then
            i = i + 2                                                                            -- stress mark
        elseif b1 >= 0x41 and b1 <= 0x5A then
            out[#out + 1] = string.char(b1 + 32); i = i + 1
        else
            out[#out + 1] = string.char(b1); i = i + 1
        end
    end
    return (table.concat(out):gsub("^%s+", ""):gsub("%s+$", ""))
end

function Core.escape(s)
    return (tostring(s or ""):gsub("&", "&amp;"):gsub("<", "&lt;"):gsub(">", "&gt;"):gsub('"', "&quot;"))
end

local function str(v) return type(v) == "string" and v or nil end

-- ---- time -----------------------------------------------------------------------------------------------
function Core.iso_now(t)
    return os.date("!%Y-%m-%dT%H:%M:%S.000Z", t or os.time())
end

-- "2026-12-12T03:04:05.000Z" → seconds since 1970 (UTC), nil if unreadable
function Core.iso_epoch(s)
    local y, m, d, H, M, S = tostring(s or ""):match("^(%d%d%d%d)-(%d%d)-(%d%d)T?(%d?%d?):?(%d?%d?):?(%d?%d?)")
    if not y then return nil end
    y, m, d = tonumber(y), tonumber(m), tonumber(d)
    H, M, S = tonumber(H) or 0, tonumber(M) or 0, tonumber(S) or 0
    if m <= 2 then y = y - 1 end
    local era = math.floor(y / 400)
    local yoe = y - era * 400
    local mp = (m + 9) % 12
    local doy = math.floor((153 * mp + 2) / 5) + d - 1
    local doe = yoe * 365 + math.floor(yoe / 4) - math.floor(yoe / 100) + doy
    local days = era * 146097 + doe - 719468
    return days * 86400 + H * 3600 + M * 60 + S
end

-- ---- your word list (the "data" doc) -----------------------------------------------------------------------
function Core.reader_status(st)
    if st == "known" then return "known" end
    if st == "learning" or st == "dont_know" then return "learning" end
    if st == "ignored" then return "ignored" end
    return "new"
end

-- data doc content → { [dictionary word] = { s = status, m = meaning } }, the same choice as lexIndex() in lemma.js
function Core.word_index(content)
    local idx, prio, count = {}, {}, 0
    local packed = type(content) == "table" and content.packed or nil
    if type(packed) ~= "table" or type(packed.rows) ~= "table" then return idx, 0 end
    local col = {}
    if type(packed.k) == "table" then
        for i, k in ipairs(packed.k) do if type(k) == "string" then col[k] = i end end
    end
    local cw, cs, cm, cd, cr, cid = col.word, col.status, col.meaning, col.deleted, col.rank, col.id
    -- flashcard fields (review.js), kept only for words you review: learning and known
    local SRS = { n = col.nextReview, r = col.reps, lr = col.lastReviewed, iv = col.interval, lp = col.lapses, ef = col.easeFactor, x = col.exampleSentence }
    if not cw then return idx, 0 end
    for _i, row in ipairs(packed.rows) do
        if type(row) == "table" then
            local word = str(row[cw])
            local del = cd and row[cd]
            if word and word ~= "" and not (del == 1 or del == true) then
                local status = cs and str(row[cs]) or "new"
                local key = Core.norm(word)
                local rank = cr and tonumber(row[cr]) or nil
                local p = (status == "new" and 1 or 0) * 1e7 + (rank or 1e6)
                if not idx[key] or p < prio[key] then
                    if not idx[key] then count = count + 1 end
                    local e = { s = status, m = cm and str(row[cm]) or "", id = cid and str(row[cid]) or nil }
                    if status == "learning" or status == "known" then
                        for f, c in pairs(SRS) do
                            local v = row[c]
                            if f == "x" then v = str(v); if v then v = v:sub(1, 240) end
                            elseif f == "n" or f == "lr" then v = str(v)
                            else v = tonumber(v) end
                            if v ~= nil and v ~= "" then e[f] = v end
                        end
                    end
                    idx[key] = e
                    prio[key] = p
                end
            end
        end
    end
    return idx, count
end

-- ---- state ------------------------------------------------------------------------------------------------
-- st = { words = word index, applied = { [event id] = true }, reader = reader doc, events = [outbox events],
--        rules = { readerAutoKnown = bool } }
function Core.new_state()
    local st = { words = {}, applied = {}, reader = { stories = {}, done = {}, fix = {}, tags = {} }, events = {}, rules = {} }
    Core.rebuild_overlay(st)
    return st
end

-- What your own not-yet-applied changes look like on top of the cloud copy
function Core.rebuild_overlay(st)
    st.ov_status, st.ov_fix, st.ov_done, st.ov_meaning, st.ov_rules, st.ov_srs, st.ov_tags = {}, {}, {}, {}, {}, {}, {}
    table.sort(st.events, function(a, b) return (a.at or "") < (b.at or "") end)
    for _i, ev in ipairs(st.events) do
        if ev.k == "s" and not st.applied[ev.id] then
            st.ov_srs[ev.l] = Core.srs_after_status(Core.srs_of(st, ev.l), ev.to, Core.event_day(ev), Core.setting(st, "gradReps"))
            st.ov_status[ev.l] = ev.to
            if ev.m and ev.m ~= "" then st.ov_meaning[ev.l] = ev.m end
        elseif ev.k == "v" and not st.applied[ev.id] then
            local w = Core.srs_of(st, ev.l)
            if w.s == "learning" or w.s == "known" then
                Core.apply_rating(w, ev.g, Core.event_day(ev), Core.setting(st, "gradReps"))
                st.ov_srs[ev.l] = w
                st.ov_status[ev.l] = w.s
            end
        elseif ev.k == "f" then
            st.ov_fix[ev.f] = { l = ev.l, t = ev.at }
        elseif ev.k == "d" then
            st.ov_done[ev.sid] = st.ov_done[ev.sid] or ev.at
        elseif ev.k == "t" and ev.sid then
            st.ov_tags[ev.sid] = { t = ev.tags or {}, at = ev.at }
        elseif ev.k == "r" and not st.applied[ev.id] then
            st.ov_rules[ev.key] = ev.v
        end
    end
end

-- A setting's current value: your change on the Kindle not yet applied, else the cloud's, else the default
function Core.setting(st, key)
    local v = st.ov_rules[key]
    if v == nil and type(st.rules) == "table" then v = Core.clean_setting(key, st.rules[key]) end
    if v == nil then v = Core.SETTING[key] and Core.SETTING[key].default end
    return v
end

-- Changes a setting (sent to the website through the outbox). Returns true if it changed.
function Core.set_setting(st, clock, key, value)
    local v = Core.clean_setting(key, value)
    if v == nil then return false end
    if Core.setting(st, key) == v then return false end
    local ev = { id = clock.id(), k = "r", at = clock.now(), key = key, v = v }
    st.events[#st.events + 1] = ev
    st.ov_rules[key] = v
    return true, ev
end

function Core.fix_for(st, form)
    local f = Core.norm(form)
    local a = st.reader.fix and st.reader.fix[f]
    local b = st.ov_fix[f]
    if a and b then return ((b.t or "") >= (a.t or "")) and b.l or a.l end
    return (b and b.l) or (a and a.l) or nil
end

local function form_entry(story, f)
    local e = story and type(story.f) == "table" and story.f[f] or nil
    if type(e) == "table" then return e end
    if type(e) == "string" then return { e } end
    return nil
end

function Core.lemma_of(st, story, form)
    local f = Core.norm(form)
    local fx = Core.fix_for(st, f)
    if fx then return Core.norm(fx) end
    local e = form_entry(story, f)
    if e and type(e[1]) == "string" and e[1] ~= "" then return Core.norm(e[1]) end
    return f
end

function Core.readings_of(story, form)
    local f = Core.norm(form)
    local out, seen = {}, {}
    for _i, x in ipairs(form_entry(story, f) or { f }) do
        if type(x) == "string" then
            local nx = Core.norm(x)
            if nx ~= "" and not seen[nx] then seen[nx] = true; out[#out + 1] = nx end
        end
    end
    return out
end

function Core.is_name(st, story, form)
    local f = Core.norm(form)
    if Core.fix_for(st, f) then return false end
    for _i, n in ipairs((story and story.n) or {}) do if n == f then return true end end
    return false
end

function Core.status_of(st, lemma, story, form)
    local ov = st.ov_status[lemma]
    if ov then return ov end
    local w = st.words[lemma]
    if not w and form and story and Core.is_name(st, story, form) then return "ignored" end
    return Core.reader_status(w and w.s)
end

function Core.meaning_of(st, story, lemma)
    local w = st.words[lemma]
    if w and w.m and w.m ~= "" then return w.m end
    local g = story and type(story.g) == "table" and story.g[lemma]
    if type(g) == "string" and g ~= "" then return g end
    return st.ov_meaning[lemma] or ""
end

-- ---- changes (each one is an outbox event) -------------------------------------------------------------------
local function push(st, ev)
    st.events[#st.events + 1] = ev
    if ev.k == "s" then
        st.ov_srs[ev.l] = Core.srs_after_status(Core.srs_of(st, ev.l), ev.to, Core.event_day(ev), Core.setting(st, "gradReps"))
        st.ov_status[ev.l] = ev.to
        if ev.m and ev.m ~= "" then st.ov_meaning[ev.l] = ev.m end
    elseif ev.k == "f" then st.ov_fix[ev.f] = { l = ev.l, t = ev.at }
    elseif ev.k == "d" then st.ov_done[ev.sid] = st.ov_done[ev.sid] or ev.at
    elseif ev.k == "t" then st.ov_tags[ev.sid] = { t = ev.tags or {}, at = ev.at } end
    return ev
end

-- clock = { now = function() return ISO time end, id = function() return unique id end }
function Core.set_status(st, clock, lemma, target, meaning, story, form)
    if Core.status_of(st, lemma, story, form) == target then return false end
    return true, push(st, { id = clock.id(), k = "s", at = clock.now(), l = lemma, to = target, m = meaning or "" })
end

function Core.set_fix(st, clock, form, lemma)
    return true, push(st, { id = clock.id(), k = "f", at = clock.now(), f = Core.norm(form), l = Core.norm(lemma) })
end

function Core.mark_done(st, clock, story_id)
    if Core.is_done(st, story_id) then return false end
    return true, push(st, { id = clock.id(), k = "d", at = clock.now(), sid = story_id })
end

function Core.is_done(st, id)
    return (st.reader.done and st.reader.done[id]) or st.ov_done[id] or nil
end

function Core.unread(st)
    local out = {}
    for _i, s in ipairs(st.reader.stories or {}) do
        if type(s) == "table" and s.id and not Core.is_done(st, s.id) then out[#out + 1] = s end
    end
    table.sort(out, function(a, b) return (a.createdAt or "") < (b.createdAt or "") end)
    return out
end

function Core.story_by_id(st, id)
    for _i, s in ipairs(st.reader.stories or {}) do if s.id == id then return s end end
    return nil
end

-- ---- tags and the story library ------------------------------------------------------------------------------
-- Tags are synced: an outbox event { k = "t", sid, tags = { ... } } (the whole list, the newest wins), kept by the
-- website in the reader doc's tags = { [story id] = { t = { ... }, at } }.
function Core.clean_tag(t)
    t = tostring(t or ""):gsub("[%c#,]", " "):gsub("%s+", " "):gsub("^%s+", ""):gsub("%s+$", "")
    t = Core.norm(t)
    if #t > 40 then t = t:sub(1, 40) end
    return t ~= "" and t or nil
end

function Core.tags_of(st, id)
    local a = st.reader.tags and st.reader.tags[id]
    local b = st.ov_tags and st.ov_tags[id]
    local pick = b
    if type(a) == "table" and (not b or (a.at or "") > (b.at or "")) then pick = a end
    local out = {}
    for _i, t in ipairs(type(pick) == "table" and type(pick.t) == "table" and pick.t or {}) do
        if type(t) == "string" then out[#out + 1] = t end
    end
    return out
end

-- Replaces a story's tags. Returns true, event when they changed.
function Core.set_tags(st, clock, id, list)
    local seen, out = {}, {}
    for _i, t in ipairs(list or {}) do
        local c = Core.clean_tag(t)
        if c and not seen[c] and #out < 12 then seen[c] = true; out[#out + 1] = c end
    end
    table.sort(out)
    if table.concat(out, "\1") == table.concat(Core.tags_of(st, id), "\1") then return false end
    return true, push(st, { id = clock.id(), k = "t", at = clock.now(), sid = id, tags = out })
end

-- items = the Kindle's library { [id] = { t = title, c = createdAt, d = done at } } (every story it has had; the
-- cloud keeps only the last few finished ones). Returns rows { id, title, created, done, tags } for
-- opts.show = "unread" | "read" | "all", opts.tag (only stories with it), opts.order = "new" | "old" (by date made).
function Core.library(st, items, opts)
    opts = opts or {}
    local rows, seen = {}, {}
    local function add(id, title, created, done_at)
        if seen[id] then return end
        seen[id] = true
        local done = Core.is_done(st, id) or done_at
        local r = { id = id, title = title or id, created = created or "", done = done and true or false, tags = Core.tags_of(st, id) }
        if opts.show == "unread" and r.done then return end
        if opts.show == "read" and not r.done then return end
        if opts.tag then
            local has = false
            for _i, t in ipairs(r.tags) do if t == opts.tag then has = true end end
            if not has then return end
        end
        rows[#rows + 1] = r
    end
    for _i, s in ipairs(st.reader.stories or {}) do
        if type(s) == "table" and s.id then add(s.id, s.title, s.createdAt, items and items[s.id] and items[s.id].d) end
    end
    for id, it in pairs(items or {}) do add(id, it.t, it.c, it.d) end
    local old = opts.order == "old"
    table.sort(rows, function(a, b)
        if a.created ~= b.created then if old then return a.created < b.created end return a.created > b.created end
        return a.id < b.id
    end)
    return rows
end

-- Every tag in use, with how many stories have it: { { tag, n }, ... } by name
function Core.all_tags(st, items)
    local count = {}
    for _i, r in ipairs(Core.library(st, items, { show = "all" })) do
        for _j, t in ipairs(r.tags) do count[t] = (count[t] or 0) + 1 end
    end
    local out = {}
    for t, n in pairs(count) do out[#out + 1] = { t, n } end
    table.sort(out, function(a, b) return a[1] < b[1] end)
    return out
end

-- "2026-12-12T05:00:00Z" → "12 Dec"
local MONTHS = { "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec" }
function Core.short_date(iso)
    local y, m, d = tostring(iso or ""):match("^(%d%d%d%d)-(%d%d)-(%d%d)")
    if not y then return "" end
    return tonumber(d) .. " " .. MONTHS[tonumber(m)]
end

-- ---- a story ----------------------------------------------------------------------------------------------
-- Every word of the story in order: { form, s = sentence index (1-based) }. The n-th one is the link "rr:n".
local token_cache = setmetatable({}, { __mode = "k" })   -- not stored on the story: it would be saved with it
function Core.story_tokens(story)
    if token_cache[story] then return token_cache[story] end
    local out = {}
    for si, sent in ipairs(story.s or {}) do
        for _i, t in ipairs(Core.tokenize(tostring(sent.ru or ""))) do out[#out + 1] = { form = t.form, s = si } end
    end
    token_cache[story] = out
    return out
end

local function starts_with_dash(s)
    s = tostring(s or ""):gsub("^%s+", "")
    return s:sub(1, 1) == "-" or s:sub(1, 3) == "\226\128\148" or s:sub(1, 3) == "\226\128\147"
end

-- A new paragraph for each line of dialogue and every 3 sentences otherwise (readerParagraphs in reader.js)
function Core.paragraphs(story)
    local paras, cur = {}, {}
    local sents = story.s or {}
    for i, sent in ipairs(sents) do
        local dialogue = starts_with_dash(sent.ru)
        if #cur > 0 and (dialogue or #cur >= 3 or starts_with_dash(sents[cur[1]].ru)) then
            paras[#paras + 1] = cur
            cur = {}
        end
        cur[#cur + 1] = i
    end
    if #cur > 0 then paras[#paras + 1] = cur end
    return paras
end

-- The words of this story you are learning and the ones still new (dictionary words, in story order)
function Core.story_word_lists(st, story)
    local seen, learning, fresh = {}, {}, {}
    for _i, t in ipairs(Core.story_tokens(story)) do
        local lemma = Core.lemma_of(st, story, t.form)
        if not seen[lemma] then
            seen[lemma] = true
            local s = Core.status_of(st, lemma, story, t.form)
            if s == "learning" then learning[#learning + 1] = lemma
            elseif s == "new" then fresh[#fresh + 1] = lemma end
        end
    end
    return learning, fresh
end

local CSS = [[
body { margin: 0; line-height: 1.55; text-align: left; }
p { margin: 0 0 0.7em 0; text-indent: 0; }
a { color: black; text-decoration: none; }
span.n { border-bottom: 1px dotted black; }
span.l { text-decoration: underline; }
h1 { font-size: 1.25em; margin: 0 0 0.3em 0; }
h2 { font-size: 1.1em; margin: 0 0 0.5em 0; page-break-before: always; }
p.info { font-size: 0.8em; margin-bottom: 1.2em; }
li { margin-bottom: 0.3em; }
p.next { margin-top: 1.5em; font-weight: bold; }
p.next span { border-bottom: 2px solid black; }
p.cards { margin-top: 1.2em; font-weight: bold; }
p.cards span { border-bottom: 1px solid black; }
]]

-- The story as one HTML page. opts.ready = how many other stories are ready.
function Core.story_html(st, story, opts)
    opts = opts or {}
    local esc = Core.escape
    local html = { '<?xml version="1.0" encoding="utf-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head>',
        '<meta http-equiv="Content-Type" content="text/html; charset=utf-8"/><title>', esc(story.title or "Story"),
        "</title><style>", CSS, "</style></head><body>" }
    local learning, fresh = Core.story_word_lists(st, story)
    local info = {}
    info[#info + 1] = #fresh .. (#fresh == 1 and " new word" or " new words")
    info[#info + 1] = #learning .. " learning"
    local pct = type(story.cov) == "table" and tonumber(story.cov.pct) or nil
    if pct then info[#info + 1] = "made for you at " .. string.format("%g", pct) .. "% known" end
    if opts.ready then info[#info + 1] = opts.ready .. (opts.ready == 1 and " more story ready" or " more stories ready") end
    html[#html + 1] = "<h1>" .. esc(story.title or "Story") .. "</h1><p class=\"info\">" .. esc(table.concat(info, " · ")) .. "</p>"
    if #learning + #fresh > 0 then
        html[#html + 1] = '<p class="cards"><a href="rr:cards:start"><span>Warm-up flashcards: ' .. #learning ..
            " learning, " .. #fresh .. (#fresh == 1 and " new word" or " new words") .. " &#187;</span></a></p>"
    end

    -- token numbers follow Core.story_tokens: sentences in order, words in order
    local first = {}
    local count = 0
    for si, sent in ipairs(story.s or {}) do
        first[si] = count + 1
        count = count + #Core.tokenize(tostring(sent.ru or ""))
    end
    local function sentence_html(si)
        local text = tostring(story.s[si].ru or "")
        local out, last, n = {}, 1, first[si]
        for _i, t in ipairs(Core.tokenize(text)) do
            out[#out + 1] = esc(text:sub(last, t.i - 1))
            local lemma = Core.lemma_of(st, story, t.form)
            local s = Core.status_of(st, lemma, story, t.form)
            local cls = s == "new" and "n" or (s == "learning" and "l" or nil)
            local inner = cls and ('<span class="' .. cls .. '">' .. esc(t.form) .. "</span>") or esc(t.form)
            out[#out + 1] = '<a href="rr:' .. n .. '">' .. inner .. "</a>"
            n = n + 1
            last = t.j + 1
        end
        out[#out + 1] = esc(text:sub(last))
        return table.concat(out)
    end
    for _i, p in ipairs(Core.paragraphs(story)) do
        local parts = {}
        for _j, si in ipairs(p) do parts[#parts + 1] = sentence_html(si) end
        html[#html + 1] = "<p>" .. table.concat(parts, " ") .. "</p>"
    end

    -- the words page
    local function row(l)
        local m = Core.meaning_of(st, story, l)
        return "<li><b>" .. esc(l) .. "</b>" .. (m ~= "" and (" &#8212; " .. esc(m)) or "") .. "</li>"
    end
    html[#html + 1] = "<h2>Words in this story</h2>"
    if #learning > 0 then
        html[#html + 1] = "<p>Learning (" .. #learning .. ")</p><ul>"
        for _i, l in ipairs(learning) do html[#html + 1] = row(l) end
        html[#html + 1] = "</ul>"
    else
        html[#html + 1] = "<p>No learning words in this story.</p>"
    end
    if #fresh > 0 then
        html[#html + 1] = "<p>Still new (" .. #fresh .. ")</p><ul>"
        for _i, l in ipairs(fresh) do html[#html + 1] = row(l) end
        html[#html + 1] = "</ul>"
    end
    if type(story.sum) == "table" and #story.sum > 0 then
        html[#html + 1] = "<p>Grammar</p><ul>"
        for i = 1, math.min(6, #story.sum) do html[#html + 1] = "<li>" .. esc(story.sum[i]) .. "</li>" end
        html[#html + 1] = "</ul>"
    end
    if #learning + #fresh > 0 then
        html[#html + 1] = '<p class="cards"><a href="rr:cards:end"><span>Flashcards: the words of this story (' ..
            (#learning + #fresh) .. ') &#187;</span></a></p>'
    end
    local due = opts.due or #Core.due_cards(st, opts.today or Core.today())
    if due > 0 then
        html[#html + 1] = '<p class="cards"><a href="rr:cards:due"><span>Review all due flashcards (' .. due .. ') &#187;</span></a></p>'
    end
    html[#html + 1] = '<p class="next"><a href="rr:next"><span>Finished: open the next story &#187;</span></a></p>'
    html[#html + 1] = "</body></html>\n"
    return table.concat(html)
end

-- A tap on word n. last = the dictionary word tapped just before (tapping it again cycles its status).
-- Returns lemma, form, sentence index, changed, event
function Core.tap(st, clock, story, n, last)
    local t = Core.story_tokens(story)[n]
    if not t then return nil end
    local lemma = Core.lemma_of(st, story, t.form)
    local s = Core.status_of(st, lemma, story, t.form)
    local meaning = Core.meaning_of(st, story, lemma)
    local changed, ev = false, nil
    if last == lemma then
        changed, ev = Core.set_status(st, clock, lemma, Core.CYCLE[s] or "learning", meaning, story, t.form)
    elseif s == "new" then
        changed, ev = Core.set_status(st, clock, lemma, "learning", meaning, story, t.form)
    end
    return lemma, t.form, t.s, changed, ev
end

-- The page you are leaving: every NEW word you did not tap becomes KNOWN. token_numbers = link numbers on it.
function Core.auto_known(st, clock, story, token_numbers, touched, out_events)
    local toks = Core.story_tokens(story)
    local seen, n = {}, 0
    for _i, k in ipairs(token_numbers) do
        local t = toks[k]
        if t then
            local lemma = Core.lemma_of(st, story, t.form)
            if not seen[lemma] and not touched[lemma] then
                seen[lemma] = true
                if Core.status_of(st, lemma, story, t.form) == "new" then
                    local changed, ev = Core.set_status(st, clock, lemma, "known", Core.meaning_of(st, story, lemma), story, t.form)
                    if changed then
                        n = n + 1
                        if out_events then out_events[#out_events + 1] = ev end
                    end
                end
            end
        end
    end
    return n
end

-- The first word of the story with this form (for a long press, which gives text, not a link)
function Core.token_for_form(story, form)
    local f = Core.norm(form)
    for i, t in ipairs(Core.story_tokens(story)) do if Core.norm(t.form) == f then return i end end
    return nil
end

-- ---- flashcards (the website's review.js, applyCardRating) --------------------------------------------------------
-- A review on the Kindle is an outbox event { k = "v", l = dictionary word, g = "again" | "good" | "graduate",
-- day = the Kindle's date, p = 1 when the card was not due yet }. The website grades it with its own
-- applyCardRating (sync.js applyKindleBox); the Kindle works out the same result for itself meanwhile, so a card
-- you answered leaves the due list at once.
function Core.today(t) return os.date("%Y-%m-%d", t or os.time()) end

function Core.add_days(day, n)
    local e = Core.iso_epoch(tostring(day) .. "T12:00:00Z")
    if not e then return day end
    return os.date("!%Y-%m-%d", e + math.floor(n or 0) * 86400)
end

function Core.event_day(ev)
    local d = type(ev.day) == "string" and ev.day:match("^%d%d%d%d%-%d%d%-%d%d$") and ev.day or nil
    return d or tostring(ev.at or ""):sub(1, 10)
end

local function round2(x) return math.floor(x * 100 + 0.5) / 100 end

-- A word's flashcard state (a copy you may change): s = status as stored (learning, known, dont_know, new...),
-- n = next review day, r = days recalled, lr = last review day, iv = interval, lp = lapses, ef = ease, x = example
function Core.srs_of(st, lemma)
    local src = (st.ov_srs and st.ov_srs[lemma]) or st.words[lemma] or { s = "new" }
    local w = {}
    for k, v in pairs(src) do w[k] = v end
    w.s = w.s or "new"
    return w
end

-- What a status change does to the card (setLemmaStatus in lemma.js)
function Core.srs_after_status(w, to, today, grad)
    if to == "known" then
        w.s = "known"
        w.r = math.max(tonumber(w.r) or 0, grad or 3)
        w.iv = math.max(tonumber(w.iv) or 0, 7)
        w.n = Core.add_days(today, w.iv)
        w.lr = today
    elseif to == "learning" then
        if w.s ~= "learning" then w.s = "dont_know" end   -- the website queues it; it becomes a card when promoted
    else
        w.s = to == "ignored" and "ignored" or "new"
        w.r, w.iv, w.n, w.lr = 0, 0, "", ""
    end
    return w
end

function Core.next_interval(w)
    local cur = tonumber(w.iv) or 0
    local ef = math.max(1.3, tonumber(w.ef) or 2.5)
    if cur < 1 then return 1 end
    if cur == 1 then return (tonumber(w.lp) or 0) >= 3 and 2 or 3 end
    return math.max(cur + 1, math.min(365, math.floor(cur * ef + 0.5)))
end

-- applyCardRating in review.js (the learning cap is left to the website). Returns the outcome.
function Core.apply_rating(w, rating, today, grad)
    grad = grad or 3
    local lp = tonumber(w.lp) or 0
    if rating == "again" then
        w.lp = lp + 1
        w.ef = math.max(1.3, round2((tonumber(w.ef) or 2.5) - 0.2))
        w.iv, w.lr, w.n, w.r, w.s = 0, "", today, 0, "learning"
        return "again"
    end
    if rating == "graduate" then
        w.s = "known"
        w.r = math.max(tonumber(w.r) or 0, grad)
        w.iv = math.max(tonumber(w.iv) or 0, lp >= 3 and 4 or 7)
        w.n, w.lr = Core.add_days(today, w.iv), today
        return "graduated"
    end
    if w.s == "learning" then
        if w.lr ~= today then w.r = (tonumber(w.r) or 0) + 1; w.lr = today end
        if w.r >= grad then
            w.s = "known"
            w.iv = lp >= 3 and 2 or 3
            w.n = Core.add_days(today, w.iv)
            return "graduated"
        end
        w.iv, w.n = 1, Core.add_days(today, 1)
        return "learning_step"
    end
    if w.lr ~= today then
        w.r = (tonumber(w.r) or 0) + 1
        w.ef = math.min(3.0, round2((tonumber(w.ef) or 2.5) + 0.05))
        w.iv = Core.next_interval(w)
        w.n, w.lr = Core.add_days(today, w.iv), today
        return "known_advanced"
    end
    return "known_same_day"
end

function Core.is_due(w, today)
    if w.s ~= "learning" and w.s ~= "known" then return false end
    return w.n == nil or w.n == "" or w.n <= today
end

-- Can this word be reviewed (Again / Good / Easy)? Otherwise its card offers Learn it / I know it.
function Core.reviewable(st, lemma)
    local s = Core.srs_of(st, lemma).s
    return s == "learning" or s == "known"
end

-- Every card due today: learning words first, then the oldest due date
function Core.due_cards(st, today)
    local out, seen = {}, {}
    local function consider(l)
        if seen[l] then return end
        seen[l] = true
        local w = Core.srs_of(st, l)
        if Core.is_due(w, today) then out[#out + 1] = { lemma = l, learning = w.s == "learning", n = w.n or "" } end
    end
    for l in pairs(st.words) do consider(l) end
    for l in pairs(st.ov_srs or {}) do consider(l) end
    table.sort(out, function(a, b)
        if a.learning ~= b.learning then return a.learning end
        if a.n ~= b.n then return a.n < b.n end
        return a.lemma < b.lemma
    end)
    return out
end

-- Learning words to test: every learning word not answered today (due or not: a learning word needs a day of
-- recall each day until it graduates). Known words to review: the known words due today.
function Core.cards_for(st, mode, today)
    if mode ~= "learning" and mode ~= "known" then return Core.due_cards(st, today) end
    local out, seen = {}, {}
    local function consider(l)
        if seen[l] then return end
        seen[l] = true
        local w = Core.srs_of(st, l)
        if w.s ~= mode then return end
        if mode == "learning" and w.lr == today then return end
        if mode == "known" and not Core.is_due(w, today) then return end
        out[#out + 1] = { lemma = l, learning = mode == "learning", n = w.n or "" }
    end
    for l in pairs(st.words) do consider(l) end
    for l in pairs(st.ov_srs or {}) do consider(l) end
    table.sort(out, function(a, b) if a.n ~= b.n then return a.n < b.n end return a.lemma < b.lemma end)
    return out
end

-- The first sentence of the story with this dictionary word, the word between « »
function Core.story_context(st, story, lemma)
    if not story then return nil end
    for _i, t in ipairs(Core.story_tokens(story)) do
        if Core.lemma_of(st, story, t.form) == lemma then
            local text = tostring((story.s[t.s] or {}).ru or "")
            local a, b = text:find(t.form, 1, true)
            if a then return text:sub(1, a - 1) .. "«" .. t.form .. "»" .. text:sub(b + 1) end
            return text
        end
    end
    return nil
end

-- The cards of a story: its learning words, then its new words (dictionary words, in story order)
function Core.story_cards(st, story)
    local learning, fresh = Core.story_word_lists(st, story)
    local out = {}
    for _i, l in ipairs(learning) do out[#out + 1] = l end
    for _i, l in ipairs(fresh) do out[#out + 1] = l end
    return out, #learning, #fresh
end

-- You answered a card. grade: again | good | graduate. Returns outcome, event.
function Core.review(st, clock, lemma, grade, today)
    local w = Core.srs_of(st, lemma)
    if w.s ~= "learning" and w.s ~= "known" then return nil end
    local due = Core.is_due(w, today)
    local outcome = Core.apply_rating(w, grade, today, Core.setting(st, "gradReps"))
    local ev = { id = clock.id(), k = "v", at = clock.now(), l = lemma, g = grade, day = today, p = (not due) and 1 or nil }
    st.events[#st.events + 1] = ev
    st.ov_srs[lemma] = w
    st.ov_status[lemma] = w.s
    return outcome, ev
end

-- ---- key vault ----------------------------------------------------------------------------------------------
local function hex_to_bytes(hex)
    if type(hex) ~= "string" or #hex % 2 ~= 0 or hex:find("[^%x]") then return nil end
    return (hex:gsub("%x%x", function(h) return string.char(tonumber(h, 16)) end))
end
Core.hex_to_bytes = hex_to_bytes

local function bxor(a, b)
    local r, bit = 0, 1
    for _i = 1, 8 do
        local x, y = a % 2, b % 2
        if x ~= y then r = r + bit end
        a, b, bit = (a - x) / 2, (b - y) / 2, bit * 2
    end
    return r
end

local function xor_with(data, keyfn)
    local out = {}
    for i = 1, #data do out[i] = string.char(bxor(data:byte(i), keyfn(i))) end
    return table.concat(out)
end

-- sha256hex(s) → hex digest of s (KOReader: ffi/sha2.sha256). Only needed for "v2:" vaults.
function Core.vault_decrypt(vault, pin, sha256hex)
    vault, pin = tostring(vault or ""), tostring(pin or "")
    if vault == "" or pin == "" then return nil end
    if vault:sub(1, 3) ~= "v2:" then
        local data = hex_to_bytes(vault)
        if not data then return nil end
        return xor_with(data, function(i) return pin:byte((i - 1) % #pin + 1) end)
    end
    if not sha256hex then return nil end
    local salt_hex, check, cipher_hex = vault:match("^v2:(%x+):(%x+):(%x+)$")
    local salt, cipher = hex_to_bytes(salt_hex), hex_to_bytes(cipher_hex)
    if not (salt and cipher) then return nil end
    local function sha(s) return hex_to_bytes(sha256hex(s)) end
    local key = sha(salt .. pin)
    for _i = 1, 2500 do key = sha(key .. salt .. pin) end
    if sha256hex(key .. "check"):sub(1, 16) ~= check then return nil end
    local block
    return xor_with(cipher, function(i)
        local k = (i - 1) % 32
        if k == 0 then block = sha(key .. "s" .. tostring((i - 1) / 32)) end
        return block:byte(k + 1)
    end)
end

-- ---- cloud sync ----------------------------------------------------------------------------------------------
-- cloud = { get = function(doc) → content, updatedAt | nil, err, code ; put = function(doc, content, base) → updatedAt | nil, err, code }
function Core.merge_events(a, b)
    local by, out = {}, {}
    for _i, list in ipairs({ a or {}, b or {} }) do
        for _j, ev in ipairs(list) do
            if type(ev) == "table" and type(ev.id) == "string" and type(ev.at) == "string" and not by[ev.id] then
                by[ev.id] = true
                out[#out + 1] = ev
            end
        end
    end
    table.sort(out, function(x, y) return x.at < y.at end)
    return out
end

function Core.prune_events(list, applied, now_epoch)
    local out = {}
    for _i, ev in ipairs(list) do
        local t = Core.iso_epoch(ev.at) or now_epoch
        local age = (now_epoch - t) / 86400
        if age <= Core.KEEP_MAX_DAYS and not (applied[ev.id] and age > Core.KEEP_APPLIED_DAYS) then out[#out + 1] = ev end
    end
    while #out > Core.MAX_EVENTS do table.remove(out, 1) end
    return out
end

local function same_ids(a, b)
    if #a ~= #b then return false end
    for i = 1, #a do if a[i].id ~= b[i].id then return false end end
    return true
end

-- ---- story job progress ---------------------------------------------------------------------------------------
-- js = the cloud function's answer to ?doc=jobstatus: { found, status, conclusion, step, done, total, story }
-- Returns { text = what is happening, finished = true when the job ended, outcome = "ok" | "failed" | "nopin" }
local STAGES = {
    { "Refill", "Writing your story with AI, then checking every word" },
    { "pymorphy3", "Installing the word tools" },
    { "setup%-python", "Installing the word tools" },
    { "today's story", "Checking the daily Kindle story" },
    { "Playwright", "Installing the tools" },
    { "Complete job", "Finishing" },
    { "^Post ", "Finishing" },
}
-- When the job reports itself (js.progress: stage, story, of, attempt, attempts, log, ageSeconds) the result also has
-- detail = what it is doing right now, head = "Story 1 of 2 · try 2 of 3", done = { finished stages, newest last },
-- age = seconds since its last report, quiet = true when it has not reported for a while.
function Core.job_stage(js)
    if type(js) ~= "table" or not js.found then return { text = "Asking GitHub to start the story job" } end
    if js.status ~= "completed" then
        if js.status ~= "in_progress" then return { text = "Waiting for GitHub to start the job" } end
        local p = js.progress
        if type(p) == "table" and type(p.stage) == "string" and p.stage ~= "" and not p.ended then
            local head
            if (tonumber(p.of) or 0) > 0 and (tonumber(p.story) or 0) > 0 then
                head = string.format("Story %d of %d", p.story, p.of)
                if (tonumber(p.attempts) or 0) > 1 and (tonumber(p.attempt) or 0) > 0 then
                    head = head .. string.format(" · try %d of %d", p.attempt, p.attempts)
                end
            end
            local done = {}
            for _i, l in ipairs(type(p.log) == "table" and p.log or {}) do
                if type(l) == "table" and type(l.text) == "string" then done[#done + 1] = l.text end
            end
            local age = tonumber(p.ageSeconds)
            return { text = p.stage, head = head, done = done, age = age, quiet = age ~= nil and age > 120 }
        end
        local step = tostring(js.step or "")
        for _i, st in ipairs(STAGES) do
            if step:find(st[1]) then return { text = st[2] } end
        end
        return { text = "Starting up" }
    end
    if js.conclusion ~= "success" then return { text = "The story job failed", finished = true, outcome = "failed" } end
    if js.story == "skipped" then return { text = "The story job could not unlock the keys", finished = true, outcome = "nopin" } end
    return { text = "Done", finished = true, outcome = "ok" }
end

function Core.clock_text(seconds)
    seconds = math.max(0, math.floor(seconds or 0))
    return string.format("%d:%02d", math.floor(seconds / 60), seconds % 60)
end

-- Reads your words, settings and stories, sends the outbox. Downloads a doc only if it changed since the last
-- sync (st.stamps). cloud.get(doc, since) → content, updatedAt, err, unchanged ; cloud.put(doc, content, base) →
-- updatedAt | nil, err (err = { code, detail }, code "RR-SYNC-409" for a conflict).
-- Returns a summary { words, sent, pending, unread, changed = { data, reader } } or nil, err (err.step says where).
function Core.sync(st, cloud, now_epoch, opts)
    opts = opts or {}
    st.stamps = st.stamps or {}
    local res = { sent = 0, changed = {} }
    local function fail(err, step)
        if type(err) ~= "table" then err = { code = "RR-SYNC-BAD", detail = tostring(err) } end
        err.step = err.step or step
        return nil, err
    end
    if not opts.skip_words then
        local data, stamp, err, unchanged = cloud.get("data", st.stamps.data)
        if err then return fail(err, "words") end
        if not unchanged and type(data) == "table" then
            local idx, count = Core.word_index(data)
            if count > 0 then st.words = idx; res.words = count end
            st.applied = {}
            if type(data.kindleApplied) == "table" then
                for id, v in pairs(data.kindleApplied) do if v then st.applied[id] = true end end
            end
            st.rules = {}
            if type(data.rules) == "table" then
                for _i, d in ipairs(Core.SETTINGS) do st.rules[d.key] = Core.clean_setting(d.key, data.rules[d.key]) end
            end
            st.stamps.data = stamp
            res.changed.data = true
        end
    end
    local reader, rstamp, err2, runchanged = cloud.get("reader", st.stamps.reader)
    if err2 then return fail(err2, "stories") end
    if not runchanged and type(reader) == "table" then
        st.reader = {
            stories = type(reader.stories) == "table" and reader.stories or {},
            done = type(reader.done) == "table" and reader.done or {},
            fix = type(reader.fix) == "table" and reader.fix or {},
            tags = type(reader.tags) == "table" and reader.tags or {},
        }
        st.stamps.reader = rstamp
        res.changed.reader = true
    end
    for attempt = 1, 4 do
        local box, stamp, err3 = cloud.get("kobox")
        if err3 then return fail(err3, "outbox") end
        local remote = type(box) == "table" and type(box.ev) == "table" and box.ev or {}
        local merged = Core.prune_events(Core.merge_events(st.events, remote), st.applied, now_epoch)
        if box ~= nil and same_ids(merged, remote) then
            st.events = merged
            break
        end
        local okp, perr = cloud.put("kobox", { v = 1, ev = merged, at = Core.iso_now(now_epoch) }, stamp)
        if okp then
            st.events = merged
            local had = {}
            for _i, ev in ipairs(remote) do had[ev.id] = true end
            for _i, ev in ipairs(merged) do if not had[ev.id] then res.sent = res.sent + 1 end end
            break
        end
        if not (type(perr) == "table" and perr.code == "RR-SYNC-409") or attempt == 4 then return fail(perr, "outbox") end
    end
    res.events_changed = true
    Core.rebuild_overlay(st)
    local pending = 0
    for _i, ev in ipairs(st.events) do if not st.applied[ev.id] then pending = pending + 1 end end
    res.pending = pending
    res.unread = #Core.unread(st)
    return res
end

return Core
