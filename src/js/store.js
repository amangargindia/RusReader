// LexiMeter: Word model: normalisation, compact pack/unpack, learning/graduation stamps, demo words, local load/save.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function vocabLimit() {
  const n = parseInt(cfg.vocabLimit, 10);
  return n > 0 ? n : 0;
}

// Untouched sheet words ranked past the vocab limit are parked: hidden everywhere until the limit is raised.
// Words you already sorted, learn or know always stay, whatever their rank.
function isBeyondVocabLimit(w, lim) {
  return lim > 0 && w.status === 'new' && w.source !== 'custom' && w.rank != null && w.rank > lim;
}

function activeWords() {
  const lim = vocabLimit();
  return words.filter(w => !w.deleted && !isBeyondVocabLimit(w, lim));
}

// Every non-deleted word, including the ones parked past the vocab limit
function liveWords() {
  return words.filter(w => !w.deleted);
}

function touchWord(w) {
  if (!w) return;
  w.updatedAt = nowIso();
  noteWordChange(w);   // progress.js: status-change events and milestone dates
}

function normalizeWord(raw) {
  const today = todayStr();
  const status = WORD_STATUSES.includes(raw.status) ? raw.status : 'new';
  const parsedRank = (raw.rank !== undefined && raw.rank !== null && raw.rank !== '' && !isNaN(Number(raw.rank)))
    ? Number(raw.rank)
    : null;
  const efRaw = Number(raw.easeFactor);
  const easeFactor = (!isNaN(efRaw) && efRaw >= 1.3 && efRaw <= 3.5) ? +efRaw.toFixed(2) : 2.5;
  const cnt = v => { const x = Number(v); return isFinite(x) && x > 0 ? Math.round(x) : 0; };
  const str = v => (v === undefined || v === null) ? '' : String(v).trim();
  const createdAt = raw.createdAt || today;
  const date = v => { const s = str(v).slice(0, 10); return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : ''; };
  const graduatedAt = raw.graduatedAt || (status === 'known' ? (raw.lastSeen || today) : '');
  return {
    id: raw.id ? String(raw.id) : genWordId(),
    rank: parsedRank,
    word: str(raw.word),
    meaning: str(raw.meaning),
    pos: str(raw.pos),
    notes: str(raw.notes),
    exampleSentence: str(raw.exampleSentence),
    status,
    source: raw.source || 'core',
    tally: cnt(raw.tally),
    reps: cnt(raw.reps),
    lapses: cnt(raw.lapses),
    easeFactor,
    interval: cnt(raw.interval),
    nextReview: str(raw.nextReview),
    lastSeen: str(raw.lastSeen),
    lastReviewed: str(raw.lastReviewed),
    createdAt,
    graduatedAt,
    updatedAt: raw.updatedAt || `${createdAt}T00:00:00.000Z`,
    deleted: raw.deleted === true || raw.deleted === 1 || raw.deleted === 'true' || raw.deleted === '1',
    priorityCount: cnt(raw.priorityCount),
    lastPriorityAt: str(raw.lastPriorityAt),
    storyUses: cnt(raw.storyUses),
    storyHits: cnt(raw.storyHits),
    storyMisses: cnt(raw.storyMisses),
    learnStoryUses: cnt(raw.learnStoryUses),
    learnHits: cnt(raw.learnHits),
    lastStoryAt: str(raw.lastStoryAt),
    learningStartedAt: str(raw.learningStartedAt),
    storiesToLearn: cnt(raw.storiesToLearn),
    daysToLearn: cnt(raw.daysToLearn),
    reviewCount: cnt(raw.reviewCount),
    queuedAt: status === 'dont_know' ? str(raw.queuedAt) : '',
    headword: str(raw.headword),
    statusAt: date(raw.statusAt),
    firstSeenAt: date(raw.firstSeenAt),
    // Words that were Known before this field existed: their graduation date is the best record we have
    firstKnownAt: date(raw.firstKnownAt) || (status === 'known' ? date(graduatedAt) : ''),
    matureAt: date(raw.matureAt),
    lastLapseAt: date(raw.lastLapseAt),
    maxInterval: Math.max(cnt(raw.maxInterval), cnt(raw.interval)),
    relapses: cnt(raw.relapses)
  };
}

