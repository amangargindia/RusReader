// LexiMeter: Story history. Every story the app creates (generated, daily or pasted back) is saved to the
// Supabase tables leximeter_stories + leximeter_story_words (linked to the word ids), with the prompt used.
// Records wait in a small local outbox until the cloud accepts them, so nothing is lost offline.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

const STORAGE_STORY_OUTBOX = 'leximeter_story_outbox_v1';
const STORY_OUTBOX_MAX = 40;
let storyOutboxFlushing = false;

function loadStoryOutbox() {
  try {
    const list = JSON.parse(safeGet(STORAGE_STORY_OUTBOX) || '[]');
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [];
  }
}

function saveStoryOutbox(list) {
  // Oldest records are dropped first if the outbox ever gets this long (e.g. weeks offline)
  safeSet(STORAGE_STORY_OUTBOX, JSON.stringify(list.slice(-STORY_OUTBOX_MAX)));
}

function historyWordRef(w, role) {
  return {
    id: w.id, word: w.word, meaning: w.meaning || '', pos: w.pos || '', role,
    isNew: !!w.isNew, hits: typeof w.hits === 'number' ? w.hits : null
  };
}

// source: 'generated' | 'daily' | 'pasted'
function buildStoryRecord(opts) {
  const parsed = parseInterlinearBlocks(opts.body || '');
  const learning = (opts.learningObjs || []).map(w => historyWordRef(w, 'learning'));
  const hitsOf = w => (lastStoryHits && typeof lastStoryHits[w.id] === 'number' ? lastStoryHits[w.id] : (typeof w.hits === 'number' ? w.hits : null));
  const known = (opts.knownObjs || []).map(w => Object.assign(historyWordRef(w, 'known'), { hits: hitsOf(w) }));
  // Every other listed word the story used (new / "do not know" words): handy to spot words you met before learning them
  const linked = new Set(learning.concat(known).map(w => w.id));
  const other = liveWords().filter(w => !linked.has(w.id) && lastStoryHits && lastStoryHits[w.id] > 0)
    .map(w => Object.assign(historyWordRef(w, 'other'), { hits: lastStoryHits[w.id], status: w.status }));
  return {
    clientId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    createdAt: nowIso(),
    storyDate: todayStr(),
    source: opts.source || 'generated',
    language: cfg.language,
    title: opts.title || '',
    storyMarkdown: opts.body || '',
    rawOutput: opts.rawOutput || '',
    prompt: opts.prompt || '',
    model: opts.model || '',
    topic: opts.topic || '',
    targetWordCount: countTargetWords(extractTargetOnlyText(opts.body || '')),
    requestedLength: opts.requestedLength || null,
    blocks: parsed.blocks.map(b => ({ ru: b.target, en: b.en, gr: b.gr })),
    grammarSummary: parsed.summary || [],
    offListWords: opts.offList || [],
    learningWords: learning,
    knownWords: known,
    otherWords: other,
    usage: opts.usage || null,
    vocabCheck: opts.vocabCheck || null   // off-list check: tokens, rate, off-list words (declared or not)
  };
}

async function recordStoryHistory(opts) {
  try {
    // Daily activity: a story the daily job delivered on its own is counted apart from ones you made
    bumpActivity(opts.source === 'daily' ? 'delivered' : 'stories');
    const wc = opts.wordCount || countTargetWords(extractTargetOnlyText(opts.body || ''));
    bumpActivity('storyWords', wc);
    if (opts.vocabCheck) bumpActivity('offList', opts.vocabCheck.offListTokens || 0);
  } catch (_) { /* counters never block saving the story */ }
  try {
    const list = loadStoryOutbox();
    list.push(buildStoryRecord(opts));
    saveStoryOutbox(list);
    await flushStoryOutbox();
  } catch (err) {
    console.log('[history] could not save story:', err && err.message);
  }
}

// Sends queued story records to the cloud, oldest first. Safe to call often (records are idempotent by clientId).
async function flushStoryOutbox() {
  if (storyOutboxFlushing || !cloudReady()) return 0;
  let list = loadStoryOutbox();
  if (!list.length) return 0;
  storyOutboxFlushing = true;
  let sent = 0;
  try {
    while (list.length) {
      await cloudRequest('POST', 'story', { doc: 'story', content: list[0] });
      sent++;
      list = loadStoryOutbox().filter(r => r.clientId !== list[0].clientId);
      saveStoryOutbox(list);
    }
  } catch (err) {
    console.log('[history] will retry later:', err && err.message);
  } finally {
    storyOutboxFlushing = false;
  }
  return sent;
}

async function downloadStoryHistory() {
  if (!cloudReady()) return showToast('Unlock your keys (PIN) first');
  try {
    await flushStoryOutbox();
    const r = await cloudRequest('GET', 'stories');
    const stories = Array.isArray(r.content) ? r.content : [];
    const blob = new Blob([JSON.stringify({ exportedAt: nowIso(), count: stories.length, stories }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `leximeter-story-history-${todayStr()}.json`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    showToast(`Downloaded ${stories.length} saved stories`);
  } catch (err) {
    showToast(err.message || 'Could not load the story history');
  }
}
