-- Minimal JSON decoder for the tests (KOReader brings its own on the Kindle)
local M = {}
local function skip(s, i) return s:find("[^ \t\r\n]", i) or #s + 1 end
local parse
local function str(s, i)
    local out, j = {}, i + 1
    while true do
        local c = s:sub(j, j)
        if c == '"' then return table.concat(out), j + 1 end
        if c == "\\" then
            local n = s:sub(j + 1, j + 1)
            local map = { n = "\n", t = "\t", r = "\r", b = "\b", f = "\f", ['"'] = '"', ["\\"] = "\\", ["/"] = "/" }
            if n == "u" then
                local cp = tonumber(s:sub(j + 2, j + 5), 16)
                if cp < 128 then out[#out + 1] = string.char(cp)
                elseif cp < 2048 then out[#out + 1] = string.char(192 + math.floor(cp / 64), 128 + cp % 64)
                else out[#out + 1] = string.char(224 + math.floor(cp / 4096), 128 + math.floor(cp / 64) % 64, 128 + cp % 64) end
                j = j + 6
            else out[#out + 1] = map[n]; j = j + 2 end
        else out[#out + 1] = c; j = j + 1 end
        if j > #s then error("unterminated string") end
    end
end
parse = function(s, i)
    i = skip(s, i)
    local c = s:sub(i, i)
    if c == "{" then
        local t = {}
        i = skip(s, i + 1)
        if s:sub(i, i) == "}" then return t, i + 1 end
        while true do
            local k; k, i = str(s, skip(s, i))
            i = skip(s, i); assert(s:sub(i, i) == ":"); 
            local v; v, i = parse(s, i + 1)
            t[k] = v
            i = skip(s, i)
            local d = s:sub(i, i)
            if d == "}" then return t, i + 1 end
            assert(d == ",", "bad object"); i = i + 1
        end
    elseif c == "[" then
        local t, n = {}, 0
        i = skip(s, i + 1)
        if s:sub(i, i) == "]" then return t, i + 1 end
        while true do
            local v; v, i = parse(s, i)
            n = n + 1
            t[n] = v   -- a null keeps its place (packed word rows have nulls)
            i = skip(s, i)
            local d = s:sub(i, i)
            if d == "]" then return t, i + 1 end
            assert(d == ",", "bad array"); i = i + 1
        end
    elseif c == '"' then return str(s, i)
    elseif s:sub(i, i + 3) == "true" then return true, i + 4
    elseif s:sub(i, i + 4) == "false" then return false, i + 5
    elseif s:sub(i, i + 3) == "null" then return nil, i + 4
    else
        local num = s:match("^-?%d+%.?%d*[eE]?[+-]?%d*", i)
        assert(num and #num > 0, "bad json at " .. i)
        return tonumber(num), i + #num
    end
end
function M.decode(s)
    local ok, v = pcall(function() local r = parse(s, 1); return r end)
    if ok then return v end
    return nil
end
local function enc(v, out)
    local t = type(v)
    if t == "nil" then out[#out + 1] = "null"
    elseif t == "boolean" then out[#out + 1] = tostring(v)
    elseif t == "number" then out[#out + 1] = (v == math.floor(v) and string.format("%d", v)) or tostring(v)
    elseif t == "string" then
        out[#out + 1] = '"' .. v:gsub('[%c"\\]', function(c)
            local m = { ['"'] = '\\"', ["\\"] = "\\\\", ["\n"] = "\\n", ["\t"] = "\\t", ["\r"] = "\\r" }
            return m[c] or string.format("\\u%04x", c:byte())
        end) .. '"'
    elseif t == "table" then
        local n = #v
        local is_array = n > 0 or next(v) == nil
        if is_array then for k in pairs(v) do if type(k) ~= "number" then is_array = false break end end end
        if is_array and next(v) == nil then out[#out + 1] = "[]" return end
        if is_array then
            out[#out + 1] = "["
            for i = 1, n do if i > 1 then out[#out + 1] = "," end enc(v[i], out) end
            out[#out + 1] = "]"
        else
            out[#out + 1] = "{"
            local first = true
            local keys = {}
            for k in pairs(v) do keys[#keys + 1] = tostring(k) end
            table.sort(keys)
            for _, k in ipairs(keys) do
                if not first then out[#out + 1] = "," end
                first = false
                enc(k, out); out[#out + 1] = ":"; local x = v[k]; if x == nil then x = v[tonumber(k)] end; enc(x, out)
            end
            out[#out + 1] = "}"
        end
    else error("cannot encode " .. t) end
end
function M.encode(v) local out = {}; enc(v, out); return table.concat(out) end
return M