// ---- Compact storage (10,000+ words): column list once, defaults omitted, trailing defaults trimmed ----
function packWords(list) {
  const rows = (list || []).map(w => {
    const row = WORD_FIELDS.map(k => {
      let v = w[k];
      if (k === 'updatedAt' && v === `${w.createdAt}T00:00:00.000Z`) return null;
      if (k === 'deleted') return v ? 1 : null;
      if (v === undefined || v === '' || (k in WORD_DEFAULTS && v === WORD_DEFAULTS[k])) return null;
      return v;
    });
    while (row.length && row[row.length - 1] === null) row.pop();
    return row;
  });
  return { v: 5, k: WORD_FIELDS, rows };
}

function unpackWords(packed) {
  if (!packed || !Array.isArray(packed.rows)) return [];
  const keys = Array.isArray(packed.k) ? packed.k : WORD_FIELDS;
  return packed.rows.map(row => {
    const o = {};
    keys.forEach((k, i) => {
      const v = Array.isArray(row) ? row[i] : undefined;
      if (v !== null && v !== undefined) o[k] = v;
    });
    return o;
  });
}

// Accepts every format ever written to localStorage / Gist / cloud (plain array, {words}, packed v5)
function extractWordListFromStore(parsed) {
  if (!parsed) return null;
  if (Array.isArray(parsed)) return parsed;
  if (parsed.packed && Array.isArray(parsed.packed.rows)) return unpackWords(parsed.packed);
  if (Array.isArray(parsed.rows)) return unpackWords(parsed);
  if (Array.isArray(parsed.words)) return parsed.words;
  return null;
}

function stampLearningStart(w, today) {
  if (!w.learningStartedAt) w.learningStartedAt = today || todayStr();
}

function stampGraduation(w, today) {
  const t = today || todayStr();
  w.storiesToLearn = w.learnStoryUses || 0;
  w.daysToLearn = w.learningStartedAt ? daysBetween(w.learningStartedAt, t) : 0;
}

// ---- Do Not Know queue --------------------------------------------------------------------
function getSortedDontKnowQueue() {
  return activeWords().filter(w => w.status === 'dont_know').sort((a, b) => {
    const qa = a.queuedAt || '', qb = b.queuedAt || '';
    if (qa && qb && qa !== qb) return qa < qb ? -1 : 1;
    if (qa && !qb) return -1;
    if (!qa && qb) return 1;
    return (a.rank || 999999) - (b.rank || 999999);
  });
}

// Moves the oldest queued words into Learning while there are free slots. Returns the promoted words.
function refillLearningQueueFromDontKnow() {
  return withEventVia('queue', refillLearningQueueInner);
}

function refillLearningQueueInner() {
  const learningCount = activeWords().filter(w => w.status === 'learning').length;
  const freeSlots = Math.max(0, cfg.learningCap - learningCount);
  if (!freeSlots) return [];
  const today = todayStr();
  return getSortedDontKnowQueue().slice(0, freeSlots).map(w => {
    w.status = 'learning';
    w.reps = 0;
    w.interval = 0;
    w.nextReview = today;
    w.lastReviewed = '';
    w.graduatedAt = '';
    stampLearningStart(w, today);
    touchWord(w);
    return w;
  });
}

function queueAsDontKnow(w) {
  w.status = 'dont_know';
  w.queuedAt = w.queuedAt || nowIso();
  w.reps = 0;
  w.interval = 0;
  w.nextReview = '';
  w.lastReviewed = '';
  w.graduatedAt = '';
  touchWord(w);
}

function normalizeWordList(list) {
  const usedIds = new Set();
  return (Array.isArray(list) ? list : []).map(item => {
    const w = normalizeWord(item || {});
    if (usedIds.has(w.id)) w.id = genWordId();
    usedIds.add(w.id);
    return w;
  }).filter(w => w.word);
}

