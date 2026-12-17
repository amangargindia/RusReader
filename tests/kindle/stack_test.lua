-- KindleStack client (rr_stack.lua) against a fake KindleStack server: notes upload, due cards and grading with the
-- waiting-grades outbox, the deck EPUB, newsletter download with delivery confirmation, unsafe names, error codes.
package.path = "tests/kindle/?.lua;" .. package.path
local json = require("minijson")
local Stack = dofile("kindle/rusreader.koplugin/rr_stack.lua")
local Errors = dofile("kindle/rusreader.koplugin/rr_errors.lua")

local failed = 0
local function ok(cond, label, extra)
    print((cond and "✓ " or "✗ ") .. label .. (extra and (" — " .. tostring(extra)) or ""))
    if not cond then failed = failed + 1 end
end

local tmp = io.popen("mktemp -d"):read("*l")
os.execute("mkdir -p '" .. tmp .. "/data' '" .. tmp .. "/docs'")
local function read(p) local f = io.open(p, "rb"); if not f then return nil end local s = f:read("*a"); f:close(); return s end
local function write(p, s) local f = assert(io.open(p, "wb")); f:write(s); f:close(); return true end

-- fake server
local EPUB = "PK" .. string.rep("x", 300)
local server = { up = true, token = "tok", pending = { "Weekly-abc12345.epub", "../evil.epub", "Second-1.epub" }, delivered = {},
    graded = {}, clippings = nil, mail = 200, fail_download = nil }
