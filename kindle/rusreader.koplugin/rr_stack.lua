-- RusReader for KOReader: KindleStack client (no KOReader code, testable on a computer).
-- KindleStack is a small self-hosted server (https://github.com/amangargindia/Test, folder KindleStack/). This module
-- is the Kindle side of it, so its features live in the RusReader tab next to the stories and flashcards:
--   • Notes sync: uploads the Kindle's "My Clippings.txt" (highlights, notes, bookmarks). The server parses it, keeps
--     it without duplicates and turns highlights into flashcards (a note written "question :: answer" becomes a card).
--   • Flashcards: the server's due cards come down as a list (graded here with again/hard/good/easy; a grade that
--     cannot be sent right now waits in a small outbox), and the whole deck can be saved as an EPUB book.
--   • Newsletters: the server signs in to your mailbox (IMAP), turns newsletters into EPUB files; this downloads the
--     new ones into a folder of the library and tells the server each one arrived (so an interrupted download is
--     offered again next time).
-- It is separate from RusReader's own cloud (Supabase) and sync key: it has its own server address and token, kept in
-- koreader/rusreader/stack.json.

local Stack = {}
Stack.__index = Stack

local GRADES = { again = true, hard = true, good = true, easy = true }

-- ctx = { dir, documents_dir, http, json_encode, json_decode, read_file, write_file, exists, mkdir, rename, remove,
--         Errors, info, warn }
function Stack.new(ctx)
    local self = setmetatable({ ctx = ctx, cfg = {}, outbox = {} }, Stack)
    self:load()
    return self
end

local function trim(s) return (tostring(s or ""):gsub("^%s+", ""):gsub("%s+$", "")) end

-- "192.168.1.5:8765/" → "http://192.168.1.5:8765"
function Stack.normalize_server(s)
    s = trim(s)
    if s == "" then return "" end
    if not s:match("^https?://") then s = "http://" .. s end
    return (s:gsub("/+$", ""))
end