function createDemoWords() {
  const today = todayStr();
  const future = addDays(today, 5);
  const starter = [
    ['дом', 'house / home', 'noun', 'known', 4],
    ['человек', 'person', 'noun', 'known', 3],
    ['время', 'time', 'noun', 'known', 2],
    ['день', 'day', 'noun', 'known', 2],
    ['жизнь', 'life', 'noun', 'known', 1],
    ['рука', 'hand / arm', 'noun', 'known', 1],
    ['город', 'city', 'noun', 'known', 2],
    ['друг', 'friend', 'noun', 'known', 3],
    ['вода', 'water', 'noun', 'known', 2],
    ['книга', 'book', 'noun', 'known', 1],
    ['работать', 'to work', 'verb', 'known', 2],
    ['идти', 'to go (on foot)', 'verb', 'known', 3],
    ['говорить', 'to speak', 'verb', 'known', 2],
    ['знать', 'to know', 'verb', 'known', 2],
    ['видеть', 'to see', 'verb', 'known', 1],
    ['хотеть', 'to want', 'verb', 'known', 2],
    ['хороший', 'good', 'adj', 'known', 3],
    ['большой', 'big', 'adj', 'known', 2],
    ['утро', 'morning', 'noun', 'learning', 0],
    ['дорога', 'road / way', 'noun', 'learning', 0],
    ['думать', 'to think', 'verb', 'learning', 0],
    ['понимать', 'to understand', 'verb', 'new', 0],
    ['искать', 'to look for', 'verb', 'new', 0],
    ['ждать', 'to wait', 'verb', 'new', 0],
    ['погода', 'weather', 'noun', 'new', 0],
    ['вечер', 'evening', 'noun', 'new', 0],
    ['письмо', 'letter', 'noun', 'new', 0],
    ['окно', 'window', 'noun', 'new', 0],
    ['стол', 'table', 'noun', 'new', 0],
    ['тихий', 'quiet', 'adj', 'new', 0]
  ];
  return starter.map(([word, meaning, pos, status, tally], idx) => normalizeWord({
    id: `demo_${idx + 1}`,
    rank: idx + 1,
    word,
    meaning,
    pos,
    notes: '',
    exampleSentence: '',
    status,
    source: 'demo',
    tally,
    reps: status === 'known' ? 3 : 0,
    lapses: 0,
    easeFactor: 2.5,
    interval: status === 'known' ? 7 : 0,
    nextReview: status === 'known' ? future : (status === 'learning' ? today : ''),
    lastSeen: status === 'known' ? today : '',
    lastReviewed: status === 'known' ? today : '',
    createdAt: today,
    graduatedAt: status === 'known' ? today : '',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deleted: false
  }));
}

