-- RusReader updater: download a new version of this plugin from the cloud, check it, swap it in.
-- No KOReader code in here: every outside action (network, files, hashes) comes in through `deps`,
-- so the same code runs on the Kindle and in the tests on a computer. Lua 5.1 / LuaJIT.
--
-- manifest.json (written by tools/build_kindle.mjs, served from GitHub Pages):
--   { "name": "rusreader", "version": "0.1.1", "dir": "rusreader.koplugin", "notes": "...",
--     "files": [ { "path": "main.lua", "size": 123, "sha256": "...", "md5": "..." }, ... ] }
-- Files live at <manifest folder>/<dir>/<path>.

local Updater = {}

local function parse_version(v)
    local a, b, c = tostring(v or ""):match("^(%d+)%.(%d+)%.(%d+)")
    if not a then return nil end
    return { tonumber(a), tonumber(b), tonumber(c) }
end
Updater.parse_version = parse_version

-- true when `remote` is a newer version than `current` ("0.1.1" > "0.1.0"); an unreadable current counts as older
function Updater.is_newer(remote, current)
    local r, c = parse_version(remote), parse_version(current)
    if not r then return false end
    if not c then return true end
    for i = 1, 3 do
        if r[i] ~= c[i] then return r[i] > c[i] end
    end
    return false
end

-- version = "x.y.z" in the plugin's _meta.lua
function Updater.read_version(meta_path)
    local f = io.open(meta_path, "rb")
    if not f then return nil end
    local s = f:read("*a")
    f:close()
    return s:match('version%s*=%s*"([^"]+)"')
end

-- only plain relative paths made of letters, digits and _ - . /
local function safe_path(p)
    if type(p) ~= "string" or p == "" then return false end
    if not p:match("^[%w_%-%./]+$") then return false end
    if p:find("..", 1, true) then return false end
    if p:sub(1, 1) == "/" or p:sub(-1) == "/" or p:find("//", 1, true) then return false end
    return true
end
Updater.safe_path = safe_path

local function dir_of(p)
    return p:match("^(.*)/[^/]+$")
end

local function mkdir_p(root, rel, deps)
    local parent = dir_of(rel)
    if not parent then return true end
    local cur = root
    for part in parent:gmatch("[^/]+") do
        cur = cur .. "/" .. part
        if not deps.exists(cur) then
            local ok, err = deps.mkdir(cur)
            if not ok then return false, err end
        end
    end
    return true
end

local function lower(s) return (tostring(s or ""):lower()) end

-- Download and decode the manifest. Returns manifest table, or nil + reason.
function Updater.fetch_manifest(url, deps)
    if type(url) ~= "string" or not url:match("^https://") then return nil, "the update address must be https" end
    local code, body = deps.fetch(url)
    if code ~= 200 then return nil, "could not download the update list (" .. tostring(code) .. ")" end
    local m = deps.json_decode(body)
    if type(m) ~= "table" then return nil, "the update list is not readable" end
    if m.name ~= "rusreader" then return nil, "the update list is for something else" end
    if not parse_version(m.version) then return nil, "the update list has no version" end
    if not safe_path(m.dir) then return nil, "the update list has a bad folder" end
    if type(m.files) ~= "table" or #m.files == 0 then return nil, "the update list has no files" end
    local has_main, has_meta = false, false
    for _i, f in ipairs(m.files) do
        if type(f) ~= "table" or not safe_path(f.path) then return nil, "the update list has a bad file name" end
        if not (f.sha256 or f.md5) then return nil, "the update list has a file without a checksum" end
        if f.path == "main.lua" then has_main = true end
        if f.path == "_meta.lua" then has_meta = true end
    end
    if not (has_main and has_meta) then return nil, "the update list is missing main.lua or _meta.lua" end
    return m
end

-- Is there something newer? returns manifest (or nil), message
function Updater.check(url, current_version, deps)
    local m, err = Updater.fetch_manifest(url, deps)
    if not m then return nil, err end
    if Updater.is_newer(m.version, current_version) then return m, "update available" end
    return nil, "up to date", m
