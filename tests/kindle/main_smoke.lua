-- Smoke test: loads kindle/rusreader.koplugin/main.lua against stand-ins for KOReader's modules and drives the
-- plugin the way KOReader and you would: unlock with the PIN, sync with a fake cloud, open a story, tap and long
-- press words, turn pages, finish the story, ask GitHub for stories, send the log, update and repair.
-- It cannot prove KOReader's real behaviour on the Kindle, but it catches typos, wrong arguments and crashes.
package.path = "tests/kindle/?.lua;" .. package.path
local json = require("minijson")

local failed = 0
local function ok(cond, label, extra)
    print((cond and "✓ " or "✗ ") .. label .. (extra and (" — " .. tostring(extra)) or ""))
    if not cond then failed = failed + 1 end
end
local function sh(c) return os.execute(c) end
local function read(p) local f = io.open(p, "rb"); if not f then return nil end local s = f:read("*a"); f:close(); return s end
local function write(p, s) local f = assert(io.open(p, "wb")); f:write(s); f:close() end

local tmp = io.popen("mktemp -d"):read("*l")
sh("mkdir -p '" .. tmp .. "/koreader/plugins' && cp -r kindle/rusreader.koplugin '" .. tmp .. "/koreader/plugins/'")
local PLUGIN_DIR = tmp .. "/koreader/plugins/rusreader.koplugin"
local DATA = tmp .. "/koreader/rusreader"
local BASE = "https://amangargindia.github.io/RusReader/kindle/"
local CLOUD = "https://hwttvokywncjuohcwrcb.supabase.co/functions/v1/leximeter-sync"
local VERSION = read("kindle/rusreader.koplugin/_meta.lua"):match('version%s*=%s*"([^"]+)"')

