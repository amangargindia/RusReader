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
                out[#out + 1] = cp < 128 and string.char(cp) or "?"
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
        local t = {}
        i = skip(s, i + 1)
        if s:sub(i, i) == "]" then return t, i + 1 end
        while true do
            local v; v, i = parse(s, i)
            t[#t + 1] = v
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
return M
