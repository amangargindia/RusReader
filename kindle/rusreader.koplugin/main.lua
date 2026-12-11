-- RusReader for KOReader: test build.
-- It answers, on this very Kindle: can a plugin catch a long press and a tap on a word, which underline styles
-- are drawn, can it count the words on a page, how fast is a popup. It also contains the real updater:
-- RusReader -> Check for updates downloads the newest version from the cloud, so only the first install is by hand.
-- Everything risky is wrapped in pcall and written to koreader/rusreader/probe.log.

local PLUGIN_DIR = (debug.getinfo(1, "S").source or ""):match("^@(.*)/[^/]*$") or "."
local function sibling(name) return dofile(PLUGIN_DIR .. "/" .. name .. ".lua") end

local Updater = sibling("rr_updater")
local Page = sibling("rr_probe_page")

local Dispatcher = require("dispatcher")
local UIManager = require("ui/uimanager")
local InfoMessage = require("ui/widget/infomessage")
local ConfirmBox = require("ui/widget/confirmbox")
local ButtonDialog = require("ui/widget/buttondialog")
local TextViewer = require("ui/widget/textviewer")
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local NetworkMgr = require("ui/network/manager")
local DataStorage = require("datastorage")
local lfs = require("libs/libkoreader-lfs")
local _ = require("gettext")

local MANIFEST_URL = "https://amangargindia.github.io/RusReader/kindle/manifest.json"
local DATA_DIR = DataStorage:getDataDir() .. "/rusreader"
local LOG_PATH = DATA_DIR .. "/probe.log"
local STORY_PATH = DATA_DIR .. "/test_story.html"

-- ---- log -------------------------------------------------------------------------------------------------
local mem_log = {}
local function now()
    local ok, socket = pcall(require, "socket")
    if ok and socket.gettime then return socket.gettime() end
    return os.time()
end