end

local function cleanup(path, deps)
    if deps.exists(path) then deps.rmtree(path) end
end

-- Download every file into <plugin>.new, check size/checksum/syntax, then swap folders.
-- The old version is kept as <plugin>.old. Returns true, message  or  false, reason.
-- ctx = { manifest_url, plugin_dir, stage_dir (optional), backup_dir (optional) }
-- stage_dir and backup_dir should be outside KOReader's plugins folder and on the same disk
-- (default: next to the plugin as <plugin>.new / <plugin>.old)
function Updater.apply(m, ctx, deps)
    local base = ctx.manifest_url:match("^(.*/)")
    if not base then return false, "bad update address" end
    base = base .. m.dir .. "/"
    local stage = ctx.stage_dir or (ctx.plugin_dir .. ".new")
    local backup = ctx.backup_dir or (ctx.plugin_dir .. ".old")

    cleanup(stage, deps)
    local ok, err = deps.mkdir(stage)
    if not ok then return false, "cannot create the update folder: " .. tostring(err) end

    local function fail(msg)
        cleanup(stage, deps)
        return false, msg
    end

    for _i, f in ipairs(m.files) do
        local code, body = deps.fetch(base .. f.path)
        if code ~= 200 or type(body) ~= "string" then
            return fail("could not download " .. f.path .. " (" .. tostring(code) .. ")")
        end
        if f.size and #body ~= f.size then
            return fail(f.path .. " has the wrong size")
        end
        local checked = false
        if f.sha256 and deps.sha256 then
            if lower(deps.sha256(body)) ~= lower(f.sha256) then return fail(f.path .. " failed the checksum") end
            checked = true
        end
        if f.md5 and deps.md5 then
            if lower(deps.md5(body)) ~= lower(f.md5) then return fail(f.path .. " failed the checksum") end
            checked = true
        end
        if not checked then return fail("no way to check " .. f.path .. " on this device") end

        local pok, perr = mkdir_p(stage, f.path, deps)
        if not pok then return fail("cannot create a folder: " .. tostring(perr)) end
        local wok, werr = deps.write_file(stage .. "/" .. f.path, body)
        if not wok then return fail("cannot write " .. f.path .. ": " .. tostring(werr)) end
        if f.path:match("%.lua$") then
            local sok, serr = deps.syntax_ok(stage .. "/" .. f.path)
            if not sok then return fail(f.path .. " has an error: " .. tostring(serr)) end
        end
    end

    -- swap
    cleanup(backup, deps)
    local rok, rerr = deps.rename(ctx.plugin_dir, backup)
    if not rok then return fail("cannot keep the old version: " .. tostring(rerr)) end
    local nok, nerr = deps.rename(stage, ctx.plugin_dir)
    if not nok then
        deps.rename(backup, ctx.plugin_dir)   -- put the old version back
        return fail("cannot install the new version: " .. tostring(nerr))
    end
    return true, "updated to " .. tostring(m.version)
end

-- Put the previous version back (the folder kept by apply)
function Updater.rollback(ctx, deps)
    local backup = ctx.backup_dir or (ctx.plugin_dir .. ".old")
    local bad = (ctx.stage_dir or ctx.plugin_dir) .. ".bad"
    if not deps.exists(backup) then return false, "there is no previous version to go back to" end
    cleanup(bad, deps)
    local ok, err = deps.rename(ctx.plugin_dir, bad)
    if not ok then return false, "cannot move the current version: " .. tostring(err) end
    local ok2, err2 = deps.rename(backup, ctx.plugin_dir)
    if not ok2 then
        deps.rename(bad, ctx.plugin_dir)
        return false, "cannot restore the previous version: " .. tostring(err2)
    end
    cleanup(bad, deps)
    return true, "went back to the previous version"
end

return Updater
