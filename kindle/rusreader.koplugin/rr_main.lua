-- RusReader for KOReader: the reader (main.lua is a safe starter that loads this file).
-- Your stories open as KOReader books, one HTML page per story, every Russian word a link:
--   • tap a word: popup with its dictionary form, meaning and New / Learning / Known / Ignore (a NEW word becomes
--     LEARNING; tap the same word again to cycle); Not this word, the sentence's translation, KOReader's dictionary
--   • long press a word: the same popup (instead of KOReader's highlight menu, only in RusReader stories)
--   • turning the page makes the NEW words you did not tap KNOWN; "Finished: open the next story" at the end
--   • flashcards: warm-up cards at the start of each story, the story's words and all due cards at the end, and
--     "Flashcards" in the RusReader tab (graded on the website with the Flashcards page's own rules)
-- It has its own tab in KOReader's top menu bar, with the website's settings (synced both ways).
-- Changes are saved on the Kindle at once (works offline) and go to the cloud outbox when Wi-Fi is on: by themselves
-- a minute after your last change, when you close a story or finish flashcards, and with Sync now.
-- Every failure shows an error code (rr_errors.lua) and is written, with timings, to koreader/rusreader/rusreader.log.
-- Speed: nothing is loaded until RusReader is used; a sync downloads only the docs that changed; each change is
-- appended to a small file instead of rewriting everything.

local PLUGIN_DIR = (debug.getinfo(1, "S").source or ""):match("^@(.*)/[^/]*$") or "."
local function sibling(name) return dofile(PLUGIN_DIR .. "/" .. name .. ".lua") end

local Updater = sibling("rr_updater")
local Deps = sibling("rr_deps")
local Core = sibling("rr_core")
local Errors = sibling("rr_errors")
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
local DATA_DIR = DataStorage:getDataDir() .. "/rusreader"
local STORY_DIR = DATA_DIR .. "/stories"
local LOG_PATH = DATA_DIR .. "/rusreader.log"
local EVENTS_PATH = DATA_DIR .. "/events.jsonl"
local ICONS_DIR = DataStorage:getDataDir() .. "/icons"
local AUTO_SYNC_SECONDS = 10 * 60
local SEND_AFTER_SECONDS = 60      -- changes go to the cloud this long after the last one (when Wi-Fi is on)
local JOB_FIRST_POLL = 5           -- after "Make a story now": first look at the GitHub job after 5 s,
local JOB_POLL_SECONDS = 10        -- then every 10 s (only while Wi-Fi is on)
local JOB_TIMEOUT = 30 * 60        -- give up watching after 30 minutes

-- ---- log --------------------------------------------------------------------------------------------------
local function now_ms()
    local ok, socket = pcall(require, "socket")
    if ok and socket.gettime then return socket.gettime() * 1000 end
    return os.time() * 1000
end

local mem_log = {}
local function log(level, ...)
    local parts = {}
    for i = 1, select("#", ...) do parts[#parts + 1] = tostring((select(i, ...))) end
    local line = os.date("%m-%d %H:%M:%S") .. " " .. level .. " " .. table.concat(parts, " ")
    mem_log[#mem_log + 1] = line
    if #mem_log > 600 then table.remove(mem_log, 1) end
    pcall(function()
        local f = io.open(LOG_PATH, "a")
        if f then f:write(line .. "\n"); f:close() end
    end)
end
local function info(...) log("I", ...) end
local function warn(...) log("W", ...) end
local function since(t0) return string.format("%d ms", now_ms() - t0) end

pcall(function()
    lfs.mkdir(DATA_DIR)
    lfs.mkdir(STORY_DIR)
    local size = lfs.attributes(LOG_PATH, "size")
    if size and size > 400000 then os.remove(LOG_PATH .. ".old"); os.rename(LOG_PATH, LOG_PATH .. ".old") end
end)

local function show_error(err)
    if not Errors.is(err) then err = Errors.new("RR-BUG-01", err) end
    log("E", Errors.line(err))
    UIManager:show(InfoMessage:new{ text = Errors.text(err) })
end

local function say(text, timeout) UIManager:show(InfoMessage:new{ text = text, timeout = timeout }) end

-- Runs fn; an unexpected Lua error becomes RR-BUG-01 with the Lua message (and never reaches KOReader)
local function guarded(what, fn)
    return function(...)
        local ok, err = pcall(fn, ...)
        if not ok then show_error(Errors.new("RR-BUG-01", what .. ": " .. tostring(err))) end
    end
end

-- ---- files ------------------------------------------------------------------------------------------------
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
    local v = Deps.json_decode(s)
    if v == nil then
        warn("could not read", path, "(" .. #s .. " bytes): set aside as .bad")
        os.rename(path, path .. ".bad")
        log("E", Errors.line(Errors.new("RR-LOAD-01", path)))
    end
    return v
end

local function save_json(path, value)
    local s = Deps.json_encode(value)
    if not s then log("E", Errors.line(Errors.new("RR-SAVE-01", "could not encode " .. path))); return false end
    local tmp = path .. ".tmp"
    if not Deps.write_file(tmp, s) or not os.rename(tmp, path) then
        log("E", Errors.line(Errors.new("RR-SAVE-01", "could not write " .. path)))
        return false
    end
    return true
end

-- ---- state (shared by every RusReader instance: the file manager and each opened story) ---------------------
local S = {
    loaded = false,
    st = nil,          -- Core state
    token = nil,       -- the sync key (the vault's GitHub token); the OpenAI key never comes to the Kindle
    current = nil,     -- id of the story being read
    last_sync = 0,
    touched = {},      -- story id -> { dictionary word = true } tapped while reading: never auto-marked
    last_tap = nil,    -- dictionary word tapped last (tap it again to cycle)
    page = nil,        -- { story, page, links } the page on screen
    dirty = false,     -- statuses changed since the story page was last drawn
    device = nil,
    job = nil,         -- the story job being watched (Make a story now): { started, after, before, widget, ... }
}

local clock = {
    now = function() return Core.iso_now() end,
    id = function()
        S.seq = (S.seq or 0) + 1
        return string.format("k%s-%x-%x-%d", S.device or "x", os.time(), math.random(0, 0xfffffff), S.seq)
    end,
}

local function save_local()
    return save_json(DATA_DIR .. "/local.json", {
        v = 2, token = S.token, current = S.current, last_sync = S.last_sync, device = S.device,
    })
end

-- One line per change: appending is instant however many changes are waiting
local send_soon   -- defined with the cloud code below
local function append_events(list)
    if not list or #list == 0 then return true end
    if send_soon then pcall(send_soon) end
    local lines = {}
    for _i, ev in ipairs(list) do
        local s = Deps.json_encode(ev)
        if s then lines[#lines + 1] = s end
    end
    local f = io.open(EVENTS_PATH, "a")
    if not f then show_error(Errors.new("RR-SAVE-01", "cannot open " .. EVENTS_PATH)); return false end
    f:write(table.concat(lines, "\n") .. "\n")
    f:close()
    return true
end

local function rewrite_events()
    local lines = {}
    for _i, ev in ipairs(S.st.events) do
        local s = Deps.json_encode(ev)
        if s then lines[#lines + 1] = s end
    end
    local tmp = EVENTS_PATH .. ".tmp"
    if Deps.write_file(tmp, #lines > 0 and (table.concat(lines, "\n") .. "\n") or "") and os.rename(tmp, EVENTS_PATH) then return true end
    log("E", Errors.line(Errors.new("RR-SAVE-01", "could not rewrite " .. EVENTS_PATH)))
    return false
end

local function save_words()
    local t0 = now_ms()
    local words = {}
    for k, w in pairs(S.st.words) do
        if w.n or w.r or w.lr or w.iv or w.lp or w.ef or w.x then words[k] = w else words[k] = { w.s, w.m or "" } end
    end
    local applied = {}
    for id in pairs(S.st.applied) do applied[#applied + 1] = id end
    save_json(DATA_DIR .. "/words.json", { v = 3, stamp = S.st.stamps.data, words = words, applied = applied, rules = S.st.rules })
    info("saved the word list copy in", since(t0))
end

local function save_reader()
    save_json(DATA_DIR .. "/reader.json", { v = 2, stamp = S.st.stamps.reader, doc = S.st.reader })
end

-- Loads everything the first time RusReader is actually used (not when an ordinary book opens)
local function ensure()
    if S.loaded then return end
    S.loaded = true
    local t0 = now_ms()
    math.randomseed(os.time() + math.floor((os.clock() or 0) * 1e6))
    S.st = Core.new_state()
    S.st.stamps = {}
    local ok, err = pcall(function()
        local l = load_json(DATA_DIR .. "/local.json") or {}
        S.token = type(l.token) == "string" and l.token or nil
        S.current = type(l.current) == "string" and l.current or nil
        S.last_sync = tonumber(l.last_sync) or 0
        S.device = type(l.device) == "string" and l.device or string.format("%x", math.random(0x10000, 0xfffff))
        -- outbox: events.jsonl (0.2.0 kept them in local.json)
        local events = type(l.events) == "table" and l.events or {}
        local raw = read_file(EVENTS_PATH)
        local bad = 0
        if raw then
            for line in raw:gmatch("[^\n]+") do
                local ev = Deps.json_decode(line)
                if type(ev) == "table" and ev.id then events[#events + 1] = ev else bad = bad + 1 end
            end
        end
        if bad > 0 then warn(bad, "unreadable lines in the outbox file were skipped") end
        S.st.events = Core.merge_events(events, {})
        if l.events then rewrite_events(); save_local() end
        local w = load_json(DATA_DIR .. "/words.json") or {}
        if type(w.words) == "table" then
            for k, v in pairs(w.words) do
                if type(v) == "table" then
                    if v.s then S.st.words[k] = v else S.st.words[k] = { s = v[1], m = v[2] } end
                end
            end
        end
        for _i, id in ipairs(type(w.applied) == "table" and w.applied or {}) do S.st.applied[id] = true end
        S.st.rules = type(w.rules) == "table" and w.rules or {}
        S.st.stamps.data = w.v == 3 and w.stamp or nil   -- 0.6 kept no flashcard fields: download the list again
        local r = load_json(DATA_DIR .. "/reader.json")
        if type(r) == "table" then
            local doc = r.v == 2 and r.doc or r
            if type(doc) == "table" then
                S.st.reader = { stories = doc.stories or {}, done = doc.done or {}, fix = doc.fix or {} }
                S.st.stamps.reader = r.v == 2 and r.stamp or nil
            end
        end
    end)
    if not ok then show_error(Errors.new("RR-LOAD-01", err)) end
    Core.rebuild_overlay(S.st)
    local n = 0
    for _k in pairs(S.st.words) do n = n + 1 end
    info(string.format("loaded in %s: %d words, %d stories, %d outbox events", since(t0), n, #(S.st.reader.stories or {}), #S.st.events))
end

local function setting(key) return Core.setting(S.st, key) end

local function safe_id(id) return (tostring(id):gsub("[^%w%-_]", "_")) end
local function story_path(story) return STORY_DIR .. "/" .. safe_id(story.id) .. ".html" end
local function is_story_file(file) return type(file) == "string" and file:sub(1, #STORY_DIR + 1) == STORY_DIR .. "/" end

local function story_for_file(file)
    if not is_story_file(file) then return nil end
    local base = file:sub(#STORY_DIR + 2):gsub("%.html$", "")
    for _i, s in ipairs(S.st.reader.stories or {}) do
        if safe_id(s.id) == base then return s end
    end
    return nil
end

local function write_story(story)
    local t0 = now_ms()
    local others = 0
    for _i, s in ipairs(Core.unread(S.st)) do if s.id ~= story.id then others = others + 1 end end
    local html = Core.story_html(S.st, story, { ready = others, today = Core.today() })
    local ok = Deps.write_file(story_path(story), html)
    info(string.format("story page %s written: %d bytes in %s", story.id, #html, since(t0)))
    return ok
end

local function tidy_story_files()
    local keep = {}
    for _i, s in ipairs(S.st.reader.stories or {}) do keep[safe_id(s.id)] = true end
    local removed = 0
    pcall(function()
        for name in lfs.dir(STORY_DIR) do
            local base = name:match("^(.-)%.html$") or name:match("^(.-)%.sdr$")
            if base and not keep[base] then Deps.rmtree(STORY_DIR .. "/" .. name); removed = removed + 1 end
        end
    end)
    if removed > 0 then info("removed", removed, "old story files") end
end

-- ---- cloud ------------------------------------------------------------------------------------------------
local function call(method, label, url, body)
    local t0 = now_ms()
    local headers = { ["x-lexi-token"] = S.token }
    if body then headers["Content-Type"] = "application/json" end
    local code, res = Deps.http_request(method, url, headers, body)
    if not code then
        local err = Errors.network(res)
        warn(string.format("%s %s failed after %s: %s", method, label, since(t0), tostring(res)))
        return nil, err
    end
    local t1 = now_ms()
    local parsed = (res and res ~= "") and Deps.json_decode(res) or nil
    info(string.format("%s %s -> HTTP %d, %d bytes up, %d bytes down, %d ms network, %d ms reading",
        method, label, code, body and #body or 0, res and #res or 0, t1 - t0, now_ms() - t1))
    if code ~= 200 then
        return nil, Errors.http(code, type(parsed) == "table" and parsed.error or nil)
    end
    if type(parsed) ~= "table" then return nil, Errors.new("RR-SYNC-BAD", (res or ""):sub(1, 120)) end
    return parsed
end

local function cloud()
    return {
        get = function(doc, since_stamp)
            local url = CLOUD_URL .. "?doc=" .. doc
            if since_stamp then url = url .. "&since=" .. tostring(since_stamp):gsub("[^%w%-%.:_]", function(c) return string.format("%%%02X", c:byte()) end) end
            local r, err = call("GET", doc, url)
            if not r then return nil, nil, err end
            if r.unchanged then return nil, r.updatedAt, nil, true end
            return r.content, r.updatedAt
        end,
        get_raw = function(doc, after)
            return call("GET", doc, CLOUD_URL .. "?doc=" .. doc .. (after and ("&after=" .. tostring(after):gsub("[^%w%-%.:_]", function(c) return string.format("%%%02X", c:byte()) end)) or ""))
        end,
        put = function(doc, content, base)
            local body = Deps.json_encode({ doc = doc, content = content, baseUpdatedAt = base })
            if not body then return nil, Errors.new("RR-SYNC-ENC", doc) end
            local r, err = call("POST", doc, CLOUD_URL, body)
            if not r then return nil, err end
            return r.updatedAt or true
        end,
        post = function(label, payload)
            local body = Deps.json_encode(payload)
            if not body then return nil, Errors.new("RR-SYNC-ENC", label) end
            return call("POST", label, CLOUD_URL, body)
        end,
    }
end

local function online()
    local ok, res = pcall(function() return NetworkMgr:isOnline() end)
    return ok and res
end

-- Runs a sync; returns the summary or nil, err. Saves whatever changed.
local function do_sync(opts)
    local t0 = now_ms()
    local res, err = Core.sync(S.st, cloud(), os.time(), opts)
    if not res then
        if err and err.code == "RR-SYNC-401" then S.token = nil; save_local() end
        return nil, err
    end
    if res.changed.data then save_words() end
    if res.changed.reader then save_reader(); tidy_story_files() end
    rewrite_events()
    S.last_sync = os.time()
    save_local()
    info(string.format("sync done in %s: words %s, stories %s, %d ready, %d sent, %d waiting for the website",
        since(t0), res.changed.data and "updated" or "unchanged", res.changed.reader and "updated" or "unchanged",
        res.unread, res.sent, res.pending))
    return res
end

-- Sends the outbox quietly a minute after the last change, if Wi-Fi is on (never turns Wi-Fi on, never asks)
local send_pending = false
send_soon = function()
    if send_pending then return end
    send_pending = true
    UIManager:scheduleIn(SEND_AFTER_SECONDS, function()
        send_pending = false
        if not (S.token and online()) then return end
        local pending = 0
        for _i, ev in ipairs(S.st.events) do if not S.st.applied[ev.id] then pending = pending + 1 end end
        if pending == 0 then return end
        local ok, res, err = pcall(do_sync, { skip_words = true })
        if not ok then warn("quiet send failed:", tostring(res))
        elseif not res then warn("quiet send failed:", Errors.line(err)) end
    end)
end

-- ---- top menu tab with its own icon ---------------------------------------------------------------------------
local ICON_FALLBACK = "book.opened"
local TAB_ITEMS = {
    "rusreader_continue", "rusreader_stories", "rusreader_review", "rusreader_sync", "rusreader_make",
    "----------------------------",
    "rusreader_set_story", "rusreader_set_reader", "rusreader_set_more",
    "----------------------------",
    "rusreader_account", "rusreader_help",
}

-- KOReader shows icons from koreader/icons/ only if that folder existed when it started; our icon is copied
-- there, and the built-in book icon is used until the next start.
local function tab_icon()
    if S.icon then return S.icon end
    local had_dir = lfs.attributes(ICONS_DIR, "mode") == "directory"
    local target = ICONS_DIR .. "/rusreader.tab.svg"
    local src = read_file(PLUGIN_DIR .. "/rr_icon.svg")
    if src and read_file(target) ~= src then
        lfs.mkdir(ICONS_DIR)
        if not Deps.write_file(target, src) then warn("could not copy the tab icon to", target) end
    end
    S.icon = (had_dir and read_file(target)) and "rusreader.tab" or ICON_FALLBACK
    return S.icon
end

local function install_tab()
    local done = false
    for _i, name in ipairs({ "ui/elements/reader_menu_order", "ui/elements/filemanager_menu_order" }) do
        local ok, order = pcall(require, name)
        if ok and type(order) == "table" and type(order["KOMenu:menu_buttons"]) == "table" then
            local buttons = order["KOMenu:menu_buttons"]
            local present, pos = false, #buttons + 1
            for i, b in ipairs(buttons) do
                if b == "rusreader" then present = true end
                if b == "main" then pos = i end
            end
            if not present then table.insert(buttons, pos, "rusreader") end
            order.rusreader = TAB_ITEMS
            done = true
        end
    end
    return done
end

-- ---- the plugin -------------------------------------------------------------------------------------------
local RusReader = WidgetContainer:extend{
    name = "rusreader",
    is_doc_only = false,
}

function RusReader:init()
    self.version = Updater.read_version(PLUGIN_DIR .. "/_meta.lua") or "?"
    Dispatcher:registerAction("rusreader_continue", {
        category = "none", event = "RusReaderContinue", title = _("RusReader: continue reading"), general = true,
    })
    Dispatcher:registerAction("rusreader_sync", {
        category = "none", event = "RusReaderSync", title = _("RusReader: sync now"), general = true,
    })
    Dispatcher:registerAction("rusreader_review", {
        category = "none", event = "RusReaderReview", title = _("RusReader: flashcards"), general = true,
    })
    self.ui.menu:registerToMainMenu(self)
    local doc = self.ui.document
    if doc and is_story_file(doc.file) then   -- ordinary books: nothing is loaded, no cost
        ensure()
        self.story = story_for_file(doc.file)
        if self.story then
            info("story opened:", self.story.id, "(plugin " .. self.version .. ")")
            local ok, err = pcall(function() self:setupStoryGestures() end)
            if not ok then show_error(Errors.new("RR-BUG-01", "taps: " .. tostring(err))) end
        else
            warn("a RusReader story file is open but its story is no longer on this Kindle:", doc.file)
        end
    end
end

function RusReader:onRusReaderContinue() guarded("continue", function() self:continueReading() end)(); return true end
function RusReader:onRusReaderReview() guarded("flashcards", function() self:reviewDue() end)(); return true end
function RusReader:onRusReaderSync() guarded("sync", function() self:syncNow(false) end)(); return true end

-- Leaving a story: send what changed now if Wi-Fi is on (quietly; it waits on the Kindle otherwise)
function RusReader:onCloseDocument()
    if not self.story or not S.loaded or not (S.token and online()) then return end
    local pending = 0
    for _i, ev in ipairs(S.st.events) do if not S.st.applied[ev.id] then pending = pending + 1 end end
    if pending == 0 then return end
    local ok, res, err = pcall(do_sync, { skip_words = true })
    if not ok then warn("send on close failed:", tostring(res)) elseif not res then warn("send on close failed:", Errors.line(err)) end
end

function RusReader:onReaderReady()
    if S.redraw_t0 then
        info("page redrawn and ready in", since(S.redraw_t0))
        S.redraw_t0 = nil
    end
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
    guarded("tap", function()
        if link == "rr:next" then return self:finishStory() end
        if link == "rr:cards:start" or link == "rr:cards:end" then return self:storyCards(link == "rr:cards:end") end
        if link == "rr:cards:due" then return self:reviewDue() end
        local n = tonumber(link:match("^rr:(%d+)$"))
        if n then self:onWord(n) end
    end)()
    return true
end

function RusReader:onStoryHold(ges)
    if not self.story then return false end
    local link = self:linkAt(ges)
    local n = link and tonumber(link:match("^rr:(%d+)$"))
    if not n then
        local ok, w = pcall(function() return self.ui.document:getWordFromPosition(ges.pos, true) end)
        local word = ok and type(w) == "table" and w.word or nil
        local tok = word and Core.tokenize(word)[1]
        if not tok then return false end   -- not Russian: KOReader's own menu
        n = Core.token_for_form(self.story, tok.form)
        if not n then
            guarded("long press", function() self:showPopup(Core.norm(tok.form), tok.form, nil) end)()
            return true
        end
    end
    guarded("long press", function() self:onWord(n, true) end)()
    return true
end

function RusReader:touched()
    local id = self.story.id
    S.touched[id] = S.touched[id] or {}
    return S.touched[id]
end

function RusReader:onWord(n, from_hold)
    local t0 = now_ms()
    local lemma, form, si, changed, ev = Core.tap(S.st, clock, self.story, n, (not from_hold) and S.last_tap or nil)
    if not lemma then return warn("tap on a word number this story does not have:", n) end
    self:touched()[lemma] = true
    S.last_tap = lemma
    if changed then
        S.dirty = true
        append_events({ ev })
        info("tap:", lemma, "->", ev.to)
    end
    self:showPopup(lemma, form, si)
    info(string.format("popup for %s (%s) shown in %s", lemma, tostring(form), since(t0)))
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
            callback = guarded("status", function()
                local changed, ev = Core.set_status(S.st, clock, lemma, s, meaning, story, form)
                if changed then S.dirty = true; append_events({ ev }); info("popup:", lemma, "->", s) end
                self:touched()[lemma] = true
                done_with_popup()
            end),
        }
    end
    local rows = { { status_button("new"), status_button("learning"), status_button("known"), status_button("ignored") } }
    if story and form then
        local alt = 0
        for _i, r in ipairs(Core.readings_of(story, form)) do
            if r ~= lemma and alt < 3 then
                alt = alt + 1
                rows[#rows + 1] = { {
                    text = _("Not this word: ") .. r,
                    callback = guarded("not this word", function()
                        local _c, ev = Core.set_fix(S.st, clock, form, r)
                        append_events({ ev })
                        info("not this word:", form, "->", r)
                        self:touched()[r] = true
                        S.last_tap = r
                        S.dirty = true
                        UIManager:close(dlg)
                        self:showPopup(r, form, si)
                    end),
                } }
            end
        end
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
                local ok, err = pcall(function() self.ui.dictionary:onLookupWord(form) end)
                if not ok then warn("dictionary lookup failed:", err) end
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
    S.redraw_t0 = now_ms()
    if not write_story(self.story) then return show_error(Errors.new("RR-STORY-02", story_path(self.story))) end
    local ok, err = pcall(function() self.ui:reloadDocument(nil, true) end)
    if not ok then S.redraw_t0 = nil; show_error(Errors.new("RR-STORY-04", err)) end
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
    elseif not ok then
        warn("could not read the links of the page:", links)
    end
    return out
end

function RusReader:onPageUpdate(pageno)
    if not self.story or type(pageno) ~= "number" then return end
    local prev = S.page
    S.last_tap = nil
    local ok, err = pcall(function()
        local t0 = now_ms()
        if prev and prev.story == self.story.id and pageno > prev.page and setting("readerAutoKnown") then
            local evs = {}
            local n = Core.auto_known(S.st, clock, self.story, prev.links, self:touched(), evs)
            if n > 0 then
                S.dirty = true
                append_events(evs)
            end
            info(string.format("page %d -> %d: %d words on the page left, %d new words now known (%s)", prev.page, pageno, #prev.links, n, since(t0)))
        end
        S.page = { story = self.story.id, page = pageno, links = self:pageLinks() }
    end)
    if not ok then log("E", Errors.line(Errors.new("RR-BUG-01", "page turn: " .. tostring(err)))) end
end

-- ---- stories ----------------------------------------------------------------------------------------------
function RusReader:openStory(story)
    S.current = story.id
    S.page = nil
    S.dirty = false
    save_local()
    if not write_story(story) then return show_error(Errors.new("RR-STORY-02", story_path(story))) end
    local file = story_path(story)
    local ok, err = pcall(function()
        -- the live reader first: this plugin instance may belong to a story that was closed since
        local RUI = require("apps/reader/readerui")
        local live = RUI.instance
        if live and live.document and live.switchDocument then
            live:switchDocument(file)
        elseif self.ui.document and self.ui.switchDocument then
            self.ui:switchDocument(file)
        else
            RUI:showReader(file)
        end
    end)
    if not ok then show_error(Errors.new("RR-STORY-03", err)) end
end

function RusReader:nextStory(skip_id)
    for _i, s in ipairs(Core.unread(S.st)) do if s.id ~= skip_id then return s end end
    return nil
end

function RusReader:finishStory()
    local story = self.story
    local evs = {}
    if setting("readerAutoKnown") then Core.auto_known(S.st, clock, story, self:pageLinks(), self:touched(), evs) end
    local _c, ev = Core.mark_done(S.st, clock, story.id)
    evs[#evs + 1] = ev
    append_events(evs)
    S.touched[story.id] = nil
    info("finished story", story.id)
    if online() and S.token then
        local res, err = do_sync({ skip_words = true })
        if not res then warn("quick sync after finishing failed:", Errors.line(err)) end
        local left = #Core.unread(S.st)
        if left < (setting("readerBuffer") or 4) then self:makeStory(true) end
    end
    local nxt = self:nextStory(story.id)
    if nxt then return self:openStory(nxt) end
    UIManager:show(ConfirmBox:new{
        text = _("Well done! No more stories are ready on this Kindle.\n\nMake a new one now? It takes a few minutes; RusReader tells you when it is here."),
        ok_text = _("Make a story"),
        ok_callback = guarded("make", function() self:makeStory() end),
    })
end

function RusReader:continueReading()
    ensure()
    if not S.token then return self:askPin(function() self:continueReading() end) end
    local function open()
        local cur = S.current and Core.story_by_id(S.st, S.current)
        if cur and not Core.is_done(S.st, cur.id) then return self:openStory(cur) end
        local nxt = self:nextStory()
        if nxt then return self:openStory(nxt) end
        UIManager:show(ConfirmBox:new{
            text = Errors.text(Errors.new("RR-STORY-01")) .. "\n\n" .. _("Make one now?"),
            ok_text = _("Make a story"),
            ok_callback = guarded("make", function() self:makeStory() end),
        })
    end
    if online() and os.time() - (S.last_sync or 0) > AUTO_SYNC_SECONDS then
        self:syncNow(true, open)
    else
        open()
    end
end

function RusReader:storyList()
    ensure()
    local rows, dlg = {}, nil
    for _i, s in ipairs(Core.unread(S.st)) do
        rows[#rows + 1] = { { text = s.title or s.id, callback = function() UIManager:close(dlg); self:openStory(s) end } }
    end
    for _i, s in ipairs(S.st.reader.stories or {}) do
        if Core.is_done(S.st, s.id) then
            rows[#rows + 1] = { { text = _("Read again: ") .. (s.title or s.id), callback = function() UIManager:close(dlg); self:openStory(s) end } }
        end
    end
    if #rows == 0 then return show_error(Errors.new("RR-STORY-01")) end
    rows[#rows + 1] = { { text = _("Close"), callback = function() UIManager:close(dlg) end } }
    dlg = ButtonDialog:new{ title = _("RusReader stories"), title_align = "center", buttons = rows }
    UIManager:show(dlg)
end

-- ---- flashcards ------------------------------------------------------------------------------------------
-- One card at a time: the front (the word, and in a story the sentence it is in), then the answer with
-- Again / Good / Easy for words you are learning or know, or Learn it / I know it for words that are new.
-- "Again" brings the card back at the end of the session. Answers go to the outbox like every other change.
function RusReader:runCards(cards, title, after)
    ensure()
    if #cards == 0 then
        say(_("No flashcards here right now."))
        if after then after() end
        return
    end
    local queue, i, done, again = {}, 0, 0, 0
    for _k, c in ipairs(cards) do queue[#queue + 1] = c end
    local today = Core.today()
    local story = self.story
    local function finish(stopped)
        if S.dirty and self.story then S.dirty = false; self:redraw() end
        info(string.format("flashcards (%s): %d answered, %d again%s", title, done, again, stopped and ", stopped" or ""))
        if done > 0 then
            say(string.format(_("%d flashcards done."), done) .. (again > 0 and ("\n" .. string.format(_("%d to look at again later."), again)) or ""), 3)
            if send_soon then pcall(send_soon) end
        end
        if after then after() end
    end
    local show_front
    local function answer(c)
        local lemma = c.lemma
        local meaning = Core.meaning_of(S.st, c.story, lemma)
        local w = Core.srs_of(S.st, lemma)
        local text = lemma .. "\n\n" .. (meaning ~= "" and meaning or _("(no translation yet)"))
        if c.context then text = text .. "\n\n" .. c.context end
        if w.x and w.x ~= "" and not c.context then text = text .. "\n\n" .. w.x end
        local dlg
        local function next_card() UIManager:close(dlg); show_front() end
        local rows
        if Core.reviewable(S.st, lemma) then
            local function grade(g)
                return guarded("flashcard", function()
                    local outcome, ev = Core.review(S.st, clock, lemma, g, today)
                    if ev then append_events({ ev }); S.dirty = true end
                    done = done + 1
                    if g == "again" then again = again + 1; if not c.again then c.again = true; queue[#queue + 1] = c end end
                    info("flashcard:", lemma, g, "->", tostring(outcome))
                    next_card()
                end)
            end
            local learn = w.s == "learning"
            rows = { {
                { text = _("Again"), callback = grade("again") },
                { text = _("Good"), callback = grade("good") },
                { text = learn and _("I know it now") or _("Easy"), callback = grade("graduate") },
            } }
        else
            local function to(target)
                return guarded("flashcard", function()
                    if target then
                        local changed, ev = Core.set_status(S.st, clock, lemma, target, meaning, c.story, nil)
                        if changed then append_events({ ev }); S.dirty = true end
                        if c.story then S.touched[c.story.id] = S.touched[c.story.id] or {}; S.touched[c.story.id][lemma] = true end
                    end
                    done = done + 1
                    next_card()
                end)
            end
            local st = Core.status_of(S.st, lemma, c.story, nil)
            rows = { {
                { text = (st == "learning" and "✓ " or "") .. _("Learn it"), callback = to("learning") },
                { text = _("I know it"), callback = to("known") },
                { text = _("Skip"), callback = to(nil) },
            } }
        end
        rows[#rows + 1] = { { text = _("Stop"), callback = function() UIManager:close(dlg); finish(true) end } }
        dlg = ButtonDialog:new{ title = text, title_align = "center", buttons = rows }
        UIManager:show(dlg)
    end
    show_front = function()
        i = i + 1
        local c = queue[i]
        if not c then return finish(false) end
        local text = string.format("%s · %d / %d", title, math.min(i, #cards), #cards) .. "\n\n" .. c.lemma
        if c.context then text = text .. "\n\n" .. c.context end
        local dlg
        dlg = ButtonDialog:new{
            title = text,
            title_align = "center",
            buttons = {
                { { text = _("Show the answer"), callback = guarded("flashcard", function() UIManager:close(dlg); answer(c) end) } },
                { { text = _("Stop"), callback = function() UIManager:close(dlg); finish(true) end } },
            },
        }
        UIManager:show(dlg)
    end
    show_front()
end

-- The words of the story on screen: its learning words, then its new ones (with the sentence they are in)
function RusReader:storyCards(at_end)
    local story = self.story
    if not story then return end
    local list = Core.story_cards(S.st, story)
    local cards = {}
    for _i, l in ipairs(list) do cards[#cards + 1] = { lemma = l, story = story, context = Core.story_context(S.st, story, l) } end
    self:runCards(cards, at_end and _("This story's words") or _("Warm-up"))
end

-- Every card due today (the Flashcards page's queue)
function RusReader:reviewDue()
    ensure()
    local cards = {}
    for _i, d in ipairs(Core.due_cards(S.st, Core.today())) do cards[#cards + 1] = { lemma = d.lemma } end
    if #cards == 0 then return say(_("No flashcards are due today. Well done!")) end
    self:runCards(cards, _("Flashcards"))
end

-- ---- PIN, sync, making stories ----------------------------------------------------------------------------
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
                guarded("unlock", function() self:unlock(pin, after) end)()
            end },
        } },
    }
    UIManager:show(dlg)
    pcall(function() dlg:onShowKeyboard() end)
end

function RusReader:unlock(pin, after)
    ensure()
    pin = tostring(pin or ""):gsub("^%s+", ""):gsub("%s+$", "")
    local t0 = now_ms()
    local plain = Core.vault_decrypt(VAULT, pin, Deps.hasher("sha256"))
    local keys = plain and Deps.json_decode(plain)
    if type(keys) ~= "table" then return show_error(Errors.new("RR-PIN-01")) end
    if type(keys.g) ~= "string" or #keys.g < 20 then return show_error(Errors.new("RR-PIN-02")) end
    S.token = keys.g   -- only the sync key is kept on the Kindle
    save_local()
    info("unlocked with the PIN in", since(t0))
    self:syncNow(false, after)
end

function RusReader:syncNow(quiet, after)
    ensure()
    if not S.token then return self:askPin(after) end
    NetworkMgr:runWhenOnline(guarded("sync", function()
        local msg = InfoMessage:new{ text = _("RusReader: syncing...") }
        UIManager:show(msg)
        UIManager:forceRePaint()
        local res, err = do_sync()
        UIManager:close(msg)
        if not res then
            show_error(err)
            if after and S.token and Core.unread(S.st)[1] then after() end
            return
        end
        if not quiet then
            local text = string.format(_("Synced. %d %s ready."), res.unread, res.unread == 1 and _("story") or _("stories"))
            if res.sent > 0 then text = text .. "\n" .. string.format(_("%d changes sent."), res.sent) end
            if res.pending > 0 then
                text = text .. "\n" .. string.format(_("%d changes reach your word list and settings the next time the website or the story job syncs."), res.pending)
            end
            say(text, after and 3 or nil)
        end
        if after then after() end
    end))
end

-- ---- story job progress ------------------------------------------------------------------------------------
-- After "Make a story now" the plugin asks the cloud every 15 seconds what the GitHub job is doing and shows it
-- (tap the box to hide it; the checks go on quietly and RusReader still says when the story is ready).
function RusReader:showProgress(text)
    local job = S.job
    if not job or job.hidden then return end
    local old = job.widget
    job.widget = InfoMessage:new{
        text = text,
        dismiss_callback = function()
            if S.job == job then job.hidden = true; job.widget = nil; info("progress box hidden; still watching the job") end
        end,
    }
    if old then old.dismiss_callback = nil; UIManager:close(old) end
    UIManager:show(job.widget)
end

function RusReader:endJob(job)
    if S.job ~= job then return end
    if job.widget then job.widget.dismiss_callback = nil; UIManager:close(job.widget); job.widget = nil end
    S.job = nil
end

function RusReader:pollJob(job)
    if S.job ~= job then return end
    local elapsed = os.time() - job.started
    if not online() or not S.token then
        info("story job: offline, stopped watching")
        return self:endJob(job)
    end
    if elapsed > JOB_TIMEOUT then
        local e = Errors.new("RR-GH-SLOW", Core.clock_text(elapsed))
        self:endJob(job)
        if job.quiet then return warn(Errors.line(e)) end
        return show_error(e)
    end
    local js, err = cloud().get_raw("jobstatus", job.after)
    self:handleJobStatus(job, js, err)
end

-- One answer of ?doc=jobstatus: update the box, finish, or give up. Schedules the next look.
function RusReader:handleJobStatus(job, js, err)
    if S.job ~= job then return end
    if js and tonumber(js.runAge) then job.started = os.time() - tonumber(js.runAge) end   -- GitHub's clock, not the Kindle's
    local elapsed = os.time() - job.started
    if not js then
        job.fails = job.fails + 1
        warn("story job status failed (" .. job.fails .. "):", Errors.line(err))
        if job.fails >= 4 then
            self:endJob(job)
            if not job.quiet then show_error(err) end
            return
        end
    else
        job.fails = 0
        local stage = Core.job_stage(js)
        if stage.text ~= job.last_text then
            info(string.format("story job %s: %s (%s, step %s of %s, %s)", tostring(js.id or "?"), stage.text,
                tostring(js.status), tostring(js.done or "?"), tostring(js.total or "?"), Core.clock_text(elapsed)))
            job.last_text = stage.text
        end
        if stage.finished then return self:jobFinished(job, stage, js) end
        local lines = { _("Making your story"), "" }
        if stage.head then lines[#lines + 1] = stage.head end
        lines[#lines + 1] = "▸ " .. _(stage.text) .. "…"
        if stage.done then   -- what is already finished, newest first (the last two)
            for i = #stage.done, math.max(1, #stage.done - 1), -1 do lines[#lines + 1] = "✓ " .. stage.done[i] end
        end
        lines[#lines + 1] = ""
        local foot = Core.clock_text(elapsed)
        if stage.age then
            foot = foot .. string.format(" · " .. _("last news %d s ago"), stage.age)
        elseif (tonumber(js.total) or 0) > 0 then
            foot = string.format(_("Step %d of %d"), tonumber(js.done) or 0, tonumber(js.total)) .. " · " .. foot
        end
        lines[#lines + 1] = foot
        if stage.quiet then lines[#lines + 1] = _("No news for a while: GitHub may be busy. Still waiting.") end
        lines[#lines + 1] = ""
        lines[#lines + 1] = _("Tap to hide. RusReader tells you when it is ready.")
        job.last_box = table.concat(lines, "\n")
        self:showProgress(job.last_box)
    end
    UIManager:scheduleIn(JOB_POLL_SECONDS, function() guarded("story job", function() self:pollJob(job) end)() end)
end

function RusReader:jobFinished(job, stage, js)
    self:endJob(job)
    local elapsed = Core.clock_text(os.time() - job.started)
    if stage.outcome == "nopin" then
        local e = Errors.new("RR-GH-PIN", "GitHub run " .. tostring(js.id))
        if job.quiet then return warn(Errors.line(e)) end
        return show_error(e)
    end
    if stage.outcome == "failed" then
        local e = Errors.new("RR-GH-JOB", "GitHub run " .. tostring(js.id) .. ": " .. tostring(js.conclusion))
        if job.quiet then return warn(Errors.line(e)) end
        return show_error(e)
    end
    local res, err = do_sync({ skip_words = true })
    if not res then
        if job.quiet then return warn("story job done, sync failed:", Errors.line(err)) end
        return show_error(err)
    end
    local nxt
    for _i, st in ipairs(Core.unread(S.st)) do
        if not job.known[st.id] then nxt = st; break end
    end
    info("story job finished in", elapsed, "-", res.unread, "stories ready,", nxt and ("new: " .. tostring(nxt.id)) or "none new")
    if nxt then
        UIManager:show(ConfirmBox:new{
            text = string.format(_("Your new story is ready (made in %s)."), elapsed) .. (nxt and nxt.title and ("\n\n" .. nxt.title) or ""),
            ok_text = _("Read it now"),
            cancel_text = _("Later"),
            ok_callback = guarded("open", function() if nxt then self:openStory(nxt) end end),
        })
    elseif not job.quiet then
        say(_("The story job finished but no new story was kept (a story must reach your known-words target). RusReader tries again within 20 minutes."))
    end
end

-- js = the job's status when attaching to a job that is already running (its real age and stage show at once)
function RusReader:watchJob(quiet, asked_epoch, js)
    if S.job then   -- already watching: show the same box again, with the time it has really been running
        if not quiet then
            S.job.hidden = false
            S.job.quiet = false
            self:showProgress(S.job.last_box or (_("Making your story") .. "…"))
        end
        return
    end
    local known = {}   -- stories already on the Kindle: any other one is the new story
    for _i, st in ipairs(S.st.reader.stories or {}) do known[st.id] = true end
    S.job = { started = os.time(), after = js and js.createdAt or Core.iso_now(asked_epoch or os.time()), known = known, quiet = quiet,
              hidden = quiet, fails = 0 }
    local job = S.job
    if js then   -- attached to a running job: show where it is now, not "starting"
        info("watching the story job that is already running (run", tostring(js.id) .. ", " .. Core.clock_text(tonumber(js.runAge) or 0) .. " so far)")
        return self:handleJobStatus(job, js)
    end
    if not quiet then self:showProgress(_("Making your story") .. "\n\n" .. _("Asking GitHub to start the story job") .. "…") end
    UIManager:scheduleIn(JOB_FIRST_POLL, function() guarded("story job", function() self:pollJob(job) end)() end)
end

function RusReader:makeStory(quiet)
    ensure()
    if not S.token then return self:askPin(function() self:makeStory() end) end
    local function go()
        -- A story is already being made (by this button, by the 20-minute clock, or before KOReader restarted):
        -- go back to its progress box. Nothing new is started.
        if S.job then return self:watchJob(quiet) end
        local running = cloud().get_raw("jobstatus")   -- no "after": only a job that is running now
        if type(running) == "table" and running.found and running.status ~= "completed" then
            return self:watchJob(quiet, nil, running)
        end
        local asked = os.time()
        local r, err = cloud().post("refill", { doc = "refill" })
        if not r then
            if quiet then return warn("asking for stories failed:", Errors.line(err)) end
            return show_error(err)
        end
        info("asked GitHub for stories:", tostring(r.status), r.running and "(a job is already running)" or "", "using the", tostring(r.using), "token",
            r.message and ("(" .. tostring(r.message) .. ")") or "", r.deviceScopes and ("scopes: " .. tostring(r.deviceScopes)) or "")
        if r.ok then
            self:watchJob(quiet, asked)
        else
            local e = Errors.github(r.status, r.message)
            if quiet then return warn(Errors.line(e)) end
            show_error(e)
        end
    end
    if quiet then return go() end
    NetworkMgr:runWhenOnline(guarded("make", go))
end

function RusReader:sendLog()
    ensure()
    if not S.token then return self:askPin(function() self:sendLog() end) end
    NetworkMgr:runWhenOnline(guarded("send log", function()
        local c = cloud()
        local _content, stamp = c.get("klog")
        local lines = {}
        for i = math.max(1, #mem_log - 400), #mem_log do lines[#lines + 1] = mem_log[i] end
        local env = { plugin = self.version, device = S.device, outbox = #S.st.events, stories = #(S.st.reader.stories or {}) }
        pcall(function() env.koreader = require("version"):getCurrentRevision() end)
        pcall(function() env.model = require("device").model end)
        local ok, err = c.put("klog", { at = Core.iso_now(), version = self.version, env = env, log = lines }, stamp)
        if ok then say(_("Log sent.")) else show_error(Errors.new("RR-LOG-01", Errors.line(err))) end
    end))
end

-- ---- settings (the website's, synced) ---------------------------------------------------------------------
function RusReader:changeSetting(key, value, touchmenu)
    local ok, ev = Core.set_setting(S.st, clock, key, value)
    if not ok then return end
    append_events({ ev })
    info("setting", key, "=", tostring(ev.v))
    if touchmenu and touchmenu.updateItems then pcall(function() touchmenu:updateItems() end) end
    if online() and S.token then
        local res, err = do_sync({ skip_words = true })
        if not res then warn("sending the setting failed (it waits in the outbox):", Errors.line(err)) end
    end
end

function RusReader:settingItem(d)
    local item = {
        text_func = function()
            ensure()
            if d.type == "bool" then return _(d.label) end
            return _(d.label) .. ": " .. Core.setting_label(d.key, setting(d.key))
        end,
        keep_menu_open = true,
        help_text = d.help,
    }
    if d.type == "bool" then
        item.checked_func = function() ensure(); return setting(d.key) == true end
        item.callback = guarded("setting", function(touchmenu) self:changeSetting(d.key, not setting(d.key), touchmenu) end)
    elseif d.type == "choice" then
        item.sub_item_table = {}
        for _i, c in ipairs(d.choices) do
            item.sub_item_table[#item.sub_item_table + 1] = {
                text = _(c[2]),
                radio = true,
                checked_func = function() ensure(); return setting(d.key) == c[1] end,
                callback = guarded("setting", function(touchmenu) self:changeSetting(d.key, c[1], touchmenu) end),
            }
        end
        item.keep_menu_open = nil
    elseif d.type == "int" then
        item.callback = guarded("setting", function(touchmenu)
            local SpinWidget = require("ui/widget/spinwidget")
            UIManager:show(SpinWidget:new{
                title_text = _(d.label),
                info_text = d.help,
                value = setting(d.key),
                value_min = d.min, value_max = d.max, value_step = d.step,
                value_hold_step = math.max(d.step * 5, math.floor((d.max - d.min) / 20)),
                precision = "%d",
                default_value = d.default,
                ok_text = _("Save"),
                callback = function(spin) self:changeSetting(d.key, spin.value, touchmenu) end,
            })
        end)
    elseif d.type == "text" then
        item.callback = guarded("setting", function(touchmenu)
            local dlg
            dlg = InputDialog:new{
                title = _(d.label),
                input = setting(d.key) or "",
                description = d.help,
                buttons = { {
                    { text = _("Cancel"), id = "close", callback = function() UIManager:close(dlg) end },
                    { text = _("Save"), is_enter_default = true, callback = function()
                        local v = dlg:getInputText()
                        UIManager:close(dlg)
                        self:changeSetting(d.key, v, touchmenu)
                    end },
                } },
            }
            UIManager:show(dlg)
            pcall(function() dlg:onShowKeyboard() end)
        end)
    end
    return item
end

function RusReader:settingGroup(group)
    local out = {}
    for _i, d in ipairs(Core.SETTINGS) do
        if d.group == group then out[#out + 1] = self:settingItem(d) end
    end
    return out
end

-- ---- updates ----------------------------------------------------------------------------------------------
function RusReader:updateContext()
    return { manifest_url = MANIFEST_URL, plugin_dir = PLUGIN_DIR, stage_dir = DATA_DIR .. "/staging", backup_dir = DATA_DIR .. "/previous" }
end

function RusReader:checkForUpdates()
    NetworkMgr:runWhenOnline(guarded("update check", function()
        local msg = InfoMessage:new{ text = _("Checking for updates...") }
        UIManager:show(msg)
        UIManager:forceRePaint()
        local t0 = now_ms()
        local m, why = Updater.check(MANIFEST_URL, self.version, Deps.updater_deps())
        UIManager:close(msg)
        info("update check in", since(t0) .. ":", tostring(why), m and m.version or "")
        if not m then
            if why == "up to date" then return say(_("RusReader is up to date: version ") .. self.version) end
            return show_error(Errors.new("RR-UPD-01", why))
        end
        UIManager:show(ConfirmBox:new{
            text = string.format(_("RusReader %s is available (you have %s).\n\n%s\n\nUpdate now?"), m.version, self.version, tostring(m.notes or "")),
            ok_text = _("Update"),
            ok_callback = guarded("update", function() self:applyUpdate(m) end),
        })
    end))
end

local function restart(text)
    if type(UIManager.askForRestart) == "function" then UIManager:askForRestart(text) else say(text) end
end

function RusReader:applyUpdate(m)
    local msg = InfoMessage:new{ text = _("Downloading the update...") }
    UIManager:show(msg)
    UIManager:forceRePaint()
    local t0 = now_ms()
    local ok, why = Updater.apply(m, self:updateContext(), Deps.updater_deps())
    UIManager:close(msg)
    info("update to", m.version, ok and "installed" or "FAILED", "in", since(t0), tostring(why))
    if ok then restart(_("RusReader was updated. Restart KOReader to use the new version."))
    else show_error(Errors.new("RR-UPD-02", why)) end
end

function RusReader:rollback()
    local ok, why = Updater.rollback(self:updateContext(), Deps.updater_deps())
    info("rollback:", tostring(ok), tostring(why))
    if ok then restart(_("Went back to the previous version. Restart KOReader.")) else show_error(Errors.new("RR-UPD-03", why)) end
end

-- ---- menu -------------------------------------------------------------------------------------------------
function RusReader:menuItems()
    return {
        rusreader_continue = { text = _("Continue reading"), callback = guarded("continue", function() self:continueReading() end) },
        rusreader_stories = { text = _("Stories"), callback = guarded("stories", function() self:storyList() end) },
        rusreader_review = {
            text_func = function()
                if not S.loaded then return _("Flashcards") end
                return string.format(_("Flashcards (%d due)"), #Core.due_cards(S.st, Core.today()))
            end,
            callback = guarded("flashcards", function() self:reviewDue() end),
        },
        rusreader_sync = { text = _("Sync now"), callback = guarded("sync", function() self:syncNow(false) end) },
        rusreader_make = {
            text_func = function() return S.job and _("Story is being made: show progress") or _("Make a story now") end,
            callback = guarded("make", function() self:makeStory() end),
        },
        rusreader_set_story = { text = _("Story settings"), sub_item_table_func = function() return self:settingGroup("story") end },
        rusreader_set_reader = { text = _("Reader settings"), sub_item_table_func = function() return self:settingGroup("reader") end },
        rusreader_set_more = {
            text = _("More settings"),
            sub_item_table = {
                { text = _("Story fine-tuning"), sub_item_table_func = function() return self:settingGroup("tuning") end },
                { text = _("Learning rules"), sub_item_table_func = function() return self:settingGroup("learning") end },
            },
        },
        rusreader_account = {
            text_func = function() ensure(); return S.token and _("Lock (forget the sync key)") or _("Unlock with your PIN") end,
            keep_menu_open = true,
            callback = guarded("account", function(touchmenu)
                ensure()
                if S.token then
                    S.token = nil
                    save_local()
                    info("locked")
                    say(_("Locked."))
                else
                    self:askPin()
                end
                if touchmenu and touchmenu.updateItems then pcall(function() touchmenu:updateItems() end) end
            end),
        },
        rusreader_help = {
            text = _("Updates and help"),
            sub_item_table = {
                { text = _("Check for updates"), callback = function() self:checkForUpdates() end },
                { text = _("Go back to the previous version"), callback = guarded("rollback", function() self:rollback() end) },
                { text = _("Show log"), keep_menu_open = true, callback = function()
                    UIManager:show(TextViewer:new{ title = _("RusReader log (newest last)"), text = #mem_log > 0 and table.concat(mem_log, "\n") or _("(empty)") })
                end },
                { text = _("Send log to the cloud"), callback = function() self:sendLog() end },
                { text = _("Version ") .. self.version, keep_menu_open = true, callback = function() end },
            },
        },
    }
end

function RusReader:addToMainMenu(menu_items)
    local items = self:menuItems()
    local tab_ok, res = pcall(install_tab)
    if tab_ok and res then
        menu_items.rusreader = { icon = tab_icon() }
        for k, v in pairs(items) do menu_items[k] = v end
    else
        -- KOReader without the menu order tables: one entry in the tools tab instead
        warn("could not add the RusReader tab:", tostring(res))
        local sub = {}
        for _i, id in ipairs(TAB_ITEMS) do if items[id] then sub[#sub + 1] = items[id] end end
        menu_items.rusreader = { text = _("RusReader"), sorting_hint = "tools", sub_item_table = sub }
    end
end

return RusReader
