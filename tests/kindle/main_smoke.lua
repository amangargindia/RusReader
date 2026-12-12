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
local GITHUB = "https://api.github.com/repos/amangargindia/RusReader/actions/workflows/daily_kindle.yml/dispatches"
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
                    return reply(200, json.encode({ content = docs[doc], updatedAt = stamps[doc] }))
                end
                local b = json.decode(body)
                if b.baseUpdatedAt ~= stamps[b.doc] then return reply(409, '{"conflict":true}') end
                docs[b.doc] = b.content
                stamps[b.doc] = "s" .. #requests
                return reply(200, json.encode({ updatedAt = stamps[b.doc] }))
            end
            if r.url == GITHUB then return reply(github_code, "") end
            return nil, "no route"
        end,
    }
end

-- ---- KOReader stand-ins ----
local shown, closed, restart_asked = {}, 0, nil
local UIManager = {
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
local items = {}
fm:addToMainMenu(items)
local sub = items.rusreader.sub_item_table
ok(items.rusreader.sorting_hint == "tools" and sub[1].text == "Continue reading" and #sub == 6, "menu: in the tools tab, Continue reading first")

-- ---- first use: PIN, sync, open the first story ----
sub[1].callback()
local pin = last()
ok(pin._class == "input" and pin.text_type == "password", "Continue reading asks for the PIN first")
pin_typed = "9999"
find_button(pin, "Unlock").callback()
ok(last().text == "Wrong PIN.", "a wrong PIN is refused")
pin_typed = "1234"
sub[1].callback()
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
ok(#json.decode(read(DATA .. "/local.json")).events == 1, "the change is saved on the Kindle at once")
-- the sentence translation and the dictionary
find_button(pop, "Translate the sentence").callback()
ok(last().text and last().text:find("The cat sees a book.", 1, true), "Translate the sentence shows the English")
-- choose Known: popup closes, the page is redrawn
find_button(pop, "Known").callback()
ok(ui.reloads == 1, "a status change redraws the story")
ok(read(opened[1]):find('<a href="rr:1">Кот</a>', 1, true) ~= nil, "the redrawn page shows кот as known (no line)")
-- tapping the same word again cycles known → new
tapz.handler({ pos = { x = 10, y = 1 } })
ok(find_button(last(), "✓ New") ~= nil, "tapping the same word again cycles its status")
last().tap_close_callback()
ok(ui.reloads == 2, "closing the popup by tapping outside also redraws")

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

-- taps that are not on a word go to KOReader
ok(tapz.handler({ pos = { x = 999, y = 1 } }) == false, "a tap that is not on a word turns the page as usual")
-- long press
ok(holdz.handler({ pos = { x = 999, word = "hello" } }) == false, "long press on non-Russian text keeps KOReader's menu")
ok(holdz.handler({ pos = { x = 999, word = "книгу" } }) == true and last().title:find("книга", 1, true), "long press on a Russian word shows the popup")

-- page turns: untapped new words become known
page_links = { 1, 2, 3 }
rd:onPageUpdate(1)
page_links = { 4, 5, 6 }
local n_events = #json.decode(read(DATA .. "/local.json")).events
rd:onPageUpdate(2)
local events = json.decode(read(DATA .. "/local.json")).events
local auto = {}
for i = n_events + 1, #events do auto[#auto + 1] = events[i].l .. ">" .. events[i].to end
ok(table.concat(auto, ",") == "видеть>known", "turning the page: the untapped new word видеть became known", table.concat(auto, ","))
rd:onPageUpdate(1)
ok(#json.decode(read(DATA .. "/local.json")).events == #events, "going back a page changes nothing")

-- finish → next story; the outbox reaches the cloud
link_at[30] = "rr:next"
tapz.handler({ pos = { x = 30, y = 1 } })
ok(opened[#opened] == DATA .. "/stories/st-2.html", "Finished opens the next story", opened[#opened])
ok(docs.kobox and #docs.kobox.ev >= 6, "the Kindle's changes are in the cloud outbox", docs.kobox and #docs.kobox.ev)
local has_done = false
for _, e in ipairs(docs.kobox.ev) do if e.k == "d" and e.sid == "st-1" then has_done = true end end
ok(has_done, "finishing the story is in the outbox too")
-- the last story → offer to make more
local rd2 = RusReader:new{ ui = reader_ui(opened[#opened]) }
link_at[30] = "rr:next"
rd2.ui.zones.rusreader_word_tap.handler({ pos = { x = 30, y = 1 } })
ok(last().ok_text == "Make stories", "after the last story it offers to ask GitHub for more")
last().ok_callback()
local gh = requests[#requests]
ok(gh.url == GITHUB and gh.headers.Authorization == "Bearer ghp_testtoken_0123456789abcdef" and json.decode(gh.body).inputs.refill == "true", "Make stories asks GitHub to run the story job")
ok(last().text:find("GitHub is writing", 1, true), "and says so")

-- offline: changes wait on the Kindle
is_online = false
local before_req = #requests
local rd3 = RusReader:new{ ui = reader_ui(DATA .. "/stories/st-1.html") }
rd3.ui.zones.rusreader_word_tap.handler({ pos = { x = 10, y = 1 } })
ok(#requests == before_req, "offline: nothing is sent, the change waits in the outbox")
is_online = true

-- the story list, settings, log
local items2 = {}
fm:addToMainMenu(items2)
local s2 = items2.rusreader.sub_item_table
s2[2].callback()
ok(last().title == "RusReader stories" and find_button(last(), "Read again: Кот и книга"), "the story list offers finished stories to read again")
local settings = s2[5].sub_item_table
ok(settings[1].checked_func() == true, "setting: untapped words become known (from the website's setting)")
settings[1].callback()
ok(settings[1].checked_func() == false, "it can be turned off on the Kindle")
settings[1].callback()
local helpm = s2[6].sub_item_table
helpm[3].callback()
ok(last().text:find("synced", 1, true) or last().text:find("story opened", 1, true), "Show log shows what happened")
helpm[4].callback()
ok(docs.klog and docs.klog.version == VERSION and #docs.klog.log > 3, "Send log puts the log in the cloud (klog)")
s2[3].callback()
ok(last().text:find("Synced.", 1, true), "Sync now reports the result", last().text)

-- ---- updates ----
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