local requests = {}
local function http(method, url, headers, body)
    requests[#requests + 1] = method .. " " .. url
    if not server.up then return nil, "connection refused" end
    local path = url:match("^http://kindle%.local:8765(.*)$")
    if not path then return nil, "wrong host: " .. url end
    if headers.Authorization ~= "Bearer " .. server.token then return 401, '{"error":"unauthorized"}' end
    if method == "POST" and path == "/api/clippings" then
        server.clippings = body
        return 200, json.encode({ parsed = 3, new = 2, new_cards = 1 })
    elseif method == "GET" and path == "/api/flashcards/due" then
        return 200, json.encode({ { id = 7, book = "Deep Work", front = "The _____ of focus", back = "power" } })
    elseif method == "POST" and path:match("^/api/flashcards/%d+/review$") then
        local g = json.decode(body).grade
        server.graded[#server.graded + 1] = path:match("(%d+)") .. ":" .. g
        return 200, "{}"
    elseif method == "GET" and path == "/flashcards.epub" then return 200, EPUB
    elseif method == "POST" and path == "/api/newsletters/fetch" then
        if server.mail == 400 then return 400, '{"error":"mail not configured"}' end
        if server.mail == 502 then return 502, '{"error":"login failed"}' end
        return 200, '{"new":[]}'
    elseif method == "GET" and path == "/api/newsletters/pending.txt" then
        local out = {}
        for _, n in ipairs(server.pending) do if not server.delivered[n] then out[#out + 1] = n end end
        return 200, #out > 0 and (table.concat(out, "\n") .. "\n") or ""
    elseif method == "GET" and path:match("^/newsletters/") then
        local n = path:match("^/newsletters/(.*)$")
        if n == server.fail_download then return 500, "boom" end
        return 200, EPUB
    elseif method == "POST" and path:match("/delivered$") then
        server.delivered[path:match("^/api/newsletters/(.*)/delivered$")] = true
        return 200, '{"ok":true}'
    end
    return 404, "{}"
end

local function new()
    return Stack.new({
        dir = tmp .. "/data", documents_dir = tmp .. "/docs", http = http,
        json_encode = json.encode, json_decode = json.decode, read_file = read, write_file = write,
        exists = function(p) return read(p) ~= nil end,
        mkdir = function(p) os.execute("mkdir -p '" .. p .. "'"); return true end,
        rename = os.rename, remove = os.remove, Errors = Errors, info = function() end, warn = function() end,
    })
end

local st = new()
ok(not st:configured(), "not configured at first")
local _, e = st:sync_notes()
ok(e and e.code == "RR-STACK-01", "not set up -> RR-STACK-01", e and e.code)
ok(Stack.normalize_server(" 192.168.1.5:8765/ ") == "http://192.168.1.5:8765", "server address is normalised")
ok(Stack.safe_epub_name("a-b_1.epub") and not Stack.safe_epub_name("../x.epub") and not Stack.safe_epub_name("a/b.epub")
    and not Stack.safe_epub_name("x.txt") and not Stack.safe_epub_name(".hidden.epub"), "only plain epub names are accepted")

st:set_config("kindle.local:8765", "tok")
ok(new():configured() and new().cfg.server == "http://kindle.local:8765", "the setup is saved and reloaded")

_, e = st:sync_notes()
ok(e and e.code == "RR-STACK-02", "no My Clippings.txt -> RR-STACK-02", e and e.code)
write(tmp .. "/docs/My Clippings.txt", "Book (Me)\n- Your Highlight on page 1\n\ntext\n==========\n")
local r = st:sync_notes()
ok(r and r.new == 2 and r.new_cards == 1, "notes upload returns the counts")
ok(server.clippings and server.clippings:find("Your Highlight", 1, true), "the whole clippings file was uploaded")
ok(st:last_line("notes") and st:last_line("notes"):find("2 new", 1, true), "the menu line remembers the last notes sync", st:last_line("notes"))

local cards = st:due_cards()
ok(cards and #cards == 1 and cards[1].id == 7, "due cards come down")
ok(st:grade(7, "good") == "sent" and server.graded[1] == "7:good", "a grade is sent")
local _, ge = st:grade(7, "bogus")
ok(ge and ge.code == "RR-BUG-01", "an unknown grade is refused")

server.up = false
ok(st:grade(7, "easy") == "queued" and #st.outbox == 1, "no connection: the grade waits in the outbox")
ok(#new().outbox == 1, "the waiting grade survives a restart")
local _, ne = st:due_cards()
ok(ne and ne.code == "RR-STACK-03", "server down -> RR-STACK-03", ne and ne.code)
server.up = true
ok(st:flush() == 1 and #st.outbox == 0 and server.graded[2] == "7:easy", "the waiting grade is sent when the server is back")

server.token = "other"
local _, ue = st:due_cards()
ok(ue and ue.code == "RR-STACK-04", "wrong token -> RR-STACK-04", ue and ue.code)
ok(st:grade(7, "good") == nil, "a refused grade is an error, not queued")
server.token = "tok"

local deck = st:download_deck()
ok(deck == tmp .. "/docs/KindleStack/Flashcards.epub" and read(deck) == EPUB, "the deck is saved as an EPUB book")

local n = st:sync_newsletters()
ok(n and n.downloaded == 2 and n.failed == 0, "two newsletters downloaded, the unsafe name skipped", n and (n.downloaded .. "/" .. n.failed))
ok(read(tmp .. "/docs/Newsletters/Weekly-abc12345.epub") == EPUB and not read(tmp .. "/docs/evil.epub") and not read(tmp .. "/docs/Newsletters/../evil.epub"), "files are in the Newsletters folder, nothing outside")
ok(server.delivered["Weekly-abc12345.epub"] and server.delivered["Second-1.epub"], "each download is confirmed to the server")
n = st:sync_newsletters()
ok(n and n.downloaded == 0, "nothing is downloaded twice")

-- an interrupted download is not confirmed, so it is offered again
server.delivered = {}
os.remove(tmp .. "/docs/Newsletters/Second-1.epub")
server.fail_download = "Second-1.epub"
n = st:sync_newsletters()
ok(n and n.downloaded == 1 and n.failed == 1, "a failed download is counted", n and (n.downloaded .. "/" .. n.failed))
ok(not server.delivered["Second-1.epub"] and not read(tmp .. "/docs/Newsletters/Second-1.epub"), "a failed download leaves no file and no confirmation")
server.fail_download = nil
n = st:sync_newsletters()
ok(n and n.files[1] == "Second-1.epub" or (n and n.downloaded >= 1), "it is offered again next time")

server.mail = 400
n = st:sync_newsletters()
ok(n and n.mail_error and n.mail_error:find("no mailbox", 1, true), "no mailbox on the server is reported but not fatal")
server.mail = 502
n = st:sync_newsletters()
ok(n and n.mail_error and n.mail_error:find("login failed", 1, true), "a mailbox login failure is reported", n and n.mail_error)

for _, code in ipairs({ "RR-STACK-01", "RR-STACK-02", "RR-STACK-03", "RR-STACK-04", "RR-STACK-05", "RR-STACK-06", "RR-STACK-07" }) do
    ok(Errors.CATALOGUE[code] ~= nil, code .. " is in the error list")
end

os.execute("rm -rf '" .. tmp .. "'")
print(failed == 0 and "All KindleStack client checks passed" or (failed .. " KindleStack client check(s) FAILED"))
os.exit(failed == 0 and 0 or 1)
