-- RusReader: real file, network and checksum functions for rr_updater.lua (shared by the plugin and its safe starter).
-- Everything outside Lua itself is required lazily and defensively, so a wrong module name cannot stop the plugin loading.
local lfs = require("libs/libkoreader-lfs")

local Deps = {}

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

-- One HTTP request: returns status code, body (or nil, error). headers and body are optional.
local function http_request(method, url, headers, body)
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
    local h = { ["User-Agent"] = "RusReader-KOReader-plugin" }
    for k, v in pairs(headers or {}) do h[k] = v end
    if body then h["Content-Length"] = tostring(#body) end
    if ok_su and socketutil.set_timeout then socketutil:set_timeout(15, 60) end
    local ok, code = pcall(function()
        return socket.skip(1, requester.request({
            url = url,
            method = method,
            sink = ltn12.sink.table(chunks),
            source = body and ltn12.source.string(body) or nil,
            headers = h,
        }))
    end)
    if ok_su and socketutil.reset_timeout then socketutil:reset_timeout() end
    if not ok then return nil, tostring(code) end
    if type(code) ~= "number" then return nil, tostring(code) end
    return code, table.concat(chunks)
end

local function http_get(url)
    return http_request("GET", url)
end

local function json_decode(s)
    for _i, name in ipairs({ "rapidjson", "json" }) do
        local ok, lib = pcall(require, name)
        if ok and type(lib) == "table" and lib.decode then
            local ok2, res = pcall(lib.decode, s)
            if ok2 and res ~= nil then return res end
        end
    end
    return nil
end

local function json_encode(v)
    for _i, name in ipairs({ "rapidjson", "json" }) do
        local ok, lib = pcall(require, name)
        if ok and type(lib) == "table" and lib.encode then
            local ok2, res = pcall(lib.encode, v)
            if ok2 and type(res) == "string" then return res end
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


Deps.write_file = write_file
Deps.rmtree = rmtree
Deps.http_get = http_get
Deps.http_request = http_request
Deps.json_encode = json_encode
Deps.hasher = hasher
Deps.json_decode = json_decode
Deps.updater_deps = updater_deps
return Deps