function loadLocal() {
  const savedCfg = safeGet(STORAGE_CFG) || safeGet('leximeter_cfg_v11') || safeGet('leximeter_cfg_v10') || safeGet('leximeter_cfg_v9') || safeGet('leximeter_cfg_v4');
  if (savedCfg) {
    try {
      const parsed = JSON.parse(savedCfg);
      // Settings saved by the earlier single-file app (leximeter_cfg_v4) used other field names
      if (parsed.llmEndpoint && !parsed.llmUrl) parsed.llmUrl = parsed.llmEndpoint;
      if (parsed.stylePrompt && !parsed.customStylePrompt) parsed.customStylePrompt = parsed.stylePrompt;
      if (parsed.einkMode !== undefined && parsed.eink === undefined) parsed.eink = !!parsed.einkMode;
      Object.keys(parsed).forEach(k => { if (parsed[k] === '' || parsed[k] === null) delete parsed[k]; });
      cfg = { ...DEFAULT_CFG, ...parsed };
      if (!cfg.llmKey) {
        cfg.llmKey = DEFAULT_CFG.llmKey;
        cfg.llmUrl = DEFAULT_CFG.llmUrl;
        cfg.llmModel = DEFAULT_CFG.llmModel;
      }
      if (!cfg.kindleEmail) cfg.kindleEmail = DEFAULT_CFG.kindleEmail;
      if (!cfg.kindleWebhookUrl) cfg.kindleWebhookUrl = DEFAULT_CFG.kindleWebhookUrl;
      if (!cfg.webhookPayloadMode || cfg.webhookPayloadMode === 'dataUri') cfg.webhookPayloadMode = 'both';
      if (!cfg.brevoSenderEmail) cfg.brevoSenderEmail = DEFAULT_CFG.brevoSenderEmail;
      delete cfg.gistId;
      delete cfg.promptGistId;
      if (!cfg.gistToken) cfg.gistToken = DEFAULT_CFG.gistToken;
      cfg.customStylePrompt = upgradeLegacyStylePrompt(cfg.customStylePrompt);
      cfg.learningCap = Math.max(1, parseInt(cfg.learningCap, 10) || 10);
      cfg.gradReps = Math.max(1, parseInt(cfg.gradReps, 10) || 3);
      cfg.vocabLimit = Math.max(0, parseInt(cfg.vocabLimit, 10) || 0);
      cfg.storyLengthWords = Math.min(1500, Math.max(50, parseInt(cfg.storyLengthWords, 10) || 250));
    } catch (_) {
      cfg = { ...DEFAULT_CFG };
    }
  } else {
    cfg = { ...DEFAULT_CFG };
  }

  cfg.cloudUrl = DEFAULT_CFG.cloudUrl;

  // Devices that unlocked the PIN vault before pick up a new vault automatically
  vaultAutoUnlock();

  // Headless daily runner (GitHub Actions) injects secrets here; never persisted beyond that browser
  if (typeof window !== 'undefined' && window.__LEXI_OVERRIDES && typeof window.__LEXI_OVERRIDES === 'object') {
    Object.entries(window.__LEXI_OVERRIDES).forEach(([k, v]) => {
      if (k.charAt(0) !== '_' && v !== undefined && v !== null && v !== '') cfg[k] = v;
    });
  }

  const savedWords = safeGet(STORAGE_WORDS) || safeGet('leximeter_words_v4');
  if (savedWords) {
    try {
      const list = extractWordListFromStore(JSON.parse(savedWords));
      words = list && list.length ? normalizeWordList(list) : createDemoWords();
    } catch (_) {
      words = createDemoWords();
    }
  } else {
    words = createDemoWords();
  }

  loadProgressState();
  loadFormJudgements();
  hasUnsyncedCloud = safeGet(STORAGE_DIRTY) === '1';
  hasUnsyncedPrompt = safeGet(STORAGE_PROMPT_DIRTY) === '1';
  if (withEventVia('queue', refillLearningQueueFromDontKnow).length) hasUnsyncedCloud = true;
}

function markDirty() {
  hasUnsyncedCloud = true;
}

// Writing 10,000 words to localStorage takes a few hundred ms on a Kindle, so the word list is written
// once the taps stop (debounced), not on every button press. Settings and the dirty flags are written at once.
const WORDS_SAVE_DELAY_MS = 1200;
let wordsSaveTimer = null;

function flushLocalSave() {
  if (wordsSaveTimer) {
    clearTimeout(wordsSaveTimer);
    wordsSaveTimer = null;
  }
  const okWords = safeSet(STORAGE_WORDS, JSON.stringify(packWords(words)));
  if (!okWords && !storageWarned) {
    storageWarned = true;
    showToast('Browser storage is full: progress is NOT saved locally. Sync to the cloud or Download CSV Backup now.');
  } else if (okWords) {
    storageWarned = false;
  }
  return okWords;
}

function scheduleWordsSave() {
  if (wordsSaveTimer) clearTimeout(wordsSaveTimer);
  wordsSaveTimer = setTimeout(() => { wordsSaveTimer = null; flushLocalSave(); }, WORDS_SAVE_DELAY_MS);
}

