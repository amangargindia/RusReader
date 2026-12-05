// LexiMeter: Russian inflection-aware word matching and verified per-word story usage statistics.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function collectUsedKnownWordsFromDb(targetOnlyText, activeLearningObjs, fallbackKnownObjs) {
  const learnIds = new Set((activeLearningObjs || []).map(w => w.id));
  const learnWordsLower = new Set((activeLearningObjs || []).map(w => String(w.word || '').toLowerCase()));
  const toks = tokenizeStoryLower(targetOnlyText);

  const allKnown = activeWords().filter(w =>
    w.status === 'known' &&
    !learnIds.has(w.id) &&
    !learnWordsLower.has(String(w.word || '').toLowerCase())
  );

  let matched = allKnown.filter(w => wordMatchesInText(w.word, toks));
  if (!matched.length && Array.isArray(fallbackKnownObjs) && fallbackKnownObjs.length) {
    matched = fallbackKnownObjs.filter(w => !learnIds.has(w.id));
  }

  return matched
    .sort((a, b) => (a.rank || 999999) - (b.rank || 999999) || String(a.word || '').localeCompare(String(b.word || '')))
    .map(w => ({ id: w.id, word: w.word, meaning: w.meaning || '', pos: w.pos || '', notes: w.notes || '' }));
}

// Inflection-aware matcher: a token matches when it is a lemma stem + a real Russian ending
// ("дом" → дома/дому/домой, but not "домашний"; "стол" → столу, but not "столица"/"сто").
const RU_ENDINGS = new Set(('' +
  ' а я о е ь й ы и у ю ом ем ой ей ою ею ам ям ами ями ах ях ов ев ий ия ии ию ие ье ья ьи ью ьев ьем ьям ьями ьях ием иям иями иях' +
  ' ый ая ое ые ого его ому ему ым им ых их ыми ими ую юю яя ее ше' +
  ' ть ти ться тись чь ешь ет ете ют ут ат ят ишь ит ите л ла ло ли йте ся сь юсь усь ешься ется емся етесь ются утся ится ятся атся ишься имся итесь' +
  ' лся лась лось лись вший вшая вшее вшие вшись в ющий ющая ющее ющие ущий ащий ящий ющ ущ ащ ящ нный нная нное нные нн' +
  ' уешь ует уем уете уют уй уйте ени енем ена ен енам енами енах'
).split(' '));

RU_ENDINGS.add('');

const RU_LEMMA_ENDINGS = ['ться', 'тись', 'чься', 'ть', 'ти', 'чь', 'ый', 'ий', 'ой', 'ая', 'яя', 'ое', 'ее', 'ые', 'ие', 'ия', 'ье', 'мя', 'ь', 'й', 'а', 'я', 'о', 'е', 'ы', 'и', 'у', 'ю'];

const RU_VERB_ENDINGS = ['ться', 'тись', 'чься', 'ть', 'ти', 'чь'];

// Endings allowed after a verb stem whose theme vowel was dropped (говор-ю, уч-усь, рис-ую)
const RU_VERB_FORM_ENDINGS = new Set(('ю у ешь ет ем ете ют ут ат ят ишь ит им ите юсь усь ешься ется емся етесь ются утся ится ятся атся ' +
  'ишься имся итесь ую уешь ует уем уете уют уй уйте').split(' '));

const stemCache = new Map();

function normalizeRuToken(s) {
  return String(s || '').toLowerCase().replace(/ё/g, 'е').trim();
}

function lemmaStems(lemma) {
  const key = normalizeRuToken(lemma);
  if (stemCache.has(key)) return stemCache.get(key);
  const parts = key.split(/[\s/,;()-]+/).filter(Boolean);
  const target = parts.find(p => p.length > 2) || parts[0] || '';
  let result;
  if (target.length <= 2) {
    result = { exact: target, stems: [], verbStems: [] };
  } else {
    const stems = new Set([target]);
    const verbStems = new Set();
    const end = RU_LEMMA_ENDINGS.find(e => target.endsWith(e) && target.length - e.length >= 2);
    if (end) {
      let stem = target.slice(0, target.length - end.length);
      if (end === 'мя') stem = target.slice(0, -1);           // время → врем-ени
      stems.add(stem);
      if (RU_VERB_ENDINGS.includes(end)) {
        if (/[аяеиоу]$/.test(stem) && stem.length >= 3) verbStems.add(stem.slice(0, -1)); // говори-ть → говор-ю, учи-ться → уч-усь
        if (/(ова|ева)$/.test(stem) && stem.length >= 5) verbStems.add(stem.slice(0, -3)); // рисова-ть → рис-ую
      }
    }
    result = { exact: target, stems: [...stems].filter(s => s.length >= 2), verbStems: [...verbStems].filter(s => s.length >= 2) };
  }
  stemCache.set(key, result);
  return result;
}

