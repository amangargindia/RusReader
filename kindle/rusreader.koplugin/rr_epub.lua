-- RusReader for KOReader: HTML → clean XHTML and a small EPUB 3 writer, in plain Lua (no KOReader code, tested on a
-- computer). Used by KindleStack (rr_stack.lua) to turn newsletters and the flashcard deck into books.
-- The zip is written "stored" (no compression) with a pure-Lua CRC-32, so it needs no archive library on the Kindle.
local bit = require("bit")

local Epub = {}

-- ---- text helpers ------------------------------------------------------------------------------------------
function Epub.xml_escape(s)
    return (tostring(s):gsub("&", "&amp;"):gsub("<", "&lt;"):gsub(">", "&gt;"):gsub('"', "&quot;"))
end

local function utf8_char(cp)
    if cp < 0x80 then return string.char(cp) end
    if cp < 0x800 then return string.char(0xC0 + math.floor(cp / 64), 0x80 + cp % 64) end
    if cp < 0x10000 then return string.char(0xE0 + math.floor(cp / 4096), 0x80 + math.floor(cp / 64) % 64, 0x80 + cp % 64) end
    return string.char(0xF0 + math.floor(cp / 262144), 0x80 + math.floor(cp / 4096) % 64, 0x80 + math.floor(cp / 64) % 64, 0x80 + cp % 64)
end
Epub.utf8_char = utf8_char

local NAMED = {
    amp = "&", lt = "<", gt = ">", quot = '"', apos = "'", nbsp = " ", mdash = "—", ndash = "–", hellip = "…",
    rsquo = "’", lsquo = "‘", ldquo = "“", rdquo = "”", copy = "©", reg = "®", bull = "•", middot = "·", trade = "™",
    laquo = "«", raquo = "»", euro = "€", pound = "£", deg = "°", zwnj = "", zwj = "", shy = "",
}

function Epub.decode_entities(s)
    s = s:gsub("&#[xX](%x+);", function(h) local n = tonumber(h, 16); return n and n > 0 and n < 0x110000 and utf8_char(n) or "" end)
    s = s:gsub("&#(%d+);", function(d) local n = tonumber(d); return n and n > 0 and n < 0x110000 and utf8_char(n) or "" end)
    s = s:gsub("&(%a+);", function(name) return NAMED[name:lower()] or ("&" .. name .. ";") end)
    return s
end

-- ---- HTML → XHTML --------------------------------------------------------------------------------------------
local ALLOWED = { p = true, h1 = true, h2 = true, h3 = true, h4 = true, h5 = true, h6 = true, ul = true, ol = true, li = true,
    blockquote = true, em = true, strong = true, u = true, a = true, pre = true, code = true }
local ALIAS = { b = "strong", i = "em", div = "p", section = "p", article = "p", center = "p", header = "p", footer = "p",
    main = "p", table = "p", tr = "p", td = "p", th = "p", tbody = "p", thead = "p", dd = "p", dt = "p", figure = "p", figcaption = "p" }
local DROP_BLOCKS = { "script", "style", "head", "svg", "noscript", "iframe", "form", "button", "title", "select", "textarea" }

local function ci(word)   -- case-insensitive Lua pattern for a word
    return (word:gsub("%a", function(c) return "[" .. c:lower() .. c:upper() .. "]" end))
end

