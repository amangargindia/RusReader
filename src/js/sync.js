// LexiMeter: Supabase cloud sync for words, rules, prompt and daily-delivery state.
// Talks to the leximeter-sync edge function (supabase/functions/leximeter-sync). The GitHub token from the
// key vault is the sync key: the function checks it with GitHub, so no extra secret is needed.
// Writes are compare-and-set: if another device saved since we read, we re-read, merge and try again.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function showCloudFeedback(msg, isError = false) {
  const box = document.getElementById('cloudFeedbackBox');
  if (!box) return;
  if (!msg) {
    box.classList.add('hidden');
    return;
  }
  box.className = isError ? 'alert alert-rose' : 'alert alert-emerald';
  box.textContent = msg;
}

function cloudReady() {
  return !!(cfg.cloudUrl && cfg.gistToken);
}

async function cloudRequest(method, doc, body, isRetry) {
  const url = method === 'GET' ? `${cfg.cloudUrl}?doc=${encodeURIComponent(doc)}` : cfg.cloudUrl;
  const headers = { 'x-lexi-token': cfg.gistToken };
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let parsed = null;
  try { parsed = await res.json(); } catch (_) { parsed = null; }
  if (res.status === 409) {
    const err = new Error('Another device saved at the same moment');
    err.conflict = true;
    throw err;
  }
  if (res.status === 401 && !isRetry && typeof vaultRecoverRejectedToken === 'function' && vaultRecoverRejectedToken()) {
    return cloudRequest(method, doc, body, true);   // stale key on this device: retried with the vault's key
  }
  if (res.status === 401 && typeof vaultSyncKeyRejected !== 'undefined' && vaultSyncKeyRejected) {
    throw new Error('Sync key on this device is out of date: enter your PIN at the top to reload it');
  }
  if (!res.ok) throw new Error(`Cloud sync HTTP ${res.status}${parsed && parsed.error ? ': ' + parsed.error : ''}`);
  return parsed || {};
}

async function fetchRemoteData() {
  const r = await cloudRequest('GET', 'data');
  cloudDataStamp = r.updatedAt || '';
  return r.content || null;
}

async function pushRemoteData(payload) {
  const r = await cloudRequest('POST', 'data', { doc: 'data', content: payload, baseUpdatedAt: cloudDataStamp || null });
  cloudDataStamp = r.updatedAt || '';
}

async function manualCloudSync() {
  if (!cloudReady()) {
    switchTab('setup');
    return showToast('Unlock your keys (PIN) to enable cloud sync');
  }
  if (isSyncing) return;
  await syncWithCloud(false, false);
}

// Background sync: unsynced changes (sorting, reviews, story word counts) reach the cloud on their own,
// so every device sees them without tapping Sync.
let autoSyncTimer = null;
function scheduleAutoSync(delayMs) {
  if (!cloudReady() || (typeof window !== 'undefined' && window.__LEXI_NO_AUTOSYNC)) return;
  if (autoSyncTimer) clearTimeout(autoSyncTimer);
  autoSyncTimer = setTimeout(runAutoSync, delayMs === undefined ? AUTO_SYNC_DELAY_MS : delayMs);
}

async function runAutoSync() {
  autoSyncTimer = null;
  const readerPending = typeof readerDirty !== 'undefined' && readerDirty;
  if (!cloudReady() || !(hasUnsyncedCloud || hasUnsyncedPrompt || readerPending || loadStoryOutbox().length || eventOutbox.length)) return;
  if (isSyncing || isGenerating || dailyRunning) return scheduleAutoSync();   // try again a bit later
  if (hasUnsyncedCloud || hasUnsyncedPrompt || loadStoryOutbox().length || eventOutbox.length) await syncWithCloud(true, false);
  if (typeof syncReaderDoc === 'function' && readerDirty) await syncReaderDoc();
}