function tokenMatchesLemma(tok, info) {
  if (!info.exact) return false;
  if (tok === info.exact) return true;
  for (const st of info.stems) {
    if (tok.length > st.length && tok.startsWith(st) && tok.length - st.length <= 5 && RU_ENDINGS.has(tok.slice(st.length))) return true;
  }
  for (const st of info.verbStems) {
    if (tok.length > st.length && tok.startsWith(st) && RU_VERB_FORM_ENDINGS.has(tok.slice(st.length))) return true;
  }
  return false;
}

function countWordHits(lemma, lowerTokens) {
  const info = lemmaStems(lemma);
  if (!info.exact) return 0;
  let n = 0;
  for (const tok of lowerTokens) if (tokenMatchesLemma(tok, info)) n++;
  return n;
}

function wordMatchesInText(lemma, lowerTokens) {
  return countWordHits(lemma, lowerTokens) > 0;
}

function storyKeyOf(text) {
  const str = String(text || '');
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) | 0;
  return `${str.length}:${h}`;
}

// The AI wraps every learning-word form in [[...]]. Forms the matcher can't link (stem changes like
// писать → пишу) are credited to the learning word sharing the longest prefix (min. 3 letters).
// Returns id → extra hits.
function bracketCreditHits(targetOnlyBody, learnWords) {
  const extraHits = {};
  const bracketRe = /\[\[([^\[\]\n]+?)\]\]/g;
  let bm;
  while ((bm = bracketRe.exec(String(targetOnlyBody || ''))) !== null) {
    const tok = normalizeRuToken(bm[1]).split(/[^a-zа-яÀ-ɏ'-]+/)[0];
    if (!tok || learnWords.some(w => tokenMatchesLemma(tok, lemmaStems(w.word)))) continue;
    // A form of a word you already know ([[тот]], [[это]]) is a wrong tag, not a stem-changed learning form
    if (isKnownWordForm(tok, learnWords)) continue;
    let best = null, bestLen = 2;
    for (const w of learnWords) {
      const a = consonantClass(lemmaStems(w.word).exact), b = consonantClass(tok);
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i++;
      if (i > bestLen) { best = w; bestLen = i; }
    }
    if (best) extraHits[best.id] = (extraHits[best.id] || 0) + 1;
  }
  return extraHits;
}

// Wraps untagged forms of a learning word in the story's target lines in [[...]], so every occurrence is underlined
// and glossed. A token that is also a form of a known word ("сам" for самый) is left alone. Returns the new text.
function autoTagLearningWords(mdText, learnWords) {
  const list = (learnWords || []).filter(w => w && w.word);
  if (!list.length) return mdText;
  const parsed = parseInterlinearBlocks(mdText);
  if (!parsed.isInterlinear) return mdText;
  let changed = 0;
  parsed.blocks.forEach(b => {
    if (!b.target) return;
    b.target = b.target.replace(/(\[\[[^\[\]\n]*\]\])|([a-zа-яё\u0400-\u04FF]+)/gi, (m, tagged, word) => {
      if (tagged) return m;
      const tok = normalizeRuToken(word);
      if (!list.some(w => tokenMatchesLemma(tok, lemmaStems(w.word)))) return m;
      if (isKnownWordForm(tok, list)) return m;
      changed++;
      return `[[${word}]]`;
    });
  });
  return changed ? serializeInterlinearBlocks(parsed.blocks, parsed.summary) : mdText;
}

function isKnownWordForm(tok, learnWords) {
  if (typeof activeWords !== 'function') return false;
  const learnIds = new Set((learnWords || []).map(w => w.id));
  return activeWords().some(w => w.status === 'known' && !learnIds.has(w.id) && w.word && tokenMatchesLemma(tok, lemmaStems(w.word)));
}

// How often each learning word appears in a story's target-language lines (same counting as recordStoryUsage,
// without changing any word). Returns id → hits.
function countLearningHits(targetOnlyBody, learnWords) {
  const list = (learnWords || []).filter(w => w && w.word);
  const toks = tokenizeStoryLower(targetOnlyBody);
  const extra = bracketCreditHits(targetOnlyBody, list);
  const out = {};
  list.forEach(w => { out[w.id] = countWordHits(w.word, toks) + (extra[w.id] || 0); });
  return out;
}

// Counts, for EVERY word in the list (known, learning, queued or new), how often it appears in the story's
// target-language lines, and records it on the word. Words sent as targets (learning + priority known) that the
// story did not use get storyMisses + 1. Returns how many priority known words were used.
function recordStoryUsage(targetOnlyBody, learnIds, knownIds) {
  const today = todayStr();
  const toks = tokenizeStoryLower(targetOnlyBody);
  const byId = new Map(words.map(w => [w.id, w]));
  const hitsMap = {};
  const learnSet = new Set(learnIds || []);
  const knownSet = new Set(knownIds || []);

  // Tokens grouped by their first two letters, so 10,000 words are checked in a few ms (only plausible tokens)
  const tokCount = new Map();
  toks.forEach(t => tokCount.set(t, (tokCount.get(t) || 0) + 1));
  const byPrefix = new Map();
  tokCount.forEach((n, t) => {
    const k = t.slice(0, 2);
    if (!byPrefix.has(k)) byPrefix.set(k, []);
    byPrefix.get(k).push([t, n]);
  });

  const learnWords = (learnIds || []).map(id => byId.get(id)).filter(w => w && !w.deleted);
  const extraHits = bracketCreditHits(targetOnlyBody, learnWords);

  let knownHits = 0;
  words.forEach(w => {
    if (!w || w.deleted || !w.word) return;
    const info = lemmaStems(w.word);
    let hits = extraHits[w.id] || 0;
    const cands = info.exact ? byPrefix.get(info.exact.slice(0, 2)) : null;
    if (cands) cands.forEach(([t, n]) => { if (tokenMatchesLemma(t, info)) hits += n; });
    const isTarget = learnSet.has(w.id) || knownSet.has(w.id);
    if (isTarget) hitsMap[w.id] = hits;
    if (!hits) {
      if (isTarget) { w.storyMisses = (w.storyMisses || 0) + 1; touchWord(w); }
      return;
    }
    hitsMap[w.id] = hits;
    if (!w.firstSeenAt) w.firstSeenAt = today;
    w.tally = (w.tally || 0) + 1;
    w.lastSeen = today;
    w.storyUses = (w.storyUses || 0) + 1;
    w.storyHits = (w.storyHits || 0) + hits;
    w.lastStoryAt = today;
    if (w.status === 'learning') {
      w.learnStoryUses = (w.learnStoryUses || 0) + 1;
      w.learnHits = (w.learnHits || 0) + hits;
      stampLearningStart(w, today);
    }
    touchWord(w);
    if (knownSet.has(w.id)) knownHits++;
  });
  lastStoryHits = hitsMap;
  return knownHits;
}

function toLearnObj(w) {
  return {
    id: w.id, word: w.word, meaning: w.meaning, pos: w.pos, notes: w.notes,
    isNew: lastPromotedIds.has(w.id),
    hits: Object.prototype.hasOwnProperty.call(lastStoryHits, w.id) ? lastStoryHits[w.id] : undefined,
    learnStoryUses: w.learnStoryUses || 0
  };
}

function tokenizeStoryLower(storyBody) {
  const cleaned = String(storyBody || '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/\[\[|\]\]|<\/?u>|\*/g, ' ');
  return cleaned.match(/[a-zа-яё\u00C0-\u024F\u0400-\u04FF'-]+/gi) || [];
}

function harvestContextSentences(storyBody, learningWords) {
  const sentences = String(storyBody || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/([.!?…])\s+/g, '$1\n')   // sentence split without regex lookbehind (old Kindle WebKit)
    .split('\n')
    .map(s => s.trim())
    .filter(Boolean);

  let captured = 0;
  for (const lw of learningWords) {
    const matchSent = sentences.find(s => {
      const toks = tokenizeStoryLower(s);
      return wordMatchesInText(lw.word, toks);
    });
    if (matchSent) {
      lw.exampleSentence = matchSent.replace(/\[\[|\]\]/g, '').slice(0, 180);
      touchWord(lw);
      captured++;
    }
  }
  return captured;
}

// Short meaning shown in brackets after each [[learning word]] in the story: first sense, no parentheses
function shortGloss(meaning) {
  const first = String(meaning || '').replace(/\([^)]*\)/g, ' ').split(/[;,]/)[0].replace(/\s+/g, ' ').trim();
  return first.length > 32 ? `${first.slice(0, 30).trim()}…` : first;
}

function consonantClass(s) {
  return String(s || '').replace(/ст|щ|ш|с|х/g, 'S').replace(/ж|з|г|д/g, 'Z').replace(/ч|т|к|ц/g, 'T');
}

// Returns token → short meaning of the learning word it is a form of ('' if none), for the in-story glosses
function makeLearningGlosser(list) {
  const items = (Array.isArray(list) ? list : [])
    .filter(w => w && w.word && w.meaning)
    .map(w => ({ info: lemmaStems(w.word), gloss: shortGloss(w.meaning) }))
    .filter(x => x.gloss && x.info.exact);
  if (!items.length) return null;
  const cache = new Map();
  return text => {
    const toks = normalizeRuToken(text).split(/[^a-zа-яÀ-ɏ'-]+/).filter(Boolean);
    const key = toks.join(' ');
    if (cache.has(key)) return cache.get(key);
    let found = '';
    for (const tok of toks) {
      const hit = items.find(x => tokenMatchesLemma(tok, x.info));
      if (hit) { found = hit.gloss; break; }
    }
    if (!found) {   // stem changes the matcher can't link (писать → пишу): longest shared prefix, min. 3 letters,
      let bestLen = 2;  // with alternating consonants (с/ш, з/ж, т/ч, к/ч, г/ж, д/ж, ст/щ) treated as equal
      toks.forEach(tok => items.forEach(x => {
        const a = consonantClass(x.info.exact), b = consonantClass(tok);
        let i = 0;
        while (i < a.length && i < b.length && a[i] === b[i]) i++;
        if (i > bestLen) { bestLen = i; found = x.gloss; }
      }));
    }
    cache.set(key, found);
    return found;
  };
}
