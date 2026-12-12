-- Tests for kindle/rusreader.koplugin/rr_updater.lua, run with LuaJIT (the engine KOReader uses).
-- A fake cloud serves the real kindle/ folder; the "device" is a temp folder.
package.path = "tests/kindle/?.lua;" .. package.path
local Updater = dofile("kindle/rusreader.koplugin/rr_updater.lua")
local CURRENT = io.open("kindle/rusreader.koplugin/_meta.lua"):read("*a"):match('version%s*=%s*"([^"]+)"')
local json = require("minijson")

local failed = 0
local function ok(cond, label, extra)
    print((cond and "✓ " or "✗ ") .. label .. (extra and (" — " .. tostring(extra)) or ""))
    if not cond then failed = failed + 1 end
end
local function sh(cmd) return os.execute(cmd) end
local function read(path) local f = io.open(path, "rb"); if not f then return nil end local s = f:read("*a"); f:close(); return s end
local function write(path, s) local f = assert(io.open(path, "wb")); f:write(s); f:close() end
local function exists(p) local f = io.open(p, "rb"); if f then f:close(); return true end return sh("test -d '" .. p .. "'") == 0 end

local tmp = io.popen("mktemp -d"):read("*l")
local BASE = "https://amangargindia.github.io/RusReader/kindle/"
local overrides, status, fetched = {}, {}, {}

local function sha256(data)
    local p = tmp .. "/hash.tmp"; write(p, data)
    return io.popen("sha256sum '" .. p .. "'"):read("*l"):match("^(%x+)")
end
local function md5(data)
    local p = tmp .. "/hash.tmp"; write(p, data)
    return io.popen("md5sum '" .. p .. "'"):read("*l"):match("^(%x+)")
end