local function log(...)
    local parts = {}
    for i = 1, select("#", ...) do parts[#parts + 1] = tostring((select(i, ...))) end
    local line = os.date("%H:%M:%S") .. " " .. table.concat(parts, " ")
    mem_log[#mem_log + 1] = line
    if #mem_log > 300 then table.remove(mem_log, 1) end
    pcall(function()
        lfs.mkdir(DATA_DIR)
        local f = io.open(LOG_PATH, "a")
        if f then f:write(line .. "\n"); f:close() end
    end)
end

pcall(function()   -- keep the log file small
    lfs.mkdir(DATA_DIR)
    local size = lfs.attributes(LOG_PATH, "size")
    if size and size > 200000 then os.remove(LOG_PATH) end
end)

-- ---- files, network, hashes (the real versions of what rr_updater.lua needs) -------------------------------
local function write_file(path, data)
    local f, err = io.open(path, "wb")
    if not f then return nil, err end
    f:write(data)
    f:close()
    return true
end

local function rmtree(path)
    local mode = lfs.attributes(path, "mode")
    if not mode then return true end
    if mode == "directory" then
        for entry in lfs.dir(path) do
            if entry ~= "." and entry ~= ".." then rmtree(path .. "/" .. entry) end
        end
        return lfs.rmdir(path)
    end
    return os.remove(path)
end

local function http_get(url)
    local ok_l, ltn12 = pcall(require, "ltn12")
    local ok_s, socket = pcall(require, "socket")
    if not (ok_l and ok_s) then return nil, "no network library" end
    local requester
    if url:match("^https:") then
        local ok_h, https = pcall(require, "ssl.https")
        if not ok_h then return nil, "no https library" end
        requester = https
    else
        requester = require("socket.http")
    end
    local ok_su, socketutil = pcall(require, "socketutil")
    local chunks = {}
    if ok_su and socketutil.set_timeout then socketutil:set_timeout(15, 60) end
    local ok, code = pcall(function()
        return socket.skip(1, requester.request({
            url = url,
            method = "GET",
            sink = ltn12.sink.table(chunks),
            headers = { ["User-Agent"] = "RusReader-KOReader-plugin" },
        }))
    end)
    if ok_su and socketutil.reset_timeout then socketutil:reset_timeout() end
    if not ok then return nil, tostring(code) end
    if type(code) ~= "number" then return nil, tostring(code) end
    return code, table.concat(chunks)
end

local function json_decode(s)
    for _i, name in ipairs({ "json", "rapidjson" }) do
        local ok, lib = pcall(require, name)
        if ok and type(lib) == "table" and lib.decode then
            local ok2, res = pcall(lib.decode, s)
            if ok2 and res ~= nil then return res end
        end
    end
    return nil
end

local function hasher(name)
    local ok, sha2 = pcall(require, "ffi/sha2")
    if ok and type(sha2) == "table" and type(sha2[name]) == "function" then return sha2[name] end
    return nil
end

local function updater_deps()
    return {
        fetch = http_get,
        json_decode = json_decode,
        write_file = write_file,
        exists = function(p) return lfs.attributes(p, "mode") ~= nil end,
        mkdir = function(p) return lfs.mkdir(p) end,
        rename = os.rename,
        rmtree = rmtree,
        sha256 = hasher("sha256"),
        md5 = hasher("md5"),
        syntax_ok = function(path)
            local f, err = loadfile(path)
            return f ~= nil, err
        end,
    }
end

-- ---- the plugin ------------------------------------------------------------------------------------------
local RusReader = WidgetContainer:extend{
    name = "rusreader",
    is_doc_only = false,
}

function RusReader:init()
    self.version = Updater.read_version(PLUGIN_DIR .. "/_meta.lua") or "?"
    self.page_events = 0
    self.probe_taps = false
    log("RusReader " .. self.version .. " starting; context:", self.ui.document and "reader" or "file manager")
    Dispatcher:registerAction("rusreader_open_test", {
        category = "none", event = "RusReaderOpenTest", title = _("RusReader: open the test story"), general = true,
    })
    self.ui.menu:registerToMainMenu(self)
    if self.ui.document then
        local ok, err = pcall(function() self:setupReaderHooks() end)
        if not ok then log("setupReaderHooks FAILED:", err) end
    end
end

function RusReader:onRusReaderOpenTest()
    self:openTestStory()
    return true
end

-- ---- popup (what a word tap would show) -------------------------------------------------------------------
function RusReader:showWordPopup(word, source)
    word = tostring(word or "?")
    local key = Page.lower_ru(word)
    local meaning = Page.DICT[key] or "(no meaning in the test dictionary)"
    local shown = now()
    log(string.format("popup opened for '%s' via %s", word, tostring(source or "menu")))
    local dlg
    local function pick(status)
        log(string.format("popup: '%s' -> %s, %.2f s after it opened", word, status, now() - shown))
        UIManager:close(dlg)
    end
    dlg = ButtonDialog:new{
        title = word .. "\n" .. meaning .. "\nstatus now: new",
        title_align = "center",
        buttons = {
            {
                { text = _("New"), callback = function() pick("new") end },
                { text = _("Learning"), callback = function() pick("learning") end },
                { text = _("Known"), callback = function() pick("known") end },
                { text = _("Ignore"), callback = function() pick("ignored") end },
            },
            {
                { text = _("Not this word"), callback = function() pick("not-this-word") end },
                { text = _("Close"), callback = function() pick("closed") end },
            },
        },
    }
    UIManager:show(dlg)
end

-- ---- hooks that only exist while a book is open -------------------------------------------------------------
function RusReader:setupReaderHooks()
    local ui = self.ui
    local doc = ui.document
    log("document:", tostring(doc and doc.file))

    -- (a) long press on a word -> KOReader's highlight dialog: add a RusReader button
    if ui.highlight and type(ui.highlight.addToHighlightDialog) == "function" then
        local ok, err = pcall(function()
            ui.highlight:addToHighlightDialog("12_rusreader", function(this)
                return {
                    text = _("RusReader"),
                    callback = function()
                        local word = this.selected_text and this.selected_text.text or "?"
                        log("long-press button pressed; selected text:", word)
                        self:showWordPopup(word, "long press")
                        pcall(function() this:onClose() end)
                    end,
                }
            end)
        end)
        log("probe a (highlight dialog button):", ok and "registered" or ("FAILED " .. tostring(err)))
    else
        log("probe a (highlight dialog button): addToHighlightDialog not available")
    end

    -- (c) tap on a word-link: wrap KOReader's link handling, only for our own "rr:" links
    if ui.link then
        for _i, name in ipairs({ "onGotoLink", "onGoToExternalLink" }) do
            local orig = ui.link[name]
            if type(orig) == "function" then
                ui.link[name] = function(this, arg, ...)
                    local uri = arg
                    if type(arg) == "table" then uri = arg.uri or arg.url or arg.xpointer end
                    log("probe c (link tap):", name, "arg type", type(arg), "uri", tostring(uri))
                    if type(uri) == "string" and uri:match("^rr:") then
                        self:showWordPopup(uri:sub(4), "tap on link")
                        return true
                    end
                    return orig(this, arg, ...)
                end
                log("probe c (link tap): wrapped", name)
            else
                log("probe c (link tap):", name, "not available")
            end
        end
    else
        log("probe c (link tap): ui.link missing")
    end

    -- (d) tap zone over the whole page that only logs (turn it on in the menu; it never swallows a tap)
    if type(ui.registerTouchZones) == "function" then
        local ok, err = pcall(function()
            ui:registerTouchZones({
                {
                    id = "rusreader_tap_probe",
                    ges = "tap",
                    screen_zone = { ratio_x = 0, ratio_y = 0, ratio_w = 1, ratio_h = 1 },
                    handler = function(ges)
                        if self.probe_taps and ges and ges.pos then
                            log(string.format("probe d (tap zone): tap at %d,%d", ges.pos.x or -1, ges.pos.y or -1))
                        end
                        return false
                    end,
                },
            })
        end)
        log("probe d (tap zone):", ok and "registered (off until switched on)" or ("FAILED " .. tostring(err)))
    end

    -- (e) which document functions exist (for finding the words on a page, and the word under a finger)
    local names = { "getWordFromPosition", "getTextFromPositions", "getTextFromXPointers", "getPageXPointer", "getCurrentPage" }
    local found = {}
    for _i, n in ipairs(names) do
        local ok, v = pcall(function() return doc[n] end)
        found[#found + 1] = n .. "=" .. ((ok and type(v) == "function") and "yes" or "no")
    end
    log("probe e (document functions):", table.concat(found, " "))

    -- (f) custom text in the bottom bar
    local footer = ui.view and ui.view.footer
    if footer and type(footer.addAdditionalFooterContent) == "function" then
        local ok, err = pcall(function()
            footer:addAdditionalFooterContent(function() return "RR test" end)
            if type(footer.refreshFooter) == "function" then footer:refreshFooter(true) end
        end)
        log("probe f (bottom bar text 'RR test'):", ok and "added: look at the bottom bar" or ("FAILED " .. tostring(err)))
    else
        log("probe f (bottom bar text): addAdditionalFooterContent not available")
    end
end

-- (b) the dictionary popup (shown after a long press): add a RusReader button to it
function RusReader:onDictButtonsReady(dict_popup, buttons)
    log("probe b (dictionary popup): DictButtonsReady fired, rows:", type(buttons) == "table" and #buttons or "?")
    if type(buttons) == "table" then
        local ok, err = pcall(function()
            local word = dict_popup and (dict_popup.word or dict_popup.lookupword) or "?"
            table.insert(buttons, 1, {
                {
                    id = "rusreader",
                    text = _("RusReader"),
                    callback = function()
                        log("dictionary popup button pressed for", tostring(word))
                        self:showWordPopup(word, "dictionary popup")
                    end,
                },
            })
        end)
        if not ok then log("probe b: could not add the button:", err) end
    end
end

-- page turns: can we get the text of the page we are on? (needed for "untapped new words become known")
function RusReader:onPageUpdate(pageno)
    local doc = self.ui.document
    if not doc then return end
    self.page_events = self.page_events + 1
    if self.page_events > 8 then return end   -- keep the log short
    log("PageUpdate event, page", tostring(pageno))
    local ok, res = pcall(function()
        local x0 = doc:getPageXPointer(pageno)
        local x1 = doc:getPageXPointer(pageno + 1)
        local t = doc:getTextFromXPointers(x0, x1)
        local text = type(t) == "table" and t.text or t
        return type(text) == "string" and text or ("(" .. type(t) .. ")")
    end)
    if ok then
        log("probe e (text of page " .. tostring(pageno) .. "):", #res, "bytes, starts:", (res:sub(1, 50):gsub("\n", " ")))
    else
        log("probe e (text of the page): FAILED", tostring(res))
    end
    -- nothing returned: the event must keep travelling
end

local RELOAD_T0
function RusReader:onReaderReady()
    if RELOAD_T0 then
        log(string.format("probe g (status change by rewriting the page): reader ready again after %.2f s", now() - RELOAD_T0))
        RELOAD_T0 = nil
    end
end

-- ---- menu actions -----------------------------------------------------------------------------------------
function RusReader:openTestStory(flip)
    local ok, err = pcall(function()
        lfs.mkdir(DATA_DIR)
        local f = assert(io.open(STORY_PATH, "wb"))
        f:write(Page.build({ flip = flip }))
        f:close()
    end)
    if not ok then
        UIManager:show(InfoMessage:new{ text = _("Could not write the test story: ") .. tostring(err) })
        return
    end
    log("test story written:", STORY_PATH, flip and "(flipped)" or "")
    local ok2, err2 = pcall(function()
        if self.ui.document and self.ui.switchDocument then
            self.ui:switchDocument(STORY_PATH)
        else
            require("apps/reader/readerui"):showReader(STORY_PATH)
        end
    end)
    if not ok2 then
        log("could not open the test story:", err2)
        UIManager:show(InfoMessage:new{ text = _("Could not open the test story: ") .. tostring(err2) })
    end
end

function RusReader:reloadProbe()
    if not (self.ui.document and self.ui.reloadDocument) then
        UIManager:show(InfoMessage:new{ text = _("Open the test story first.") })
        return
    end
    self.flip = not self.flip
    local ok, err = pcall(function()
        local f = assert(io.open(STORY_PATH, "wb"))
        f:write(Page.build({ flip = self.flip }))
        f:close()
    end)
    if not ok then log("probe g: could not rewrite the story:", err); return end
    RELOAD_T0 = now()
    log("probe g: rewrote the story and asked KOReader to reload it")
    local ok2, err2 = pcall(function() self.ui:reloadDocument() end)
    if not ok2 then log("probe g: reload FAILED:", err2); RELOAD_T0 = nil end
end

function RusReader:environmentReport()
    local lines = {}
    local function add(s) lines[#lines + 1] = s end
    add("RusReader plugin " .. self.version)
    pcall(function() add("KOReader: " .. tostring(require("version"):getCurrentRevision())) end)
    pcall(function()
        local Device = require("device")
        add("device model: " .. tostring(Device.model) .. (Device.isKindle and Device:isKindle() and " (Kindle)" or ""))
        local Screen = Device.screen
        add("screen: " .. tostring(Screen:getWidth()) .. "x" .. tostring(Screen:getHeight()) .. ", dpi " .. tostring(Screen:getDPI()))
    end)
    local mods = { "json", "rapidjson", "ssl.https", "socket.http", "ltn12", "socketutil", "ffi/sha2", "ffi/archiver",
        "ui/network/manager", "ui/widget/buttondialog", "ui/widget/textviewer", "libs/libkoreader-lfs" }
    for _i, m in ipairs(mods) do
        local ok = pcall(require, m)
        add("  " .. m .. ": " .. (ok and "yes" or "NO"))
    end
    local sha2ok, sha2 = pcall(require, "ffi/sha2")
    if sha2ok and type(sha2) == "table" then
        add("  sha256: " .. (type(sha2.sha256) == "function" and "yes" or "NO") .. ", md5: " .. (type(sha2.md5) == "function" and "yes" or "NO"))
    end
    add("context: " .. (self.ui.document and "a book is open" or "file manager"))
    add("log file: " .. LOG_PATH)
    return table.concat(lines, "\n")
end

function RusReader:showText(title, text)
    UIManager:show(TextViewer:new{ title = title, text = text })
end

function RusReader:networkTest()
    NetworkMgr:runWhenOnline(function()
        local t0 = now()
        local code, body = http_get(MANIFEST_URL)
        local ms = math.floor((now() - t0) * 1000)
        local m = (code == 200) and json_decode(body) or nil
        local msg = string.format("HTTPS test: %s, %d bytes, %d ms. Update list: %s",
            tostring(code), body and #body or 0, ms, m and ("version " .. tostring(m.version)) or "not readable")
        log(msg)
        UIManager:show(InfoMessage:new{ text = msg })
    end)
end

-- ---- updates ----------------------------------------------------------------------------------------------
function RusReader:updateContext()
    -- staging and backup live in the plugin's data folder, not in KOReader's plugins folder
    return { manifest_url = MANIFEST_URL, plugin_dir = PLUGIN_DIR, stage_dir = DATA_DIR .. "/staging", backup_dir = DATA_DIR .. "/previous" }
end

function RusReader:checkForUpdates()
    NetworkMgr:runWhenOnline(function()
        local info = InfoMessage:new{ text = _("Checking for updates...") }
        UIManager:show(info)
        UIManager:forceRePaint()
        local m, msg = Updater.check(MANIFEST_URL, self.version, updater_deps())
        UIManager:close(info)
        log("update check:", tostring(msg), m and m.version or "")
        if not m then
            UIManager:show(InfoMessage:new{ text = msg == "up to date"
                and (_("RusReader is up to date: version ") .. self.version) or (_("Update check failed: ") .. tostring(msg)) })
            return
        end
        UIManager:show(ConfirmBox:new{
            text = string.format(_("RusReader %s is available (you have %s).\n\n%s\n\nUpdate now?"), m.version, self.version, tostring(m.notes or "")),
            ok_text = _("Update"),
            ok_callback = function() self:applyUpdate(m) end,
        })
    end)
end

function RusReader:applyUpdate(m)
    local info = InfoMessage:new{ text = _("Downloading the update...") }
    UIManager:show(info)
    UIManager:forceRePaint()
    local ok, msg = Updater.apply(m, self:updateContext(), updater_deps())
    UIManager:close(info)
    log("update:", tostring(ok), tostring(msg))
    if ok then
        local text = _("RusReader was updated. Restart KOReader to use the new version.")
        if type(UIManager.askForRestart) == "function" then UIManager:askForRestart(text)
        else UIManager:show(InfoMessage:new{ text = text }) end
    else
        UIManager:show(InfoMessage:new{ text = _("The update did not work, nothing was changed: ") .. tostring(msg) })
    end
end

function RusReader:rollback()
    local ok, msg = Updater.rollback(self:updateContext(), updater_deps())
    log("rollback:", tostring(ok), tostring(msg))
    if ok then
        local text = _("Went back to the previous version. Restart KOReader.")
        if type(UIManager.askForRestart) == "function" then UIManager:askForRestart(text)
        else UIManager:show(InfoMessage:new{ text = text }) end
    else
        UIManager:show(InfoMessage:new{ text = tostring(msg) })
    end
end

-- ---- menu -------------------------------------------------------------------------------------------------
function RusReader:addToMainMenu(menu_items)
    menu_items.rusreader = {
        text = _("RusReader"),
        sorting_hint = "more_tools",
        sub_item_table = {
            { text = _("Check for updates"), callback = function() self:checkForUpdates() end },
            { text = _("Test 1: environment report"), keep_menu_open = true,
              callback = function() self:showText(_("Environment"), self:environmentReport()) end },
            { text = _("Test 2: open the test story"), callback = function() self:openTestStory() end },
            { text = _("Test 3: sample popup (look and speed)"), keep_menu_open = true,
              callback = function() self:showWordPopup("книга", "menu") end },
            { text = _("Test 4: internet (HTTPS + JSON)"), keep_menu_open = true, callback = function() self:networkTest() end },
            { text = _("Test 5: change a word and reload (book must be open)"), callback = function() self:reloadProbe() end },
            { text = _("Test 6: log every tap (can be off again)"), keep_menu_open = true,
              checked_func = function() return self.probe_taps end,
              callback = function() self.probe_taps = not self.probe_taps; log("tap logging:", tostring(self.probe_taps)) end },
            { text = _("Show test log"), keep_menu_open = true,
              callback = function()
                  self:showText(_("RusReader test log"), #mem_log > 0 and table.concat(mem_log, "\n") or _("(empty)"))
              end },
            { text = _("Go back to the previous version"), callback = function() self:rollback() end },
            { text = _("Version ") .. self.version, keep_menu_open = true, callback = function() end },
        },
    }
end

return RusReader
