// LexiMeter: word forms -> dictionary words, the reader's per-word statuses, and a story's comprehension coverage.
// The browser never lemmatises: each reader story carries a table form -> dictionary word made by
// tools/lemmatise.py (pymorphy3) in the GitHub job, and this file only looks things up in it.
// Status lives on the dictionary word (one row of your word list), so every form of it shares one status.
// Classic script: shares globals with the other js/*.js files (used by both index.html and settings.html).

// One Russian word, hyphenated words kept whole (кто-то). The same pattern as storyTokens() in vocabcheck.js.
const RU_WORD_SRC = '[А-Яа-яЁё]+(?:-[А-Яа-яЁё]+)*';

function normForm(s) {
  return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/́/g, '').trim();
}

// ---- dictionary word -> row of your word list ----------------------------------------------------
let lexIndexCache = null;
let lexIndexWords = null;
let lexIndexSize = -1;

function invalidateLexIndex() {
  lexIndexCache = null;
}

function lexPriority(w) {
  // When two rows share a word: one you have already sorted beats an untouched one, then the commoner word
  const sorted = w.status === 'new' ? 1 : 0;
  return sorted * 1e7 + (w.rank != null ? w.rank : 1e6);
}

function lexIndex() {
  if (lexIndexCache && lexIndexWords === words && lexIndexSize === words.length) return lexIndexCache;
  const m = new Map();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w || w.deleted || !w.word) continue;
    const k = normForm(w.word);
    const cur = m.get(k);
    if (!cur || lexPriority(w) < lexPriority(cur)) m.set(k, w);
  }
  lexIndexCache = m;
  lexIndexWords = words;
  lexIndexSize = words.length;
  return m;
}

function wordForLemma(lemma) {
  return lexIndex().get(normForm(lemma)) || null;
}

// What the reader shows: new (dotted underline), learning (solid; includes the Do Not Know queue), known, ignored
function readerStatusOfWord(w) {
  if (!w) return 'new';
  if (w.status === 'known') return 'known';
  if (w.status === 'learning' || w.status === 'dont_know') return 'learning';
  if (w.status === 'ignored') return 'ignored';
  return 'new';
}

// ---- changing a word's status from a story (the reader page, and Kindle events in sync.js) -----------------
// Words you tap while reading jump the Do Not Know queue: they are the ones your next stories should teach
function frontOfQueueIso() {
  let min = '';
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w && !w.deleted && w.status === 'dont_know' && w.queuedAt && (!min || w.queuedAt < min)) min = w.queuedAt;
  }
  const t = min ? Date.parse(min) - 1000 : Date.now();
  return new Date(isFinite(t) ? t : Date.now()).toISOString();
}

// Sets a dictionary word to a reader status (new | learning | known | ignored). A word that is not in your list
// yet is added as a custom word (with the story's meaning). Logged like any other status change (via 'reader').
// day: the day it was changed, when that was earlier than today (a Kindle or phone event applied later).
function setLemmaStatus(lemma, target, meaningHint, via, day) {
  return withEventVia(via || 'reader', () => {
    let w = wordForLemma(lemma);
    const today = day && day < todayStr() ? day : todayStr();
    if (!w) {
      if (target === 'new') return null;   // not in your list already means new
      w = normalizeWord({ id: genWordId(), word: normForm(lemma), meaning: meaningHint || '', source: 'custom', status: 'new', createdAt: today, updatedAt: nowIso() });
      words.push(w);
      invalidateLexIndex();
      statusShadow.set(w.id, 'new');
      logWordEvent(w, 'add', { to: target, detail: { source: via || 'reader' } });
      bumpActivity('added');
    }
    if (readerStatusOfWord(w) === target) return w;
    const prev = w.status;
    if (target === 'known') {
      w.status = 'known';
      w.reps = Math.max(w.reps || 0, cfg.gradReps);
      w.interval = Math.max(w.interval || 0, 7);
      w.nextReview = addDays(today, w.interval);
      w.lastReviewed = today;
      w.graduatedAt = w.graduatedAt || today;
      w.queuedAt = '';
      if (prev === 'learning' && w.learningStartedAt) stampGraduation(w, today);
      touchWord(w);
    } else if (target === 'learning') {
      w.queuedAt = frontOfQueueIso();
      queueAsDontKnow(w);
    } else {
      w.status = target === 'ignored' ? 'ignored' : 'new';
      w.reps = 0;
      w.interval = 0;
      w.nextReview = '';
      w.lastReviewed = '';
      w.graduatedAt = '';
      w.queuedAt = '';
      touchWord(w);
    }
    refillLearningQueueFromDontKnow();
    return w;
  });
}

