-- Tests for kindle/rusreader.koplugin/rr_core.lua: the reader's logic, which mirrors the website (lemma.js, reader.js).
package.path = "tests/kindle/?.lua;" .. package.path
local json = require("minijson")
local Core = dofile("kindle/rusreader.koplugin/rr_core.lua")

local failed = 0
local function ok(cond, label, extra)
    print((cond and "✓ " or "✗ ") .. label .. (extra and (" — " .. tostring(extra)) or ""))
    if not cond then failed = failed + 1 end
end

-- ---- text ----
ok(Core.norm("Ёлка") == "елка" and Core.norm("ПРИВЕТ") == "привет" and Core.norm(" Я́ ") == "я", "norm: lower case, ё → е, stress marks, trim")
ok(Core.norm("Шёл") == "шел" and Core.norm("ЮЖНЫЙ Эх") == "южный эх", "norm: every capital letter (Р-Я too)")
local toks = Core.tokenize("— Кто-то пришёл, сказал Иван. OK 42!")
local forms = {}
for _, t in ipairs(toks) do forms[#forms + 1] = t.form end
ok(table.concat(forms, "|") == "Кто-то|пришёл|сказал|Иван", "tokenize: Russian words only, hyphenated kept whole", table.concat(forms, "|"))
ok(toks[1].i > 1 and ("— Кто-то пришёл"):sub(toks[1].i, toks[1].j) == "Кто-то", "tokenize: byte positions are right")
ok(#Core.tokenize("word - слово -") == 1, "a lone dash is not part of a word")
ok(Core.escape('<a href="x">&') == "&lt;a href=&quot;x&quot;&gt;&amp;", "escape")
ok(Core.iso_epoch("1970-01-02T00:00:01.000Z") == 86401 and Core.iso_epoch("2026-12-12T00:00:00Z") == 1797033600, "ISO time → epoch", Core.iso_epoch("2026-12-12T00:00:00Z"))
ok(Core.iso_epoch(Core.iso_now(1797033600)) == 1797033600, "iso_now and iso_epoch agree")

-- ---- word list (packed like store.js packWords) ----
local data = json.decode([[{
  "packed": { "v": 5, "k": ["id","word","meaning","pos","rank","status","source","notes","exampleSentence","headword","tally","reps","lapses","easeFactor","interval","nextReview","lastSeen","lastReviewed","createdAt","graduatedAt","updatedAt","deleted"],
    "rows": [
      ["w1","идти","to go",null,50,"known"],
      ["w2","книга","book",null,300,"learning"],
      ["w3","стать","to become",null,100,"dont_know"],
      ["w4","сталь","steel",null,4000],
      ["w5","дом","house",null,20,"ignored"],
      ["w6","Ёж","hedgehog",null,5000,"new"],
      ["w7","старый","old",null,60,"known",null,null,null,null,null,null,null,null,null,null,null,null,null,null,null,1],
      ["w8","книга","book (dup, untouched)",null,10,"new"]
    ] },
  "kindleApplied": { "e-old": "2026-12-01T00:00:00.000Z" },
  "rules": { "readerAutoKnown": true }
}]])
local idx, count = Core.word_index(data)
ok(count == 6, "word index: 6 dictionary words (deleted row skipped, duplicate merged)", count)
ok(idx["идти"].s == "known" and idx["еж"].m == "hedgehog" and idx["сталь"].s == "new", "word index: status, meaning, default status new, ё folded")
ok(idx["книга"].s == "learning", "word index: a sorted row beats an untouched duplicate (lexPriority)")
ok(idx["старый"] == nil, "word index: deleted words are not there")
ok(Core.reader_status("dont_know") == "learning" and Core.reader_status(nil) == "new", "reader status: the Do Not Know queue shows as learning")

-- ---- a story ----
local story = {
    id = "s1", createdAt = "2026-12-12T01:00:00Z", title = "Иван и книга",
    s = {
        { ru = "Иван взял книгу.", en = "Ivan took the book.", gr = "взял: past of взять" },
        { ru = "Он стал читать.", en = "He started to read." },
        { ru = "— Это сталь?", en = "Is it steel?" },
        { ru = "Иван идёт домой.", en = "Ivan goes home." },
    },
    f = { ["иван"] = { "иван" }, ["взял"] = { "взять" }, ["книгу"] = { "книга" }, ["он"] = { "он" },
          ["стал"] = { "стать", "сталь" }, ["читать"] = { "читать" }, ["это"] = { "это" }, ["сталь"] = { "сталь" },
          ["идет"] = { "идти" }, ["домой"] = "домой" },
    n = { "иван" },
    g = { ["взять"] = "to take", ["читать"] = "to read" },
    sum = { "Past tense", "Accusative" },
    cov = { pct = 96.5 },
}
local st = Core.new_state()
st.words = idx
st.reader = { stories = { story, { id = "s0", createdAt = "2026-12-11T00:00:00Z", s = { { ru = "Да." } } } }, done = { s0 = "2026-12-11T05:00:00Z" }, fix = {} }
Core.rebuild_overlay(st)

local tk = Core.story_tokens(story)
ok(#tk == 11 and tk[1].form == "Иван" and tk[11].form == "домой" and tk[5].s == 2, "story tokens: 11 words, in order, with sentence numbers", #tk)
ok(Core.lemma_of(st, story, "Книгу") == "книга" and Core.lemma_of(st, story, "идёт") == "идти" and Core.lemma_of(st, story, "домой") == "домой", "lemma: from the story's table (ё folded, string entries too)")
ok(Core.lemma_of(st, story, "слово") == "слово", "lemma: a form missing from the table is its own dictionary word")
ok(Core.status_of(st, "иван", story, "Иван") == "ignored", "a name not in the word list counts as ignored")
ok(Core.status_of(st, "стать", story, "стал") == "learning" and Core.status_of(st, "взять", story, "взял") == "new", "status: learning (dont_know) and new (not in the list)")
ok(Core.meaning_of(st, story, "взять") == "to take" and Core.meaning_of(st, story, "книга") == "book", "meaning: word list first, then the story's glossary")
local rd = Core.readings_of(story, "стал")
ok(#rd == 2 and rd[2] == "сталь", "readings for 'not this word'")
local paras = Core.paragraphs(story)
ok(#paras == 3 and #paras[1] == 2 and paras[2][1] == 3 and paras[3][1] == 4, "paragraphs: a dialogue line gets its own paragraph", #paras)

local unread = Core.unread(st)
ok(#unread == 1 and unread[1].id == "s1", "unread: finished stories are left out")

-- ---- HTML ----
local html = Core.story_html(st, story, { ready = 2 })
ok(html:find('<a href="rr:2"><span class="n">взял</span></a>', 1, true) ~= nil, "HTML: a new word is a link with the dotted class")
ok(html:find('<a href="rr:3"><span class="l">книгу</span></a>', 1, true) ~= nil, "HTML: a learning word has the solid class")
ok(html:find('<a href="rr:1">Иван</a>', 1, true) ~= nil and html:find('<a href="rr:10">идёт</a>', 1, true) ~= nil, "HTML: names and known words are plain links")
ok(html:find('<a href="rr:11">', 1, true) and not html:find('rr:12', 1, true), "HTML: link numbers match the story's tokens")
ok(html:find("rr:next", 1, true) and html:find("Words in this story", 1, true) and html:find("Past tense", 1, true), "HTML: words page, grammar notes and the next-story link")
ok(html:find("made for you at 96.5%% known") and html:find("2 more stories ready", 1, true), "HTML: info line")
ok(html:find("<p>— <a href=\"rr:7\">", 1, true) ~= nil, "HTML: dialogue paragraph")
ok(select(2, html:gsub("<p>", "")) >= 3, "HTML: paragraphs")
ok(html:find("span.n { border-bottom: 1px dotted", 1, true) and html:find("span.l { text-decoration: underline", 1, true), "HTML: the styles that the Kindle test showed work")

-- ---- taps ----
local n = 0
local clock = { now = function() n = n + 1; return string.format("2026-12-12T02:00:%02d.000Z", n) end, id = function() return "e" .. (n + 1) end }
local lemma, form, si, changed = Core.tap(st, clock, story, 2, nil)
ok(lemma == "взять" and form == "взял" and si == 1 and changed and Core.status_of(st, "взять") == "learning", "first tap on a new word: it becomes learning")
ok(#st.events == 1 and st.events[1].k == "s" and st.events[1].to == "learning" and st.events[1].m == "to take", "the change is an outbox event with the meaning")
lemma, form, si, changed = Core.tap(st, clock, story, 2, "взять")
ok(changed and Core.status_of(st, "взять") == "known", "tapping the same word again cycles learning → known")
lemma, form, si, changed = Core.tap(st, clock, story, 3, nil)
ok(lemma == "книга" and not changed and Core.status_of(st, "книга") == "learning", "a tap on a learning word only opens the popup")
ok(not Core.set_status(st, clock, "книга", "learning"), "setting the same status again does nothing")
ok(Core.set_status(st, clock, "дом", "new"), "ignored → new")

-- not this word
Core.set_fix(st, clock, "стал", "сталь")
ok(Core.lemma_of(st, story, "стал") == "сталь", "'not this word' changes the form's dictionary word at once")
st.reader.fix["стал"] = { l = "стать", t = "2026-12-12T09:00:00.000Z" }
ok(Core.lemma_of(st, story, "стал") == "стать", "a newer correction from the cloud wins")
st.reader.fix["стал"] = nil

-- auto known: page 2 links (5..8): он стал читать это
local touched = { ["читать"] = true }
local before = #st.events
local k = Core.auto_known(st, clock, story, { 4, 5, 6, 7, 8, 8, 99 }, touched)
ok(k == 3 and Core.status_of(st, "он") == "known" and Core.status_of(st, "это") == "known" and Core.status_of(st, "сталь") == "known", "turning the page: untouched new words become known", k)
ok(Core.status_of(st, "читать") == "new" and Core.status_of(st, "книга") == "learning", "tapped words stay new; learning words are not touched")
ok(#st.events == before + 3, "one event per word")

-- token lookup for long press
ok(Core.token_for_form(story, "КНИГУ") == 3 and Core.token_for_form(story, "нет") == nil, "long press: find the word in the story by its text")

-- finished
ok(Core.mark_done(st, clock, "s1") and Core.is_done(st, "s1") and #Core.unread(st) == 0, "finishing a story")
ok(not Core.mark_done(st, clock, "s1"), "finishing twice adds nothing")

-- ---- overlay vs applied ----
local st2 = Core.new_state()
st2.words = { ["кот"] = { s = "new", m = "cat" } }
st2.events = { { id = "a", k = "s", at = "2026-12-12T00:00:00Z", l = "кот", to = "known" } }
Core.rebuild_overlay(st2)
ok(Core.status_of(st2, "кот") == "known", "an event not yet applied shows on the Kindle")
st2.applied = { a = true }
st2.words["кот"].s = "learning"   -- the website applied it, then you changed it there
Core.rebuild_overlay(st2)
ok(Core.status_of(st2, "кот") == "learning", "once applied, the word list is the truth again")

-- ---- events merge / prune ----
local now = Core.iso_epoch("2026-12-12T00:00:00Z")
local merged = Core.merge_events({ { id = "x", at = "2026-12-10T00:00:00Z" }, { id = "y", at = "2026-12-11T00:00:00Z" } },
    { { id = "y", at = "2026-12-11T00:00:00Z" }, { id = "z", at = "2026-12-01T00:00:00Z" }, { bad = 1 } })
ok(#merged == 3 and merged[1].id == "z", "merge events: union by id, oldest first, junk dropped")
local pruned = Core.prune_events(merged, { z = true, x = true }, now)
ok(#pruned == 2 and pruned[1].id == "x", "prune: applied events older than 3 days go, recent ones stay", #pruned)
ok(#Core.prune_events({ { id = "q", at = "2026-01-01T00:00:00Z" } }, {}, now) == 0, "prune: nothing older than 90 days")

-- ---- vault ----
local function sha256_hex(msg)   -- small pure-Lua SHA-256 (LuaJIT bit ops), only for this test
    local bit = require("bit")
    local band, bor, bxor, bnot, rshift, lshift, ror = bit.band, bit.bor, bit.bxor, bit.bnot, bit.rshift, bit.lshift, bit.ror
    local K = { 0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2 }
    local H = { 0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19 }
    local len = #msg
    msg = msg .. "\128" .. string.rep("\0", (55 - len) % 64) .. string.char(0, 0, 0, 0,
        band(rshift(len * 8, 24), 255), band(rshift(len * 8, 16), 255), band(rshift(len * 8, 8), 255), band(len * 8, 255))
    for chunk = 1, #msg, 64 do
        local w = {}
        for i = 0, 15 do
            local a, b, c, d = msg:byte(chunk + i * 4, chunk + i * 4 + 3)
            w[i] = bor(lshift(a, 24), lshift(b, 16), lshift(c, 8), d)
        end
        for i = 16, 63 do
            local s0 = bxor(ror(w[i - 15], 7), ror(w[i - 15], 18), rshift(w[i - 15], 3))
            local s1 = bxor(ror(w[i - 2], 17), ror(w[i - 2], 19), rshift(w[i - 2], 10))
            w[i] = bit.tobit(w[i - 16] + s0 + w[i - 7] + s1)
        end
        local a, b, c, d, e, f, g, h = H[1], H[2], H[3], H[4], H[5], H[6], H[7], H[8]
        for i = 0, 63 do
            local S1 = bxor(ror(e, 6), ror(e, 11), ror(e, 25))
            local ch = bxor(band(e, f), band(bnot(e), g))
            local t1 = bit.tobit(h + S1 + ch + K[i + 1] + w[i])
            local S0 = bxor(ror(a, 2), ror(a, 13), ror(a, 22))
            local maj = bxor(band(a, b), band(a, c), band(b, c))
            local t2 = bit.tobit(S0 + maj)
            h, g, f, e, d, c, b, a = g, f, e, bit.tobit(d + t1), c, b, a, bit.tobit(t1 + t2)
        end
        H[1], H[2], H[3], H[4] = bit.tobit(H[1] + a), bit.tobit(H[2] + b), bit.tobit(H[3] + c), bit.tobit(H[4] + d)
        H[5], H[6], H[7], H[8] = bit.tobit(H[5] + e), bit.tobit(H[6] + f), bit.tobit(H[7] + g), bit.tobit(H[8] + h)
    end
    local out = {}
    for i = 1, 8 do out[i] = bit.tohex(H[i], 8) end
    return table.concat(out)
end
ok(sha256_hex("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", "test helper: SHA-256 is right")
local plain = Core.vault_decrypt("4a1054160b10545c416d47514246475b5a575d6b0103010705070503090b525652565652134f", "1234")
ok(plain and json.decode(plain).g == "ghp_testtoken_0123456789abcdef", "vault: the website's XOR vault opens with the PIN")
local wrong = Core.vault_decrypt("4a1054160b10545c416d47514246475b5a575d6b0103010705070503090b525652565652134f", "9999")
ok(not (wrong and json.decode(wrong)), "vault: a wrong PIN gives nothing readable")
local V2 = "v2:00112233445566778899aabbccddeeff:08d2885f0331580a:f03d613b1f1c473658b07a93d15bdd2f82f546b3056239140ebf0d5cccbdc1ee954121e288a1bdf20dd7b9128f268a45b8"
local p2 = Core.vault_decrypt(V2, "4321", sha256_hex)
ok(p2 and json.decode(p2).g == "ghp_testtoken_0123456789abcdef", "vault: a v2 vault opens too")
ok(Core.vault_decrypt(V2, "1111", sha256_hex) == nil, "vault v2: a wrong PIN is refused by the check")
local real = dofile("kindle/rusreader.koplugin/rr_vault.lua")
local src = io.open("src/js/vault.js"):read("*a")
ok(type(real) == "string" and src:find('ENCRYPTED_VAULT = "' .. real .. '"', 1, true), "rr_vault.lua carries the website's vault")

-- ---- sync against a fake cloud ----
local function copy(v)   -- deep copy that keeps holes (nulls in packed rows)
    if type(v) ~= "table" then return v end
    local o = {}
    for k, x in pairs(v) do o[k] = copy(x) end
    return o
end
local function fake_cloud(docs)
    local stamps, calls = {}, {}
    for k in pairs(docs) do stamps[k] = "t0" end
    local c = { docs = docs, calls = calls, conflicts = 0, stamps = stamps }
    c.get = function(doc, since)
        calls[#calls + 1] = "get " .. doc .. (since and (" since " .. since) or "")
        if since and since == stamps[doc] then return nil, stamps[doc], nil, true end
        return copy(docs[doc]), stamps[doc]
    end
    c.put = function(doc, content, base)
        calls[#calls + 1] = "put " .. doc
        if c.conflicts > 0 then c.conflicts = c.conflicts - 1; return nil, { code = "RR-SYNC-409" } end
        if base ~= stamps[doc] then return nil, { code = "RR-SYNC-409" } end
        docs[doc] = json.decode(json.encode(content))   -- what the plugin sends must be valid JSON
        stamps[doc] = "t" .. #calls
        return stamps[doc]
    end
    return c
end
local st3 = Core.new_state()
st3.events = { { id = "k1", k = "s", at = "2026-12-12T01:00:00.000Z", l = "кот", to = "known", m = "cat" } }
data.rules = { readerAutoKnown = false, storyLengthWords = 333, llmEffort = "minimal", promptNewCount = "x" }
local cl = fake_cloud({
    data = data,
    reader = { stories = { story }, done = {}, fix = { ["стал"] = { l = "стать", t = "x" } } },
    kobox = { v = 1, ev = { { id = "other", k = "d", at = "2026-12-11T00:00:00.000Z", sid = "s9" } } },
})
cl.conflicts = 1
local res, err = Core.sync(st3, cl, now)
ok(res and res.words == 6 and res.unread == 1 and res.sent == 1, "sync: words and stories read, one change sent", err and err.code or (res and res.sent))
ok(res.changed.data and res.changed.reader, "sync: reports what changed")
ok(#cl.docs.kobox.ev == 2 and cl.docs.kobox.ev[2].id == "k1", "sync: the outbox keeps other devices' events and adds ours")
ok(st3.applied["e-old"] and st3.reader.fix["стал"].l == "стать", "sync: applied ids and corrections arrive")
ok(Core.setting(st3, "readerAutoKnown") == false and Core.setting(st3, "storyLengthWords") == 333, "sync: the website's settings arrive as they are", Core.setting(st3, "storyLengthWords"))
ok(Core.setting(st3, "llmEffort") == "none" and Core.setting(st3, "promptNewCount") == 5, "settings: old values mapped, bad values fall back to the default")
ok(res.pending == 2, "sync: events not applied by the website yet are counted", res.pending)
local calls_before = #cl.calls
local res2 = Core.sync(st3, cl, now)
local wrote = false
for i = calls_before + 1, #cl.calls do if cl.calls[i]:match("^put") then wrote = true end end
ok(res2 and not wrote and not res2.changed.data and not res2.changed.reader, "sync again: unchanged docs are not downloaded, nothing written")
ok(cl.calls[calls_before + 1] == "get data since t0", "sync: asks for the word list only if it changed", cl.calls[calls_before + 1])
calls_before = #cl.calls
Core.sync(st3, cl, now, { skip_words = true })
ok(cl.calls[calls_before + 1]:match("^get reader"), "quick sync skips the word list")
-- the website applied k1: after the next sync it leaves the overlay; 4 days later it leaves the outbox
cl.docs.data.kindleApplied = { k1 = "2026-12-12T01:00:00.000Z", other = "2026-12-12T01:00:00.000Z" }
cl.docs.data.packed.rows[#cl.docs.data.packed.rows + 1] = { "w9", "кот", "cat", nil, 900, "known" }
cl.stamps.data = "t-new"
Core.sync(st3, cl, now + 4 * 86400)
ok(Core.status_of(st3, "кот") == "known" and #cl.docs.kobox.ev == 0, "applied events leave the outbox after 3 days", #cl.docs.kobox.ev)
local bad = fake_cloud({})
bad.get = function() return nil, nil, { code = "RR-SYNC-5XX", detail = "HTTP 500" } end
local r4, e4 = Core.sync(Core.new_state(), bad, now)
ok(r4 == nil and e4.code == "RR-SYNC-5XX" and e4.step == "words", "sync: a cloud error is reported with its step, nothing changes")
local busy = fake_cloud({ data = data, reader = { stories = {} }, kobox = { v = 1, ev = {} } })
busy.conflicts = 10
local st5 = Core.new_state()
st5.events = { { id = "q1", k = "d", at = "2026-12-12T01:00:00.000Z", sid = "s1" } }
local r5, e5 = Core.sync(st5, busy, now)
ok(r5 == nil and e5.code == "RR-SYNC-409" and e5.step == "outbox" and #st5.events == 1, "sync: endless conflicts give up after 4 tries, the change stays")

-- ---- settings ----
local st6 = Core.new_state()
st6.rules = { storyLengthWords = 400 }
ok(Core.setting(st6, "storyLengthWords") == 400 and Core.setting(st6, "readerBuffer") == 4, "setting: cloud value, else the default")
local ch, ev6 = Core.set_setting(st6, clock, "storyLengthWords", 9999)
ok(ch and ev6.k == "r" and ev6.key == "storyLengthWords" and ev6.v == 1500 and Core.setting(st6, "storyLengthWords") == 1500, "set_setting: clamped, an outbox event, shown at once")
ok(not Core.set_setting(st6, clock, "storyLengthWords", 1500), "set_setting: the same value adds nothing")
ok(not Core.set_setting(st6, clock, "nope", 1) and not Core.set_setting(st6, clock, "proofread", "yes"), "set_setting: unknown keys and wrong types are refused")
ok(Core.set_setting(st6, clock, "promptTopic", "  космос  ") and Core.setting(st6, "promptTopic") == "космос", "set_setting: text is trimmed")
ok(Core.set_setting(st6, clock, "llmEffort", "high") and Core.setting_label("llmEffort", "high") == "High", "set_setting: a choice, with its label")
ok(Core.setting_label("proofread", false) == "off" and Core.setting_label("promptTopic", "") == "any", "setting labels")
st6.applied[ev6.id] = true
st6.rules.storyLengthWords = 600   -- the website applied it, then changed it again
Core.rebuild_overlay(st6)
ok(Core.setting(st6, "storyLengthWords") == 600, "once applied, the website's value is the truth again")
for _i, d in ipairs(Core.SETTINGS) do
    if Core.clean_setting(d.key, d.default) ~= d.default then ok(false, "default of " .. d.key .. " is valid") end
end
ok(#Core.SETTINGS == 16, "16 settings")

-- ---- story job progress ----
local function stage(js) return Core.job_stage(js) end
ok(stage({ found = false }).text:find("Asking", 1, true) and not stage({ found = false }).finished, "job: not started yet")
ok(stage({ found = true, status = "queued" }).text:find("Waiting", 1, true), "job: queued at GitHub")
ok(stage({ found = true, status = "in_progress", step = "Set up job" }).text == "Starting up", "job: starting up")
ok(stage({ found = true, status = "in_progress", step = "Install Playwright" }).text == "Installing the tools", "job: installing tools")
ok(stage({ found = true, status = "in_progress", step = "Install the pymorphy3 lemmatiser" }).text == "Installing the word tools", "job: word tools")
ok(stage({ found = true, status = "in_progress", step = "Refill the reader's story buffer" }).text:find("Writing your story", 1, true), "job: writing the story")
local okj = stage({ found = true, status = "completed", conclusion = "success", story = "success" })
ok(okj.finished and okj.outcome == "ok", "job: finished")
ok(stage({ found = true, status = "completed", conclusion = "failure" }).outcome == "failed", "job: failed")
ok(stage({ found = true, status = "completed", conclusion = "success", story = "skipped" }).outcome == "nopin", "job: story step skipped = VAULT_PIN missing")
local pj = stage({ found = true, status = "in_progress", step = "Refill the reader's story buffer",
    progress = { stage = "The AI is writing the story again", story = 1, of = 2, attempt = 2, attempts = 3, ageSeconds = 5,
                 log = { { t = 3, text = "Loading your 10000 words" }, { t = 20, text = "Checking every word against your word list" } } } })
ok(pj.text == "The AI is writing the story again" and pj.head == "Story 1 of 2 · try 2 of 3" and #pj.done == 2 and pj.age == 5 and not pj.quiet, "job progress: stage, story and try, finished steps, age")
ok(stage({ found = true, status = "in_progress", step = "x", progress = { stage = "Proofreading", ageSeconds = 200 } }).quiet == true, "job progress: no news for 2+ minutes is flagged")
ok(stage({ found = true, status = "in_progress", step = "Install Playwright", progress = { stage = "old", ended = true } }).text == "Installing the tools", "job progress: a finished report is not shown as current")
ok(Core.clock_text(155) == "2:35" and Core.clock_text(-3) == "0:00", "elapsed time text")

-- ---- flashcards (review.js applyCardRating, ported) ----
do
    local today = "2026-12-12"
    ok(Core.add_days(today, 1) == "2026-12-13" and Core.add_days("2026-12-31", 1) == "2027-01-01" and Core.add_days(today, 0) == today, "add_days")
    local w = { s = "learning", r = 1, lr = "2026-12-11" }
    ok(Core.apply_rating(w, "good", today, 3) == "learning_step" and w.r == 2 and w.n == "2026-12-13" and w.iv == 1, "learning + good: one more day, back tomorrow")
    ok(Core.apply_rating(w, "good", today, 3) == "learning_step" and w.r == 2, "the same day counts once")
    w.lr = "2026-12-11"
    ok(Core.apply_rating(w, "good", today, 3) == "graduated" and w.s == "known" and w.iv == 3 and w.n == "2026-12-15", "learning: the last day graduates (3 days)")
    local k = { s = "known", iv = 3, ef = 2.5, r = 3, lr = "2026-12-01" }
    ok(Core.apply_rating(k, "good", today, 3) == "known_advanced" and k.iv == 8 and k.ef == 2.55 and k.n == "2026-12-20", "known + good: interval × ease", k.iv .. " " .. k.ef)
    ok(Core.apply_rating(k, "again", today, 3) == "again" and k.s == "learning" and k.lp == 1 and k.n == today and k.ef == 2.35, "again: back to learning, ease down")
    local g = { s = "learning" }
    ok(Core.apply_rating(g, "graduate", today, 3) == "graduated" and g.s == "known" and g.iv == 7, "I know it now: known for a week")

    local fst = Core.new_state()
    fst.words = {
        ["кот"] = { s = "learning", m = "cat", n = "2026-12-10" },
        ["дом"] = { s = "known", m = "house", n = "2026-12-12", iv = 3, ef = 2.5, lr = "2026-12-09" },
        ["лес"] = { s = "known", m = "forest", n = "2027-01-01" },
        ["мир"] = { s = "dont_know", m = "world" },
        ["сад"] = { s = "new", m = "garden" },
    }
    Core.rebuild_overlay(fst)
    local due = Core.due_cards(fst, today)
    ok(#due == 2 and due[1].lemma == "кот" and due[2].lemma == "дом", "due cards: learning first, not-yet-due and queued words left out", #due)
    local fn = 0
    local fc = { now = function() return "2026-12-12T09:00:00.000Z" end, id = function() fn = fn + 1; return "v" .. fn end }
    local out, ev = Core.review(fst, fc, "дом", "good", today)
    ok(out == "known_advanced" and ev.k == "v" and ev.g == "good" and ev.day == today and ev.p == nil, "a review is an outbox event")
    ok(#Core.due_cards(fst, today) == 1, "an answered card leaves today's list")
    local _o, ev2 = Core.review(fst, fc, "лес", "good", today)
    ok(ev2.p == 1, "a card that was not due yet is marked as practice")
    ok(Core.review(fst, fc, "мир", "good", today) == nil and not Core.reviewable(fst, "мир") and not Core.reviewable(fst, "сад"), "queued and new words are not reviewed (Learn it / I know it instead)")
    Core.rebuild_overlay(fst)
    ok(#Core.due_cards(fst, today) == 1 and Core.srs_of(fst, "дом").n == "2026-12-20", "replaying the outbox gives the same cards")
    fst.applied[ev.id] = true
    Core.rebuild_overlay(fst)
    ok(#Core.due_cards(fst, today) == 2, "once the website applied a review, its own word list counts")
    Core.set_status(fst, fc, "сад", "known", "garden")
    ok(Core.srs_of(fst, "сад").n == "2026-12-19" and #Core.due_cards(fst, today) == 2, "a word made known is due in a week, like on the website")
    Core.set_status(fst, fc, "кот", "new", "cat")
    ok(#Core.due_cards(fst, today) == 1, "a word set back to new is no card")
end

-- ---- flashcard modes, tags and the library ----
do
    local today = "2026-12-12"
    local m = Core.new_state()
    m.words = {
        ["кот"] = { s = "learning", n = "2026-12-13", lr = "2026-12-11" },
        ["пес"] = { s = "learning", n = "2026-12-12", lr = "2026-12-12" },
        ["дом"] = { s = "known", n = "2026-12-12" },
        ["лес"] = { s = "known", n = "2027-01-01" },
    }
    Core.rebuild_overlay(m)
    local L, K = Core.cards_for(m, "learning", today), Core.cards_for(m, "known", today)
    ok(#L == 1 and L[1].lemma == "кот" and #K == 1 and K[1].lemma == "дом", "modes: test every learning word not answered today; review known words due")

    local fn = 0
    local fc = { now = function() fn = fn + 1; return string.format("2026-12-12T10:00:%02d.000Z", fn) end, id = function() return "t" .. fn end }
    m.reader = { stories = {
        { id = "a", title = "A", createdAt = "2026-12-01T00:00:00Z" },
        { id = "b", title = "B", createdAt = "2026-12-05T00:00:00Z" },
    }, done = { a = "2026-12-02T00:00:00Z" }, fix = {}, tags = { b = { t = { "old" }, at = "2026-12-01T00:00:00Z" } } }
    Core.rebuild_overlay(m)
    local items = { z = { t = "Z", c = "2026-11-01T00:00:00Z", d = "2026-11-02T00:00:00Z" }, a = { t = "A", c = "2026-12-01T00:00:00Z" } }
    local all = Core.library(m, items, { show = "all" })
    ok(#all == 3 and all[1].id == "b" and all[3].id == "z" and all[3].done and all[2].done and not all[1].done, "library: every story the Kindle had, newest first, read ones marked")
    ok(#Core.library(m, items, { show = "unread" }) == 1 and #Core.library(m, items, { show = "read", order = "old" }) == 2 and Core.library(m, items, { show = "read", order = "old" })[1].id == "z", "library: unread / read, oldest first")
    ok(Core.tags_of(m, "b")[1] == "old", "tags from the cloud")
    local ch, ev = Core.set_tags(m, fc, "b", { "Кафе", "travel", "кафе", " " })
    ok(ch and ev.k == "t" and ev.sid == "b" and #ev.tags == 2 and ev.tags[1] == "travel" and ev.tags[2] == "кафе", "set tags: cleaned, lower case, no doubles, sorted", table.concat(ev.tags, ","))
    ok(Core.set_tags(m, fc, "b", { "кафе", "travel" }) == false, "the same tags again change nothing")
    Core.set_tags(m, fc, "z", { "travel" })
    Core.rebuild_overlay(m)
    ok(#Core.library(m, items, { show = "all", tag = "travel" }) == 2, "library by tag")
    local at = Core.all_tags(m, items)
    ok(#at == 2 and at[1][1] == "travel" and at[1][2] == 2, "all tags with counts")
    m.reader.tags.b = { t = { "newer" }, at = "2026-12-13T00:00:00Z" }
    ok(Core.tags_of(m, "b")[1] == "newer", "a newer change from elsewhere wins")
    ok(Core.short_date("2026-12-05T00:00:00Z") == "5 Dec", "short date")
end

-- the story's cards and its links
local cards, nl, nn = Core.story_cards(st, story)
ok(#cards == nl + nn and nl >= 1 and nn >= 1, "story cards: its learning words then its new words", #cards)
ok(Core.story_context(st, story, "книга") == "Иван взял «книгу».", "the card shows the sentence, the word marked", Core.story_context(st, story, "книга"))
local h2 = Core.story_html(st, story, { today = "2026-12-12", due = 3 })
ok(h2:find('href="rr:cards:start"', 1, true) and h2:find('href="rr:cards:end"', 1, true) and h2:find("Review all due flashcards (3)", 1, true), "the book has flashcards at the start and the end")
ok(h2:find("rr:cards:start", 1, true) < h2:find('href="rr:1"', 1, true) and h2:find("rr:cards:end", 1, true) > h2:find("Words in this story", 1, true), "warm-up before the story, the rest after it")

-- ---- error messages ----
local Errors = dofile("kindle/rusreader.koplugin/rr_errors.lua")
ok(Errors.network("timeout").code == "RR-NET-02" and Errors.network("closed").code == "RR-NET-01", "errors: network")
ok(Errors.http(401).code == "RR-SYNC-401" and Errors.http(409).code == "RR-SYNC-409" and Errors.http(503).code == "RR-SYNC-5XX" and Errors.http(418).code == "RR-SYNC-HTTP", "errors: HTTP statuses")
ok(Errors.github(403, "Resource not accessible").code == "RR-GH-403" and Errors.github(500).code == "RR-GH-ERR", "errors: GitHub statuses")
local t = Errors.text(Errors.new("RR-SYNC-5XX", "HTTP 502", "words"))
ok(t:find("The cloud had a problem.", 1, true) and t:find("Error RR-SYNC-5XX (words)", 1, true) and t:find("HTTP 502", 1, true), "errors: the message has what happened, what to do, the code, the step and the detail")
ok(Errors.text("boom"):find("RR-BUG-01", 1, true) and Errors.line(Errors.new("RR-PIN-01")):find("^RR%-PIN%-01 Wrong PIN"), "errors: plain strings become RR-BUG-01; log lines")
local missing = {}
local main_src = io.open("kindle/rusreader.koplugin/rr_main.lua"):read("*a") .. io.open("kindle/rusreader.koplugin/rr_core.lua"):read("*a") .. io.open("kindle/rusreader.koplugin/rr_errors.lua"):read("*a")
for code in main_src:gmatch('"(RR%-[%w%-]+)"') do if not Errors.CATALOGUE[code] and not code:match("^RR%-SYNC%-$") then missing[#missing + 1] = code end end
ok(#missing == 0, "every error code the plugin uses has a description", table.concat(missing, ", "))

if failed > 0 then print(failed .. " core check(s) FAILED"); os.exit(1) end
print("All core checks passed")
