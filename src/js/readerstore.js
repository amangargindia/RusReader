// LexiMeter: the reader's story buffer. One synced document ("reader" in leximeter_docs, via the edge function):
//   { schema, updatedAt, stories: [story], done: { storyId: ISO time finished }, fix: { form: { l: lemma, t: ISO } },
//     tags: { storyId: { t: [tag], at: ISO } } }   (tags are set on the Kindle; they outlive the story's place here)
// Stories are written by the GitHub story job (tools/story_runner.mjs) or the settings page; the reader marks them
// done. Writes are compare-and-set like the data document: on a conflict we re-read, merge and write again.
//
// A story: { id, createdAt, title, src ('pymorphy3' | 'index'), s: [{ ru, en, gr }], f: { form: [lemma, ...alts] },
//            n: [name forms], g: { lemma: meaning } (words not in your list), learn: [word ids], sum: [grammar summary],
//            cov: coverage when it was made, rev: ISO time of the last re-annotation }
// Classic script: shares globals with the other js/*.js files (used by both index.html and settings.html).

const STORAGE_READER = 'leximeter_reader_v1';
const STORAGE_READER_DIRTY = 'leximeter_reader_dirty_v1';
const STORAGE_READER_POS = 'leximeter_reader_pos_v1';
const READER_KEEP_DONE = 3;        // finished stories kept to reread; older ones live on in the story history
const READER_DONE_IDS_MAX = 400;   // finished ids remembered, so a stale device can't bring a story back
const READER_MAX_UNREAD = 12;

let readerDoc = emptyReaderDoc();
let readerDirty = false;
let cloudReaderStamp = '';
let readerSyncing = false;

function emptyReaderDoc() {
  return { schema: 1, updatedAt: '', stories: [], done: {}, fix: {}, tags: {} };
}

function cleanReaderStory(s) {
  if (!s || typeof s !== 'object' || !s.id || !Array.isArray(s.s) || !s.s.length) return null;
  const sents = s.s.filter(x => x && typeof x.ru === 'string' && x.ru.trim()).map(x => ({
    ru: String(x.ru), en: String(x.en || ''), gr: String(x.gr || '')
  }));
  if (!sents.length) return null;
  return {
    id: String(s.id).slice(0, 80),
    createdAt: String(s.createdAt || ''),
    title: String(s.title || 'Story'),
    src: s.src === 'pymorphy3' ? 'pymorphy3' : 'index',
    s: sents,
    f: s.f && typeof s.f === 'object' ? s.f : {},
    n: Array.isArray(s.n) ? s.n.map(String) : [],
    g: s.g && typeof s.g === 'object' ? s.g : {},
    learn: Array.isArray(s.learn) ? s.learn.map(String) : [],
    sum: Array.isArray(s.sum) ? s.sum.map(String) : [],
    cov: s.cov && typeof s.cov === 'object' ? s.cov : null,
    rev: String(s.rev || '')
  };
}

function cleanReaderDoc(raw) {
  const d = emptyReaderDoc();
  if (!raw || typeof raw !== 'object') return d;
  d.updatedAt = String(raw.updatedAt || '');
  const seen = {};
  (Array.isArray(raw.stories) ? raw.stories : []).forEach(x => {
    const s = cleanReaderStory(x);
    if (s && !seen[s.id]) { seen[s.id] = true; d.stories.push(s); }
  });
  if (raw.done && typeof raw.done === 'object') {
    Object.keys(raw.done).forEach(id => { if (raw.done[id]) d.done[id] = String(raw.done[id]); });
  }
  if (raw.fix && typeof raw.fix === 'object') {
    Object.keys(raw.fix).forEach(f => {
      const v = raw.fix[f];
      if (v && typeof v === 'object' && v.l) d.fix[normForm(f)] = { l: normForm(v.l), t: String(v.t || '') };
    });
  }
  if (raw.tags && typeof raw.tags === 'object') {
    Object.keys(raw.tags).forEach(id => {
      const v = raw.tags[id];
      if (v && typeof v === 'object' && Array.isArray(v.t)) d.tags[id] = { t: v.t.map(String).slice(0, 12), at: String(v.at || '') };
    });
  }
  return d;
}

// Tags of a story (set on the Kindle: sync.js applyKindleBox)
function setReaderTags(d, id, tags, at) {
  const cur = d.tags[id];
  if (cur && (cur.at || '') >= at) return false;
  d.tags = Object.assign({}, d.tags);
  d.tags[id] = { t: (tags || []).map(String).slice(0, 12), at };
  return true;
}

