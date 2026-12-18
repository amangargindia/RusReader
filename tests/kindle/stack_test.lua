-- KindleStack on the Kindle (rr_stack.lua, rr_mail.lua, rr_epub.lua) against a fake IMAP server and a fake cloud:
-- clippings, flashcards and spaced repetition, merging with the shared "stack" document (the Android app's side),
-- newsletters from a mailbox into EPUB files, the zip itself, and the error codes.
package.path = "tests/kindle/?.lua;" .. package.path
local json = require("minijson")
local Stack = dofile("kindle/rusreader.koplugin/rr_stack.lua")
local Mail = dofile("kindle/rusreader.koplugin/rr_mail.lua")
local Epub = dofile("kindle/rusreader.koplugin/rr_epub.lua")
local Errors = dofile("kindle/rusreader.koplugin/rr_errors.lua")
Mail.set_epub(Epub)

local failed = 0
local function ok(cond, label, extra)
    print((cond and "✓ " or "✗ ") .. label .. (extra and (" — " .. tostring(extra)) or ""))
    if not cond then failed = failed + 1 end
end

local tmp = io.popen("mktemp -d"):read("*l")
os.execute("mkdir -p '" .. tmp .. "/data' '" .. tmp .. "/docs'")
local function read(p) local f = io.open(p, "rb"); if not f then return nil end local s = f:read("*a"); f:close(); return s end
local function write(p, s) local f = assert(io.open(p, "wb")); f:write(s); f:close(); return true end

-- ---- EPUB / zip -----------------------------------------------------------------------------------------------
ok(Epub.crc32("123456789") == 0xCBF43926, "CRC-32 is right (the standard check value)")
local zip = Epub.build("T & T", "A", { { "c1", "<p>hi</p>" } }, "id1", "2026-12-17T00:00:00Z")
write(tmp .. "/t.epub", zip)
ok(zip:sub(1, 4) == "PK\3\4" and zip:sub(31, 49) == "mimetypeapplication", "the EPUB is a zip with mimetype first")
local unzip = io.popen("cd '" .. tmp .. "' && python3 -c \"import zipfile,sys;z=zipfile.ZipFile('t.epub');print(z.testzip());print(z.namelist()[0]);print(z.read('OEBPS/ch1.xhtml').decode())\" 2>&1"):read("*a")
ok(unzip:find("^None\nmimetype\n") and unzip:find("<h1>c1</h1><p>hi</p>", 1, true), "a standard zip reader opens it and the chapter is intact", unzip:sub(1, 120))
local c1 = Epub.clean_html("<html><head><style>x{}</style><title>t</title></head><body><script>bad()</script><DIV>Hi <b>there</b> <a href='javascript:x'>l</a>&amp; <a href=\"https://e.com/?a=1&amp;b=2\">ok</a><img src=x><p>unclosed &mdash; text</body>")
ok(not c1:find("bad()", 1, true) and not c1:find("javascript", 1, true) and c1:find("<strong>there</strong>", 1, true) and c1:find('href="https://e.com/?a=1&amp;b=2"', 1, true), "HTML is cleaned: scripts and javascript: links gone, bold and links kept", c1)
ok(c1:find("—", 1, true) and select(2, c1:gsub("<p>", "")) == select(2, c1:gsub("</p>", "")), "entities are decoded and tags are balanced", c1)

-- ---- clippings and cards ------------------------------------------------------------------------------------------
local CLIPS = "\239\187\191Deep Work (Cal Newport)\r\n- Your Highlight on page 12 | Location 183-184 | Added on Monday, 5 March 2018 10:22:11\r\n\r\nThe ability to perform deep work is becoming increasingly rare.\r\n==========\r\n" ..
    "Deep Work (Cal Newport)\r\n- Your Note on page 12 | Location 184 | Added on Monday, 5 March 2018 10:23:00\r\n\r\nWhat is rare? :: deep work ability\r\n==========\r\n" ..
    "Deep Work (Cal Newport)\r\n- Your Bookmark on page 20 | Location 300 | Added on Monday, 5 March 2018 10:30:00\r\n\r\n==========\r\n" ..
    "Мастер и Маргарита (Булгаков)\r\n- Your Highlight on page 3 | Location 40-41 | Added on Monday, 5 March 2018 10:40:00\r\n\r\nРукописи не горят, говорил профессор.\r\n==========\r\n"
local parsed = Stack.parse_clippings(CLIPS)
ok(#parsed == 4 and parsed[1].kind == "h" and parsed[1].author == "Cal Newport" and parsed[1].ls == 183 and parsed[1].le == 184, "My Clippings.txt is parsed (BOM, CRLF, author, location)")
ok(parsed[2].kind == "n" and parsed[3].kind == "b" and parsed[4].book == "Мастер и Маргарита", "notes, bookmarks and non-English titles")
local cl, w = Stack.make_cloze("The ability to perform deep work is becoming increasingly rare.")
ok(w == "increasingly" and cl:find("_____", 1, true), "the cloze hides the longest content word", w)
local cl2, w2 = Stack.make_cloze("Рукописи не горят, говорил профессор.")
ok(w2 == "профессор" and cl2 == "Рукописи не горят, говорил _____.", "Russian text works too", cl2)
ok(Stack.card_for_note("What is rare? :: deep work ability") == "What is rare?" and Stack.card_for_note("just a note") == nil, "question :: answer notes become cards")
local e, i, r = Stack.sm2(2.5, 0, 0, 4); ok(i == 1 and r == 1, "SM-2: first good answer = 1 day")
e, i, r = Stack.sm2(e, i, r, 4); ok(i == 6 and r == 2, "SM-2: second = 6 days")
local e2, i2, r2 = Stack.sm2(2.5, 6, 2, 0); ok(i2 == 1 and r2 == 0 and e2 < 2.5, "SM-2: a failed answer resets and makes the card harder")

-- ---- fake cloud (the shared "stack" doc with compare-and-set) --------------------------------------------------------
local cloud_doc, cloud_stamp, cloud_n = nil, nil, 0
local signed_in, cloud_conflicts = true, 0
local function cloud()
    if not signed_in then return nil end
    return {
        get = function(doc) return cloud_doc and json.decode(json.encode(cloud_doc)) or nil, cloud_stamp end,
        put = function(doc, content, base)
            if cloud_conflicts > 0 then   -- another device writes first, once
                cloud_conflicts = cloud_conflicts - 1
                cloud_doc = cloud_doc or { v = 1, notes = {}, cards = {} }
                cloud_doc.cards["c:android-1"] = { b = "Android", f = "Q from the app", k = "A", n = 2.5, i = 0, r = 0, d = "2000-01-01", ts = "2026-12-17T12:00:00Z", src = "android" }
                cloud_n = cloud_n + 1; cloud_stamp = "s" .. cloud_n
            end
            if base ~= cloud_stamp then return nil, Errors.new("RR-SYNC-409", "stack") end
            cloud_doc = json.decode(json.encode(content)); cloud_n = cloud_n + 1; cloud_stamp = "s" .. cloud_n
            return cloud_stamp
        end,
    }
end

-- ---- fake IMAP ---------------------------------------------------------------------------------------------------------
local function msg(headers, body) return table.concat(headers, "\r\n") .. "\r\n\r\n" .. body end
local B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
local function b64(s) return ((s:gsub(".", function(x) local r, b = "", x:byte(); for k = 8, 1, -1 do r = r .. (b % 2 ^ k - b % 2 ^ (k - 1) > 0 and "1" or "0") end return r end) .. "0000"):gsub("%d%d%d?%d?%d?%d?", function(x) if #x < 6 then return "" end local c = 0; for k = 1, 6 do c = c + (x:sub(k, k) == "1" and 2 ^ (6 - k) or 0) end return B64:sub(c + 1, c + 1) end) .. ({ "", "==", "=" })[#s % 3 + 1]) end
local mailbox = {
    [1] = msg({ "From: Weekly <news@weekly.io>", "Subject: =?UTF-8?B?" .. b64("Café digest — №1") .. "?=", "Message-ID: <m1@x>", "List-Unsubscribe: <mailto:u@x>",
        "MIME-Version: 1.0", 'Content-Type: multipart/alternative; boundary="BND"' },
        '--BND\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nplain version\r\n--BND\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<h2>Hello =E2=9C=93</h2><p>World caf=C3=A9</p>=\r\n<p>second</p>\r\n--BND--\r\n'),
    [2] = msg({ "From: Friend <friend@mail.com>", "Subject: lunch?", "Message-ID: <m2@x>", "Content-Type: text/plain; charset=utf-8" }, "hi\r\n"),
    [3] = msg({ "From: Other <hello@other.org>", "Subject: Plain list mail", "Message-ID: <m3@x>", "List-Id: <o.other.org>", "Content-Type: text/plain; charset=iso-8859-1" }, "caf\233 para one\r\n\r\npara two\r\n"),
}
local imap_log, imap_up, imap_pass = {}, true, "secret"
local function fake_connect(host, port)
    if not imap_up then return nil, "connection refused" end
    local buf = "* OK IMAP ready\r\n"
    local conn = {}
    function conn.send(s)
        imap_log[#imap_log + 1] = s:gsub("\r\n$", "")
        local tag, cmd, rest = s:match("^(%S+) (%S+) ?(.-)\r\n$")
        if cmd == "LOGIN" then
            local _, pw = rest:match('^"(.-)" "(.-)"$')
            buf = buf .. tag .. (pw == imap_pass and " OK logged in\r\n" or " NO [AUTHENTICATIONFAILED] Invalid credentials\r\n")
        elseif cmd == "SELECT" then buf = buf .. "* 3 EXISTS\r\n" .. tag .. " OK selected\r\n"
        elseif cmd == "UID" and rest:match("^SEARCH") then
            local crit = rest
            local from = crit:match('FROM "(.-)"')
            local min = tonumber(crit:match("UID (%d+):%*"))
            local out = {}
            for u = 1, 3 do
                local hdr = mailbox[u]:match("^(.-)\r\n\r\n")
                if (not from or hdr:lower():find(from:lower(), 1, true)) and (not min or u >= min or u == 3) then out[#out + 1] = u end
            end
            buf = buf .. "* SEARCH " .. table.concat(out, " ") .. "\r\n" .. tag .. " OK done\r\n"
        elseif cmd == "UID" and rest:match("^FETCH") then
            local u = tonumber(rest:match("^FETCH (%d+)"))
            buf = buf .. "* " .. u .. " FETCH (UID " .. u .. " BODY[] {" .. #mailbox[u] .. "}\r\n" .. mailbox[u] .. ")\r\n" .. tag .. " OK fetched\r\n"
        elseif cmd == "LOGOUT" then buf = buf .. "* BYE\r\n" .. tag .. " OK bye\r\n"
        else buf = buf .. tag .. " BAD unknown\r\n" end
        return true
    end
    function conn.read_line() local s, e = buf:find("\r\n", 1, true); if not s then return nil, "closed" end local l = buf:sub(1, s - 1); buf = buf:sub(e + 1); return l end
    function conn.read_bytes(n) local d = buf:sub(1, n); buf = buf:sub(n + 1); return d end
    function conn.close() end
    return conn
end

local clock = 1797000000   -- 2026-12-11
local function new()
    return Stack.new({
        dir = tmp .. "/data", documents_dir = tmp .. "/docs", read_file = read, write_file = write,
        json_encode = json.encode, json_decode = json.decode, rename = os.rename, remove = os.remove,
        exists = function(p) return read(p) ~= nil end,
        mkdir = function(p) os.execute("mkdir -p '" .. p .. "'"); return true end,
        list_dir = function(p)
            local out, pipe = {}, io.popen("ls -A '" .. p .. "' 2>/dev/null")
            for name in pipe:lines() do out[#out + 1] = { name = name, mtime = 0 } end
            pipe:close()
            return out
        end,
        Errors = Errors, Epub = Epub, Mail = Mail, hash = function(s) return string.format("%08x", Epub.crc32(s)) end,
        now = function() return clock end, connect = fake_connect, cloud = cloud, info = function() end, warn = function() end,
    })
end

-- ---- notes & cards on the Kindle ---------------------------------------------------------------------------------------
local st = new()
signed_in = false
local _, e0 = st:sync_notes()
ok(e0 and e0.code == "RR-STACK-02", "no My Clippings.txt and nothing synced -> RR-STACK-02", e0 and e0.code)
write(tmp .. "/docs/My Clippings.txt", CLIPS)
local r1 = st:sync_notes()
ok(r1 and r1.parsed == 4 and r1.new == 4 and r1.new_cards == 3 and not r1.signed_in, "notes are read and 3 cards made (2 highlights + the Q:: note), offline", r1 and (r1.parsed .. "/" .. r1.new .. "/" .. r1.new_cards))
local r1b = st:sync_notes()
ok(r1b.new == 0 and r1b.new_cards == 0, "syncing again adds nothing (each clipping is kept once)")
ok(new():counts().cards == 3, "everything is saved on the Kindle and survives a restart")
local due = st:due_cards()
ok(#due == 3, "all three cards are due")
local hl
for _, c in ipairs(due) do if c.f:find("_____", 1, true) and c.b == "Deep Work" then hl = c end end
ok(hl and hl.k:find("increasingly", 1, true) and hl.k:find("Note: What is rare?", 1, true) == nil, "a highlight card has the answer and the full sentence (a Q:: note is its own card)", hl and hl.k)
ok(st:grade(hl.id, "good") and #st:due_cards() == 2, "grading a card schedules it for later")
ok(st.data.cards[hl.id].d == os.date("%Y-%m-%d", clock + 86400) and st.data.cards[hl.id].i == 1, "good = due tomorrow")
local _, ge = st:grade("nope", "good"); ok(ge and ge.code == "RR-BUG-01", "an unknown card is refused")

-- ---- sync with the Android app through the cloud ------------------------------------------------------------------------
signed_in = true
cloud_doc = { v = 1, notes = { ["a:1"] = { b = "From Android", k = "h", t = "Compound interest is the eighth wonder of the world.", l = { 1, 1 }, src = "android", ts = "2026-12-10T10:00:00Z" } },
    cards = { ["c:android-1"] = { b = "Android", f = "Q from the app", k = "A", n = 2.5, i = 3, r = 2, d = "2026-12-20", ts = "2026-12-10T10:00:00Z", src = "android" } } }
cloud_stamp = "s0"
local r2 = st:sync_notes()
ok(r2.cloud and r2.cloud.pushed and r2.cloud.pulled >= 2, "sync pulls the app's notes and cards and pushes the Kindle's", r2.cloud and (tostring(r2.cloud.pulled) .. "/" .. tostring(r2.cloud.pushed)))
ok(cloud_doc.notes["a:1"] and cloud_doc.cards["c:a:1"], "the app's highlight got a flashcard on the Kindle, and it is shared back")
ok(cloud_doc.cards[hl.id] and cloud_doc.cards[hl.id].d == os.date("%Y-%m-%d", clock + 86400), "the Kindle's grade reached the cloud")
local apps_card = st.data.cards["c:android-1"]
ok(apps_card and apps_card.f == "Q from the app", "the app's own flashcard is on the Kindle")
-- the app reviews a card later; the Kindle takes the newer review
cloud_doc.cards[hl.id].i, cloud_doc.cards[hl.id].d, cloud_doc.cards[hl.id].ts = 6, "2026-12-30", "2099-01-01T00:00:00Z"
local r3 = st:sync_notes()
ok(st.data.cards[hl.id].i == 6 and st.data.cards[hl.id].d == "2026-12-30", "a newer review made in the app wins on the Kindle")
-- the Kindle reviews a card newer than the cloud's copy; the cloud takes it
clock = clock + 100
st:grade("c:android-1", "easy")
cloud_doc.cards["c:android-1"].ts = "2000-01-01T00:00:00Z"
st:sync_notes()
ok(cloud_doc.cards["c:android-1"].src == "kindle" and cloud_doc.cards["c:android-1"].r == 3, "a newer review made on the Kindle wins in the cloud")
-- somebody writes between our read and write: merged again, nothing lost
cloud_conflicts = 1
st:grade("c:android-1", "good")
clock = clock + 100
local r4 = st:sync_notes()
ok(r4.cloud and not r4.cloud_error and cloud_doc.cards["c:android-1"], "a write conflict (409) is merged and retried", r4.cloud_error and r4.cloud_error.code)
local r5 = st:sync_notes()
ok(r5.cloud and r5.cloud.pushed == false and r5.cloud.pulled == 0, "nothing changed: nothing is sent")
-- every answer is logged on the card, so the phone can replay it through its own scheduler
local logged = st.data.cards["c:android-1"].h
ok(type(logged) == "table" and #logged >= 2 and logged[#logged][2] == 4 and logged[#logged - 1][2] == 5, "answers are logged on the card (time, grade)")
local long = nil
for k = 1, 50 do long = Stack.log_answer(long, k, 4) end
ok(#long == 40 and long[1][1] == 11, "the answer log keeps the newest 40 answers")
-- the phone's newer copy wins, but the Kindle's answers made meanwhile are kept
local mc = Stack.merge({ notes = {}, cards = { k = { ts = "1", i = 1, h = { { 100, 4 } } } } },
    { notes = {}, cards = { k = { ts = "2", i = 9, h = { { 50, 3 } } } } })
ok(mc.cards.k.i == 9 and #mc.cards.k.h == 2 and mc.cards.k.h[1][1] == 50 and mc.cards.k.h[2][1] == 100, "merge: the newer card wins and both answer logs are kept")
local mo = Stack.merge({ notes = {}, cards = { k = { ts = "3", h = { { 100, 4 } } } } }, { notes = {}, cards = { k = { ts = "2" } } })
ok(mo.cards.k.ts == "3" and #mo.cards.k.h == 1, "merge: an older copy without a log does not drop the log")
local m = Stack.merge({ notes = { x = { ts = "2" } }, cards = {} }, { notes = { x = { ts = "3" }, y = { ts = "1" } }, cards = {} })
ok(m.notes.x.ts == "3" and m.notes.y, "merge: the newest copy of each item wins, nothing is dropped")
signed_in = false
local r6 = st:sync_notes()
ok(r6.signed_in == false and not r6.cloud, "not signed in: it still works on the Kindle alone")

-- ---- the deck as a book ---------------------------------------------------------------------------------------------------
local deck = st:save_deck()
ok(deck == tmp .. "/docs/KindleStack/Flashcards.epub" and read(deck):sub(1, 2) == "PK", "the deck is saved as an EPUB")
local chk = io.popen("python3 -c \"import zipfile;z=zipfile.ZipFile('" .. deck .. "');print(z.testzip());print('Card 1' in z.read('OEBPS/ch1.xhtml').decode())\" 2>&1"):read("*a")
ok(chk:find("^None\nTrue"), "the deck zip is valid and has cards", chk)

-- ---- newsletters ---------------------------------------------------------------------------------------------------------------
local _, me = st:sync_newsletters()
ok(me and me.code == "RR-STACK-01", "no mail account yet -> RR-STACK-01", me and me.code)
ok(Mail.guess_host("me@gmail.com") == "imap.gmail.com" and Mail.guess_host("x@outlook.com") == "outlook.office365.com" and Mail.guess_host("x@corp.example") == "imap.corp.example", "the mail server is guessed from the address")
st:set_mail("me@gmail.com", "wrong")
local _, le = st:sync_newsletters()
ok(le and le.code == "RR-STACK-04", "a wrong password -> RR-STACK-04", le and le.code)
imap_up = false
st:set_mail("me@gmail.com", "secret")
local _, ce = st:sync_newsletters()
ok(ce and ce.code == "RR-STACK-03", "no connection -> RR-STACK-03", ce and ce.code)
imap_up = true
local n = st:sync_newsletters()
ok(n and n.downloaded == 2 and n.checked == 3 and n.skipped == 1, "2 newsletters saved; the friend's mail is not one", n and (n.downloaded .. "/" .. n.checked .. "/" .. n.skipped))
local files = io.popen("ls '" .. tmp .. "/docs/Newsletters'"):read("*a")
ok(files:find("%-1%.epub") and files:find("%-3%.epub") and not files:find("%.tmp"), "the files are in the Newsletters folder", files:gsub("\n", " "))
local nz = io.popen("cd '" .. tmp .. "/docs/Newsletters' && python3 -c \"import zipfile,glob;f=sorted(glob.glob('*-1.epub'))[0];z=zipfile.ZipFile(f);print(z.testzip());print(z.read('OEBPS/ch1.xhtml').decode());print(z.read('OEBPS/content.opf').decode())\" 2>&1"):read("*a")
ok(nz:find("^None") and nz:find("<h2>Hello ✓</h2><p>World café</p><p>second</p>", 1, true) and nz:find("Café digest — №1", 1, true), "HTML mail: quoted-printable and an encoded subject are decoded, the EPUB reads well", nz:sub(1, 300))
local pz = io.popen("cd '" .. tmp .. "/docs/Newsletters' && python3 -c \"import zipfile,glob;f=glob.glob('*-3.epub')[0];print(zipfile.ZipFile(f).read('OEBPS/ch1.xhtml').decode())\" 2>&1"):read("*a")
ok(pz:find("<p>café para one</p><p>para two</p>", 1, true), "a plain-text mail in Latin-1 becomes paragraphs in UTF-8", pz)
ok(table.concat(imap_log, "\n"):find("BODY.PEEK[]", 1, true) and not table.concat(imap_log, "\n"):find("STORE", 1, true), "mail is read without marking it as read (BODY.PEEK) and never changed")
local n2 = st:sync_newsletters()
ok(n2 and n2.downloaded == 0 and n2.checked <= 1, "checking again downloads nothing twice", n2 and (n2.downloaded .. "/" .. n2.checked))
st:set_mail("me@gmail.com", "secret", nil, "weekly.io")
local n3 = st:sync_newsletters()
ok(n3 and n3.downloaded == 0, "a sender filter is accepted")
ok(st:auto_due() == false, "just checked: not due again for 3 hours")
clock = clock + 4 * 3600
ok(st:auto_due() == true, "3 hours later: due when Wi-Fi connects")
st:set_auto(false); ok(st:auto_due() == false, "automatic fetching can be switched off")
ok(new():mail_configured() and new().cfg.mail.last_uid == 3, "the mail setup and its progress are saved")


-- ---- notes on the Kindle: browse, edit, write, delete; folders; the newsletter list ------------------------------------
signed_in = true
cloud_doc.notes["a:note1"] = { b = "Exam plan", k = "a", t = "Revise chapter 3\nThen chapter 4", src = "android", ts = "2026-12-01T09:00:00Z" }
st:sync_cloud()
local books = st:notebooks()
ok(books[1].name == Stack.MY_NOTES and books[1].count >= 1, "notebooks: the app's notes come first as Your notes", books[1].name)
local names = {}
for _i, b in ipairs(books) do names[#names + 1] = b.name end
ok(table.concat(names, "|"):find("Deep Work", 1, true), "and each book's highlights are a notebook", table.concat(names, "|"))
local mine = st:notes_in(Stack.MY_NOTES)
ok(mine[1].id == "a:note1" and mine[1].title == "Exam plan", "a phone note shows with its title", mine[1].title)
local deep = st:notes_in("Deep Work")
ok(#deep >= 1 and deep[1].title:find("^loc 183"), "highlights show their place in the book", deep[1] and deep[1].title)
clock = clock + 60
ok(st:edit_note("a:note1", "Exam plan v2", "Revise chapter 3 and 5"), "a note can be edited on the Kindle")
st:sync_cloud()
ok(cloud_doc.notes["a:note1"].t == "Revise chapter 3 and 5" and cloud_doc.notes["a:note1"].b == "Exam plan v2" and cloud_doc.notes["a:note1"].src == "kindle",
    "the edit (text and title) goes to the cloud for the phone")
local nid = st:new_note("Kindle idea", "Read more slowly")
ok(nid and nid:find("^k:a:") and st.data.notes[nid].k == "a", "a note written on the Kindle is an ordinary note (kind a)", nid)
st:sync_cloud()
ok(cloud_doc.notes[nid] and cloud_doc.notes[nid].b == "Kindle idea", "and it is shared")
ok(st:generate_cards() == 0, "no flashcard is made from an ordinary note")
local hid = deep[1].id
clock = clock + 60
ok(st:delete_note(hid) and st.data.notes[hid].x and st.data.cards["c:" .. hid].x, "deleting a highlight leaves tombstones for it and its card")
st:sync_cloud()
ok(cloud_doc.notes[hid].x == true, "the delete reaches the cloud")
ok(#st:notes_in("Deep Work") == #deep - 1, "the deleted note is gone from the list")
local book = st:save_notes_book()
ok(book == tmp .. "/docs/KindleStack/Notes.epub" and read(book):sub(1, 2) == "PK", "all notes as a book in the notes folder", book)
local nb = io.popen("cd '" .. tmp .. "/docs/KindleStack' && python3 -c \"import zipfile;z=zipfile.ZipFile('Notes.epub');print(z.testzip());print(z.read('OEBPS/ch1.xhtml').decode())\" 2>&1"):read("*a")
ok(nb:find("^None") and nb:find("Exam plan v2", 1, true) and nb:find("Revise chapter 3 and 5", 1, true), "the notes book opens and starts with your notes", nb:sub(1, 200))
os.execute("mkdir -p '" .. tmp .. "/elsewhere'")
st:set_folder("notes", tmp .. "/elsewhere/")
ok(st:notes_dir() == tmp .. "/elsewhere" and new():notes_dir() == tmp .. "/elsewhere", "the notes folder can be chosen and is remembered")
st:set_folder("deck", tmp .. "/elsewhere"); st:set_folder("news", tmp .. "/docs/Newsletters")
ok(st:deck_dir() == tmp .. "/elsewhere" and st:save_deck() == tmp .. "/elsewhere/Flashcards.epub", "the deck goes to its chosen folder")
st:set_folder("deck", nil)
ok(st:deck_dir() == tmp .. "/docs/KindleStack", "back to the standard folder")
local _x, ferr = st:set_folder("bogus", "/x")
ok(ferr ~= nil, "an unknown folder kind is refused")
local letters = st:newsletters()
ok(#letters == 2 and letters[1].path:find("%.epub$") and not letters[1].title:find("%.epub"), "the newsletter list shows the saved EPUBs by title", #letters)

-- ---- notes by task, Markdown and [[links]] ------------------------------------------------------------------------
st.data.notes["a:t1"] = { b = "Formulas", k = "a", t = "# Speed\nv = **d / t**. See [[Units]].", tid = "task1", tk = "Chapter 3", hb = "Physics", ph = "Phase 1", src = "android", ts = "2026-12-18T01:00:00Z" }
st.data.notes["a:t2"] = { b = "Units", k = "a", t = "metres, seconds", tid = "task1", tk = "Chapter 3", hb = "Physics", ph = "Phase 1", src = "android", ts = "2026-12-18T02:00:00Z" }
st.data.notes["a:t3"] = { b = "Old", k = "a", t = "gone", tid = "task1", tk = "Chapter 3", x = true, ts = "2026-12-18T03:00:00Z" }
local groups = st:note_groups()
ok(groups[1].key == "t:task1" and groups[1].name == "Chapter 3" and groups[1].sub == "Phase 1 · Physics" and groups[1].count == 2, "notes from the app are grouped by their task, tasks first", groups[1].name)
local loose_at, book_at
for i, g in ipairs(groups) do if g.key == "loose" then loose_at = i elseif g.key:sub(1, 2) == "b:" and not book_at then book_at = i end end
ok(loose_at and book_at and loose_at < book_at, "then notes not on a task, then highlights by book", tostring(loose_at) .. "/" .. tostring(book_at))
local in_task = st:notes_in_group("t:task1")
ok(#in_task == 2 and in_task[1].title == "Units", "a task's notes, newest first, deleted ones left out")
ok(st:find_note("units") == "a:t2" and st:find_note("Nope") == nil, "[[links]] find a note by its title, ignoring case")
local found = st:search_notes("seconds")
ok(#found == 1 and found[1].id == "a:t2", "search finds words in the text")
ok(#st:search_notes("units") >= 2 and st:search_notes("units")[1].id == "a:t2", "a title match comes first")
local html = Stack.md_to_html(st.data.notes["a:t1"].t, function(t) return st:find_note(t) end)
ok(html:find("<h1>Speed</h1>", 1, true) and html:find("<b>d / t</b>", 1, true) and html:find('<a href="note:a:t2">Units</a>', 1, true), "Markdown becomes HTML with a working note link", html)
ok(Stack.md_to_html("[[Nowhere]] <x> & `a*b*`", function() return nil end):find('<span class="missing">Nowhere</span> &lt;x&gt; &amp; <code>a*b*</code>', 1, true), "a missing link is shown plainly; HTML is escaped; code is left alone")
do
    local tbl = Stack.md_to_html("Words\n\n| Word | **Meaning** | n |\n|:---|:---:|--:|\n| дом | house | 1 |\n| кот | cat |\n\nafter")
    ok(tbl:find("<table>", 1, true) and tbl:find('<th style="text-align: left">Word</th><th style="text-align: center"><b>Meaning</b></th><th style="text-align: right">n</th>', 1, true), "a table gets a header row with alignment", tbl)
    ok(tbl:find("<td style=\"text-align: left\">кот</td><td style=\"text-align: center\">cat</td><td style=\"text-align: right\"></td></tr>", 1, true), "a short row is filled to the column count", tbl)
    ok(tbl:find("</table>\n<p>after</p>", 1, true) and tbl:find("<p>Words</p>", 1, true), "text around a table stays", tbl)
    ok(not Stack.md_to_html("a | b\nplain"):find("<table>", 1, true), "a pipe without a rule line is not a table")
end
ok(Stack.md_to_html("- [ ] buy\n- [x] sold\n1. one\n> said"):find('<li class="todo">[ ] buy</li>', 1, true) and Stack.md_to_html("- [x] sold"):find("<s>sold</s>", 1, true), "to-dos, numbered lists and quotes", Stack.md_to_html("- [ ] buy"))
local nid = st:new_note("In task", "written here", groups[1].task)
ok(st.data.notes[nid].tid == "task1" and st.data.notes[nid].tk == "Chapter 3" and st:note_groups()[1].count == 3, "a note written in a task's list belongs to that task (the app files it there)")

for _, code in ipairs({ "RR-STACK-01", "RR-STACK-02", "RR-STACK-03", "RR-STACK-04", "RR-STACK-05", "RR-STACK-06", "RR-STACK-07" }) do
    ok(Errors.CATALOGUE[code] ~= nil, code .. " is in the error list")
end

os.execute("rm -rf '" .. tmp .. "'")
print(failed == 0 and "All KindleStack checks passed" or (failed .. " KindleStack check(s) FAILED"))
os.exit(failed == 0 and 0 or 1)