async function startupAutoSync() {
  if (!cloudReady()) return;
  await syncWithCloud(true, false);
  // The reader's story buffer (stories, finished ones, lemma corrections): a separate small document
  if (typeof syncReaderDoc === 'function') {
    await syncReaderDoc();
    if (typeof renderReaderBufferStatus === 'function') renderReaderBufferStatus();
  }
}

function buildPromptPayload() {
  const targetPct = Math.min(30, Math.max(1, parseInt((document.getElementById('inpTargetPct') || {}).value, 10) || 7));
  const storyLen = getStoryLengthWords();
  const knownCount = activeWords().filter(w => w.status === 'known').length;
  const ts = cfg.promptUpdatedAt || nowIso();
  cfg.promptUpdatedAt = ts;
  return {
    schemaVersion: 4,
    language: cfg.language,
    updatedAt: ts,
    editableStylePrompt: cfg.customStylePrompt || DEFAULT_STYLE_PROMPT,
    fixedRulesTemplate: buildFixedRulesText(100 - targetPct, targetPct, knownCount, storyLen, activeWords().filter(w => w.status === 'learning').length || 5)
  };
}

async function pushPromptToCloud(silent = false) {
  if (!cloudReady()) return false;
  const send = () => cloudRequest('POST', 'prompt', { doc: 'prompt', content: buildPromptPayload(), baseUpdatedAt: cloudPromptStamp || null });
  let r;
  try {
    r = await send();
  } catch (err) {
    if (!err.conflict) throw err;
    const cur = await cloudRequest('GET', 'prompt');   // refresh the base, then write ours (it is the newer edit)
    cloudPromptStamp = cur.updatedAt || '';
    r = await send();
  }
  cloudPromptStamp = r.updatedAt || '';
  hasUnsyncedPrompt = false;
  saveLocal(false);
  updatePromptSyncPill();
  if (!silent) showToast('Prompt synced to the cloud');
  return true;
}

async function syncPromptCloud(silent = false) {
  if (!cloudReady()) return false;
  const r = await cloudRequest('GET', 'prompt');
  cloudPromptStamp = r.updatedAt || '';
  const parsed = r.content;
  if (!parsed || !String(parsed.editableStylePrompt || '').trim()) {
    return await pushPromptToCloud(silent);
  }
  const remoteTs = Date.parse(parsed.updatedAt || '') || 0;
  const localTs = Date.parse(cfg.promptUpdatedAt || '') || 0;

  if (hasUnsyncedPrompt && localTs >= remoteTs) {
    return await pushPromptToCloud(silent);
  }
  const remotePrompt = String(parsed.editableStylePrompt).trim();
  cfg.customStylePrompt = upgradeLegacyStylePrompt(remotePrompt);
  cfg.promptUpdatedAt = parsed.updatedAt || nowIso();
  hasUnsyncedPrompt = false;
  if (cfg.customStylePrompt !== remotePrompt) {   // the cloud still holds an old built-in default: upgrade it there too
    cfg.promptUpdatedAt = nowIso();
    await pushPromptToCloud(true);
  }
  const inp = document.getElementById('editablePromptInput');
  if (inp) inp.value = cfg.customStylePrompt;
  refreshFixedPromptPreview();
  updatePromptSyncPill();
  return true;
}