function loadReaderDoc() {
  try {
    readerDoc = cleanReaderDoc(JSON.parse(safeGet(STORAGE_READER) || 'null'));
  } catch (_) {
    readerDoc = emptyReaderDoc();
  }
  readerDirty = safeGet(STORAGE_READER_DIRTY) === '1';
}

function saveReaderDoc() {
  safeSet(STORAGE_READER, JSON.stringify(readerDoc));
  safeSet(STORAGE_READER_DIRTY, readerDirty ? '1' : '0');
}

// Two copies of one story: the pymorphy3 one beats an index-only one, then the most recent re-annotation
function betterStory(a, b) {
  const score = s => (s.src === 'pymorphy3' ? 2 : 1);
  if (score(a) !== score(b)) return score(a) > score(b) ? a : b;
  return (a.rev || '') >= (b.rev || '') ? a : b;
}

function storyDoneOrder(d) {
  return d.stories.filter(s => d.done[s.id]).sort((a, b) => (d.done[b.id] < d.done[a.id] ? -1 : 1));
}

// Drops finished stories past the newest READER_KEEP_DONE and forgets the oldest finished ids
function pruneReaderDoc(d) {
  const keepDone = {};
  storyDoneOrder(d).slice(0, READER_KEEP_DONE).forEach(s => { keepDone[s.id] = true; });
  d.stories = d.stories.filter(s => !d.done[s.id] || keepDone[s.id]);
  const unread = d.stories.filter(s => !d.done[s.id]);
  if (unread.length > READER_MAX_UNREAD) {
    // Far too many waiting (should not happen): the newest are dropped, the oldest stay in reading order
    const keep = {};
    unread.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1)).slice(0, READER_MAX_UNREAD).forEach(s => { keep[s.id] = true; });
    d.stories = d.stories.filter(s => d.done[s.id] || keep[s.id]);
  }
  const ids = Object.keys(d.done).sort((a, b) => (d.done[b] < d.done[a] ? -1 : 1));
  ids.slice(READER_DONE_IDS_MAX).forEach(id => { delete d.done[id]; });
  const tagged = Object.keys(d.tags || {}).sort((a, b) => (d.tags[b].at < d.tags[a].at ? -1 : 1));
  tagged.slice(READER_DONE_IDS_MAX).forEach(id => { delete d.tags[id]; });
  return d;
}

function mergeReaderDocs(a, b) {
  const m = emptyReaderDoc();
  const byId = {};
  a.stories.concat(b.stories).forEach(s => { byId[s.id] = byId[s.id] ? betterStory(byId[s.id], s) : s; });
  m.stories = Object.keys(byId).map(id => byId[id]).sort((x, y) => (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : 0));
  [a.done, b.done].forEach(src => Object.keys(src).forEach(id => {
    if (!m.done[id] || src[id] < m.done[id]) m.done[id] = src[id];
  }));
  [a.fix, b.fix].forEach(src => Object.keys(src).forEach(f => {
    if (!m.fix[f] || (src[f].t || '') > (m.fix[f].t || '')) m.fix[f] = src[f];
  }));
  [a.tags || {}, b.tags || {}].forEach(src => Object.keys(src).forEach(id => {
    if (!m.tags[id] || (src[id].at || '') > (m.tags[id].at || '')) m.tags[id] = src[id];
  }));
  m.updatedAt = a.updatedAt > b.updatedAt ? a.updatedAt : b.updatedAt;
  return pruneReaderDoc(m);
}

function readerDocKey(d) {
  return JSON.stringify({ s: d.stories, d: d.done, f: d.fix, t: d.tags });
}

// ---- queries --------------------------------------------------------------------------------------
function readerUnread() {
  return readerDoc.stories.filter(s => !readerDoc.done[s.id])
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
}

function readerFinished() {
  return storyDoneOrder(readerDoc);
}

function readerStoryById(id) {
  for (let i = 0; i < readerDoc.stories.length; i++) if (readerDoc.stories[i].id === id) return readerDoc.stories[i];
  return null;
}

let readerFixCache = null;
let readerFixKey = null;
function readerFixes() {
  if (readerFixCache && readerFixKey === readerDoc.fix) return readerFixCache;
  const out = {};
  Object.keys(readerDoc.fix || {}).forEach(f => { out[f] = readerDoc.fix[f].l; });
  readerFixCache = out;
  readerFixKey = readerDoc.fix;
  return out;
}

// ---- changes --------------------------------------------------------------------------------------
function touchReaderDoc() {
  readerDoc.updatedAt = nowIso();
  readerDirty = true;
  saveReaderDoc();
}