function saveLocal(markCloudDirty = false) {
  if (markCloudDirty) hasUnsyncedCloud = true;
  if (stampRuleFields()) hasUnsyncedCloud = true;   // a synced setting changed (sync.js)
  const okCfg = safeSet(STORAGE_CFG, JSON.stringify(cfg));
  safeSet(STORAGE_DIRTY, hasUnsyncedCloud ? '1' : '0');
  safeSet(STORAGE_PROMPT_DIRTY, hasUnsyncedPrompt ? '1' : '0');
  if (!okCfg && !storageWarned) {
    storageWarned = true;
    showToast('Browser storage is full: settings are NOT saved locally.');
  }
  scheduleWordsSave();
  if (hasUnsyncedCloud || hasUnsyncedPrompt) scheduleAutoSync();
  updateHeaderAndStats();
  updateVaultStatusSummary();
}

// ---- flashcard grading (shared by the Flashcards page and Kindle reviews applied in sync.js) ----
function computeNextSm2Interval(w) {
  const cur = Number(w.interval) || 0;
  const ef = Math.max(1.3, Number(w.easeFactor) || 2.5);
  if (cur < 1) return 1;
  if (cur === 1) return (w.lapses || 0) >= 3 ? 2 : 3;
  const next = Math.round(cur * ef);
  return Math.max(cur + 1, Math.min(365, next));
}

function applyCardRating(w, rating, today, isPracticeAhead) {
  w.lastSeen = today;
  w.reviewCount = (w.reviewCount || 0) + 1;
  if (rating === 'again') {
    w.lapses = (w.lapses || 0) + 1;
    w.lastLapseAt = today;
    w.easeFactor = Math.max(1.3, +((Number(w.easeFactor) || 2.5) - 0.2).toFixed(2));
    w.interval = 0;
    w.lastReviewed = '';
    w.nextReview = today;
    if (w.status === 'known') {
      const learningCount = activeWords().filter(x => x.status === 'learning' && x.id !== w.id).length;
      if (learningCount >= cfg.learningCap) {
        // Learning queue is full: keep it Known (no extra slot) but restart its interval from 1 day
        touchWord(w);
        return 'again_kept_known';
      }
    }
    stampLearningStart(w, today);
    w.reps = 0;
    w.status = 'learning';
    w.graduatedAt = '';
    touchWord(w);
    return 'again';
  }

  if (rating === 'graduate') {
    w.status = 'known';
    w.reps = Math.max(w.reps || 0, cfg.gradReps);
    w.interval = Math.max(w.interval || 0, (w.lapses || 0) >= 3 ? 4 : 7);
    w.nextReview = addDays(today, w.interval);
    w.lastReviewed = today;
    w.graduatedAt = w.graduatedAt || today;
    stampGraduation(w, today);
    touchWord(w);
    return 'graduated';
  }

  if (w.status === 'learning') {
    if (w.lastReviewed !== today) {
      w.reps = (w.reps || 0) + 1;
      w.lastReviewed = today;
    }
    if (w.reps >= cfg.gradReps) {
      w.status = 'known';
      w.interval = (w.lapses || 0) >= 3 ? 2 : 3;
      w.nextReview = addDays(today, w.interval);
      w.graduatedAt = today;
      stampGraduation(w, today);
      touchWord(w);
      return 'graduated';
    }
    w.interval = 1;
    w.nextReview = addDays(today, 1);
    touchWord(w);
    return 'learning_step';
  }

  if (w.lastReviewed !== today) {
    w.reps = (w.reps || 0) + 1;
    w.easeFactor = Math.min(3.0, +((Number(w.easeFactor) || 2.5) + 0.05).toFixed(2));
    w.interval = computeNextSm2Interval(w);
    w.nextReview = addDays(today, w.interval);
    w.lastReviewed = today;
    touchWord(w);
    return 'known_advanced';
  }
  touchWord(w);
  return isPracticeAhead ? 'known_practiced_same_day' : 'known_same_day';
}