function Epub.clean_html(html)
    html = html:gsub("<!%-%-.-%-%->", "")
    for _i, t in ipairs(DROP_BLOCKS) do
        html = html:gsub("<" .. ci(t) .. "[^>]*>.-</" .. ci(t) .. "%s*>", "")
    end
    local out, stack = {}, {}
    local function top() return stack[#stack] end
    local function close_top() out[#out + 1] = "</" .. table.remove(stack) .. ">" end
    local function text(t)
        if t == "" then return end
        t = Epub.decode_entities(t)
        local in_pre = false
        for _i, n in ipairs(stack) do if n == "pre" then in_pre = true end end
        if not in_pre then t = t:gsub("[%s\194\160]+", " ") end
        out[#out + 1] = Epub.xml_escape(t):gsub("&quot;", '"')
    end
    local i = 1
    while true do
        local s, e, closing, name, attrs = html:find("<(/?)([%a][%w]*)([^>]*)>", i)
        if not s then text(html:sub(i)); break end
        text(html:sub(i, s - 1))
        i = e + 1
        name = name:lower()
        local tag = ALIAS[name] or name
        local as_p = ALIAS[name] == "p"   -- div, td, ...: block boundaries that become paragraphs
        if name == "br" or name == "hr" then
            if closing == "" then out[#out + 1] = "<" .. name .. "/>" end
        elseif not ALLOWED[tag] then
            -- unknown tag (span, img, ...): dropped, its text stays
        elseif closing == "" then
            if tag == "p" or tag == "li" or tag:match("^h%d$") or tag == "ul" or tag == "ol" or tag == "blockquote" or tag == "pre" then
                while top() == "p" do close_top() end   -- no paragraph inside a paragraph
            end
            if tag == "a" then
                local href = attrs:match('[hH][rR][eE][fF]%s*=%s*"([^"]*)"') or attrs:match("[hH][rR][eE][fF]%s*=%s*'([^']*)'")
                href = href and Epub.decode_entities(href)
                if href and (href:match("^https?://") or href:match("^mailto:")) then
                    out[#out + 1] = '<a href="' .. Epub.xml_escape(href) .. '">'
                else
                    out[#out + 1] = "<a>"
                end
            else
                out[#out + 1] = "<" .. tag .. ">"
            end
            stack[#stack + 1] = tag
        else
            if as_p then
                if top() == "p" then close_top() end   -- a closing div/td: ends the paragraph that is open
            else
                for j = #stack, 1, -1 do
                    if stack[j] == tag then
                        while #stack >= j do close_top() end
                        break
                    end
                end
            end
        end
    end
    while #stack > 0 do close_top() end
    local body = table.concat(out)
    body = body:gsub("<p>%s*</p>", ""):gsub("<p>%s*<br/>%s*</p>", "")
    body = body:gsub("^%s+", ""):gsub("%s+$", "")
    return body
end

function Epub.text_to_xhtml(text)
    local out = {}
    text = text:gsub("\r\n", "\n")
    for para in (text .. "\n\n"):gmatch("(.-)\n%s*\n") do
        para = para:gsub("^%s+", ""):gsub("%s+$", "")
        if para ~= "" then out[#out + 1] = "<p>" .. Epub.xml_escape(para):gsub("\n", "<br/>") .. "</p>" end
    end
    return table.concat(out)
end

-- ---- zip (stored) ---------------------------------------------------------------------------------------------
local crc_table = {}
for n = 0, 255 do
    local c = n
    for _k = 1, 8 do
        if bit.band(c, 1) == 1 then c = bit.bxor(bit.rshift(c, 1), 0xEDB88320) else c = bit.rshift(c, 1) end
    end
    crc_table[n] = c
end

function Epub.crc32(s)
    local c = 0xFFFFFFFF
    for i = 1, #s do c = bit.bxor(crc_table[bit.band(bit.bxor(c, s:byte(i)), 0xFF)], bit.rshift(c, 8)) end
    return bit.bxor(c, 0xFFFFFFFF) % 4294967296
end

local function le16(n) n = n % 65536; return string.char(n % 256, math.floor(n / 256)) end
local function le32(n) n = n % 4294967296; return string.char(n % 256, math.floor(n / 256) % 256, math.floor(n / 65536) % 256, math.floor(n / 16777216) % 256) end

-- files: list of { name, data } in order; returns the zip as a string
function Epub.zip(files)
    local parts, central, offset = {}, {}, 0
    local dos_time, dos_date = 0, (2026 - 1980) * 512 + 1 * 32 + 1
    for _i, f in ipairs(files) do
        local crc = Epub.crc32(f.data)
        local header = "PK\3\4" .. le16(20) .. le16(0x0800) .. le16(0) .. le16(dos_time) .. le16(dos_date) ..
            le32(crc) .. le32(#f.data) .. le32(#f.data) .. le16(#f.name) .. le16(0) .. f.name
        parts[#parts + 1] = header
        parts[#parts + 1] = f.data
        central[#central + 1] = "PK\1\2" .. le16(20) .. le16(20) .. le16(0x0800) .. le16(0) .. le16(dos_time) .. le16(dos_date) ..
            le32(crc) .. le32(#f.data) .. le32(#f.data) .. le16(#f.name) .. le16(0) .. le16(0) .. le16(0) .. le16(0) ..
            le32(0) .. le32(offset) .. f.name
        offset = offset + #header + #f.data
    end
    local cd = table.concat(central)
    parts[#parts + 1] = cd
    parts[#parts + 1] = "PK\5\6" .. le16(0) .. le16(0) .. le16(#files) .. le16(#files) .. le32(#cd) .. le32(offset) .. le16(0)
    return table.concat(parts)
end

-- ---- EPUB 3 -----------------------------------------------------------------------------------------------------
local CSS = "body{font-family:serif;line-height:1.4}h1,h2,h3{font-family:sans-serif}pre{white-space:pre-wrap}blockquote{margin-left:1em;font-style:italic}"

local function xhtml(title, body)
    return '<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">' ..
        '<head><title>' .. Epub.xml_escape(title) .. '</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body>' ..
        body .. "</body></html>"
end

-- chapters: list of { title, body_xhtml }; id: any unique string (e.g. the Message-ID); modified: ISO time
function Epub.build(title, author, chapters, id, modified)
    local files = { { name = "mimetype", data = "application/epub+zip" } }
    files[#files + 1] = { name = "META-INF/container.xml", data = '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>' }
    local manifest = { '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>', '<item id="css" href="style.css" media-type="text/css"/>' }
    local spine, nav = {}, {}
    for n, ch in ipairs(chapters) do
        local name = "ch" .. n .. ".xhtml"
        manifest[#manifest + 1] = '<item id="ch' .. n .. '" href="' .. name .. '" media-type="application/xhtml+xml"/>'
        spine[#spine + 1] = '<itemref idref="ch' .. n .. '"/>'
        nav[#nav + 1] = '<li><a href="' .. name .. '">' .. Epub.xml_escape(ch[1]) .. "</a></li>"
        files[#files + 1] = { name = "OEBPS/" .. name, data = xhtml(ch[1], "<h1>" .. Epub.xml_escape(ch[1]) .. "</h1>" .. ch[2]) }
    end
    files[#files + 1] = { name = "OEBPS/nav.xhtml", data = xhtml(title, '<nav epub:type="toc"><h1>Contents</h1><ol>' .. table.concat(nav) .. "</ol></nav>") }
    files[#files + 1] = { name = "OEBPS/style.css", data = CSS }
    files[#files + 1] = { name = "OEBPS/content.opf", data = '<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">' ..
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">' .. Epub.xml_escape(id or title) .. "</dc:identifier><dc:title>" ..
        Epub.xml_escape(title) .. "</dc:title><dc:creator>" .. Epub.xml_escape(author) .. '</dc:creator><dc:language>en</dc:language><meta property="dcterms:modified">' ..
        (modified or "2026-01-01T00:00:00Z") .. "</meta></metadata><manifest>" .. table.concat(manifest) .. "</manifest><spine>" .. table.concat(spine) .. "</spine></package>" }
    return Epub.zip(files)
end

return Epub