-- Only plain EPUB names the server made are accepted as file names (the server's answer is never trusted as a path).
function Stack.safe_epub_name(name)
    name = trim(name)
    if name:match("^[%w%-_%.]+%.epub$") and not name:find("..", 1, true) and not name:match("^%.") then return name end
    return nil
end

function Stack:path(name) return self.ctx.dir .. "/" .. name end

function Stack:load()
    local c = self.ctx
    local raw = c.read_file(self:path("stack.json"))
    local v = raw and raw ~= "" and c.json_decode(raw) or nil
    if type(v) == "table" then
        self.cfg = {
            server = Stack.normalize_server(v.server),
            token = trim(v.token),
            news_dir = type(v.news_dir) == "string" and v.news_dir ~= "" and v.news_dir or nil,
            clippings = type(v.clippings) == "string" and v.clippings ~= "" and v.clippings or nil,
        }
        self.last = type(v.last) == "table" and v.last or {}
    else
        self.last = {}
    end
    local ob = c.read_file(self:path("stack_outbox.json"))
    local o = ob and ob ~= "" and c.json_decode(ob) or nil
    self.outbox = type(o) == "table" and type(o.grades) == "table" and o.grades or {}
end

function Stack:save()
    local c = self.ctx
    local s = c.json_encode({ v = 1, server = self.cfg.server, token = self.cfg.token, news_dir = self.cfg.news_dir,
        clippings = self.cfg.clippings, last = self.last })
    local ok = s and c.write_file(self:path("stack.json.tmp"), s) and c.rename(self:path("stack.json.tmp"), self:path("stack.json"))
    if not ok then c.warn("KindleStack: could not save stack.json") end
    return ok and true or false
end

function Stack:save_outbox()
    local c = self.ctx
    local s = c.json_encode({ v = 1, grades = self.outbox })
    local ok = s and c.write_file(self:path("stack_outbox.json.tmp"), s) and c.rename(self:path("stack_outbox.json.tmp"), self:path("stack_outbox.json"))
    if not ok then c.warn("KindleStack: could not save the grade outbox") end
end

function Stack:configured() return (self.cfg.server or "") ~= "" and (self.cfg.token or "") ~= "" end

function Stack:set_config(server, token)
    self.cfg.server = Stack.normalize_server(server)
    self.cfg.token = trim(token)
    return self:save()
end

function Stack:news_dir() return self.cfg.news_dir or (self.ctx.documents_dir .. "/Newsletters") end
function Stack:deck_dir() return self.ctx.documents_dir .. "/KindleStack" end
function Stack:clippings_path() return self.cfg.clippings or (self.ctx.documents_dir .. "/My Clippings.txt") end

function Stack:remember(what, text)
    self.last[what] = { at = os.time(), text = text }
    self:save()
end

-- One request to the server. Returns code, body on any answer; nil, error when it could not be reached.
function Stack:request(method, path, body, json)
    local c = self.ctx
    if not self:configured() then return nil, c.Errors.new("RR-STACK-01") end
    local headers = { Authorization = "Bearer " .. self.cfg.token }
    if body then headers["Content-Type"] = json and "application/json" or "text/plain; charset=utf-8" end
    local code, res = c.http(method, self.cfg.server .. path, headers, body)
    if not code then
        c.warn("KindleStack " .. method .. " " .. path .. " failed: " .. tostring(res))
        return nil, c.Errors.new("RR-STACK-03", res)
    end
    c.info(string.format("KindleStack %s %s -> HTTP %d, %d bytes", method, path, code, res and #res or 0))
    return code, res
end

-- Turns a non-200 answer into an error table
function Stack:http_error(code, body)
    local E = self.ctx.Errors
    if code == 401 then return E.new("RR-STACK-04", "HTTP 401") end
    local msg
    local parsed = body and body ~= "" and self.ctx.json_decode(body) or nil
    if type(parsed) == "table" and parsed.error then msg = tostring(parsed.error) end
    return E.new("RR-STACK-05", "HTTP " .. tostring(code) .. (msg and (": " .. msg) or ""))
end

-- Like request, but only 200 is success; the parsed JSON (if any) comes back as the third value
function Stack:ok_request(method, path, body, json)
    local code, res = self:request(method, path, body, json)
    if not code then return nil, res end
    if code ~= 200 then return nil, self:http_error(code, res) end
    return res
end

-- ---- notes ---------------------------------------------------------------------------------------------------
-- Returns { parsed, new, new_cards } or nil, error
function Stack:sync_notes()
    local c = self.ctx
    if not self:configured() then return nil, c.Errors.new("RR-STACK-01") end
    local path = self:clippings_path()
    local text = c.read_file(path)
    if not text then return nil, c.Errors.new("RR-STACK-02", path) end
    local res, err = self:ok_request("POST", "/api/clippings", text, false)
    if not res then return nil, err end
    local r = c.json_decode(res)
    if type(r) ~= "table" then return nil, c.Errors.new("RR-STACK-06", (res or ""):sub(1, 100)) end
    self:remember("notes", string.format("%d clippings read, %d new, %d new flashcards", r.parsed or 0, r.new or 0, r.new_cards or 0))
    return r
end

-- ---- flashcards ----------------------------------------------------------------------------------------------
-- Returns the list of due cards ({ id, book, front, back, ... }) or nil, error. Waiting grades are sent first.
function Stack:due_cards()
    self:flush()
    local res, err = self:ok_request("GET", "/api/flashcards/due")
    if not res then return nil, err end
    local list = self.ctx.json_decode(res)
    if type(list) ~= "table" then return nil, self.ctx.Errors.new("RR-STACK-06", (res or ""):sub(1, 100)) end
    return list
end

-- Grades one card. Returns "sent", "queued" (server not reachable: it waits in the outbox), or nil, error.
function Stack:grade(id, grade)
    local c = self.ctx
    if not GRADES[grade] or type(id) ~= "number" then return nil, c.Errors.new("RR-BUG-01", "bad grade " .. tostring(grade)) end
    local body = c.json_encode({ grade = grade })
    local code, res = self:request("POST", "/api/flashcards/" .. string.format("%d", id) .. "/review", body, true)
    if not code then
        if not self:configured() then return nil, res end
        self.outbox[#self.outbox + 1] = { id = id, grade = grade, at = os.time() }
        self:save_outbox()
        return "queued"
    end
    if code == 200 then return "sent" end
    if code == 400 then return "sent" end   -- the card no longer exists on the server: nothing to retry
    return nil, self:http_error(code, res)
end

-- Sends the waiting grades; returns how many were sent
function Stack:flush()
    if #self.outbox == 0 or not self:configured() then return 0 end
    local c = self.ctx
    local sent, keep = 0, {}
    for i, g in ipairs(self.outbox) do
        local code = self:request("POST", "/api/flashcards/" .. string.format("%d", g.id) .. "/review",
            c.json_encode({ grade = g.grade }), true)
        if code == 200 or code == 400 then
            sent = sent + 1
        elseif code == nil then            -- unreachable: keep this one and everything after it, in order
            for j = i, #self.outbox do keep[#keep + 1] = self.outbox[j] end
            break
        else
            keep[#keep + 1] = g            -- refused (e.g. 401): keep it until the token is fixed
        end
    end
    self.outbox = keep
    self:save_outbox()
    if sent > 0 then c.info("KindleStack: sent " .. sent .. " waiting flashcard grades") end
    return sent
end

-- Saves the whole deck as an EPUB book in the library. Returns the file path or nil, error.
function Stack:download_deck()
    local c = self.ctx
    local res, err = self:ok_request("GET", "/flashcards.epub")
    if not res then return nil, err end
    if #res < 200 or res:sub(1, 2) ~= "PK" then return nil, c.Errors.new("RR-STACK-06", "not an EPUB") end
    c.mkdir(self:deck_dir())
    local final = self:deck_dir() .. "/Flashcards.epub"
    if not (c.write_file(final .. ".tmp", res) and c.rename(final .. ".tmp", final)) then
        return nil, c.Errors.new("RR-STACK-07", final)
    end
    self:remember("deck", "deck saved (" .. math.floor(#res / 1024) .. " KB)")
    return final
end

-- ---- newsletters ---------------------------------------------------------------------------------------------
-- Asks the server to check the mailbox, then downloads every EPUB not yet delivered.
-- Returns { downloaded = n, failed = n, files = {...}, mail_error = "text" or nil } or nil, error.
function Stack:sync_newsletters()
    local c = self.ctx
    local out = { downloaded = 0, failed = 0, files = {} }
    local code, res = self:request("POST", "/api/newsletters/fetch", "{}", true)
    if not code and not self:configured() then return nil, res end
    if not code then   -- checking a big mailbox can outlast our timeout: the server goes on, so look at what it has
        out.mail_error = "the mailbox check did not finish in time"
    elseif code == 401 then
        return nil, self:http_error(code, res)
    elseif code ~= 200 and code ~= 400 then   -- 400: the server has no mailbox set up: it may still hold earlier EPUBs
        local e = self:http_error(code, res)
        out.mail_error = e.detail
    elseif code == 400 then
        out.mail_error = "the server has no mailbox set up"
    end
    local list, err = self:ok_request("GET", "/api/newsletters/pending.txt")
    if not list then return nil, err end
    local dir = self:news_dir()
    c.mkdir(dir)
    for line in list:gmatch("[^\r\n]+") do
        local name = Stack.safe_epub_name(line)
        if not name then
            c.warn("KindleStack: ignored an unsafe file name from the server")
        else
            local body = self:ok_request("GET", "/newsletters/" .. name)
            local final = dir .. "/" .. name
            if body and #body > 100 and body:sub(1, 2) == "PK" and c.write_file(final .. ".tmp", body) and c.rename(final .. ".tmp", final) then
                -- only now tell the server it arrived; if this fails the file is offered again and just overwritten
                self:request("POST", "/api/newsletters/" .. name .. "/delivered", "{}", true)
                out.downloaded = out.downloaded + 1
                out.files[#out.files + 1] = name
            else
                c.remove(final .. ".tmp")
                out.failed = out.failed + 1
            end
        end
    end
    self:remember("newsletters", string.format("%d new newsletters", out.downloaded))
    return out
end

-- One line per feature for the menu: "Notes: 3 new flashcards (2 h ago)"
function Stack:last_line(what)
    local l = self.last[what]
    if not l then return nil end
    local age = os.time() - (l.at or 0)
    local ago = age < 90 and "just now" or age < 5400 and (math.floor(age / 60 + 0.5) .. " min ago")
        or age < 172800 and (math.floor(age / 3600 + 0.5) .. " h ago") or (math.floor(age / 86400) .. " days ago")
    return tostring(l.text) .. " (" .. ago .. ")"
end

return Stack
