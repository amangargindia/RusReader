-- RusReader for KOReader: reading a mailbox over IMAP and understanding email (no KOReader code, tested on a
-- computer with a fake IMAP server). Used by KindleStack (rr_stack.lua) to fetch newsletters.
-- The connection is injected: conn = { send(str), read_line() -> line without CRLF, read_bytes(n) -> str, close() },
-- each returning nil, err on failure. rr_main.lua builds the real one from LuaSocket + LuaSec (TLS).
local Epub   -- the HTML/EPUB module, given by Mail.set_epub (the caller loads it)
local Mail = {}

function Mail.set_epub(e) Epub = e end

-- ---- decoding ---------------------------------------------------------------------------------------------------
local B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
local b64_index = {}
for i = 1, #B64 do b64_index[B64:sub(i, i)] = i - 1 end

function Mail.base64(s)
    s = s:gsub("[^%w%+/=]", "")
    local out = {}
    for chunk in s:gmatch("....") do
        local a, b, c, d = chunk:sub(1, 1), chunk:sub(2, 2), chunk:sub(3, 3), chunk:sub(4, 4)
        local n = (b64_index[a] or 0) * 262144 + (b64_index[b] or 0) * 4096 + (b64_index[c] or 0) * 64 + (b64_index[d] or 0)
        local bytes = string.char(math.floor(n / 65536) % 256, math.floor(n / 256) % 256, n % 256)
        if d == "=" then bytes = c == "=" and bytes:sub(1, 1) or bytes:sub(1, 2) end
        out[#out + 1] = bytes
    end
    return table.concat(out)
end

function Mail.quoted_printable(s)
    s = s:gsub("=\r?\n", "")
    return (s:gsub("=(%x%x)", function(h) return string.char(tonumber(h, 16)) end))
end

-- ISO-8859-1 / Windows-1252 → UTF-8 (other charsets are used as they are)
local CP1252 = { [0x80] = 0x20AC, [0x82] = 0x201A, [0x83] = 0x192, [0x84] = 0x201E, [0x85] = 0x2026, [0x86] = 0x2020, [0x87] = 0x2021,
    [0x88] = 0x2C6, [0x89] = 0x2030, [0x8A] = 0x160, [0x8B] = 0x2039, [0x8C] = 0x152, [0x8E] = 0x17D, [0x91] = 0x2018, [0x92] = 0x2019,
    [0x93] = 0x201C, [0x94] = 0x201D, [0x95] = 0x2022, [0x96] = 0x2013, [0x97] = 0x2014, [0x98] = 0x2DC, [0x99] = 0x2122, [0x9A] = 0x161,
    [0x9B] = 0x203A, [0x9C] = 0x153, [0x9E] = 0x17E, [0x9F] = 0x178 }
function Mail.to_utf8(s, charset)
    charset = (charset or "utf-8"):lower()
    if charset:find("8859%-1") or charset:find("1252") or charset == "latin1" or charset == "us-ascii" then
        return (s:gsub("[\128-\255]", function(c) local b = c:byte(); return Epub.utf8_char(CP1252[b] or b) end))
    end
    return s
end

-- "=?utf-8?B?...?=" words in headers
function Mail.decode_header(v)
    v = tostring(v or ""):gsub("\r?\n[ \t]+", " ")
    v = v:gsub("(=%?[^?]+%?[bBqQ]%?[^?]*%?=)%s+(=%?)", "%1%2")   -- whitespace between encoded words is dropped
    v = v:gsub("=%?([^?]+)%?([bBqQ])%?([^?]*)%?=", function(charset, enc, text)
        local raw
        if enc:lower() == "b" then raw = Mail.base64(text) else raw = Mail.quoted_printable((text:gsub("_", " "))) end
        return Mail.to_utf8(raw, charset)
    end)
    return (v:gsub("^%s+", ""):gsub("%s+$", ""))
end

-- ---- parsing a message --------------------------------------------------------------------------------------------
local function split_headers(raw)
    local s, e = raw:find("\r?\n\r?\n")
    local head, body
    if s then head, body = raw:sub(1, s - 1), raw:sub(e + 1) else head, body = raw, "" end
    head = head:gsub("\r?\n[ \t]+", " ")
    local headers = {}
    for line in head:gmatch("[^\r\n]+") do
        local k, v = line:match("^([%w%-]+):%s*(.*)$")
        if k then
            k = k:lower()
            if headers[k] == nil then headers[k] = v end
        end
    end
    return headers, body
end

local function param(value, name)
    value = value or ""
    return value:match(name .. '%s*=%s*"([^"]*)"') or value:match(name .. "%s*=%s*([^%s;]+)")
end

local function decode_part(headers, body)
    local enc = (headers["content-transfer-encoding"] or ""):lower()
    local raw = body
    if enc:find("base64") then raw = Mail.base64(body)
    elseif enc:find("quoted") then raw = Mail.quoted_printable(body) end
    return Mail.to_utf8(raw, param(headers["content-type"], "charset"))
end

-- Finds the best readable text of a message: returns html (or nil), plain (or nil)
local function walk(headers, body, found)
    local ctype = (headers["content-type"] or "text/plain"):lower()
    local main = ctype:match("^%s*([%w%-%./]+)") or "text/plain"
    if main:match("^multipart/") then
        local boundary = param(headers["content-type"], "boundary")
        if boundary then
            local sep = "--" .. boundary
            local pos = 1
            local starts = {}
            while true do
                local s, e = body:find(sep, pos, true)
                if not s then break end
                starts[#starts + 1] = { s, e }
                pos = e + 1
            end
            for i = 1, #starts - 1 do
                local part = body:sub(starts[i][2] + 1, starts[i + 1][1] - 1):gsub("^%-%-", ""):gsub("^\r?\n", "")
                local ph, pb = split_headers(part)
                walk(ph, pb, found)
            end
        end
    elseif main == "text/html" then
        found.html = found.html or decode_part(headers, body)
    elseif main == "text/plain" then
        found.plain = found.plain or decode_part(headers, body)
    end
end

-- Returns { subject, from, message_id, date, list = bool, html, plain }
function Mail.parse(raw)
    local headers, body = split_headers(raw)
    local found = {}
    walk(headers, body, found)
    return {
        subject = Mail.decode_header(headers["subject"] or "(no subject)"),
        from = Mail.decode_header(headers["from"] or "unknown"),
        message_id = (headers["message-id"] or ""):gsub("^%s+", ""):gsub("%s+$", ""),
        date = headers["date"] or "",
        list = headers["list-unsubscribe"] ~= nil or headers["list-id"] ~= nil,
        html = found.html, plain = found.plain,
    }
end

function Mail.is_newsletter(msg, senders)
    if senders and #senders > 0 then
        local from = msg.from:lower()
        for _i, s in ipairs(senders) do if from:find(s:lower(), 1, true) then return true end end
        return false
    end
    return msg.list
end

-- → title, author, epub bytes (or nil when there is nothing readable)
function Mail.to_epub(msg, now_iso)
    local body
    if msg.html then body = Epub.clean_html(msg.html)
    elseif msg.plain then body = Epub.text_to_xhtml(msg.plain) end
    if not body or not body:find("%S") then return nil end
    local from = msg.from:gsub("%s*<.*>%s*$", ""):gsub('^"(.*)"$', "%1")
    return msg.subject, msg.from, Epub.build(msg.subject, from ~= "" and from or msg.from, { { msg.subject, body } }, msg.message_id ~= "" and msg.message_id or msg.subject, now_iso)
end

-- ---- IMAP -------------------------------------------------------------------------------------------------------------
local function quote(s) return '"' .. tostring(s):gsub("\\", "\\\\"):gsub('"', '\\"') .. '"' end

local Imap = {}
Imap.__index = Imap
Mail.Imap = Imap

function Imap.new(conn) return setmetatable({ conn = conn, n = 0 }, Imap) end

-- Sends one command and reads until its tagged answer. Returns { status = "OK"|"NO"|"BAD", text, lines = {...}, literals = {...} }
function Imap:command(cmd)
    self.n = self.n + 1
    local tag = string.format("a%03d", self.n)
    local ok, err = self.conn.send(tag .. " " .. cmd .. "\r\n")
    if not ok then return nil, err or "send failed" end
    local res = { lines = {}, literals = {} }
    while true do
        local line, e = self.conn.read_line()
        if not line then return nil, e or "connection closed" end
        -- a literal: "... {1234}" then 1234 bytes, then the rest of the line
        local size = line:match("{(%d+)}$")
        local whole = line
        while size do
            local data, e2 = self.conn.read_bytes(tonumber(size))
            if not data then return nil, e2 or "connection closed" end
            res.literals[#res.literals + 1] = data
            local more, e3 = self.conn.read_line()
            if not more then return nil, e3 or "connection closed" end
            whole = whole .. "<literal>" .. more
            size = more:match("{(%d+)}$")
        end
        if whole:sub(1, #tag + 1) == tag .. " " then
            res.status, res.text = whole:match("^%S+ (%u+) ?(.*)$")
            return res
        end
        res.lines[#res.lines + 1] = whole
    end
end

-- Reads the greeting and logs in. Returns true or nil, kind ("connect" | "login" | "server"), detail
function Imap:login(user, pass)
    local greeting, e = self.conn.read_line()
    if not greeting then return nil, "connect", e end
    local r, err = self:command("LOGIN " .. quote(user) .. " " .. quote(pass))
    if not r then return nil, "connect", err end
    if r.status ~= "OK" then return nil, "login", r.text end
    return true
end

function Imap:select(folder)
    local r, err = self:command("SELECT " .. quote(folder or "INBOX"))
    if not r then return nil, "connect", err end
    if r.status ~= "OK" then return nil, "server", r.text end
    return true
end

function Imap:search(criteria)
    local r, err = self:command("UID SEARCH " .. criteria)
    if not r then return nil, "connect", err end
    if r.status ~= "OK" then return nil, "server", r.text end
    local uids = {}
    for _i, l in ipairs(r.lines) do
        local list = l:match("^%* SEARCH%s*(.*)$")
        if list then for n in list:gmatch("%d+") do uids[#uids + 1] = tonumber(n) end end
    end
    table.sort(uids)
    return uids
end

-- The whole message, without marking it as read
function Imap:fetch(uid)
    local r, err = self:command("UID FETCH " .. uid .. " (BODY.PEEK[])")
    if not r then return nil, "connect", err end
    if r.status ~= "OK" then return nil, "server", r.text end
    return r.literals[1]
end

function Imap:logout()
    pcall(function() self:command("LOGOUT") end)
    if self.conn.close then pcall(self.conn.close) end
end

-- Common IMAP hosts from the email address
function Mail.guess_host(email)
    local domain = (email or ""):match("@([^@%s]+)$")
    if not domain then return nil end
    domain = domain:lower()
    local known = { ["gmail.com"] = "imap.gmail.com", ["googlemail.com"] = "imap.gmail.com", ["outlook.com"] = "outlook.office365.com",
        ["hotmail.com"] = "outlook.office365.com", ["live.com"] = "outlook.office365.com", ["msn.com"] = "outlook.office365.com",
        ["yahoo.com"] = "imap.mail.yahoo.com", ["icloud.com"] = "imap.mail.me.com", ["me.com"] = "imap.mail.me.com",
        ["fastmail.com"] = "imap.fastmail.com",
        ["gmx.com"] = "imap.gmx.com", ["gmx.net"] = "imap.gmx.net", ["zoho.com"] = "imap.zoho.com", ["aol.com"] = "imap.aol.com" }
    return known[domain] or ("imap." .. domain)
end

return Mail