// ---- Bundled vocab sheet (data/russian_10000.csv) ------------------------------------------
async function loadBundledVocabText() {
  const res = await fetch(BUNDLED_VOCAB_URL, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Vocab sheet HTTP ${res.status}`);
  return await res.text();
}

function buildWordsFromVocabCsv(text) {
  const rows = parseCsvText(text);
  const hasHeader = looksLikeHeaderRow(rows);
  const c = detectCsvColumns(rows, hasHeader);
  return applyCsvImportRows([], hasHeader ? rows.slice(1) : rows, {
    wIdx: c.wordCol, mIdx: c.meaningCol, pIdx: c.posCol, rIdx: c.rankCol, sIdx: c.statusCol, nIdx: c.notesCol, eIdx: c.exampleCol,
    mode: 'replace', gradReps: cfg.gradReps, learningCap: cfg.learningCap
  }).words;
}

// Replaces the word list with the shipped sheet (custom words you added yourself are kept)
async function applyBundledVocab() {
  const fresh = buildWordsFromVocabCsv(await loadBundledVocabText());
  if (fresh.length < 100) throw new Error('Vocab sheet looks empty');
  const custom = words.filter(w => !w.deleted && w.source === 'custom');
  words = custom.length ? mergeWordLists(custom, fresh).merged : fresh;
  cfg.vocabVersion = BUNDLED_VOCAB_VERSION;
  cfg.bundledVocab = BUNDLED_VOCAB_VERSION;
  currentSortIndex = 0;
  isSortRevealed = false;
  lastPromptBatch = null;
  listPage = 0;
  rebuildStatusShadow();
}

function needsBundledVocab(remoteParsed) {
  const remoteBundled = remoteParsed && !Array.isArray(remoteParsed) ? remoteParsed.bundledVocab : '';
  return remoteBundled !== BUNDLED_VOCAB_VERSION && cfg.bundledVocab !== BUNDLED_VOCAB_VERSION;
}

// Folds the remote document into local state. Returns true if the cloud copy needs our changes.
// skipWords: our word list replaces the cloud's (bundled sheet just applied); still merge rules & daily state.
function mergeRemoteData(remoteParsed, skipWords = false) {
  let shouldPush = false;
  const remoteList = extractWordListFromStore(remoteParsed) || [];
  const remoteVocab = String(remoteParsed.vocabVersion || '');
  if (skipWords) {
    shouldPush = true;
  } else if (remoteVocab && remoteVocab !== (cfg.vocabVersion || '')) {
    // Another device replaced the whole word list (CSV "Replace"): adopt it instead of merging old words back in
    const adopted = normalizeWordList(remoteList);
    const custom = words.filter(w => !w.deleted && w.source === 'custom');
    words = custom.length ? mergeWordLists(custom, adopted).merged : adopted;
    if (custom.length) shouldPush = true;
    cfg.vocabVersion = remoteVocab;
    currentSortIndex = 0;
    lastPromptBatch = null;
  } else {
    const mergeRes = mergeWordLists(words, remoteList);
    words = mergeRes.merged;
    if (mergeRes.changedFromRemote) shouldPush = true;
    if ((cfg.vocabVersion || '') !== remoteVocab) shouldPush = true;
  }
  if (remoteParsed.bundledVocab && !skipWords) cfg.bundledVocab = String(remoteParsed.bundledVocab);
  // Status changes that came from other devices were logged there, not here
  rebuildStatusShadow();
  if (refillLearningQueueFromDontKnow().length) shouldPush = true;

  // Daily activity (per-device counters) and the remembered word-form judgements
  if (remoteParsed.activity) {
    const act = mergeActivityLogs(activityLog, remoteParsed.activity);
    activityLog = act.merged;
    saveActivity();
    if (act.changedRemote) shouldPush = true;
  } else if (Object.keys(activityLog).length) {
    shouldPush = true;
  }
  if (remoteParsed.forms) {
    const fm = mergeFormJudgements(formJudgements, remoteParsed.forms);
    formJudgements = fm.merged;
    saveFormJudgements();
    if (fm.changedRemote) shouldPush = true;
  } else if (Object.keys(formJudgements).length) {
    shouldPush = true;
  }

  if (mergeKindleApplied(remoteParsed.kindleApplied)) shouldPush = true;

  if (remoteParsed.rules && typeof remoteParsed.rules === 'object') {
    if (mergeRemoteRules(remoteParsed)) shouldPush = true;
  } else {
    shouldPush = true;
  }
  if (remoteParsed.daily && typeof remoteParsed.daily === 'object') {
    const rDailyTs = Date.parse(remoteParsed.daily.updatedAt || '') || 0;
    const lDailyTs = Date.parse(cfg.dailyUpdatedAt || '') || 0;
    if (rDailyTs > lDailyTs) {
      cfg.dailyLastDate = String(remoteParsed.daily.lastDate || '');
      cfg.dailyLastResult = String(remoteParsed.daily.lastResult || '');
      cfg.dailyUpdatedAt = remoteParsed.daily.updatedAt;
    } else if (lDailyTs > rDailyTs) {
      shouldPush = true;
    }
  } else if (cfg.dailyUpdatedAt) {
    shouldPush = true;
  }
  if (remoteParsed.kindle && remoteParsed.kindle.email && !cfg.kindleEmail) {
    cfg.kindleEmail = String(remoteParsed.kindle.email);
  }
  return shouldPush;
}

function buildDataPayload() {
  const cutoff = Date.now() - 30 * 86400 * 1000;
  words = words.filter(w => !w.deleted || (Date.parse(w.updatedAt || '') || Date.now()) > cutoff);
  return {
    schemaVersion: 6,
    language: cfg.language,
    vocabVersion: cfg.vocabVersion || '',
    bundledVocab: cfg.bundledVocab || '',
    rulesUpdatedAt: (stampRuleFields(), cfg.rulesUpdatedAt || nowIso()),
    rules: buildRulesPayload(),
    rulesTs: { ...(cfg.rulesTs || {}) },
    kindle: { email: cfg.kindleEmail || DEFAULT_CFG.kindleEmail },
    daily: {
      lastDate: cfg.dailyLastDate || '',
      lastResult: cfg.dailyLastResult || '',
      updatedAt: cfg.dailyUpdatedAt || ''
    },
    updatedAt: nowIso(),
    wordCount: words.filter(w => !w.deleted).length,
    activity: activityLog,
    forms: formJudgements,
    kindleApplied: { ...kindleApplied() },
    packed: packWords(words)
  };
}

// ---- Kindle outbox ("kobox" doc) ------------------------------------------------------------------------------
// The KOReader plugin (kindle/rusreader.koplugin) never rewrites your word list. It appends events to its own doc:
//   { v: 1, ev: [{ id, at, k: 's' (status) | 'f' (not this word) | 'd' (story finished) | 'r' (a setting),
//                  l: lemma, to, m, f, sid, key, v }] }
// Every sync here applies the ones not applied yet and records their ids in the data doc (kindleApplied), so each
// event is applied once, by whichever device syncs first (the GitHub story job included).
const STORAGE_KOBOX_APPLIED = 'leximeter_kobox_applied_v1';
const KOBOX_APPLIED_KEEP_DAYS = 120;
let koboxApplied = null;

function kindleApplied() {
  if (!koboxApplied) {
    try { koboxApplied = JSON.parse(safeGet(STORAGE_KOBOX_APPLIED) || '{}') || {}; } catch (_) { koboxApplied = {}; }
    if (typeof koboxApplied !== 'object' || Array.isArray(koboxApplied)) koboxApplied = {};
  }
  return koboxApplied;
}

function saveKindleApplied() {
  const cutoff = new Date(Date.now() - KOBOX_APPLIED_KEEP_DAYS * 86400000).toISOString();
  const a = kindleApplied();
  Object.keys(a).forEach(id => { if (!a[id] || String(a[id]) < cutoff) delete a[id]; });
  safeSet(STORAGE_KOBOX_APPLIED, JSON.stringify(a));
}

// Union with the cloud copy. Returns true if this device knows ids the cloud does not.
function mergeKindleApplied(remote) {
  const a = kindleApplied();
  let localMore = false;
  if (remote && typeof remote === 'object') {
    Object.keys(remote).forEach(id => { if (remote[id] && !a[id]) a[id] = String(remote[id]); });
    Object.keys(a).forEach(id => { if (!remote[id]) localMore = true; });
  } else if (Object.keys(a).length) {
    localMore = true;
  }
  saveKindleApplied();
  return localMore;
}

async function fetchKindleBox() {
  try {
    const r = await cloudRequest('GET', 'kobox');
    const ev = r && r.content && r.content.ev;
    return Array.isArray(ev) ? ev : [];
  } catch (err) {
    console.log('[kobox] not read:', err && err.message);
    return [];
  }
}

// Settings the Kindle may change (the same names as buildRulesPayload)
const KINDLE_RULE_KEYS = ['storyLengthWords', 'llmEffort', 'promptCaching', 'proofread', 'proofreadEffort', 'promptNewCount',
  'promptKnownCount', 'promptTargetPct', 'promptKnownMode', 'promptTopic', 'vocabLimit', 'readerBuffer', 'readerTarget',
  'readerAutoKnown', 'learningCap', 'gradReps'];

// A setting changed on the Kindle at time `at`: taken if it is newer than this device's copy of that setting
function applyKindleRule(key, value, at) {
  stampRuleFields();
  const cur = (cfg.rulesTs || {})[key] || '';
  if (at <= cur) return false;
  const before = JSON.stringify(buildRulesPayload()[key]);
  applyRemoteRules({ [key]: value });
  const now = buildRulesPayload();
  cfg.rulesSeen[key] = now[key];
  cfg.rulesTs[key] = at;
  if (!cfg.rulesUpdatedAt || at > cfg.rulesUpdatedAt) cfg.rulesUpdatedAt = at;
  return JSON.stringify(now[key]) !== before;
}

// Applies Kindle events that no device has applied yet. Returns { words: n, reader: n, rules: n }.
function applyKindleBox(events) {
  const res = { words: 0, reader: 0, rules: 0, reviews: 0 };
  const applied = kindleApplied();
  const list = (events || []).filter(e => e && typeof e === 'object' && e.id && e.at && !applied[e.id])
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  // The status date of a word changed by an event is the event's own day, not today. With today, a second event of
  // the same days would look older than the first and be dropped.
  const dateStatus = (w, before, day) => {
    if (w && w.status !== before && w.statusAt > day) w.statusAt = day;
  };
  list.forEach(e => {
    const at = String(e.at);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(e.day || '')) ? String(e.day) : at.slice(0, 10);
    if (e.k === 's' && e.l && ['new', 'learning', 'known', 'ignored'].indexOf(e.to) >= 0) {
      const w = wordForLemma(e.l);
      // A status you changed on another device on a later day, after the Kindle event, wins over it
      const laterHere = w && w.statusAt && w.statusAt > at.slice(0, 10) && (Date.parse(w.updatedAt || '') || 0) > (Date.parse(at) || 0);
      if (!laterHere) {
        const before = w ? readerStatusOfWord(w) : 'new';
        const stored = w ? w.status : '';
        dateStatus(setLemmaStatus(e.l, e.to, String(e.m || ''), 'kindle', day), stored, day);
        if (before !== e.to) res.words++;
      }
    } else if (e.k === 'f' && e.f && e.l && typeof readerDoc !== 'undefined') {
      const f = normForm(e.f);
      const cur = readerDoc.fix[f];
      if (!cur || (cur.t || '') < at) {
        readerDoc.fix = Object.assign({}, readerDoc.fix);
        readerDoc.fix[f] = { l: normForm(e.l), t: at };
        res.reader++;
      }
    } else if (e.k === 'r' && KINDLE_RULE_KEYS.indexOf(e.key) >= 0 && e.v !== undefined && e.v !== null) {
      if (applyKindleRule(e.key, e.v, at)) res.rules++;
    } else if (e.k === 'v' && e.l && ['again', 'good', 'graduate'].indexOf(e.g) >= 0) {
      // A flashcard answered on the Kindle: graded here with the same rules as the Flashcards page
      const w = wordForLemma(e.l);
      // a review here on a later day wins (the Kindle's answer is older news)
      if (w && (w.status === 'learning' || w.status === 'known') && !(w.lastReviewed && w.lastReviewed > day)) {
        withEventVia('kindle', () => {
          const before = { status: w.status, interval: w.interval || 0 };
          const outcome = applyCardRating(w, e.g, day, !!e.p);
          dateStatus(w, before.status, day);
          logWordEvent(w, 'review', {
            grade: e.g, outcome, from: before.status, to: w.status, intervalBefore: before.interval, interval: w.interval || 0,
            ease: Number(w.easeFactor) || 2.5, lapses: w.lapses || 0, reps: w.reps || 0, practice: e.p ? 1 : 0
          });
          bumpActivity('reviews');
          if (e.g === 'again') bumpActivity('again');
          if (outcome === 'graduated') refillLearningQueueFromDontKnow();
        });
        res.reviews++;
      }
    } else if (e.k === 't' && e.sid && Array.isArray(e.tags) && typeof readerDoc !== 'undefined') {
      if (setReaderTags(readerDoc, String(e.sid), e.tags, at)) res.reader++;
    } else if (e.k === 'd' && e.sid && typeof readerDoc !== 'undefined') {
      if (!readerDoc.done[e.sid]) {
        readerDoc.done[e.sid] = at;
        res.reader++;
      }
    }
    applied[e.id] = at;
  });
  if (list.length) {
    saveKindleApplied();
    if (res.reader) {
      pruneReaderDoc(readerDoc);
      touchReaderDoc();
    }
    console.log(`[kobox] applied ${list.length} Kindle events (${res.words} word statuses, ${res.reviews} flashcard reviews, ${res.reader} story changes, ${res.rules} settings)`);
  }
  res.count = list.length;
  return res;
}

async function syncWithCloud(silent = false, forceReplaceRemote = false) {
  if (!cloudReady()) {
    if (!silent) showToast('Unlock your keys (PIN) to enable cloud sync');
    return false;
  }
  if (isSyncing) return false;

  if (!silent) showCloudFeedback('');
  isSyncing = true;
  setSyncBusy('Syncing...');

  try {
    let shouldPushData = false;
    let kindleEvents = null;
    let kindleReader = 0;
    for (let attempt = 1; ; attempt++) {
      shouldPushData = forceReplaceRemote || hasUnsyncedCloud;
      const remoteParsed = await fetchRemoteData();
      if (!forceReplaceRemote && needsBundledVocab(remoteParsed)) {
        setSyncBusy('Loading vocab...');
        try {
          await applyBundledVocab();
          if (remoteParsed && !Array.isArray(remoteParsed)) mergeRemoteData(remoteParsed, true);
          forceReplaceRemote = true;
          shouldPushData = true;
        } catch (err) {
          console.log('[vocab] could not load the bundled sheet:', err && err.message);
        }
      }
      if (!remoteParsed || Array.isArray(remoteParsed)) {
        shouldPushData = true;
      } else if (!forceReplaceRemote) {
        if (mergeRemoteData(remoteParsed)) shouldPushData = true;
      }
      if (kindleEvents === null) kindleEvents = await fetchKindleBox();
      const kb = applyKindleBox(kindleEvents);
      if (kb.count) shouldPushData = true;
      kindleReader += kb.reader;
      if (!shouldPushData) break;
      try {
        await pushRemoteData(buildDataPayload());
        break;
      } catch (err) {
        if (!err.conflict || attempt >= 4) throw err;
        forceReplaceRemote = false;   // re-read the other device's save and merge it in
      }
    }

    // The reader page never touches the prompt document (it has no prompt editor); settings.html syncs it
    if (!(typeof window !== 'undefined' && window.__LEXI_READER)) await syncPromptCloud(true);
    await flushStoryOutbox();
    await flushEventOutbox();
    if (kindleReader && typeof syncReaderDoc === 'function') await syncReaderDoc();

    hasUnsyncedCloud = false;
    saveLocal(false);
    hydrateSettingsUI();
    renderAllViews();

    const liveCount = activeWords().length;
    const actionLabel = shouldPushData ? 'Merged & pushed' : 'Pulled & verified';
    const msg = `${actionLabel} ${liveCount} words, rules & prompt (${new Date().toLocaleTimeString()}).`;
    showCloudFeedback(msg, false);
    // The reader page stays quiet: syncing is invisible there
    const quiet = typeof window !== 'undefined' && window.__LEXI_READER;
    if (!silent || (shouldPushData && !quiet)) showToast(`${actionLabel} (${liveCount} words)`);
    return true;
  } catch (err) {
    const msg = err.message || 'Cloud sync failed';
    if (!silent) {
      showCloudFeedback(msg, true);
      showToast(msg);
    }
    return false;
  } finally {
    isSyncing = false;
    updateHeaderAndStats();
  }
}

function buildRulesPayload() {
  return {
    language: cfg.language,
    learningCap: cfg.learningCap,
    gradReps: cfg.gradReps,
    storyLengthWords: cfg.storyLengthWords || 250,
    llmEffort: llmEffort(),
    promptCaching: cfg.promptCaching !== false,
    proofread: cfg.proofread !== false,
    proofreadEffort: proofreadEffort(),
    promptNewCount: cfg.promptNewCount,
    promptKnownCount: cfg.promptKnownCount,
    promptTargetPct: cfg.promptTargetPct,
    promptKnownMode: cfg.promptKnownMode,
    promptTopic: cfg.promptTopic || '',
    dailyEnabled: !!cfg.dailyEnabled,
    dailyTime: cfg.dailyTime || '07:30',
    dailyCatchUp: cfg.dailyCatchUp !== false,
    timeZone: cfg.timeZone || '',
    vocabLimit: vocabLimit(),
    readerBuffer: cfg.readerBuffer,
    readerTarget: cfg.readerTarget,
    readerAutoKnown: cfg.readerAutoKnown === true
  };
}

// ---- Per-setting sync times ---------------------------------------------------------------------
// Each synced setting carries its own change time (cfg.rulesTs), so changing one setting on a device
// can no longer push that device's older copy of every other setting (that is how an AI effort chosen
// on one device came back as the old value from another). cfg.rulesSeen is the last value of each
// setting this device saw or saved; a setting that differs from it was changed here and gets the time now.
function stampRuleFields() {
  const cur = buildRulesPayload();
  if (!cfg.rulesSeen || typeof cfg.rulesSeen !== 'object' || !cfg.rulesTs || typeof cfg.rulesTs !== 'object') {
    // First run of this version: every setting dates from the last whole-rules save
    cfg.rulesSeen = cur;
    cfg.rulesTs = {};
    Object.keys(cur).forEach(k => { cfg.rulesTs[k] = cfg.rulesUpdatedAt || ''; });
    return false;
  }
  const now = nowIso();
  let changed = false;
  Object.keys(cur).forEach(k => {
    if (JSON.stringify(cur[k]) !== JSON.stringify(cfg.rulesSeen[k])) {
      cfg.rulesSeen[k] = cur[k];
      cfg.rulesTs[k] = now;
      changed = true;
    }
  });
  if (changed) cfg.rulesUpdatedAt = now;
  return changed;
}

// Takes each remote setting that is newer than this device's copy; true = this device has newer ones
function mergeRemoteRules(remote) {
  stampRuleFields();
  const blobR = remote.rulesUpdatedAt || remote.updatedAt || '';
  const rts = remote.rulesTs && typeof remote.rulesTs === 'object' ? remote.rulesTs : {};
  const lts = cfg.rulesTs || {};
  const take = {};
  const taken = [];
  let localNewer = false;
  const local = buildRulesPayload();
  Object.keys(local).forEach(k => {
    if (!(k in remote.rules)) { localNewer = true; return; }
    const r = Date.parse(rts[k] || blobR) || 0;
    const l = Date.parse(lts[k] || '') || 0;
    if (r > l) { take[k] = remote.rules[k]; taken.push(k); }
    else if (l > r && JSON.stringify(local[k]) !== JSON.stringify(remote.rules[k])) localNewer = true;
    else if (l > r && !rts[k]) localNewer = true;   // an older copy of the app wrote it: give it this time
  });
  if (taken.length) {
    applyRemoteRules(take);
    const now = buildRulesPayload();
    taken.forEach(k => { cfg.rulesSeen[k] = now[k]; cfg.rulesTs[k] = rts[k] || blobR; });
  }
  const latest = Object.keys(cfg.rulesTs).reduce((m, k) => (cfg.rulesTs[k] || '') > m ? cfg.rulesTs[k] : m, '');
  if (latest) cfg.rulesUpdatedAt = latest;
  return localNewer;
}

function applyRemoteRules(r) {
  if (!r || typeof r !== 'object') return;
  const int = (v, d, lo, hi) => { const n = parseInt(v, 10); return isNaN(n) ? d : Math.min(hi, Math.max(lo, n)); };
  if (r.language) cfg.language = String(r.language);
  if (r.learningCap) cfg.learningCap = int(r.learningCap, 10, 1, 500);
  if (r.gradReps) cfg.gradReps = int(r.gradReps, 3, 1, 50);
  if (LLM_EFFORTS.indexOf(r.llmEffort) >= 0 || r.llmEffort === 'minimal') cfg.llmEffort = r.llmEffort === 'minimal' ? 'none' : r.llmEffort;
  if (typeof r.promptCaching === 'boolean') cfg.promptCaching = r.promptCaching;
  if (typeof r.proofread === 'boolean') cfg.proofread = r.proofread;
  if (LLM_EFFORTS.indexOf(r.proofreadEffort) >= 0) cfg.proofreadEffort = r.proofreadEffort;
  if (r.storyLengthWords) cfg.storyLengthWords = int(r.storyLengthWords, 250, 50, 1500);
  if (r.promptNewCount !== undefined) cfg.promptNewCount = int(r.promptNewCount, 5, 0, 20);
  if (r.promptKnownCount !== undefined) cfg.promptKnownCount = int(r.promptKnownCount, 35, 1, 200);
  if (r.promptTargetPct !== undefined) cfg.promptTargetPct = int(r.promptTargetPct, 7, 1, 30);
  if (['rotate', 'lowest', 'random'].includes(r.promptKnownMode)) cfg.promptKnownMode = r.promptKnownMode;
  if (typeof r.promptTopic === 'string') cfg.promptTopic = r.promptTopic;
  if (r.dailyEnabled !== undefined) cfg.dailyEnabled = !!r.dailyEnabled;
  if (/^\d{1,2}:\d{2}$/.test(String(r.dailyTime || ''))) cfg.dailyTime = r.dailyTime;
  if (r.dailyCatchUp !== undefined) cfg.dailyCatchUp = !!r.dailyCatchUp;
  if (typeof r.timeZone === 'string' && r.timeZone) cfg.timeZone = r.timeZone;
  if (r.vocabLimit !== undefined) cfg.vocabLimit = int(r.vocabLimit, 1000, 0, 100000);
  if (r.readerBuffer !== undefined) cfg.readerBuffer = int(r.readerBuffer, 4, 1, 10);
  if (r.readerTarget !== undefined) cfg.readerTarget = int(r.readerTarget, 95, 50, 100);
  if (typeof r.readerAutoKnown === 'boolean') cfg.readerAutoKnown = r.readerAutoKnown;
}

function setSyncBusy(label) {
  const btnText = document.getElementById('syncBtnText');
  if (btnText) btnText.textContent = label;
  const floatText = document.getElementById('floatingSyncText');
  const floatIcon = document.getElementById('floatingSyncIcon');
  const floatDot = document.getElementById('floatingSyncDot');
  if (floatText) floatText.textContent = label;
  if (floatIcon) floatIcon.classList.add('spinning');
  if (floatDot) floatDot.className = 'dot dot-busy';
}
