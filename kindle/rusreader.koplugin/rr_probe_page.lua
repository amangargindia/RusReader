-- Builds the test story (HTML) that KOReader opens. Every word is a link "rr:<word>" so a tap on a word
-- can be caught by the plugin; the style probes at the top show which underline styles this KOReader draws.
local Page = {}

-- tiny test dictionary for the popup: word -> "meaning (part of speech)"
Page.DICT = {
    ["книга"] = "book (noun)", ["читать"] = "to read (verb)", ["дом"] = "house, home (noun)",
    ["утром"] = "in the morning (adverb)", ["город"] = "city (noun)", ["друг"] = "friend (noun)",
    ["любить"] = "to love, like (verb)", ["кофе"] = "coffee (noun)", ["вода"] = "water (noun)",
    ["идти"] = "to go on foot (verb)", ["новый"] = "new (adjective)", ["хороший"] = "good (adjective)",
}

local SENTENCES = {
    "Утром я иду в город и читаю новую книгу.",
    "Мой друг любит хороший кофе и тёплую воду.",
    "Дом стоит у реки, и вокруг дома растут деревья.",
    "Сегодня мы идём в парк, потому что погода хорошая.",
    "Она читает книгу, а он пьёт кофе и смотрит в окно.",
    "В городе много людей, но мне нравится тихий дом.",
    "Вечером друзья приходят домой и рассказывают новости.",
    "Я хочу узнать новое слово и записать его в тетрадь.",
}

-- lowercase for Russian (Lua's lower() only handles ASCII): А-П -> а-п, Р-Я -> р-я, Ё -> ё
function Page.lower_ru(s)
    s = s:gsub("\208([\144-\159])", function(c) return "\208" .. string.char(c:byte() + 32) end)
    s = s:gsub("\208([\160-\175])", function(c) return "\209" .. string.char(c:byte() - 32) end)
    s = s:gsub("\208\129", "\209\145")
    return s
end

local function status_class(i)
    if i % 7 == 0 then return "s-new" end
    if i % 5 == 0 then return "s-learn" end
    return "s-known"
end

-- Wraps every Russian word (2-byte UTF-8 letters, lead byte D0/D1) in a link; other characters stay as they are
local function linked(sentence, counter)
    local out = {}
    local i, n = 1, #sentence
    while i <= n do
        local c = sentence:byte(i)
        if (c == 208 or c == 209) and i < n then
            local j = i
            while j < n do
                local d = sentence:byte(j)
                if (d == 208 or d == 209) then j = j + 2 else break end
            end
            local word = sentence:sub(i, j - 1)
            counter.n = counter.n + 1
            out[#out + 1] = string.format('<a href="rr:%s" class="%s">%s</a>', Page.lower_ru(word), status_class(counter.n), word)
            i = j
        else
            out[#out + 1] = sentence:sub(i, i)
            i = i + 1
        end
    end
    return table.concat(out)
end

function Page.build(opts)
    opts = opts or {}
    local flip = opts.flip and true or false   -- the "change a word and reload" probe flips the first word's class
    local counter = { n = 0 }
    local p = {}
    p[#p + 1] = [[<html><head><meta charset="utf-8"/><title>RusReader test story</title>
<style>
p { margin: 0 0 0.7em 0; text-indent: 0; }
a { text-decoration: none; color: black; }
.u-solid  { text-decoration: underline; }
.u-dotted { text-decoration: underline dotted; }
.u-dashed { text-decoration: underline dashed; }
.u-over   { text-decoration: overline; }
.b-dotted { border-bottom: 1px dotted black; }
.b-solid  { border-bottom: 1px solid black; }
.f-bold   { font-weight: bold; }
.f-ital   { font-style: italic; }
.s-new   { text-decoration: underline dotted; }
.s-learn { text-decoration: underline; }
.s-known { }
</style></head><body>
<h1>RusReader: test story</h1>
<p>Take a screenshot of the first page. Each line below is one way a word could look. Tell me which lines you can tell apart.</p>
<p>1. solid underline: <span class="u-solid">книга читать</span></p>
<p>2. dotted underline: <span class="u-dotted">книга читать</span></p>
<p>3. dashed underline: <span class="u-dashed">книга читать</span></p>
<p>4. line above: <span class="u-over">книга читать</span></p>
<p>5. dotted border: <span class="b-dotted">книга читать</span></p>
<p>6. solid border: <span class="b-solid">книга читать</span></p>
<p>7. bold: <span class="f-bold">книга читать</span></p>
<p>8. italic: <span class="f-ital">книга читать</span></p>
<p>9. plain: книга читать</p>
<p>Now the story. Every word is a link. Dotted = new, solid = learning, plain = known. Try: long press a word, tap a word, turn the page.</p>
]]
    local para = {}
    for round = 1, 4 do
        for i, s in ipairs(SENTENCES) do
            para[#para + 1] = linked(s, counter)
            if i % 3 == 0 then
                p[#p + 1] = "<p>" .. table.concat(para, " ") .. "</p>\n"
                para = {}
            end
        end
    end
    if #para > 0 then p[#p + 1] = "<p>" .. table.concat(para, " ") .. "</p>\n" end
    p[#p + 1] = '<h2>Words</h2><p>' .. (flip and "reload test: flipped" or "reload test: original") .. '</p><p>End of the test story.</p></body></html>'
    local html = table.concat(p)
    if flip then
        -- make the very first word look different, to measure what a status change costs
        html = html:gsub('class="s%-known"', 'class="s-learn"', 1)
    end
    return html
end

return Page