-- a test vault: {"g":"ghp_testtoken_0123456789abcdef"} with PIN 1234 (the real one needs the owner's PIN)
write(PLUGIN_DIR .. "/rr_vault.lua", 'return "4a1054160b10545c416d47514246475b5a575d6b0103010705070503090b525652565652134f"\n')

-- ---- the fake cloud ----
local docs = {
    data = { packed = { v = 5, k = { "id", "word", "meaning", "pos", "rank", "status" }, rows = {
        { "w1", "идти", "to go", "", 50, "known" },
        { "w2", "книга", "book", "", 300, "learning" },
        { "w3", "кот", "cat", "", 900, "new" },
    } }, rules = { readerAutoKnown = true } },
    reader = { stories = {
        { id = "st-1", createdAt = "2026-12-12T01:00:00Z", title = "Кот и книга",
          s = { { ru = "Кот видит книгу.", en = "The cat sees a book." }, { ru = "Кот идёт домой.", en = "The cat goes home." } },
          f = { ["кот"] = { "кот" }, ["видит"] = { "видеть" }, ["книгу"] = { "книга" }, ["идет"] = { "идти" }, ["домой"] = { "домой", "дом" } },
          g = { ["видеть"] = "to see", ["домой"] = "home(wards)" }, cov = { pct = 95 } },
        { id = "st-2", createdAt = "2026-12-12T02:00:00Z", title = "Второй", s = { { ru = "Да, кот.", en = "Yes, a cat." } }, f = {} },
    }, done = {}, fix = {} },
}
local stamps = { data = "d1", reader = "r1" }
local requests = {}
local github_code = 204
local data_downloads = 0
local job_state = { found = false }
local job_running = false
package.preload["ssl.https"] = function()
    return {
        request = function(r)
            local body
            if r.source then
                local parts = {}
                while true do local c = r.source(); if not c then break end parts[#parts + 1] = c end
                body = table.concat(parts)
            end
            requests[#requests + 1] = { method = r.method, url = r.url, headers = r.headers, body = body }
            local function reply(code, text) r.sink(text); return 1, code, {}, "x" end
            if r.url:sub(1, #BASE) == BASE then
                local file = read("kindle/" .. r.url:sub(#BASE + 1))
                if not file then return reply(404, "") end
                return reply(200, file)
            end
            if r.url:sub(1, #CLOUD) == CLOUD then
                if (r.headers or {})["x-lexi-token"] ~= "ghp_testtoken_0123456789abcdef" then return reply(401, '{"error":"bad token"}') end
                if r.method == "GET" then
                    local doc = r.url:match("doc=(%w+)")
                    local since = r.url:match("since=([^&]+)")
                    if doc == "jobstatus" then
                        if not r.url:find("after=", 1, true) and job_state.status == "completed" then return reply(200, json.encode({ found = false })) end
                        return reply(200, json.encode(job_state))
                    end
                    if since and since == stamps[doc] then return reply(200, json.encode({ unchanged = true, updatedAt = stamps[doc] })) end
                    if doc == "data" then data_downloads = data_downloads + 1 end
                    return reply(200, json.encode({ content = docs[doc], updatedAt = stamps[doc] }))
                end
                local b = json.decode(body)
                if b.doc == "refill" then
                    if job_running then return reply(200, json.encode({ ok = true, status = 204, running = true, using = "server" })) end
                    return reply(200, json.encode({ ok = github_code == 204, status = github_code, using = "server",
                        message = github_code ~= 204 and "Resource not accessible by integration" or nil }))
                end
                if b.baseUpdatedAt ~= stamps[b.doc] then return reply(409, '{"conflict":true}') end
                docs[b.doc] = b.content
                stamps[b.doc] = "s" .. #requests
                return reply(200, json.encode({ updatedAt = stamps[b.doc] }))
            end
            return nil, "no route"
        end,
    }
end

-- ---- KOReader stand-ins ----
local shown, closed, restart_asked = {}, 0, nil
local scheduled = {}
local UIManager = {
    scheduleIn = function(self, sec, fn) scheduled[#scheduled + 1] = { sec = sec, fn = fn } end,
    show = function(self, w) shown[#shown + 1] = w end,
    close = function(self, w) closed = closed + 1 end,
    forceRePaint = function() end,
    askForRestart = function(self, text) restart_asked = text end,
}
local function widget() return { new = function(cls, o) o = o or {}; o._class = cls; return o end } end
local pin_typed = "1234"
local registered_actions, menus = {}, {}
package.preload["dispatcher"] = function() return { registerAction = function(self, id, t) registered_actions[id] = t end } end
package.preload["ui/uimanager"] = function() return UIManager end
for _, m in ipairs({ "ui/widget/infomessage", "ui/widget/confirmbox", "ui/widget/buttondialog", "ui/widget/textviewer" }) do
    package.preload[m] = widget
end
package.preload["ui/widget/menu"] = function()
    return { new = function(cls, o) o._class = "menu"; o.switchItemTable = function(self, t, it) self.item_table = it end; return o end }
end
local chooser
package.preload["ui/widget/pathchooser"] = function()
    return { new = function(cls, o) o._class = "pathchooser"; chooser = o; return o end }
end
package.preload["ui/widget/spinwidget"] = function()
    return { new = function(cls, o) o._class = "spin"; return o end }
end
local menu_orders = {}
for _, m in ipairs({ "ui/elements/reader_menu_order", "ui/elements/filemanager_menu_order" }) do
    package.preload[m] = function()
        local o = { ["KOMenu:menu_buttons"] = { "filemanager_settings", "setting", "tools", "search", "plus_menu", "main" } }
        menu_orders[m] = o
        return o
    end
end
package.preload["ui/widget/inputdialog"] = function()
    return { new = function(cls, o) o._class = "input"; o.getInputText = function() return pin_typed end; o.onShowKeyboard = function() end; return o end }
end
package.preload["ui/widget/container/widgetcontainer"] = function()
    local C = {}
    C.__index = C
    function C:extend(o) o = o or {}; o.__index = o; return setmetatable(o, { __index = self }) end
    function C:new(args) local obj = setmetatable(args or {}, self); if obj.init then obj:init() end return obj end
    return C
end
local is_online = true
package.preload["ui/network/manager"] = function()
    return { runWhenOnline = function(self, cb) cb() end, isOnline = function() return is_online end }
end
package.preload["datastorage"] = function() return { getDataDir = function() return tmp .. "/koreader" end } end
package.preload["libs/libkoreader-lfs"] = function()
    return {
        mkdir = function(p) return sh("mkdir '" .. p .. "' 2>/dev/null") == 0 end,
        rmdir = function(p) return sh("rmdir '" .. p .. "'") == 0 end,
        attributes = function(p, what)
            if sh("test -d '" .. p .. "'") == 0 then return what == "mode" and "directory" or (what == "size" and 4096 or { mode = "directory" }) end
            local f = io.open(p, "rb")
            if not f then return nil end
            local size = #f:read("*a"); f:close()
            return what == "mode" and "file" or (what == "size" and size or { mode = "file", size = size })
        end,
        dir = function(p)
            local list = {}
            local pipe = io.popen("ls -A '" .. p .. "'")
            for line in pipe:lines() do list[#list + 1] = line end
            pipe:close()
            local i = 0
            return function() i = i + 1; return list[i] end
        end,
    }
end
package.preload["gettext"] = function() return function(s) return s end end
package.preload["socket"] = function() return { gettime = os.time, skip = function(n, ...) return select(n + 1, ...) end } end
package.preload["ltn12"] = function()
    return {
        sink = { table = function(t) return function(chunk) if chunk then t[#t + 1] = chunk end return 1 end end },
        source = { string = function(s) local done = false; return function() if done then return nil end done = true; return s end end },
    }
end
package.preload["socketutil"] = function() return { set_timeout = function() end, reset_timeout = function() end } end
package.preload["json"] = function() return json end
package.preload["ffi/sha2"] = function()
    local function h(cmd) return function(data)
        local p = tmp .. "/h.tmp"; local f = io.open(p, "wb"); f:write(data); f:close()
        return io.popen(cmd .. " '" .. p .. "'"):read("*l"):match("^(%x+)")
    end end
    return { sha256 = h("sha256sum"), md5 = h("md5sum") }
end
local opened = {}
package.preload["apps/reader/readerui"] = function() return { showReader = function(self, p) opened[#opened + 1] = p end } end

local function last() return shown[#shown] end
local function find_button(dlg, text)
    for _, row in ipairs(dlg.buttons or {}) do
        for _, b in ipairs(row) do if b.text and b.text:find(text, 1, true) then return b end end
    end
    return nil
end

-- ---- load the plugin ----
local RusReader = dofile(PLUGIN_DIR .. "/main.lua")
ok(type(RusReader) == "table" and RusReader.name == "rusreader" and RusReader.setupStoryGestures, "main.lua loads the real plugin")

local function fm_ui() return { menu = { registerToMainMenu = function(self, p) menus[#menus + 1] = p end } } end
local fm = RusReader:new{ ui = fm_ui() }

ok(fm.version == VERSION, "the plugin reads its own version", fm.version)
ok(registered_actions.rusreader_continue and registered_actions.rusreader_sync and #menus == 1, "gesture actions and the menu are registered")
ok(read(DATA .. "/local.json") == nil, "lazy: opening KOReader loads and writes nothing for RusReader")
local items = {}
fm:addToMainMenu(items)
local fmo = menu_orders["ui/elements/filemanager_menu_order"]["KOMenu:menu_buttons"]
ok(fmo[#fmo] == "main" and fmo[#fmo - 1] == "rusreader", "menu: RusReader has its own tab, just before the main menu", table.concat(fmo, ","))
local rmo = menu_orders["ui/elements/reader_menu_order"]["KOMenu:menu_buttons"]
ok(rmo[#rmo - 1] == "rusreader", "menu: the tab is in the reader's top bar too")
ok(items.rusreader.icon == "book.opened" and items.rusreader_continue.text == "Continue reading", "menu: the tab has an icon (built-in until KOReader restarts)", items.rusreader.icon)
ok(read(tmp .. "/koreader/icons/rusreader.tab.svg") == read("kindle/rusreader.koplugin/rr_icon.svg"), "the RusReader icon is installed for the next start")
local order = menu_orders["ui/elements/filemanager_menu_order"].rusreader
for _, id in ipairs(order) do if id:sub(1, 1) ~= "-" and not items[id] then ok(false, "menu item " .. id .. " exists") end end
ok(read(DATA .. "/local.json") == nil, "lazy: building the menu loads nothing")

-- ---- first use: PIN, sync, open the first story ----
items.rusreader_continue.callback()
local pin = last()
ok(pin._class == "input" and pin.text_type == "password", "Continue reading asks for the PIN first")
pin_typed = "9999"
find_button(pin, "Unlock").callback()
ok(last().text:find("Wrong PIN.", 1, true) and last().text:find("RR-PIN-01", 1, true), "a wrong PIN is refused with an error code")
pin_typed = " 1234 "
items.rusreader_continue.callback()
find_button(last(), "Unlock").callback()
local localj = json.decode(read(DATA .. "/local.json"))
ok(localj.token == "ghp_testtoken_0123456789abcdef", "the PIN unlocks the vault; only the sync key is kept")
ok(read(DATA .. "/words.json") and read(DATA .. "/reader.json"), "words and stories are saved on the Kindle")
ok(#opened == 1 and opened[1] == DATA .. "/stories/st-1.html", "after the sync the first story opens", opened[1])
local page = read(opened[1])
ok(page and page:find('<a href="rr:1"><span class="n">Кот</span></a>', 1, true) and page:find('<span class="l">книгу</span>', 1, true), "the story page has word links with status styles")
for _, r in ipairs(requests) do
    if r.url:find(CLOUD, 1, true) then ok(r.headers["x-lexi-token"] ~= nil, "cloud requests carry the sync key") break end
end

local function outbox()
    local list = {}
    for line in (read(DATA .. "/events.jsonl") or ""):gmatch("[^\n]+") do list[#list + 1] = json.decode(line) end
    return list
end

-- ---- reading: a KOReader reader instance on the story ----
local link_at = {}   -- x position -> link
local page_links = {}
local function reader_ui(file)
    local ui = fm_ui()
    ui.document = {
        file = file,
        getLinkFromPosition = function(self, pos) return link_at[pos.x] or "" end,
        getWordFromPosition = function(self, pos) return { word = pos.word } end,
        getPageLinks = function() local o = {} for _, n in ipairs(page_links) do o[#o + 1] = { uri = "rr:" .. n } end return o end,
    }
    ui.zones = {}
    ui.registerTouchZones = function(self, z) for _, v in ipairs(z) do self.zones[v.id] = v end end
    ui.reloadDocument = function(self, cb, seamless) ui.reloads = (ui.reloads or 0) + 1 end
    ui.switchDocument = function(self, p) opened[#opened + 1] = p end
    ui.dictionary = { onLookupWord = function(self, w) ui.looked_up = w end }
    return ui
end
local book = RusReader:new{ ui = reader_ui(tmp .. "/some-book.epub") }
ok(book.story == nil and next(book.ui.zones) == nil, "an ordinary book gets no RusReader taps")
local rd = RusReader:new{ ui = reader_ui(opened[1]) }
local ui = rd.ui
ok(rd.story and rd.story.id == "st-1", "the plugin knows the open book is a RusReader story")
local tapz, holdz = ui.zones.rusreader_word_tap, ui.zones.rusreader_word_hold
ok(tapz and holdz, "tap and long-press zones are registered")
local has_link_override = false
for _, o in ipairs(tapz.overrides) do if o == "tap_link" then has_link_override = true end end
ok(has_link_override and holdz.overrides[1] == "readerhighlight_hold", "they come before KOReader's own link tap and highlight menu")

-- tap on кот (new) → learning, popup
link_at[10] = "rr:1"
local r = tapz.handler({ pos = { x = 10, y = 1 } })
local pop = last()
ok(r == true and pop.title and pop.title:find("кот", 1, true) and pop.title:find("cat", 1, true), "tapping a word shows the popup with its meaning", pop.title)
ok(find_button(pop, "✓ Learning") ~= nil, "a new word becomes learning on the first tap; the popup shows it")
ok(#outbox() == 1 and outbox()[1].to == "learning", "the change is appended to the Kindle's outbox file at once")
find_button(pop, "Translate the sentence").callback()
ok(last().text and last().text:find("The cat sees a book.", 1, true), "Translate the sentence shows the English")
find_button(pop, "Known").callback()
ok(ui.reloads == 1, "a status change redraws the story")
ok(read(opened[1]):find('<a href="rr:1">Кот</a>', 1, true) ~= nil, "the redrawn page shows кот as known (no line)")
tapz.handler({ pos = { x = 10, y = 1 } })
ok(find_button(last(), "✓ New") ~= nil, "tapping the same word again cycles its status")
last().tap_close_callback()
ok(ui.reloads == 2, "closing the popup by tapping outside also redraws")
link_at[11] = "rr:3"
tapz.handler({ pos = { x = 11, y = 1 } })
find_button(last(), "Close").callback()
ok(ui.reloads == 2, "closing a popup without a change does not redraw")

-- not this word (домой / дом)
link_at[20] = "rr:6"
tapz.handler({ pos = { x = 20, y = 1 } })
pop = last()
local alt = find_button(pop, "Not this word: дом")
ok(alt ~= nil, "the popup offers the other reading")
alt.callback()
ok(last().title:find("дом", 1, true) == 1, "after 'not this word' the popup shows the other dictionary word")
find_button(last(), "Dictionary").callback()
ok(ui.looked_up == "домой", "Dictionary opens KOReader's dictionary for the word")

ok(tapz.handler({ pos = { x = 999, y = 1 } }) == false, "a tap that is not on a word turns the page as usual")
ok(holdz.handler({ pos = { x = 999, word = "hello" } }) == false, "long press on non-Russian text keeps KOReader's menu")
ok(holdz.handler({ pos = { x = 999, word = "книгу" } }) == true and last().title:find("книга", 1, true), "long press on a Russian word shows the popup")

-- page turns: untapped new words become known
page_links = { 1, 2, 3 }
rd:onPageUpdate(1)
page_links = { 4, 5, 6 }
local n_events = #outbox()
rd:onPageUpdate(2)
local events = outbox()
local auto = {}
for i = n_events + 1, #events do auto[#auto + 1] = events[i].l .. ">" .. events[i].to end
ok(table.concat(auto, ",") == "видеть>known", "turning the page: the untapped new word видеть became known", table.concat(auto, ","))
rd:onPageUpdate(1)
ok(#outbox() == #events, "going back a page changes nothing")

-- ---- flashcards in the book: warm-up at the start, the story's words and the due cards at the end ----
ok(read(opened[1]):find('href="rr:cards:start"', 1, true) and read(opened[1]):find('href="rr:cards:end"', 1, true), "the story page has flashcard links at the start and the end")
local before_cards = #outbox()
link_at[40] = "rr:cards:start"
tapz.handler({ pos = { x = 40, y = 1 } })
local front = last()
ok(front.title and front.title:find("Warm-up", 1, true) and front.title:find("книга", 1, true) and front.title:find("«книгу»", 1, true), "the first warm-up card: a learning word with its sentence", front.title)
find_button(front, "Show the answer").callback()
local back = last()
ok(back.title:find("book", 1, true) and find_button(back, "Again") and find_button(back, "I know it now"), "the answer: meaning and Again / Good / I know it now")
find_button(back, "Good").callback()
local card2 = last()
ok(card2.title:find("2 /", 1, true), "Good moves on to the next card", card2.title)
find_button(card2, "Show the answer").callback()
ok(find_button(last(), "Learn it") and find_button(last(), "I know it"), "a new word's card offers Learn it / I know it")
find_button(last(), "Learn it").callback()
find_button(last(), "Stop").callback()
local cev = {}
for i = before_cards + 1, #outbox() do local e = outbox()[i]; cev[#cev + 1] = e.k .. ":" .. e.l .. ":" .. tostring(e.g or e.to) end
ok(table.concat(cev, ","):find("v:книга:good", 1, true) and #cev == 2, "the answers are in the outbox (a review and a status)", table.concat(cev, ","))
ok(last().text and last().text:find("2 flashcards done", 1, true), "a short summary at the end", last().text)
local quiet_send
for _, sc in ipairs(scheduled) do if sc.sec == 60 then quiet_send = sc.fn end end
ok(quiet_send ~= nil, "changes are sent by themselves a minute later")
local kb_before = docs.kobox and #docs.kobox.ev or 0
quiet_send()
ok(docs.kobox and #docs.kobox.ev > kb_before, "the quiet send put the changes in the cloud outbox", docs.kobox and #docs.kobox.ev)
local due_text = items.rusreader_review.text_func()
ok(due_text:find("Flashcards (", 1, true) and due_text:find("due)", 1, true), "the tab shows how many cards are due", due_text)
items.rusreader_review.sub_item_table_func()[1].callback()
ok(last().title and (last().title:find("Flashcards", 1, true) or last().text), "Flashcards in the tab starts the due cards")

-- finish → next story; the outbox reaches the cloud without downloading the word list again
local downloads = data_downloads
link_at[30] = "rr:next"
tapz.handler({ pos = { x = 30, y = 1 } })
ok(opened[#opened] == DATA .. "/stories/st-2.html", "Finished opens the next story", opened[#opened])
ok(docs.kobox and #docs.kobox.ev >= 6, "the Kindle's changes are in the cloud outbox", docs.kobox and #docs.kobox.ev)
ok(data_downloads == downloads, "the quick sync after a story does not download the word list")
local has_done = false
for _, e in ipairs(docs.kobox.ev) do if e.k == "d" and e.sid == "st-1" then has_done = true end end
ok(has_done, "finishing the story is in the outbox too")
-- the last story → offer to make more (a refill was already asked quietly: fewer stories than the buffer)
local rd2 = RusReader:new{ ui = reader_ui(opened[#opened]) }
local before_refills = 0
for _, q in ipairs(requests) do if q.body and q.body:find('"refill"', 1, true) then before_refills = before_refills + 1 end end
ok(before_refills == 1, "finishing a story with few left asks for more stories quietly", before_refills)
link_at[30] = "rr:next"
rd2.ui.zones.rusreader_word_tap.handler({ pos = { x = 30, y = 1 } })
ok(last().ok_text == "Make a story", "after the last story it offers to make a story")
last().ok_callback()
local refill_posts = 0
local sample
for _, r in ipairs(requests) do if r.body and r.body:find('"refill"', 1, true) then refill_posts = refill_posts + 1; sample = r end end
ok(refill_posts == 1 and sample.url == CLOUD and sample.headers["x-lexi-token"], "finishing the story asked the cloud function once, which starts the story job")
ok(last().text:find("Making your story", 1, true) and last().dismiss_callback, "Make a story now (a job was already started) goes back to its progress box, starting nothing new")
local function run_poll()   -- the plugin always keeps exactly one next check scheduled
    local t = table.remove(scheduled)
    ok(t ~= nil, "a next check is scheduled")
    if t then t.fn() end
end
local polls_before = 0
for _, r in ipairs(requests) do if r.url:find("doc=jobstatus", 1, true) then polls_before = polls_before + 1 end end
job_state = { found = true, status = "queued" }
run_poll()
ok(last().text:find("Waiting for GitHub", 1, true), "progress: waiting for GitHub", last().text)
local jq = requests[#requests]
ok(jq.url:find("doc=jobstatus", 1, true) and jq.url:find("after=2", 1, true), "progress asks the cloud for the job's state since it was asked for")
job_state = { found = true, status = "in_progress", step = "Install Playwright", done = 4, total = 10 }
run_poll()
ok(last().text:find("Installing the tools", 1, true) and last().text:find("Step 4 of 10", 1, true) and last().text:find("%d:%d%d"), "progress: the step, step count and elapsed time", last().text)
job_state = { found = true, status = "in_progress", step = "Refill the reader's story buffer", done = 8, total = 12,
    progress = { stage = "Proofreading: the AI rereads the story like an editor", story = 1, of = 2, attempt = 1, attempts = 3, ageSeconds = 4,
                 log = { { t = 2, text = "Unlocking your keys" }, { t = 9, text = "The AI is writing the story" } } } }
run_poll()
ok(last().text:find("Story 1 of 2", 1, true) and last().text:find("Proofreading", 1, true) and last().text:find("✓ The AI is writing the story", 1, true) and last().text:find("last news 4 s ago", 1, true),
    "progress: what the job is doing now, what it finished, and when it last reported", last().text)
job_state.progress.ageSeconds = 150
run_poll()
ok(last().text:find("No news for a while", 1, true), "progress: a silent job is flagged, not hidden")
local box = last()
local n_shown = #shown
box.dismiss_callback()   -- you tap the box away
job_state = { found = true, status = "in_progress", step = "Refill the reader's story buffer", done = 9, total = 10 }
run_poll()
ok(#shown == n_shown, "hidden: the checks go on without showing the box again")
-- the story arrives
table.insert(docs.reader.stories, { id = "st-3", createdAt = "2026-12-12T03:00:00Z", title = "Новый", s = { { ru = "Кот.", en = "Cat." } }, f = {} })
stamps.reader = "r-new"
job_state = { found = true, id = 77, status = "completed", conclusion = "success", story = "success", done = 10, total = 10 }
local sched_before = #scheduled
run_poll()
ok(last().ok_text == "Read it now" and last().text:find("Новый", 1, true), "when the story is ready it says so and offers to open it", last().text)
ok(#scheduled == sched_before - 1, "finished: no more checks")
last().ok_callback()
ok(opened[#opened] == DATA .. "/stories/st-3.html", "Read it now opens the new story", opened[#opened])
-- the job cannot unlock the keys (VAULT_PIN missing on GitHub)
items.rusreader_make.callback()
job_state = { found = true, id = 78, status = "completed", conclusion = "success", story = "skipped" }
run_poll()
ok(last().text:find("RR-GH-PIN", 1, true) and last().text:find("VAULT_PIN", 1, true), "a job that skipped the story step gives RR-GH-PIN with the fix")
-- the job fails
items.rusreader_make.callback()
job_state = { found = true, id = 79, status = "completed", conclusion = "failure" }
run_poll()
ok(last().text:find("RR-GH-JOB", 1, true) and last().text:find("79", 1, true), "a failed job gives RR-GH-JOB with the run number")
-- a job is already running (started by the 20-minute clock, or before KOReader restarted): go back to it, start nothing
local function count_refills() local n = 0 for _, r in ipairs(requests) do if r.body and r.body:find('"refill"', 1, true) then n = n + 1 end end return n end
job_running = true
job_state = { found = true, id = 80, status = "in_progress", step = "Refill the reader's story buffer", done = 8, total = 12, runAge = 125,
    createdAt = "2026-12-12T05:11:08Z",
    progress = { stage = "The AI is writing the story", story = 1, of = 2, attempt = 1, attempts = 3, ageSeconds = 3, log = {} } }
local refills = count_refills()
items.rusreader_make.callback()
ok(count_refills() == refills, "a job already running: no new job is started")
ok(last().text:find("Making your story", 1, true) and last().text:find("The AI is writing the story", 1, true) and last().text:find("2:05", 1, true),
    "it shows that job's real stage and how long it has really been running, at once", last().text)
ok(items.rusreader_make.text_func() == "Story is being made: show progress", "the menu entry says so while a story is being made")
last().dismiss_callback()   -- hide it, then ask again
local hidden_shown = #shown
items.rusreader_make.callback()
ok(#shown == hidden_shown + 1 and last().text:find("The AI is writing the story", 1, true) and count_refills() == refills, "tapping again brings the same box back, still nothing new started")
job_state = { found = true, id = 80, status = "completed", conclusion = "success", story = "success", runAge = 400 }
run_poll()
job_running = false
ok(items.rusreader_make.text_func() == "Make a story now", "when the job ends the entry is Make a story now again")
-- KOReader restarted while a job ran: the plugin forgot it, asks the cloud, and still attaches
do
    job_running = true
    job_state = { found = true, id = 81, status = "in_progress", step = "Install Playwright", done = 4, total = 12, runAge = 40, createdAt = "2026-12-12T06:00:00Z" }
    local r0 = count_refills()
    items.rusreader_make.callback()
    ok(count_refills() == r0 and last().text:find("Installing the tools", 1, true) and last().text:find("0:40", 1, true), "after a restart: attaches to the running job, shows its age", last().text)
    job_state = { found = true, id = 81, status = "completed", conclusion = "success", story = "success", runAge = 300 }
    run_poll()
    job_running = false
end
-- GitHub refuses: an error code with the fix
github_code = 403
items.rusreader_make.callback()
ok(last().text:find("RR-GH-403", 1, true) and last().text:find("GITHUB_DISPATCH_TOKEN", 1, true), "GitHub refusing gives RR-GH-403 and what to do")
github_code = 204

-- offline: changes wait on the Kindle
is_online = false
local before_req = #requests
local rd3 = RusReader:new{ ui = reader_ui(DATA .. "/stories/st-1.html") }
rd3.ui.zones.rusreader_word_tap.handler({ pos = { x = 10, y = 1 } })
ok(#requests == before_req, "offline: nothing is sent, the change waits in the outbox")
is_online = true

-- ---- settings: the website's, synced both ways ----
-- ---- a story opened from the bookshelf or history (a full path, spelled differently) ----
local shelf = RusReader:new{ ui = reader_ui(tmp .. "/koreader/./rusreader//stories/st-2.html") }
ok(shelf.story and shelf.story.id == "st-2" and shelf.ui.zones.rusreader_word_tap, "a story opened from the bookshelf works like one opened from RusReader")
write(DATA .. "/stories/st-2.html", "old page")
shelf.ui.reloads = 0
shelf:onReaderReady()
ok(shelf.ui.reloads == 1 and read(DATA .. "/stories/st-2.html"):find("rr:1", 1, true), "an out-of-date story file is brought up to date when opened")
shelf:onReaderReady()
ok(shelf.ui.reloads == 1, "an up-to-date one is left alone")

-- ---- the story list: unread / read / all, by date, tags ----
items.rusreader_stories.callback()
local list = last()
ok(list._class == "menu" and list.title == "RusReader stories", "Stories opens a list")
local function list_texts() local t = {} for _, it in ipairs(list.item_table) do t[#t + 1] = it.text end return table.concat(t, " | ") end
ok(list.item_table[1].text:find("Unread", 1, true) and not list_texts():find("Кот и книга", 1, true) and list_texts():find("Новый", 1, true), "it starts with the unread stories", list_texts())
list.item_table[1].callback()
find_button(last(), "All").callback()
ok(list_texts():find("✓ Кот и книга", 1, true) and list.item_table[3].text:find("✓ Второй", 1, true) and list.item_table[3].mandatory == "12 Dec", "all stories, newest first, read ones ticked, with dates", list_texts())
list.item_table[1].callback()
find_button(last(), "Oldest first").callback()
ok(list.item_table[2].text:find("Кот и книга", 1, true), "oldest first")
list.item_table[2].hold_callback()
local acts = last()
ok(acts.title:find("No tags yet", 1, true) and find_button(acts, "New tag..."), "hold a story: its tags and New tag...")
find_button(acts, "New tag...").callback()
pin_typed = "  Кафе "
find_button(last(), "Add").callback()
ok(last().title:find("#кафе", 1, true), "the new tag is on the story", last().title)
local has_t = false
for _, e in ipairs(outbox()) do if e.k == "t" and e.sid == "st-1" and e.tags[1] == "кафе" then has_t = true end end
ok(has_t, "tags go to the outbox (synced to the website)")
ok(list_texts():find("#кафе", 1, true), "the list shows the tag")
list.item_table[1].callback()
local opts = last()
ok(find_button(opts, "#кафе (1)"), "the list can be shown by tag")
find_button(opts, "#кафе (1)").callback()
ok(#list.item_table == 2 and list.item_table[2].text:find("Кот и книга", 1, true), "by tag: only the tagged story")
local n_open = #opened
list.item_table[2].callback()
ok(#opened == n_open + 1 and opened[#opened]:find("st-1.html", 1, true), "tapping a story opens it")

-- ---- About Rus Reader: the project handbook opens as a book, from a copy outside the plugin folder ----
ok(items.rusreader_about and items.rusreader_about.text == "About Rus Reader", "the tab has About Rus Reader")
local n_about = #opened
items.rusreader_about.callback()
ok(#opened == n_about + 1 and opened[#opened] == DATA .. "/about_rus_reader.html", "About Rus Reader opens the handbook", opened[#opened])
local about = read(DATA .. "/about_rus_reader.html")
ok(about and about == read("kindle/rusreader.koplugin/about_rus_reader.html"), "the handbook is copied out of the plugin folder, so its reading position survives updates")
ok(about and about:find("<title>About Rus Reader</title>", 1, true) and about:find('href="#s-18-the-kindle-plugin-koreader"', 1, true), "the handbook has its title and a contents list linking to its parts")
local hb = RusReader:new{ ui = reader_ui(DATA .. "/about_rus_reader.html") }
ok(not hb.story and not (hb.ui.zones and hb.ui.zones.rusreader_word_tap), "the handbook is not a story: KOReader's own taps work in it")
os.rename(PLUGIN_DIR .. "/about_rus_reader.html", PLUGIN_DIR .. "/about_rus_reader.html.away")
items.rusreader_about.callback()
ok(last().text and last().text:find("RR-DOC-01", 1, true), "a missing handbook gives RR-DOC-01", last().text)
os.rename(PLUGIN_DIR .. "/about_rus_reader.html.away", PLUGIN_DIR .. "/about_rus_reader.html")

-- ---- KindleStack: notes, flashcards and newsletters, on the Kindle ----
ok(items.rusreader_stack and items.rusreader_stack.text:find("KindleStack", 1, true), "the tab has a KindleStack entry")
local ks = items.rusreader_stack.sub_item_table_func()
ok(#ks == 9 and ks[1].text_func():find("Sync notes and flashcards", 1, true) and ks[2].text_func():find("Review flashcards (0 due)", 1, true), "KindleStack menu: sync notes, review, deck, newsletters, sync everything, mail account, auto, remove, folders", #ks)
local folders = ks[9].sub_item_table_func()
ok(#folders == 2 and folders[1].text_func():find("Newsletters", 1, true) and folders[2].text_func():find("Flashcard deck book", 1, true), "folders for newsletters and the deck are shown (notes are not a book any more)")
folders[2].callback()
ok(chooser and chooser.select_directory, "choosing the deck folder opens a folder chooser")
sh("mkdir -p '" .. tmp .. "/books/Deck'")
chooser.onConfirm(tmp .. "/books/Deck")
ok(folders[2].text_func():find(tmp .. "/books/Deck", 1, true), "the chosen deck folder is used", folders[2].text_func())
folders[2].hold_callback()
ok(not folders[2].text_func():find("/books/Deck", 1, true), "holding it goes back to the standard folder")
-- one tap from the tab: notes, Kindle flashcards, newsletters; and gestures for each
ok(items.rusreader_stack_notes and items.rusreader_stack_review and items.rusreader_stack_news, "the tab has Notes, Kindle flashcards and Newsletters at the top level")
ok(registered_actions.rusreader_stack_notes and registered_actions.rusreader_stack_review and registered_actions.rusreader_stack_news, "each can be put on a gesture")
items.rusreader_stack_notes.callback()
local nl = last()
ok(nl._class == "menu" and nl.title == "Notes by task" and nl.item_table[1].text:find("Write a new note", 1, true) and nl.item_table[2].text == "Search notes",
    "the notes browser opens full screen: write, search, then the notes by task", nl.item_table and nl.item_table[1] and nl.item_table[1].text)
pin_typed = "Shopping"
nl.item_table[1].callback()            -- title
last().buttons[1][2].callback()
pin_typed = "Milk and eggs"
last().buttons[1][2].callback()        -- text
local data = json.decode(read(DATA .. "/stack_data.json"))
local wrote
for id, n in pairs(data.notes) do if n.b == "Shopping" and n.t == "Milk and eggs" and n.k == "a" then wrote = id end end
ok(wrote, "a note written on the Kindle is saved", wrote)
local list = last()
local loose
for _i, it in ipairs(list.item_table or {}) do if it.text == "Notes not on a task" then loose = it end end
ok(list._class == "menu" and loose and loose.mandatory == "1", "the new note is under Notes not on a task", loose and loose.mandatory)
loose.callback()
local again = last()
ok(again._class == "menu" and again.item_table[1].text:find("Write a note here", 1, true) and again.item_table[2] and again.item_table[2].text == "Shopping", "the group lists it", again.item_table[2] and again.item_table[2].text)
again.item_table[2].callback()
local view = last()
ok(view.title == "Shopping" and view.text == "Milk and eggs" and view.buttons_table, "a note opens full screen with Edit, Rename, Delete", view.title)
pin_typed = "Milk, eggs, bread"
view.buttons_table[1][1].callback()   -- Edit
last().buttons[1][2].callback()
data = json.decode(read(DATA .. "/stack_data.json"))
ok(data.notes[wrote].t == "Milk, eggs, bread", "editing it saves the new text")
local v2 = last()
v2.buttons_table[1][3].callback()     -- Delete
last().ok_callback()
data = json.decode(read(DATA .. "/stack_data.json"))
ok(data.notes[wrote].x == true, "deleting it leaves a tombstone for the other apps")
-- the formatted viewer (KOReader's HTML widget): Markdown shown as HTML, and a [[link]] opens the other note
do
    local html_seen
    local function cls(name) return { extend = function(base, o) o = o or {}; o._class = name; o.new = function(c, x) x = x or {}; for k, v in pairs(c) do if x[k] == nil and k ~= "new" then x[k] = v end end; x._class = name; return x end; return o end,
        new = function(c, x) x = x or {}; x._class = name; return x end } end
    local stubs = {
        ["device"] = function() return { screen = { getWidth = function() return 600 end, getHeight = function() return 800 end, scaleBySize = function(_, n) return n end },
            hasKeys = function() return false end, input = { group = {} } } end,
        ["ui/geometry"] = function() return { new = function(_, g) return g end } end,
        ["ui/widget/container/inputcontainer"] = function() return cls("html") end,
        ["ui/widget/container/framecontainer"] = function() return cls("frame") end,
        ["ui/widget/verticalgroup"] = function() return cls("vgroup") end,
        ["ui/widget/scrollhtmlwidget"] = function() return { new = function(_, o) html_seen = o; return o end } end,
        ["ui/widget/buttontable"] = function() return { new = function(_, o) o.getSize = function() return { h = 60 } end; return o end } end,
        ["ui/widget/titlebar"] = function() return { new = function(_, o) o.getHeight = function() return 50 end; return o end } end,
        ["ffi/blitbuffer"] = function() return { COLOR_WHITE = 0 } end,
    }
    for k, f in pairs(stubs) do package.loaded[k] = nil; package.preload[k] = f end
    local function write_one(title, text)
        items.rusreader_stack_notes.callback()
        pin_typed = title; last().item_table[1].callback(); last().buttons[1][2].callback()
        pin_typed = text; last().buttons[1][2].callback()
    end
    write_one("Target", "# Here")
    write_one("Start", "**Bold** and [[Target]]")
    items.rusreader_stack_notes.callback()
    local loose_item
    for _i, it in ipairs(last().item_table or {}) do if it.text == "Notes not on a task" then loose_item = it end end
    ok(loose_item and loose_item.mandatory == "2", "both notes are listed", loose_item and loose_item.mandatory)
    loose_item.callback()
    local grp = last()
    local start_item
    for _i, it in ipairs(grp.item_table) do if it.text == "Start" then start_item = it end end
    ok(grp.item_table[1].text:find("Write a note here", 1, true) and start_item, "the group lists them, with Write a note here first")
    start_item.callback()
    ok(last()._class == "html" and html_seen and html_seen.html_body:find("<b>Bold</b>", 1, true) and html_seen.html_body:find('href="note:k:a:', 1, true),
        "a note opens formatted, with its [[link]] ready to tap", html_seen and html_seen.html_body)
    local target_id = html_seen.html_body:match('href="note:([^"]+)"')
    html_seen.html_link_tapped_callback({ uri = "note:" .. target_id })
    ok(last()._class == "html" and html_seen.html_body:find("<h1>Here</h1>", 1, true), "tapping the link opens the linked note", html_seen.html_body)
    pin_typed = "1234"
    for k in pairs(stubs) do package.loaded[k] = nil; package.preload[k] = nil end
end
pin_typed = "1234"
items.rusreader_stack_news.callback()
ok(last()._class == "menu" and last().item_table[1].text:find("No newsletters yet", 1, true), "the newsletter browser opens (empty for now)")
ok(ks[6].text_func():find("not set", 1, true) and ks[7].text_func():find("on", 1, true) and ks[8].enabled_func() == false, "no mail account yet: it says so, and Remove is greyed out")
local shown_before = #shown
ks[4].callback()
local texts = {}
for i = shown_before + 1, #shown do texts[#texts + 1] = tostring(shown[i].text or shown[i].title or "") end
ok(table.concat(texts, "|"):find("RR-STACK-01", 1, true), "fetching newsletters before a mail account is set gives RR-STACK-01", table.concat(texts, "|"):sub(1, 200))
ks[1].callback()
ok(last().text and last().text:find("RR-STACK-02", 1, true) or (last().text and last().text:find("clippings", 1, true)), "syncing notes with no My Clippings file says what is missing", last().text and last().text:sub(1, 120))

-- ---- the story folder ----
local more = items.rusreader_set_more.sub_item_table
local folder_item = more[3]
ok(folder_item.text_func():find("rusreader/stories", 1, true), "the story folder is shown", folder_item.text_func())
folder_item.callback()
ok(chooser and chooser.select_directory, "a folder chooser opens")
sh("mkdir -p '" .. tmp .. "/books/Russian'")
chooser.onConfirm(tmp .. "/books/Russian")
ok(read(tmp .. "/books/Russian/st-1.html") and not read(DATA .. "/stories/st-1.html"), "the story files moved to the chosen folder")
local moved = RusReader:new{ ui = reader_ui(tmp .. "/books/Russian/st-1.html") }
ok(moved.story and moved.story.id == "st-1", "stories in the chosen folder work")
ok(RusReader:new{ ui = reader_ui(tmp .. "/books/other.html") }.story == nil, "other books there are not taken for stories")
ok(more[4].enabled_func() == true, "the standard folder can be chosen again")
more[4].callback()
ok(read(DATA .. "/stories/st-1.html") and not read(tmp .. "/books/Russian/st-1.html"), "back to the standard folder")
pin_typed = " 1234 "

-- ---- flashcard modes ----
local fsub = items.rusreader_review.sub_item_table_func()
ok(#fsub == 4 and fsub[2].text_func():find("Test my learning words", 1, true) and fsub[3].text_func():find("Review known words", 1, true), "flashcards: all due, learning test, known review, how it works")
fsub[4].callback()
ok(last().text:find("Known words come back", 1, true), "how flashcards work is explained")
local reader_set = items.rusreader_set_reader.sub_item_table_func()
local auto_item
for _, it in ipairs(reader_set) do if it.checked_func then auto_item = it end end
ok(auto_item and auto_item.checked_func() == true, "setting: untapped words become known (the website's value)")
auto_item.callback({ updateItems = function() end })
ok(auto_item.checked_func() == false, "it can be turned off on the Kindle")
local function sent_setting(key, v)
    for _, e in ipairs(docs.kobox.ev) do if e.k == "r" and e.key == key and e.v == v then return true end end
    return false
end
ok(sent_setting("readerAutoKnown", false), "the change goes to the website at once (online)")
auto_item.callback()
local story_set = items.rusreader_set_story.sub_item_table_func()
ok(story_set[2].text_func() == "Story length (words): 250", "settings show their values", story_set[2].text_func())
story_set[2].callback()
local spin = last()
ok(spin._class == "spin" and spin.value == 250 and spin.value_min == 50 and spin.value_max == 1500 and spin.value_step == 50, "a number opens a spinner with the website's limits")
spin.callback({ value = 400 })
ok(story_set[2].text_func() == "Story length (words): 400" and sent_setting("storyLengthWords", 400), "the new value shows and is sent")
local effort = story_set[4].sub_item_table
effort[4].callback()
ok(effort[4].checked_func() and story_set[4].text_func() == "AI effort: High", "a choice is a list of options")
story_set[3].callback()
pin_typed = "space travel"
find_button(last(), "Save").callback()
ok(story_set[3].text_func() == "Topic: space travel", "the topic is typed in")
pin_typed = "1234"
local more = items.rusreader_set_more.sub_item_table
ok(#more[1].sub_item_table_func() == 4 and #more[2].sub_item_table_func() == 3, "fine-tuning and learning settings are there too")
-- the website changes a setting: the Kindle shows it after a sync
docs.data.rules.storyLengthWords = 700
docs.data.kindleApplied = {}
for _, e in ipairs(docs.kobox.ev) do docs.data.kindleApplied[e.id] = "2026-12-12T05:00:00Z" end
stamps.data = "d2"
items.rusreader_sync.callback()
ok(last().text:find("Synced.", 1, true), "Sync now reports the result", last().text)
ok(story_set[2].text_func() == "Story length (words): 700", "a setting changed on the website shows on the Kindle", story_set[2].text_func())
local downloads2 = data_downloads
items.rusreader_sync.callback()
ok(data_downloads == downloads2, "syncing again does not download the unchanged word list")

-- log
local helpm = items.rusreader_help.sub_item_table
helpm[3].callback()
ok(last().text:find("story opened", 1, true) and last().text:find("ms", 1, true) and last().text:find("HTTP 200", 1, true), "Show log shows what happened, with timings")
helpm[4].callback()
ok(docs.klog and docs.klog.version == VERSION and #docs.klog.log > 3 and docs.klog.env.plugin == VERSION, "Send log puts the log and the setup in the cloud (klog)")
ok((read(DATA .. "/rusreader.log") or ""):find("RR-PIN-01", 1, true), "errors are written to the log file")

-- a bad sync key: RR-SYNC-401, and the plugin asks for the PIN again next time
docs.kobox = nil
local saved_token
do
    local l = json.decode(read(DATA .. "/local.json"))
    saved_token = l.token
end
local real_preload = package.loaded["ssl.https"].request
package.loaded["ssl.https"].request = function(rq)
    rq.headers["x-lexi-token"] = "wrong"
    return real_preload(rq)
end
items.rusreader_sync.callback()
ok(last().text:find("RR-SYNC-401", 1, true), "a refused sync key shows RR-SYNC-401")
ok(json.decode(read(DATA .. "/local.json")).token == nil, "and the key is forgotten, so the PIN is asked again")
package.loaded["ssl.https"].request = real_preload

-- without KOReader's menu order tables: one entry in the tools tab
do
    package.loaded["ui/elements/reader_menu_order"] = nil
    package.loaded["ui/elements/filemanager_menu_order"] = nil
    local p1, p2 = package.preload["ui/elements/reader_menu_order"], package.preload["ui/elements/filemanager_menu_order"]
    package.preload["ui/elements/reader_menu_order"] = function() error("not here") end
    package.preload["ui/elements/filemanager_menu_order"] = function() error("not here") end
    local fallback = {}
    fm:addToMainMenu(fallback)
    ok(fallback.rusreader.sorting_hint == "tools" and fallback.rusreader.sub_item_table[1].text:find("Notes", 1, true), "fallback: an entry in the tools tab, KindleStack notes first")
    package.preload["ui/elements/reader_menu_order"], package.preload["ui/elements/filemanager_menu_order"] = p1, p2
end

-- ---- updates ----
pin_typed = "1234"
helpm[1].callback()
ok(last().text and last().text:find("up to date"), "check for updates: up to date")
local old = RusReader:new{ ui = fm_ui() }
old.version = "0.0.1"
old:checkForUpdates()
local confirm = last()
ok(confirm.ok_callback ~= nil, "an older version is offered the update")
confirm.ok_callback()
ok(restart_asked and restart_asked:match("Restart KOReader"), "after the update KOReader is asked to restart")
ok(read(DATA .. "/previous/main.lua") ~= nil and read(PLUGIN_DIR .. "/main.lua") == read("kindle/rusreader.koplugin/main.lua"), "installed files are the published ones, the old version kept outside the plugins folder")
ok(read(PLUGIN_DIR .. "/rr_vault.lua") == read("kindle/rusreader.koplugin/rr_vault.lua"), "the update brings the real vault")
restart_asked = nil
old:rollback()
ok(restart_asked ~= nil, "rollback goes through the menu action")

-- ---- the safe starter: if the real plugin cannot load, the menu still offers a working repair ----
do
    local saved = package.preload["ui/widget/textviewer"]
    package.preload["ui/widget/textviewer"] = function() error("module 'ui/widget/textviewer' not found") end
    package.loaded["ui/widget/textviewer"] = nil
    local Safe = dofile(PLUGIN_DIR .. "/main.lua")
    ok(type(Safe) == "table" and Safe.name == "rusreader" and not Safe.setupStoryGestures, "a failing real plugin falls back to the safe starter")
    local sp = Safe:new{ ui = fm_ui() }
    local sitems = {}
    sp:addToMainMenu(sitems)
    local ssub = sitems.rusreader.sub_item_table
    ok(sitems.rusreader.text:match("needs repair") and #ssub == 2, "the safe starter has a repair entry and an error entry")
    ssub[2].callback()
    ok(last().text:match("textviewer"), "'What went wrong' shows the real error")
    write(PLUGIN_DIR .. "/rr_main.lua", "this is broken (")
    restart_asked = nil
    ssub[1].callback()
    ok(restart_asked and restart_asked:match("repaired"), "repair downloads the latest version and asks for a restart")
    ok(read(PLUGIN_DIR .. "/rr_main.lua") == read("kindle/rusreader.koplugin/rr_main.lua"), "the broken file was replaced by the published one")
    package.preload["ui/widget/textviewer"] = saved
    package.loaded["ui/widget/textviewer"] = nil
end

sh("rm -rf '" .. tmp .. "'")
if failed > 0 then print(failed .. " smoke check(s) FAILED"); os.exit(1) end
print("All plugin smoke checks passed")
