-- RusReader for KOReader: safe starter.
-- It loads the real plugin (rr_main.lua). If that fails for any reason (a KOReader module with another name,
-- a typo in a new version), this still shows up in the menu with the error and a working "Check for updates",
-- so a broken version can always be replaced over Wi-Fi, without a cable.
local PLUGIN_DIR = (debug.getinfo(1, "S").source or ""):match("^@(.*)/[^/]*$") or "."

local ok, Real = pcall(dofile, PLUGIN_DIR .. "/rr_main.lua")
if ok and type(Real) == "table" then return Real end
local load_error = tostring(Real)

local WidgetContainer = require("ui/widget/container/widgetcontainer")
local UIManager = require("ui/uimanager")
local InfoMessage = require("ui/widget/infomessage")
local _ = require("gettext")

local function try_require(name)
    local ok2, m = pcall(require, name)
    if ok2 then return m end
    return nil
end

local Safe = WidgetContainer:extend{ name = "rusreader", is_doc_only = false }

function Safe:init()
    self.ui.menu:registerToMainMenu(self)
end

local function say(text)
    UIManager:show(InfoMessage:new{ text = text })
end

function Safe:run_update()
    local okm, Updater = pcall(dofile, PLUGIN_DIR .. "/rr_updater.lua")
    local okd, Deps = pcall(dofile, PLUGIN_DIR .. "/rr_deps.lua")
    if not (okm and okd) then
        say(_("The update tools cannot start: ") .. tostring(okm and Deps or Updater))
        return
    end
    local DataStorage = try_require("datastorage")
    local data_dir = DataStorage and (DataStorage:getDataDir() .. "/rusreader") or nil
    local lfs = try_require("libs/libkoreader-lfs")
    if data_dir and lfs then lfs.mkdir(data_dir) end
    local ctx = {
        manifest_url = "https://amangargindia.github.io/RusReader/kindle/manifest.json",
        plugin_dir = PLUGIN_DIR,
        stage_dir = data_dir and (data_dir .. "/staging") or nil,
        backup_dir = data_dir and (data_dir .. "/previous") or nil,
    }
    local current = Updater.read_version(PLUGIN_DIR .. "/_meta.lua") or "0.0.0"
    local deps = Deps.updater_deps()
    local function go()
        local m, msg = Updater.check(ctx.manifest_url, "0.0.0", deps)   -- a broken install always takes the latest version
        if not m then say(_("Update check failed: ") .. tostring(msg)); return end
        local done, res = Updater.apply(m, ctx, deps)
        if not done then say(_("The update did not work, nothing was changed: ") .. tostring(res)); return end
        local text = _("RusReader was repaired. Restart KOReader.")
        if type(UIManager.askForRestart) == "function" then UIManager:askForRestart(text) else say(text) end
    end
    local Net = try_require("ui/network/manager")
    if Net and Net.runWhenOnline then Net:runWhenOnline(go) else go() end
end

function Safe:addToMainMenu(menu_items)
    menu_items.rusreader = {
        text = _("RusReader (needs repair)"),
        sorting_hint = "more_tools",
        sub_item_table = {
            { text = _("Repair: download the latest version"), callback = function() self:run_update() end },
            { text = _("What went wrong"), keep_menu_open = true, callback = function() say(load_error) end },
        },
    }
end

return Safe