local deps = {
    fetch = function(url)
        fetched[#fetched + 1] = url
        if status[url] then return status[url], "" end
        if overrides[url] then return 200, overrides[url] end
        if url:sub(1, #BASE) ~= BASE then return 404, "" end
        local body = read("kindle/" .. url:sub(#BASE + 1))
        if body then return 200, body end
        return 404, ""
    end,
    json_decode = json.decode,
    write_file = function(p, s) local f, e = io.open(p, "wb"); if not f then return nil, e end f:write(s); f:close(); return true end,
    exists = exists,
    mkdir = function(p) return sh("mkdir '" .. p .. "'") == 0 end,
    rename = function(a, b) return os.rename(a, b) end,
    rmtree = function(p) return sh("rm -rf '" .. p .. "'") == 0 end,
    sha256 = sha256, md5 = md5,
    syntax_ok = function(p) local f, e = loadfile(p); return f ~= nil, e end,
}

local function fresh_device()
    sh("rm -rf '" .. tmp .. "/plugins'")
    sh("mkdir -p '" .. tmp .. "/plugins/rusreader.koplugin'")
    write(tmp .. "/plugins/rusreader.koplugin/main.lua", "-- old version")
    write(tmp .. "/plugins/rusreader.koplugin/_meta.lua", 'return { version = "0.0.9" }')
    return { manifest_url = BASE .. "manifest.json", plugin_dir = tmp .. "/plugins/rusreader.koplugin" }
end

-- ---- versions ----
ok(Updater.is_newer("0.1.1", "0.1.0") and Updater.is_newer("0.2.0", "0.1.9") and Updater.is_newer("1.0.0", "0.9.9"), "newer versions are detected")
ok(not Updater.is_newer("0.1.0", "0.1.0") and not Updater.is_newer("0.0.9", "0.1.0") and not Updater.is_newer("0.10.0", "0.10.1"), "same or older is not an update")
ok(Updater.is_newer("0.10.0", "0.9.0"), "0.10.0 is newer than 0.9.0 (numbers, not text)")
ok(not Updater.is_newer("garbage", "0.1.0") and Updater.is_newer("0.1.0", "?"), "unreadable versions are handled")
ok(Updater.read_version("kindle/rusreader.koplugin/_meta.lua") == CURRENT, "version is read from _meta.lua")
ok(Updater.safe_path("main.lua") and Updater.safe_path("sub/a_b-c.lua") and not Updater.safe_path("../x.lua") and not Updater.safe_path("/etc/passwd")
    and not Updater.safe_path("a//b") and not Updater.safe_path("a b.lua") and not Updater.safe_path("a/"), "file names: only plain relative paths")

-- ---- check ----
local ctx = fresh_device()
local m, msg = Updater.check(ctx.manifest_url, "0.0.9", deps)
ok(m and m.version == CURRENT, "check finds the update list and a newer version", msg)
local m2, msg2 = Updater.check(ctx.manifest_url, CURRENT, deps)
ok(m2 == nil and msg2 == "up to date", "check says up to date when versions match", msg2)
ok(select(2, Updater.check("http://example.com/manifest.json", "0.0.1", deps)):match("https"), "an http update address is refused")
status[BASE .. "manifest.json"] = 500
ok(select(2, Updater.check(ctx.manifest_url, "0.0.1", deps)):match("500"), "a server error is reported")
status[BASE .. "manifest.json"] = nil
overrides[BASE .. "manifest.json"] = "not json"
ok(select(2, Updater.check(ctx.manifest_url, "0.0.1", deps)):match("not readable"), "an unreadable update list is refused")
overrides[BASE .. "manifest.json"] = nil

local function manifest_with(mutate)
    local t = json.decode(read("kindle/manifest.json"))
    mutate(t)
    -- tiny encoder: only what the test manifests need
    local function enc(v)
        if type(v) == "table" then
            if #v > 0 then local o = {}; for _, x in ipairs(v) do o[#o + 1] = enc(x) end return "[" .. table.concat(o, ",") .. "]" end
            local o = {}; for k, x in pairs(v) do o[#o + 1] = '"' .. k .. '":' .. enc(x) end return "{" .. table.concat(o, ",") .. "}"
        elseif type(v) == "string" then return '"' .. v:gsub('\\', '\\\\'):gsub('"', '\\"'):gsub("\n", "\\n") .. '"'
        else return tostring(v) end
    end
    return enc(t)
end
overrides[BASE .. "manifest.json"] = manifest_with(function(t) t.files[2].path = "../evil.lua" end)
ok(select(2, Updater.check(ctx.manifest_url, "0.0.1", deps)):match("bad file name"), "a path that leaves the folder is refused")
overrides[BASE .. "manifest.json"] = manifest_with(function(t) t.files[2].sha256 = nil; t.files[2].md5 = nil end)
ok(select(2, Updater.check(ctx.manifest_url, "0.0.1", deps)):match("checksum"), "a file without a checksum is refused")
overrides[BASE .. "manifest.json"] = manifest_with(function(t) t.name = "other" end)
ok(select(2, Updater.check(ctx.manifest_url, "0.0.1", deps)):match("something else"), "an update list for another plugin is refused")
overrides[BASE .. "manifest.json"] = nil

-- ---- apply: success ----
ctx = fresh_device()
local manifest = Updater.check(ctx.manifest_url, "0.0.9", deps)
local done, dmsg = Updater.apply(manifest, ctx, deps)
ok(done, "update is applied", dmsg)
local same = true
for _, f in ipairs(manifest.files) do
    if read(ctx.plugin_dir .. "/" .. f.path) ~= read("kindle/rusreader.koplugin/" .. f.path) then same = false end
end
ok(same, "every installed file equals the published file")
ok(read(ctx.plugin_dir .. ".old/main.lua") == "-- old version", "the old version is kept as a backup")
ok(not exists(ctx.plugin_dir .. ".new"), "no half-finished folder is left behind")
ok(Updater.read_version(ctx.plugin_dir .. "/_meta.lua") == CURRENT, "the installed plugin reports the new version")

-- ---- rollback ----
local rb, rmsg = Updater.rollback(ctx, deps)
ok(rb and read(ctx.plugin_dir .. "/main.lua") == "-- old version", "rollback brings the old version back", rmsg)
ok(not exists(ctx.plugin_dir .. ".bad"), "rollback leaves nothing behind")
ok(select(1, Updater.rollback(ctx, deps)) == false, "rollback with no backup says so")

-- same again with the staging and backup folders outside the plugins folder
do
    local c = fresh_device()
    sh("mkdir -p '" .. tmp .. "/data'")
    c.stage_dir = tmp .. "/data/staging"
    c.backup_dir = tmp .. "/data/previous"
    local good2, msg3 = Updater.apply(manifest, c, deps)
    ok(good2 and read(c.backup_dir .. "/main.lua") == "-- old version" and not exists(c.stage_dir), "update with staging/backup outside the plugins folder", msg3)
    ok(exists(tmp .. "/plugins/rusreader.koplugin") and not exists(c.plugin_dir .. ".old") and not exists(c.plugin_dir .. ".new"), "nothing extra appears in the plugins folder")
    local rb2 = Updater.rollback(c, deps)
    ok(rb2 and read(c.plugin_dir .. "/main.lua") == "-- old version", "rollback works with those folders")
end

-- ---- apply: failures leave the installed version untouched ----
local function untouched(c) return read(c.plugin_dir .. "/main.lua") == "-- old version" and not exists(c.plugin_dir .. ".new") end

ctx = fresh_device()
local good = read("kindle/rusreader.koplugin/main.lua")
overrides[BASE .. "rusreader.koplugin/main.lua"] = good:sub(1, -2) .. "X"   -- same size, different content
local r1, e1 = Updater.apply(manifest, ctx, deps)
ok(not r1 and e1:match("checksum") and untouched(ctx), "a file that does not match its checksum is rejected", e1)

ctx = fresh_device()
overrides[BASE .. "rusreader.koplugin/main.lua"] = good .. "\n"             -- wrong size
local r2, e2 = Updater.apply(manifest, ctx, deps)
ok(not r2 and e2:match("size") and untouched(ctx), "a file with the wrong size is rejected", e2)
overrides[BASE .. "rusreader.koplugin/main.lua"] = nil

ctx = fresh_device()
status[BASE .. "rusreader.koplugin/rr_updater.lua"] = 404
local r3, e3 = Updater.apply(manifest, ctx, deps)
ok(not r3 and e3:match("404") and untouched(ctx), "a missing file stops the update", e3)
status[BASE .. "rusreader.koplugin/rr_updater.lua"] = nil

-- a correct checksum is not enough: a file with a Lua error must not be installed
ctx = fresh_device()
local broken = "this is not ( lua"
local bm = json.decode(read("kindle/manifest.json"))
for _, f in ipairs(bm.files) do
    if f.path == "rr_core.lua" then f.size = #broken; f.sha256 = sha256(broken); f.md5 = md5(broken) end
end
overrides[BASE .. "rusreader.koplugin/rr_core.lua"] = broken
local r4, e4 = Updater.apply(bm, ctx, deps)
ok(not r4 and e4:match("error") and untouched(ctx), "a file with a Lua error is rejected before it is installed", e4)
overrides[BASE .. "rusreader.koplugin/rr_core.lua"] = nil

-- a device that can compute no checksum must refuse
ctx = fresh_device()
local nohash = {}
for k, v in pairs(deps) do nohash[k] = v end
nohash.sha256, nohash.md5 = nil, nil
local r5, e5 = Updater.apply(manifest, ctx, nohash)
ok(not r5 and e5:match("no way to check") and untouched(ctx), "no checksum available on the device: the update is refused", e5)

-- the swap fails halfway: the old version is put back
ctx = fresh_device()
local calls = 0
local flaky = {}
for k, v in pairs(deps) do flaky[k] = v end
flaky.rename = function(a, b) calls = calls + 1; if calls == 2 then return nil, "disk error" end return os.rename(a, b) end
local r6, e6 = Updater.apply(manifest, ctx, flaky)
ok(not r6 and read(ctx.plugin_dir .. "/main.lua") == "-- old version" and not exists(ctx.plugin_dir .. ".new"), "a failure during the swap restores the old version", e6)

sh("rm -rf '" .. tmp .. "'")
if failed > 0 then print(failed .. " updater check(s) FAILED"); os.exit(1) end
print("All updater checks passed")
