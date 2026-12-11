-- Smoke test: loads kindle/rusreader.koplugin/main.lua against stand-ins for KOReader's modules and drives
-- the hooks and menu the way KOReader would. It cannot prove KOReader's real behaviour (that is what the
-- plugin's own test menu is for on the Kindle), but it catches typos, wrong arguments and crashes.
package.path = "tests/kindle/?.lua;" .. package.path
local json = require("minijson")

local failed = 0
local function ok(cond, label, extra)
    print((cond and "✓ " or "✗ ") .. label .. (extra and (" — " .. tostring(extra)) or ""))
    if not cond then failed = failed + 1 end
end
local function sh(c) return os.execute(c) end
local function read(p) local f = io.open(p, "rb"); if not f then return nil end local s = f:read("*a"); f:close(); return s end

local tmp = io.popen("mktemp -d"):read("*l")
sh("mkdir -p '" .. tmp .. "/koreader/plugins' && cp -r kindle/rusreader.koplugin '" .. tmp .. "/koreader/plugins/'")
local PLUGIN_DIR = tmp .. "/koreader/plugins/rusreader.koplugin"
local BASE = "https://amangargindia.github.io/RusReader/kindle/"

-- ---- stand-ins ----
local shown, closed, restart_asked = {}, 0, nil
local UIManager = {
    show = function(self, w) shown[#shown + 1] = w end,
    close = function(self, w) closed = closed + 1 end,
    forceRePaint = function() end,
    askForRestart = function(self, text) restart_asked = text end,
}
local function widget() return { new = function(cls, o) o = o or {}; o._class = cls; return o end } end
local registered_actions, menus = {}, {}
package.preload["dispatcher"] = function() return { registerAction = function(self, id, t) registered_actions[id] = t end } end
package.preload["ui/uimanager"] = function() return UIManager end
for _, m in ipairs({ "ui/widget/infomessage", "ui/widget/confirmbox", "ui/widget/buttondialog", "ui/widget/textviewer" }) do
    package.preload[m] = widget
end
package.preload["ui/widget/container/widgetcontainer"] = function()
    local C = {}
    C.__index = C
    function C:extend(o)
        o = o or {}
        o.__index = o
        return setmetatable(o, { __index = self })
    end
    function C:new(args)
        local obj = setmetatable(args or {}, self)
        if obj.init then obj:init() end
        return obj
    end
    return C
end
package.preload["ui/network/manager"] = function() return { runWhenOnline = function(self, cb) cb() end } end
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
    return { sink = { table = function(t) return function(chunk) if chunk then t[#t + 1] = chunk end return 1 end end } }
end
package.preload["socketutil"] = function() return { set_timeout = function() end, reset_timeout = function() end } end
local served = {}   -- urls fetched through the fake https
package.preload["ssl.https"] = function()
    return {
        request = function(r)
            served[#served + 1] = r.url
            if r.url:sub(1, #BASE) ~= BASE then return nil, "no route" end
            local body = read("kindle/" .. r.url:sub(#BASE + 1))
            if not body then r.sink(""); return 1, 404, {}, "Not Found" end
            r.sink(body)
            return 1, 200, {}, "OK"
        end,
    }
end
package.preload["json"] = function() return json end
package.preload["ffi/sha2"] = function()
    local function h(cmd) return function(data)
        local p = tmp .. "/h.tmp"; local f = io.open(p, "wb"); f:write(data); f:close()
        return io.popen(cmd .. " '" .. p .. "'"):read("*l"):match("^(%x+)")
    end end
    return { sha256 = h("sha256sum"), md5 = h("md5sum") }
end
package.preload["version"] = function() return { getCurrentRevision = function() return "v-test" end } end
package.preload["device"] = function()
    return { model = "TestKindle", isKindle = function() return true end,
        screen = { getWidth = function() return 1072 end, getHeight = function() return 1448 end, getDPI = function() return 300 end } }
end
local opened = {}
package.preload["apps/reader/readerui"] = function() return { showReader = function(self, p) opened[#opened + 1] = p end } end

-- ---- load the plugin ----
local RusReader = dofile(PLUGIN_DIR .. "/main.lua")
ok(type(RusReader) == "table" and RusReader.name == "rusreader", "main.lua loads and returns the plugin")

local function fake_ui(with_book)
    local ui = { menu = { registerToMainMenu = function(self, p) menus[#menus + 1] = p end } }
    if with_book then
        local order = {}
        ui.document = {
            file = "/x/test.html",
            getPageXPointer = function(self, p) return "xp" .. p end,
            getTextFromXPointers = function(self, a, b) return { text = "Утром я иду в город" } end,
            getCurrentPage = function() return 1 end,
        }
        ui.highlight = { dialogs = {}, addToHighlightDialog = function(self, id, fn) self.dialogs[id] = fn end }
        ui.link = {
            calls = {},
            onGotoLink = function(this, link) this.calls[#this.calls + 1] = { "goto", link }; return "orig-goto" end,
            onGoToExternalLink = function(this, link) this.calls[#this.calls + 1] = { "ext", link }; return "orig-ext" end,
        }
        ui.zones = {}
        ui.registerTouchZones = function(self, z) for _, v in ipairs(z) do self.zones[#self.zones + 1] = v end end
        ui.view = { footer = { texts = {}, addAdditionalFooterContent = function(self, f) self.texts[#self.texts + 1] = f end, refreshFooter = function() end } }
        ui.switchDocument = function(self, p) opened[#opened + 1] = "switch:" .. p end
        ui.reloadDocument = function() ui.reloaded = true end
    end
    return ui
end

-- file manager context
local fm = RusReader:new{ ui = fake_ui(false) }
ok(fm.version == "0.1.0", "the plugin reads its own version", fm.version)
ok(registered_actions.rusreader_open_test and #menus == 1, "action and menu are registered")

local items = {}
fm:addToMainMenu(items)
local sub = items.rusreader and items.rusreader.sub_item_table or {}
local all_have_text = #sub >= 8
for _, it in ipairs(sub) do if type(it.text) ~= "string" or (it.callback == nil) then all_have_text = false end end
ok(all_have_text, "menu has " .. #sub .. " entries, each with text and a callback")

-- environment report
sub[2].callback()
local last = shown[#shown]
ok(last and last.text and last.text:match("RusReader plugin 0.1.0") and last.text:match("TestKindle") and last.text:match("sha256: yes"), "environment report shows version, device and capabilities")

-- popup from the menu
sub[4].callback()
last = shown[#shown]
ok(last.title and last.title:match("книга") and last.title:match("book %(noun%)") and #last.buttons == 2 and #last.buttons[1] == 4, "sample popup: word, meaning, four status buttons + second row")
last.buttons[1][3].callback()
ok(closed >= 1, "pressing a status button closes the popup")

-- test story
sub[3].callback()
local story = read(tmp .. "/koreader/rusreader/test_story.html")
ok(story and story:match('href="rr:утром"') and #opened == 1 and opened[1]:match("test_story.html$"), "test story is written and opened", opened[1])

-- network test
local n0 = #shown
sub[5].callback()
ok(shown[#shown].text and shown[#shown].text:match("HTTPS test: 200") and shown[#shown].text:match("version 0.1.0"), "internet test reads the update list", shown[#shown].text)

-- updates: same version -> up to date
sub[1].callback()
ok(shown[#shown].text and shown[#shown].text:match("up to date"), "check for updates: up to date")

-- log viewer
sub[9 - 1 + 0].callback()   -- "Show test log" is the 8th entry
ok(shown[#shown].text and shown[#shown].text:match("RusReader 0.1.0 starting"), "log viewer shows what happened")

-- reader context
local book = RusReader:new{ ui = fake_ui(true) }
local ui = book.ui
ok(ui.highlight.dialogs["12_rusreader"] ~= nil, "probe a: long-press button registered")
local btn = ui.highlight.dialogs["12_rusreader"]({ selected_text = { text = "Книга" }, onClose = function() end })
btn.callback()
ok(shown[#shown].title:match("Книга") and shown[#shown].title:match("book"), "long-press button opens the popup with the meaning (capital letter handled)")

local r = ui.link:onGotoLink({ uri = "rr:утром" })
ok(r == true and shown[#shown].title:match("in the morning"), "probe c: a tap on an rr: link opens the popup and is consumed")
local r2 = ui.link:onGotoLink({ uri = "http://example.com" })
ok(r2 == "orig-goto" and #ui.link.calls == 1, "other links still go to KOReader")
local r3 = ui.link:onGoToExternalLink("rr:дом")
ok(r3 == true and shown[#shown].title:match("house"), "external-link entry point works with a plain string too")
local r4 = ui.link:onGoToExternalLink({ url = "https://x.y" })
ok(r4 == "orig-ext", "normal external links are untouched")

ok(#ui.zones == 1 and ui.zones[1].handler({ pos = { x = 1, y = 2 } }) == false, "probe d: tap zone never swallows a tap")
ok(#ui.view.footer.texts == 1 and ui.view.footer.texts[1]() == "RR test", "probe f: bottom bar text registered")

local buttons = { { { text = "Close" } } }
book:onDictButtonsReady({ word = "дом" }, buttons)
ok(#buttons == 2 and buttons[1][1].text == "RusReader", "probe b: dictionary popup gets a RusReader row")
buttons[1][1].callback()
ok(shown[#shown].title:match("house"), "the dictionary-popup button opens the popup")

local ev = book:onPageUpdate(3)
ok(ev == nil, "page events are not consumed")
local logtxt = read(tmp .. "/koreader/rusreader/probe.log")
ok(logtxt:match("text of page 3") and logtxt:match("probe e %(document functions%)"), "probe e: page text and document functions are logged")

-- reload probe
local before = #shown
local items2 = {}
book:addToMainMenu(items2)
items2.rusreader.sub_item_table[6].callback()
ok(ui.reloaded and read(tmp .. "/koreader/rusreader/test_story.html"):match("reload test: flipped"), "probe g: story rewritten and reload requested")
book:onReaderReady()
ok(read(tmp .. "/koreader/rusreader/probe.log"):match("reader ready again"), "probe g: reload time is logged")

-- full update through the menu, on a copy of the plugin (the temp one), with an older version
local old = RusReader:new{ ui = fake_ui(false) }
old.version = "0.0.1"
local n = #shown
old:checkForUpdates()
local confirm = shown[#shown]
ok(#shown == n + 2 or confirm.ok_callback ~= nil, "an older version is offered the update", confirm.text and confirm.text:gsub("\n", " "):sub(1, 70))
confirm.ok_callback()
ok(restart_asked and restart_asked:match("Restart KOReader"), "after the update KOReader is asked to restart")
ok(read(tmp .. "/koreader/rusreader/previous/main.lua") ~= nil and read(PLUGIN_DIR .. "/main.lua") == read("kindle/rusreader.koplugin/main.lua"), "installed files are the published ones, old version kept outside the plugins folder")
restart_asked = nil
old:rollback()
ok(restart_asked ~= nil and read(PLUGIN_DIR .. "/main.lua") == read("kindle/rusreader.koplugin/main.lua"), "rollback goes through the menu action")

-- ---- the safe starter: if the real plugin cannot load, the menu still offers a working repair ----
do
    local saved = package.preload["ui/widget/textviewer"]
    package.preload["ui/widget/textviewer"] = function() error("module 'ui/widget/textviewer' not found") end
    package.loaded["ui/widget/textviewer"] = nil
    local Safe = dofile(PLUGIN_DIR .. "/main.lua")
    ok(type(Safe) == "table" and Safe.name == "rusreader", "a failing real plugin falls back to the safe starter")
    local sp = Safe:new{ ui = fake_ui(false) }
    local sitems = {}
    sp:addToMainMenu(sitems)
    local ssub = sitems.rusreader.sub_item_table
    ok(sitems.rusreader.text:match("needs repair") and #ssub == 2, "the safe starter has a repair entry and an error entry")
    ssub[2].callback()
    ok(shown[#shown].text:match("textviewer"), "'What went wrong' shows the real error", shown[#shown].text:sub(1, 60))
    -- break the installed version, then repair over the (fake) cloud
    local f = io.open(PLUGIN_DIR .. "/rr_main.lua", "wb"); f:write("this is broken ("); f:close()
    local n2 = #shown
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
