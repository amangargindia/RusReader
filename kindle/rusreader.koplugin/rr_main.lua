-- RusReader for KOReader: the reader (main.lua is a safe starter that loads this file).
-- Opens your ready stories as KOReader books, one HTML page per story, with every Russian word a link:
--   • tap a word: popup with its dictionary form, meaning and New / Learning / Known / Ignore (a NEW word
--     becomes LEARNING; tap the same word again to cycle); "Not this word", the sentence's translation, KOReader's
--     dictionary
--   • long press a word: the same popup (instead of KOReader's highlight menu, only in RusReader stories)
--   • turning the page makes the NEW words you did not tap KNOWN
--   • "Finished: open the next story" at the end
-- Changes are saved on the Kindle at once (works offline) and sent to the cloud outbox when Wi-Fi is on.
-- Everything risky is wrapped in pcall and written to koreader/rusreader/rusreader.log.

local PLUGIN_DIR = (debug.getinfo(1, "S").source or ""):match("^@(.*)/[^/]*$") or "."
local function sibling(name) return dofile(PLUGIN_DIR .. "/" .. name .. ".lua") end

local Updater = sibling("rr_updater")
local Deps = sibling("rr_deps")
local Core = sibling("rr_core")
local VAULT = sibling("rr_vault")

local Dispatcher = require("dispatcher")
local UIManager = require("ui/uimanager")
local InfoMessage = require("ui/widget/infomessage")
local ConfirmBox = require("ui/widget/confirmbox")
local ButtonDialog = require("ui/widget/buttondialog")
local InputDialog = require("ui/widget/inputdialog")
local TextViewer = require("ui/widget/textviewer")
local WidgetContainer = require("ui/widget/container/widgetcontainer")
local NetworkMgr = require("ui/network/manager")
local DataStorage = require("datastorage")
local lfs = require("libs/libkoreader-lfs")
local _ = require("gettext")

local MANIFEST_URL = "https://amangargindia.github.io/RusReader/kindle/manifest.json"
local CLOUD_URL = "https://hwttvokywncjuohcwrcb.supabase.co/functions/v1/leximeter-sync"
local DISPATCH_URL = "https://api.github.com/repos/amangargindia/RusReader/actions/workflows/daily_kindle.yml/dispatches"
local DATA_DIR = DataStorage:getDataDir() .. "/rusreader"
local STORY_DIR = DATA_DIR .. "/stories"
local LOG_PATH = DATA_DIR .. "/rusreader.log"
local AUTO_SYNC_SECONDS = 10 * 60

-- ---- log -------------------------------------------------------------------------------------------------
local mem_log = {}
local function log(...)
    local parts = {}
    for i = 1, select("#", ...) do parts[#parts + 1] = tostring((select(i, ...))) end
    local line = os.date("%m-%d %H:%M:%S") .. " " .. table.concat(parts, " ")
    mem_log[#mem_log + 1] = line
    if #mem_log > 400 then table.remove(mem_log, 1) end
    pcall(function()
        local f = io.open(LOG_PATH, "a")
        if f then f:write(line .. "\n"); f:close() end
    end)
end

pcall(function()
    lfs.mkdir(DATA_DIR)
    lfs.mkdir(STORY_DIR)
    local size = lfs.attributes(LOG_PATH, "size")
    if size and size > 300000 then os.rename(LOG_PATH, LOG_PATH .. ".old") end
end)

local function read_file(path)
    local f = io.open(path, "rb")
    if not f then return nil end
    local s = f:read("*a")
    f:close()
    return s
end

local function load_json(path)
    local s = read_file(path)
    if not s or s == "" then return nil end
    return Deps.json_decode(s)
end

local function save_json(path, value)
    local s = Deps.json_encode(value)
    if not s then log("could not encode", path); return false end
    local tmp = path .. ".tmp"
    if not Deps.write_file(tmp, s) then log("could not write", tmp); return false end
    return os.rename(tmp, path)
end

-- ---- what this Kindle remembers (shared by every RusReader instance: file manager and each opened story) ----
local S = {
    loaded = false,
    st = nil,          -- Core state
    token = nil,       -- the sync key (the vault's GitHub token), never the OpenAI key
    settings = {},     -- autoKnown (nil = follow the website's setting)
    current = nil,     -- id of the story being read
    last_sync = 0,
    touched = {},      -- story id -> { dictionary word = true } tapped while reading: never auto-marked
    last_tap = nil,    -- dictionary word tapped last (tap it again to cycle)
    page = nil,        -- { story, page, links } the page on screen
    dirty = false,     -- statuses changed since the story page was last drawn
    device = nil,
}

local clock = {
    now = function() return Core.iso_now() end,
    id = function()
        S.seq = (S.seq or 0) + 1
        return string.format("k%s-%x-%x-%d", S.device or "x", os.time(), math.random(0, 0xfffffff), S.seq)
    end,
}

local function save_local()
    save_json(DATA_DIR .. "/local.json", {
        v = 1, token = S.token, settings = S.settings, current = S.current, last_sync = S.last_sync,
        device = S.device, events = S.st.events,
    })
end

local function save_cloud_copy()
    local words = {}
    for k, w in pairs(S.st.words) do words[k] = { w.s, w.m or "" } end
    local applied = {}
    for id in pairs(S.st.applied) do applied[#applied + 1] = id end
    save_json(DATA_DIR .. "/words.json", { v = 1, words = words, applied = applied, rules = S.st.rules })
    save_json(DATA_DIR .. "/reader.json", S.st.reader)
end

local function load_all()
    if S.loaded then return end
    S.loaded = true
    math.randomseed(os.time() + math.floor((os.clock() or 0) * 1e6))
    S.st = Core.new_state()
    local ok, err = pcall(function()
        local l = load_json(DATA_DIR .. "/local.json") or {}
        S.token = type(l.token) == "string" and l.token or nil
        S.settings = type(l.settings) == "table" and l.settings or {}
        S.current = type(l.current) == "string" and l.current or nil
        S.last_sync = tonumber(l.last_sync) or 0
        S.device = type(l.device) == "string" and l.device or string.format("%x", math.random(0x10000, 0xfffff))
        S.st.events = type(l.events) == "table" and l.events or {}
        local w = load_json(DATA_DIR .. "/words.json") or {}
        if type(w.words) == "table" then
            for k, v in pairs(w.words) do
                if type(v) == "table" then S.st.words[k] = { s = v[1], m = v[2] } end
            end
        end
        for _i, id in ipairs(type(w.applied) == "table" and w.applied or {}) do S.st.applied[id] = true end
        S.st.rules = type(w.rules) == "table" and w.rules or {}
        local r = load_json(DATA_DIR .. "/reader.json")
        if type(r) == "table" then
            S.st.reader = { stories = r.stories or {}, done = r.done or {}, fix = r.fix or {} }
        end
    end)
    if not ok then log("loading the saved state FAILED:", err) end
    Core.rebuild_overlay(S.st)
    log("state loaded:", tostring(#S.st.events), "outbox events,", tostring(#(S.st.reader.stories or {})), "stories")
end

local function auto_known_on()
    if S.settings.autoKnown ~= nil then return S.settings.autoKnown end
    return S.st.rules.readerAutoKnown ~= false
end

local function safe_id(id) return (tostring(id):gsub("[^%w%-_]", "_")) end
local function story_path(story) return STORY_DIR .. "/" .. safe_id(story.id) .. ".html" end

local function story_for_file(file)
    if type(file) ~= "string" or file:sub(1, #STORY_DIR + 1) ~= STORY_DIR .. "/" then return nil end
    local base = file:sub(#STORY_DIR + 2):gsub("%.html$", "")
    for _i, s in ipairs(S.st.reader.stories or {}) do
        if safe_id(s.id) == base then return s end
    end
    return nil
end

local function write_story(story)
    local others = 0
    for _i, s in ipairs(Core.unread(S.st)) do if s.id ~= story.id then others = others + 1 end end
    local html = Core.story_html(S.st, story, { ready = others })
    return Deps.write_file(story_path(story), html)
end

-- Story files of stories that are gone from the cloud (and their KOReader settings folders)
local function tidy_story_files()
    local keep = {}
    for _i, s in ipairs(S.st.reader.stories or {}) do keep[safe_id(s.id)] = true end
    pcall(function()
        for name in lfs.dir(STORY_DIR) do
            local base = name:match("^(.-)%.html$") or name:match("^(.-)%.sdr$")
            if base and not keep[base] then Deps.rmtree(STORY_DIR .. "/" .. name) end
        end
    end)
end

-- ---- cloud ------------------------------------------------------------------------------------------------
local function cloud()
    local function call(method, url, body)
        local headers = { ["x-lexi-token"] = S.token }
        if body then headers["Content-Type"] = "application/json" end
        local code, res = Deps.http_request(method, url, headers, body)
        if not code then return nil, res end
        local parsed = res and res ~= "" and Deps.json_decode(res) or nil
        if code == 409 then return nil, "another device saved first", 409 end
        if code == 401 then return nil, "the sync key was refused (unlock with your PIN again)", 401 end
        if code ~= 200 then return nil, "HTTP " .. tostring(code) .. (type(parsed) == "table" and parsed.error and (": " .. tostring(parsed.error)) or ""), code end
        return parsed or {}
    end
    return {
        get = function(doc)
            local r, err, code = call("GET", CLOUD_URL .. "?doc=" .. doc)
            if not r then return nil, nil, err, code end
            return r.content, r.updatedAt
        end,
        put = function(doc, content, base)
            local body = Deps.json_encode({ doc = doc, content = content, baseUpdatedAt = base })
            if not body then return nil, "could not encode" end
            local r, err, code = call("POST", CLOUD_URL, body)
            if not r then return nil, err, code end
            return r.updatedAt or true
        end,
    }
end

local function online()
    local ok, res = pcall(function() return NetworkMgr:isOnline() end)
    return ok and res
end

-- ---- the plugin ------------------------------------------------------------------------------------------
local RusReader = WidgetContainer:extend{
    name = "rusreader",
    is_doc_only = false,
}

function RusReader:init()
    self.version = Updater.read_version(PLUGIN_DIR .. "/_meta.lua") or "?"
    load_all()
    Dispatcher:registerAction("rusreader_continue", {
        category = "none", event = "RusReaderContinue", title = _("RusReader: continue reading"), general = true,
    })
    Dispatcher:registerAction("rusreader_sync", {
        category = "none", event = "RusReaderSync", title = _("RusReader: sync now"), general = true,
    })
    self.ui.menu:registerToMainMenu(self)
    local doc = self.ui.document
    self.story = doc and story_for_file(doc.file) or nil
    if self.story then
        log("story opened:", self.story.id, "(version " .. self.version .. ")")
        local ok, err = pcall(function() self:setupStoryGestures() end)
        if not ok then log("setting up taps FAILED:", err) end
    end
end

function RusReader:onRusReaderContinue() self:continueReading(); return true end
function RusReader:onRusReaderSync() self:syncNow(false); return true end

local function say(text, timeout)
    UIManager:show(InfoMessage:new{ text = text, timeout = timeout })
end

-- ---- taps and long presses in a story ---------------------------------------------------------------------
local TAP_OVERRIDES = {
    "tap_link", "readerhighlight_tap", "tap_top_left_corner", "tap_top_right_corner", "tap_left_bottom_corner",
    "tap_right_bottom_corner", "readerfooter_tap", "readerconfigmenu_ext_tap", "readerconfigmenu_tap",
    "readermenu_ext_tap", "readermenu_tap", "tap_forward", "tap_backward",
}

function RusReader:setupStoryGestures()
    self.ui:registerTouchZones({
        {
            id = "rusreader_word_tap",
            ges = "tap",
            screen_zone = { ratio_x = 0, ratio_y = 0, ratio_w = 1, ratio_h = 1 },
            overrides = TAP_OVERRIDES,
            handler = function(ges) return self:onStoryTap(ges) end,
        },
        {
            id = "rusreader_word_hold",
            ges = "hold",
            screen_zone = { ratio_x = 0, ratio_y = 0, ratio_w = 1, ratio_h = 1 },
            overrides = { "readerhighlight_hold" },
            handler = function(ges) return self:onStoryHold(ges) end,
        },
    })
end

function RusReader:linkAt(ges)
    if not (ges and ges.pos) then return nil end
    local ok, link = pcall(function() return self.ui.document:getLinkFromPosition(ges.pos) end)
    if ok and type(link) == "string" and link:sub(1, 3) == "rr:" then return link end
    return nil
end

function RusReader:onStoryTap(ges)
    if not self.story then return false end
    local link = self:linkAt(ges)
    if not link then return false end
    local ok, err = pcall(function()
        if link == "rr:next" then self:finishStory() return end
        local n = tonumber(link:match("^rr:(%d+)$"))
        if n then self:onWord(n) end
    end)
    if not ok then log("tap FAILED:", err) end
    return true
end

function RusReader:onStoryHold(ges)
    if not self.story then return false end
    local link = self:linkAt(ges)
    local n = link and tonumber(link:match("^rr:(%d+)$"))
    if not n then
        local ok, w = pcall(function() return self.ui.document:getWordFromPosition(ges.pos, true) end)
        local word = ok and type(w) == "table" and w.word or nil
        if not (word and Core.tokenize(word)[1]) then return false end   -- not Russian: KOReader's own menu
        n = Core.token_for_form(self.story, Core.tokenize(word)[1].form)
        if not n then
            local form = Core.tokenize(word)[1].form
            self:showPopup(Core.norm(form), form, nil)
            return true
        end
    end
    local ok, err = pcall(function() self:onWord(n, true) end)
    if not ok then log("long press FAILED:", err) end
    return true
end

function RusReader:touched()
    local id = self.story.id
    S.touched[id] = S.touched[id] or {}
    return S.touched[id]
end

function RusReader:onWord(n, from_hold)
    local lemma, form, si, changed = Core.tap(S.st, clock, self.story, n, (not from_hold) and S.last_tap or nil)
    if not lemma then return end
    self:touched()[lemma] = true
    S.last_tap = lemma
    if changed then S.dirty = true; save_local() end
    self:showPopup(lemma, form, si)
end

function RusReader:showPopup(lemma, form, si)
    local story = self.story
    local status = Core.status_of(S.st, lemma, story, form)
    local meaning = Core.meaning_of(S.st, story, lemma)
    local title = lemma .. ((form and Core.norm(form) ~= lemma) and ("  (" .. form .. ")") or "") ..
        "\n" .. (meaning ~= "" and meaning or _("(no translation yet)"))
    local dlg
    local function done_with_popup()
        UIManager:close(dlg)
        self:afterPopup()
    end
    local function status_button(s)
        return {
            text = (status == s and "✓ " or "") .. _(Core.LABEL[s]),
            callback = function()
                if Core.set_status(S.st, clock, lemma, s, meaning, story, form) then S.dirty = true; save_local() end
                self:touched()[lemma] = true
                done_with_popup()
            end,
        }
    end
    local rows = { { status_button("new"), status_button("learning"), status_button("known"), status_button("ignored") } }
    if story and form then
        local alt = {}
        for _i, r in ipairs(Core.readings_of(story, form)) do
            if r ~= lemma and #alt < 3 then
                alt[#alt + 1] = {
                    text = _("Not this word: ") .. r,
                    callback = function()
                        Core.set_fix(S.st, clock, form, r)
                        self:touched()[r] = true
                        S.last_tap = r
                        S.dirty = true
                        save_local()
                        UIManager:close(dlg)
                        self:showPopup(r, form, si)
                    end,
                }
            end
        end
        for _i, b in ipairs(alt) do rows[#rows + 1] = { b } end
    end
    local extra = {}
    local sent = story and si and story.s and story.s[si]
    if sent and ((sent.en or "") ~= "" or (sent.gr or "") ~= "") then
        extra[#extra + 1] = {
            text = _("Translate the sentence"),
            callback = function()
                local t = tostring(sent.ru or "") .. "\n\n" .. tostring(sent.en or "")
                if (sent.gr or "") ~= "" then t = t .. "\n\n" .. tostring(sent.gr) end
                UIManager:show(InfoMessage:new{ text = t })
            end,
        }
    end
    if self.ui.dictionary and form then
        extra[#extra + 1] = {
            text = _("Dictionary"),
            callback = function()
                UIManager:close(dlg)
                pcall(function() self.ui.dictionary:onLookupWord(form) end)
            end,
        }
    end
    if #extra > 0 then rows[#rows + 1] = extra end
    rows[#rows + 1] = { { text = _("Close"), callback = done_with_popup } }
    dlg = ButtonDialog:new{
        title = title,
        title_align = "center",
        buttons = rows,
        tap_close_callback = function() self:afterPopup() end,
    }
    UIManager:show(dlg)
end

-- Statuses changed: redraw the story so the lines under the words are right again
function RusReader:afterPopup()
    if not S.dirty or not self.story then return end
    S.dirty = false
    self:redraw()
end

function RusReader:redraw()
    local ok, err = pcall(function()
        write_story(self.story)
        self.ui:reloadDocument(nil, true)
    end)
    if not ok then log("redraw FAILED:", err) end
end

-- ---- page turns -------------------------------------------------------------------------------------------
function RusReader:pageLinks()
    local out = {}
    local ok, links = pcall(function() return self.ui.document:getPageLinks(false) end)
    if ok and type(links) == "table" then
        for _i, l in ipairs(links) do
            local uri = type(l) == "table" and (l.uri or l.section) or nil
            local n = type(uri) == "string" and tonumber(uri:match("^rr:(%d+)$"))
            if n then out[#out + 1] = n end
        end
    end
    return out
end

function RusReader:onPageUpdate(pageno)
    if not self.story or type(pageno) ~= "number" then return end
    local prev = S.page
    S.last_tap = nil
    local ok, err = pcall(function()
        if prev and prev.story == self.story.id and pageno > prev.page and auto_known_on() then
            local n = Core.auto_known(S.st, clock, self.story, prev.links, self:touched())
            if n > 0 then
                S.dirty = true
                save_local()
                log("page", prev.page, "left:", n, "new words are now known")
            end
        end
        S.page = { story = self.story.id, page = pageno, links = self:pageLinks() }
    end)
    if not ok then log("page turn FAILED:", err) end
end

-- ---- stories ----------------------------------------------------------------------------------------------
function RusReader:openStory(story)
    S.current = story.id
    S.page = nil
    S.dirty = false
    save_local()
    local ok, err = pcall(function()
        assert(write_story(story))
        local file = story_path(story)
        if self.ui.document and self.ui.switchDocument then
            self.ui:switchDocument(file)
        else
            require("apps/reader/readerui"):showReader(file)
        end
    end)
    if not ok then
        log("could not open the story:", err)
        say(_("Could not open the story: ") .. tostring(err))
    end
end

function RusReader:nextStory(skip_id)
    for _i, s in ipairs(Core.unread(S.st)) do if s.id ~= skip_id then return s end end
    return nil
end

function RusReader:finishStory()
    local story = self.story
    if auto_known_on() then Core.auto_known(S.st, clock, story, self:pageLinks(), self:touched()) end
    Core.mark_done(S.st, clock, story.id)
    S.touched[story.id] = nil
    save_local()
    log("finished story", story.id)
    if online() and S.token then self:quietSync() end
    local nxt = self:nextStory(story.id)
    if nxt then return self:openStory(nxt) end
    UIManager:show(ConfirmBox:new{
        text = _("Well done! No more stories are ready on this Kindle.\n\nAsk GitHub to write new ones now? They arrive in a few minutes; then use RusReader → Sync now."),
        ok_text = _("Make stories"),
        ok_callback = function() self:makeStories() end,
    })
end

function RusReader:continueReading()
    if not S.token then return self:askPin(function() self:continueReading() end) end
    local function open()
        local cur = S.current and Core.story_by_id(S.st, S.current)
        if cur and not Core.is_done(S.st, cur.id) then return self:openStory(cur) end
        local nxt = self:nextStory()
        if nxt then return self:openStory(nxt) end
        UIManager:show(ConfirmBox:new{
            text = _("No stories are ready yet.\n\nAsk GitHub to write some now? They arrive in a few minutes; then use RusReader → Sync now."),
            ok_text = _("Make stories"),
            ok_callback = function() self:makeStories() end,
        })
    end
    if online() and os.time() - (S.last_sync or 0) > AUTO_SYNC_SECONDS then
        self:syncNow(true, open)
    else
        open()
    end
end

function RusReader:storyList()
    local rows = {}
    local dlg
    for _i, s in ipairs(Core.unread(S.st)) do
        rows[#rows + 1] = { { text = s.title or s.id, callback = function() UIManager:close(dlg); self:openStory(s) end } }
    end
    local finished = {}
    for _i, s in ipairs(S.st.reader.stories or {}) do
        if Core.is_done(S.st, s.id) then finished[#finished + 1] = s end
    end
    for _i, s in ipairs(finished) do
        rows[#rows + 1] = { { text = _("Read again: ") .. (s.title or s.id), callback = function() UIManager:close(dlg); self:openStory(s) end } }
    end
    if #rows == 0 then return say(_("No stories on this Kindle yet. Use Sync now, or Make stories now.")) end
    rows[#rows + 1] = { { text = _("Close"), callback = function() UIManager:close(dlg) end } }
    dlg = ButtonDialog:new{ title = _("RusReader stories"), title_align = "center", buttons = rows }
    UIManager:show(dlg)
end

-- ---- PIN, sync, GitHub ------------------------------------------------------------------------------------
function RusReader:askPin(after)
    local dlg
    dlg = InputDialog:new{
        title = _("RusReader: enter your PIN"),
        input = "",
        text_type = "password",
        buttons = { {
            { text = _("Cancel"), id = "close", callback = function() UIManager:close(dlg) end },
            { text = _("Unlock"), is_enter_default = true, callback = function()
                local pin = dlg:getInputText()
                UIManager:close(dlg)
                self:unlock(pin, after)
            end },
        } },
    }
    UIManager:show(dlg)
    pcall(function() dlg:onShowKeyboard() end)
end

function RusReader:unlock(pin, after)
    pin = tostring(pin or ""):gsub("^%s+", ""):gsub("%s+$", "")
    local plain = Core.vault_decrypt(VAULT, pin, Deps.hasher("sha256"))
    local keys = plain and Deps.json_decode(plain)
    if type(keys) ~= "table" or type(keys.g) ~= "string" or #keys.g < 20 then
        return say(_("Wrong PIN."))
    end
    S.token = keys.g   -- only the sync key is kept on the Kindle
    save_local()
    log("unlocked with the PIN")
    self:syncNow(false, after)
end

function RusReader:quietSync()
    local ok, res, err = pcall(Core.sync, S.st, cloud(), os.time(), { skip_words = true })
    if ok and res then
        save_local()
        save_cloud_copy()
        log("quick sync: sent", res.sent, "pending", res.pending)
    else
        log("quick sync failed:", tostring(ok and err or res))
    end
end

function RusReader:syncNow(quiet, after)
    if not S.token then return self:askPin(after) end
    NetworkMgr:runWhenOnline(function()
        local info = InfoMessage:new{ text = _("RusReader: syncing...") }
        UIManager:show(info)
        UIManager:forceRePaint()
        local ok, res, err = pcall(Core.sync, S.st, cloud(), os.time())
        UIManager:close(info)
        if not ok or not res then
            local msg = tostring(ok and err or res)
            log("sync FAILED:", msg)
            if msg:find("refused", 1, true) then S.token = nil; save_local() end
            say(_("Sync failed: ") .. msg)
            if after and Core.unread(S.st)[1] then after() end
            return
        end
        S.last_sync = os.time()
        save_local()
        save_cloud_copy()
        tidy_story_files()
        log("synced:", tostring(res.words), "words,", res.unread, "stories ready, sent", res.sent, ", waiting", res.pending)
        if not quiet then
            local text = string.format(_("Synced. %d %s ready."), res.unread, res.unread == 1 and _("story") or _("stories"))
            if res.sent > 0 then text = text .. "\n" .. string.format(_("%d changes sent."), res.sent) end
            if res.pending > 0 then
                text = text .. "\n" .. string.format(_("%d changes reach your word list the next time the website or the story job syncs."), res.pending)
            end
            say(text, after and 3 or nil)
        end
        if after then after() end
    end)
end

function RusReader:makeStories()
    if not S.token then return self:askPin(function() self:makeStories() end) end
    NetworkMgr:runWhenOnline(function()
        local body = Deps.json_encode({ ref = "main", inputs = { refill = "true" } })
        local code, res = Deps.http_request("POST", DISPATCH_URL, {
            Authorization = "Bearer " .. S.token,
            Accept = "application/vnd.github+json",
            ["Content-Type"] = "application/json",
        }, body)
        log("asked GitHub for stories:", tostring(code))
        if code == 204 then
            say(_("GitHub is writing new stories. In a few minutes use RusReader → Sync now."))
        else
            say(string.format(_("GitHub did not accept it (%s). The 15-minute schedule makes stories anyway."), tostring(code or res)))
        end
    end)
end

function RusReader:sendLog()
    if not S.token then return self:askPin(function() self:sendLog() end) end
    NetworkMgr:runWhenOnline(function()
        local c = cloud()
        local _content, stamp = c.get("klog")
        local lines = {}
        for i = math.max(1, #mem_log - 300), #mem_log do lines[#lines + 1] = mem_log[i] end
        local ok, err = c.put("klog", { at = Core.iso_now(), version = self.version, device = S.device, log = lines }, stamp)
        say(ok and _("Log sent.") or (_("Could not send the log: ") .. tostring(err)))
    end)
end

-- ---- updates ----------------------------------------------------------------------------------------------
function RusReader:updateContext()
    return { manifest_url = MANIFEST_URL, plugin_dir = PLUGIN_DIR, stage_dir = DATA_DIR .. "/staging", backup_dir = DATA_DIR .. "/previous" }
end

function RusReader:checkForUpdates()
    NetworkMgr:runWhenOnline(function()
        local info = InfoMessage:new{ text = _("Checking for updates...") }
        UIManager:show(info)
        UIManager:forceRePaint()
        local m, msg = Updater.check(MANIFEST_URL, self.version, Deps.updater_deps())
        UIManager:close(info)
        log("update check:", tostring(msg), m and m.version or "")
        if not m then
            say(msg == "up to date" and (_("RusReader is up to date: version ") .. self.version) or (_("Update check failed: ") .. tostring(msg)))
            return
        end
        UIManager:show(ConfirmBox:new{
            text = string.format(_("RusReader %s is available (you have %s).\n\n%s\n\nUpdate now?"), m.version, self.version, tostring(m.notes or "")),
            ok_text = _("Update"),
            ok_callback = function() self:applyUpdate(m) end,
        })
    end)
end

local function restart(text)
    if type(UIManager.askForRestart) == "function" then UIManager:askForRestart(text) else say(text) end
end

function RusReader:applyUpdate(m)
    local info = InfoMessage:new{ text = _("Downloading the update...") }
    UIManager:show(info)
    UIManager:forceRePaint()
    local ok, msg = Updater.apply(m, self:updateContext(), Deps.updater_deps())
    UIManager:close(info)
    log("update:", tostring(ok), tostring(msg))
    if ok then restart(_("RusReader was updated. Restart KOReader to use the new version."))
    else say(_("The update did not work, nothing was changed: ") .. tostring(msg)) end
end

function RusReader:rollback()
    local ok, msg = Updater.rollback(self:updateContext(), Deps.updater_deps())
    log("rollback:", tostring(ok), tostring(msg))
    if ok then restart(_("Went back to the previous version. Restart KOReader.")) else say(tostring(msg)) end
end

-- ---- menu -------------------------------------------------------------------------------------------------
function RusReader:addToMainMenu(menu_items)
    menu_items.rusreader = {
        text = _("RusReader"),
        sorting_hint = "tools",
        sub_item_table = {
            { text = _("Continue reading"), callback = function() self:continueReading() end },
            { text = _("Stories"), callback = function() self:storyList() end },
            { text = _("Sync now"), callback = function() self:syncNow(false) end },
            { text = _("Make stories now"), callback = function() self:makeStories() end },
            {
                text = _("Settings"),
                sub_item_table = {
                    {
                        text = _("Turning the page makes untapped new words known"),
                        checked_func = function() return auto_known_on() end,
                        callback = function() S.settings.autoKnown = not auto_known_on(); save_local() end,
                    },
                    {
                        text_func = function() return S.token and _("Lock (forget the sync key)") or _("Unlock with your PIN") end,
                        callback = function()
                            if S.token then S.token = nil; save_local(); say(_("Locked.")) else self:askPin() end
                        end,
                    },
                },
            },
            {
                text = _("Updates and help"),
                sub_item_table = {
                    { text = _("Check for updates"), callback = function() self:checkForUpdates() end },
                    { text = _("Go back to the previous version"), callback = function() self:rollback() end },
                    { text = _("Show log"), keep_menu_open = true, callback = function()
                        UIManager:show(TextViewer:new{ title = _("RusReader log"), text = #mem_log > 0 and table.concat(mem_log, "\n") or _("(empty)") })
                    end },
                    { text = _("Send log to the cloud"), callback = function() self:sendLog() end },
                    { text = _("Version ") .. self.version, keep_menu_open = true, callback = function() end },
                },
            },
        },
    }
end

return RusReader