// ---- a story's form table -----------------------------------------------------------------------
// story.f: { form: [chosen dictionary word, other readings...] }, story.n: [forms that are names]
function storyFormEntry(story, form) {
  const e = story && story.f ? story.f[normForm(form)] : null;
  if (!e) return null;
  return Array.isArray(e) ? e : [String(e)];
}

// The dictionary word for a form: your correction (synced) first, then the lemmatiser's choice, else the form itself
function storyLemmaOf(story, form) {
  const f = normForm(form);
  const fixes = typeof readerFixes === 'function' ? readerFixes() : {};
  if (fixes[f]) return fixes[f];
  const e = storyFormEntry(story, f);
  return e && e[0] ? normForm(e[0]) : f;
}

// Every reading of a form the lemmatiser saw (the chosen one first), for the "other meaning" choice in the popup
function storyReadingsOf(story, form) {
  const f = normForm(form);
  const out = [];
  const add = x => { const n = normForm(x); if (n && out.indexOf(n) === -1) out.push(n); };
  (storyFormEntry(story, f) || [f]).forEach(add);
  return out;
}

function isStoryName(story, form) {
  const f = normForm(form);
  if (typeof readerFixes === 'function' && readerFixes()[f]) return false;
  return !!(story && story.n && story.n.indexOf(f) >= 0);
}

// Meaning for the popup: your word list first, then the story's own glossary (words not in your list)
function meaningForLemma(story, lemma) {
  const w = wordForLemma(lemma);
  if (w && w.meaning) return w.meaning;
  const g = story && story.g ? story.g[normForm(lemma)] : '';
  return g || '';
}

// ---- comprehension coverage ---------------------------------------------------------------------
let grammarLemmaSet = null;
function isGrammarLemma(lemma) {
  if (!grammarLemmaSet) {
    grammarLemmaSet = new Set();
    RU_GRAMMAR_WORDS.forEach(g => normForm(g).split(/\s+/).forEach(p => { if (p) grammarLemmaSet.add(p); }));
  }
  return grammarLemmaSet.has(normForm(lemma));
}

// Every word token of a story, in order: { form (as written), s (sentence index) }
function storyWordTokens(story) {
  const out = [];
  ((story && story.s) || []).forEach((sent, si) => {
    const re = new RegExp(RU_WORD_SRC, 'g');
    const text = String(sent.ru || '');
    let m;
    while ((m = re.exec(text)) !== null) out.push({ form: m[0], s: si });
  });
  return out;
}

// How much of the story you already understand, checked word by word through its dictionary word.
// known: Known (or ignored) words, free grammar words and names • learning: your active Learning words •
// unknown: everything else (new words, the Do Not Know queue, words not in your list).
// pct = (known + learning) / all words. The GitHub job keeps a story only if pct reaches the target.
function storyCoverage(story) {
  const toks = storyWordTokens(story);
  const res = { tokens: toks.length, known: 0, learning: 0, unknown: 0, names: 0, grammar: 0, pct: 100, unknownWords: [] };
  const unk = {};
  toks.forEach(t => {
    if (isStoryName(story, t.form)) { res.known++; res.names++; return; }
    const lemma = storyLemmaOf(story, t.form);
    const w = wordForLemma(lemma);
    const st = w ? w.status : '';
    if (st === 'known' || st === 'ignored') { res.known++; return; }
    if (st === 'learning') { res.learning++; return; }
    if (isGrammarLemma(lemma)) { res.known++; res.grammar++; return; }
    res.unknown++;
    unk[lemma] = (unk[lemma] || 0) + 1;
  });
  res.pct = toks.length ? Math.round((res.known + res.learning) * 1000 / toks.length) / 10 : 100;
  res.unknownWords = Object.keys(unk).sort((a, b) => unk[b] - unk[a]).map(l => ({ lemma: l, count: unk[l] }));
  return res;
}