// Your correction for an ambiguous form (стали: стать, not сталь); applies to every story
function setReaderFix(form, lemma) {
  const f = normForm(form);
  if (!f || !lemma) return;
  readerDoc.fix = Object.assign({}, readerDoc.fix);
  readerDoc.fix[f] = { l: normForm(lemma), t: nowIso() };
  touchReaderDoc();
}

function markReaderStoryDone(id) {
  if (!id || readerDoc.done[id]) return;
  readerDoc.done[id] = nowIso();
  pruneReaderDoc(readerDoc);
  touchReaderDoc();
}

function addReaderStories(list) {
  const fresh = (list || []).map(cleanReaderStory).filter(Boolean);
  if (!fresh.length) return 0;
  readerDoc = mergeReaderDocs(readerDoc, { stories: fresh, done: {}, fix: {}, updatedAt: '' });
  touchReaderDoc();
  return fresh.length;
}

// ---- cloud ----------------------------------------------------------------------------------------
async function syncReaderDoc() {
  if (!cloudReady() || readerSyncing) return false;
  readerSyncing = true;
  try {
    for (let attempt = 1; ; attempt++) {
      const r = await cloudRequest('GET', 'reader');
      cloudReaderStamp = r.updatedAt || '';
      const remote = r.content ? pruneReaderDoc(cleanReaderDoc(r.content)) : null;
      const merged = remote ? mergeReaderDocs(readerDoc, remote) : pruneReaderDoc(readerDoc);
      readerDoc = merged;
      const needPush = !remote || readerDocKey(merged) !== readerDocKey(remote);
      if (!needPush) break;
      readerDoc.updatedAt = nowIso();
      try {
        const w = await cloudRequest('POST', 'reader', { doc: 'reader', content: readerDoc, baseUpdatedAt: cloudReaderStamp || null });
        cloudReaderStamp = w.updatedAt || '';
        break;
      } catch (err) {
        if (!err.conflict || attempt >= 4) throw err;
      }
    }
    readerDirty = false;
    saveReaderDoc();
    return true;
  } catch (err) {
    console.log('[reader] sync failed:', err && err.message);
    saveReaderDoc();
    return false;
  } finally {
    readerSyncing = false;
  }
}

// Asks GitHub to run the story job now (the cron also refills every 15 minutes). Best effort: it only works if
// the vault's GitHub token may start workflows; otherwise the next scheduled run refills the buffer.
const READER_WORKFLOW_DISPATCH_URL = 'https://api.github.com/repos/amangargindia/RusReader/actions/workflows/daily_kindle.yml/dispatches';
const STORAGE_REFILL_ASKED = 'leximeter_refill_asked_v1';

// Why GitHub refused, in words (the edge function passes on GitHub's status and message)
function refillErrorText(r) {
  const st = r && r.status;
  if (st === 403 || st === 401) return `GitHub refused (HTTP ${st}): the token may not start Actions. Add a GITHUB_DISPATCH_TOKEN secret to the Supabase function (see README); the schedule refills meanwhile`;
  if (st === 404) return 'GitHub could not find the story workflow (HTTP 404)';
  if (st === 422) return `GitHub did not accept the request (HTTP 422: ${(r && r.message) || 'workflow input'})`;
  return `GitHub refused (HTTP ${st || '?'})${r && r.message ? ': ' + r.message : ''}; the schedule will refill instead`;
}

async function requestStoryRefill(force) {
  if (!cfg.gistToken) return { ok: false, message: 'No GitHub token on this device' };
  const last = parseInt(safeGet(STORAGE_REFILL_ASKED) || '0', 10) || 0;
  if (!force && Date.now() - last < 10 * 60000) return { ok: true, skipped: true, message: 'Asked GitHub less than 10 minutes ago' };
  safeSet(STORAGE_REFILL_ASKED, String(Date.now()));
  // First through the sync function: it can use a server-side token that is allowed to start Actions
  try {
    const r = await cloudRequest('POST', 'refill', { doc: 'refill' });
    if (r && r.ok) return { ok: true, message: 'GitHub is making new stories (a few minutes)' };
    if (r && r.status) return { ok: false, message: refillErrorText(r) };
  } catch (_) { /* older sync function or offline: ask GitHub directly */ }
  try {
    const res = await fetch(READER_WORKFLOW_DISPATCH_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.gistToken}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: 'main', inputs: { refill: 'true' } })
    });
    if (res.status === 204) return { ok: true, message: 'GitHub is making new stories (a few minutes)' };
    return { ok: false, message: refillErrorText({ status: res.status }) };
  } catch (err) {
    return { ok: false, message: 'Could not reach GitHub; the 15-minute schedule will refill instead' };
  }
}
