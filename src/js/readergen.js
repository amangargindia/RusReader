// LexiMeter: making reader stories (settings page and the GitHub story job), and the Reader section of Setup.
// A reader story is a normal generated story (same prompt, smart rotation, repair, proofread and usage counts:
// generateStoryDirect in story.js), turned into the reader format with a form -> dictionary word table, and kept
// only if its comprehension coverage reaches the target (lemma.js storyCoverage). Otherwise it is regenerated.
//
// Lemmatising: the GitHub job injects window.__lexiLemmatise (pymorphy3 via tools/lemmatise.py). In a plain
// browser the table comes from data/lemma_index.json (the same pymorphy3 forms, for words of your list only);
// such stories are marked src 'index' and the next GitHub run re-annotates them with pymorphy3.
// Classic script: shares globals with the other js/*.js files. Load order is set in settings.html.

const READER_MAX_ATTEMPTS = 3;
const COMPREHENSION_MARK = 'Comprehension ';

// ---- lemma table ----------------------------------------------------------------------------------
let lemmaIndexForms = null;   // form -> sheet word, from data/lemma_index.json
let lemmaIndexInfo = null;

async function loadLemmaIndex() {
  if (lemmaIndexForms) return lemmaIndexForms;
  const res = await fetch(LEMMA_INDEX_URL, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Lemma index HTTP ${res.status}`);
  const j = await res.json();
  const m = new Map();
  Object.keys(j.forms || {}).forEach(word => {
    String(j.forms[word]).split(' ').forEach(f => { if (f && !m.has(f)) m.set(f, word); });
  });
  lemmaIndexForms = m;
  lemmaIndexInfo = { sheet: j.sheet || '', words: j.words || 0, forms: m.size, tool: j.tool || '' };
  return m;
}

// Forms of a story, and which of them were capitalised in the middle of a sentence (possible names)
function collectStoryForms(sents) {
  const forms = [];
  const caps = [];
  const seen = {};
  sents.forEach(sent => {
    const text = String(sent.ru || '');
    const re = new RegExp(RU_WORD_SRC, 'g');
    let m;
    while ((m = re.exec(text)) !== null) {
      const f = normForm(m[0]);
      if (!seen[f]) { seen[f] = true; forms.push(f); }
      const before = text.slice(0, m.index).replace(/[\s«»"„“”'‘’()—–-]+$/, '');
      const sentenceStart = !before || /[.!?…:;]$/.test(before);
      if (!sentenceStart && m[0].charAt(0) !== m[0].charAt(0).toLowerCase() && caps.indexOf(f) === -1) caps.push(f);
    }
  });
  return { forms, caps };
}

// -> { f, n, src }. Uses pymorphy3 when the GitHub job provides it, else the lemma index.
async function annotateStoryForms(sents) {
  const { forms, caps } = collectStoryForms(sents);
  if (typeof window !== 'undefined' && typeof window.__lexiLemmatise === 'function') {
    const r = await window.__lexiLemmatise({ forms, caps });
    if (r && r.ok && r.f) return { f: r.f, n: r.n || [], src: 'pymorphy3' };
    console.log('[reader] pymorphy3 lemmatiser failed, using the index:', r && r.error);
  }
  const idx = await loadLemmaIndex();
  const f = {};
  forms.forEach(form => { f[form] = [idx.get(form) || form]; });
  // Without pymorphy3: a capitalised mid-sentence word that is not in your list is taken as a name
  const n = caps.filter(c => !idx.has(c) && !wordForLemma(c));
  return { f, n, src: 'index' };
}

// Short English meanings for dictionary words that are not in your list (shown in the reader popup)
async function glossMissingLemmas(story, signal) {
  const need = [];
  const seen = {};
  storyWordTokens(story).forEach(t => {
    if (isStoryName(story, t.form)) return;
    const l = storyLemmaOf(story, t.form);
    if (seen[l]) return;
    seen[l] = true;
    const w = wordForLemma(l);
    if ((w && w.meaning) || story.g[l]) return;
    // Remembered off-list judgements (vocabcheck.js) already hold many meanings
    const j = formJudgements[t.form.toLowerCase().replace(/ё/g, 'е')];
    if (j && j.m && (j.l === l || !j.l)) { story.g[l] = j.m; return; }
    need.push({ lemma: l, form: normForm(t.form), sentence: story.s[t.s] ? story.s[t.s].ru : '' });
  });
  if (!need.length || !cfg.llmKey) return 0;
  const list = need.slice(0, 80);
  const ask = `Give a short English meaning (1–4 words) for each numbered Russian dictionary word, as used in its sentence.
Reply with JSON only: {"results":[{"n":1,"meaning":"to go (on foot)"}]}

${list.map((x, i) => `${i + 1}. ${x.lemma} (form "${x.form}") — «${String(x.sentence).slice(0, 140)}»`).join('\n')}`;
  try {
    const parsed = extractJsonObject(await callLlmJudge(ask, signal));
    const results = parsed && Array.isArray(parsed.results) ? parsed.results : [];
    let n = 0;
    results.forEach(r => {
      const i = parseInt(r && r.n, 10);
      const item = i >= 1 && i <= list.length ? list[i - 1] : null;
      const meaning = String((r && r.meaning) || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      if (item && meaning) { story.g[item.lemma] = meaning; n++; }
    });
    return n;
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    console.log('[reader] gloss call failed:', err && err.message);
    return 0;
  }
}

function stripStoryTags(text) {
  return String(text || '').replace(/\[\[|\]\]/g, '').replace(/<\/?u>/g, '').replace(/\*\*/g, '').trim();
}

// Generated story (parseInterlinearBlocks format) -> reader story with its lemma table and glossary
async function buildReaderStory(parsedStory, plan, signal) {
  const parsed = parseInterlinearBlocks(parsedStory.body);
  const blocks = parsed.isInterlinear ? parsed.blocks : splitGrammarSummary(parsedStory.body).story.split(/\n+/).map(t => ({ target: t, en: '', gr: '' }));
  const sents = blocks.filter(b => b.target && stripStoryTags(b.target)).map(b => ({ ru: stripStoryTags(b.target), en: b.en || '', gr: b.gr || '' }));
  const ann = await annotateStoryForms(sents);
  const now = nowIso();
  const story = {
    id: `st-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    createdAt: now,
    title: parsedStory.title || plan.title || 'Story',
    src: ann.src,
    s: sents,
    f: ann.f,
    n: ann.n,
    g: {},
    learn: (plan.activeLearning || []).map(w => w.id),
    sum: parsed.summary || [],
    cov: null,
    rev: now
  };
  await glossMissingLemmas(story, signal);
  return story;
}

function comprehensionTarget() {
  const t = parseInt(cfg.readerTarget, 10);
  return t >= 50 && t <= 100 ? t : 95;
}

function coverageSummary(cov) {
  return `${cov.pct}% understood (${cov.known} known + ${cov.learning} learning of ${cov.tokens} words, ${cov.unknown} unknown)`;
}

// Makes one reader story and adds it to the buffer. Regenerates when coverage misses the target; the last attempt
// is kept whatever its coverage (marked below target), so the buffer never runs dry because of a strict target.
async function generateReaderStory(opts = {}) {
  const maxAttempts = Math.max(1, opts.maxAttempts || READER_MAX_ATTEMPTS);
  const target = comprehensionTarget();
  let nudge = '';
  let lastMsg = '';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let built = null;
    const isLast = attempt === maxAttempts;
    const res = await generateStoryDirect(false, {
      forceEmail: false,
      source: 'reader',
      extraNudge: nudge,
      verifyStory: async (parsedStory, plan) => {
        built = await buildReaderStory(parsedStory, plan, activeAbortCtrl ? activeAbortCtrl.signal : undefined);
        const cov = storyCoverage(built);
        built.cov = { pct: cov.pct, known: cov.known, learning: cov.learning, unknown: cov.unknown, tokens: cov.tokens,
          target, attempts: attempt, below: cov.pct < target };
        console.log(`[reader] attempt ${attempt}: ${coverageSummary(cov)}; target ${target}%`);
        if (cov.pct >= target || isLast) return { ok: true };
        const worst = cov.unknownWords.slice(0, 25).map(x => x.lemma);
        nudge = `Your previous draft used too many words the reader does not know (${cov.unknown} of ${cov.tokens} words: ${worst.join(', ')}). ` +
          `At least ${target}% of the words must be KNOWN WORDS, LEARNING WORDS or FREE GRAMMAR WORDS. Do not use those unknown words; ` +
          `retell the scene with simpler sentences built only from the allowed words.`;
        return { ok: false, message: `${COMPREHENSION_MARK}${cov.pct}% < ${target}%` };
      }
    });
    if (res.ok && built) {
      addReaderStories([built]);
      await syncReaderDoc();
      return { ok: true, story: built, attempts: attempt, message: `"${built.title}": ${built.cov.pct}% understood${built.cov.below ? ' (below target)' : ''}` };
    }
    lastMsg = res.message || 'Story generation failed';
    if (lastMsg.indexOf(COMPREHENSION_MARK) !== 0) return { ok: false, message: lastMsg };   // API error etc.: stop
  }
  return { ok: false, message: lastMsg };
}

// Re-annotates stories that were lemmatised without pymorphy3 (made in a browser). Called by the GitHub job.
async function reannotateReaderStories() {
  if (typeof window === 'undefined' || typeof window.__lexiLemmatise !== 'function') return 0;
  let n = 0;
  for (const s of readerUnread()) {
    if (s.src === 'pymorphy3') continue;
    const ann = await annotateStoryForms(s.s);
    if (ann.src !== 'pymorphy3') continue;
    s.f = ann.f;
    s.n = ann.n;
    s.src = 'pymorphy3';
    s.rev = nowIso();
    await glossMissingLemmas(s);
    n++;
  }
  if (n) touchReaderDoc();
  return n;
}

// The GitHub story job's entry point: sync, re-annotate, then top the buffer up to cfg.readerBuffer stories
async function refillReaderBuffer(opts = {}) {
  const log = m => console.log('[reader]', m);
  if (!cloudReady()) return { ok: false, message: 'No sync key: the VAULT_PIN secret did not unlock the vault' };
  await waitForSyncIdle();
  if (!(await syncWithCloud(true, false))) return { ok: false, message: 'Could not sync words with the cloud' };
  await syncReaderDoc();
  const fixed = await reannotateReaderStories();
  if (fixed) { log(`re-annotated ${fixed} stories with pymorphy3`); await syncReaderDoc(); }
  const want = Math.max(1, Math.min(10, parseInt(cfg.readerBuffer, 10) || 4));
  const made = [];
  const maxNew = Math.max(1, opts.maxNew || want);
  while (readerUnread().length < want && made.length < maxNew) {
    if (!cfg.llmKey) return { ok: false, message: 'No OpenAI key (set OPENAI_API_KEY or VAULT_PIN)' };
    log(`buffer ${readerUnread().length}/${want}: generating...`);
    const r = await generateReaderStory();
    if (!r.ok) return { ok: false, made: made.length, message: r.message };
    made.push(r.message);
    log(r.message);
    await syncWithCloud(true, false);   // tallies and rotation of the story just made
  }
  return { ok: true, made: made.length, ready: readerUnread().length, want, stories: made };
}

// ---- Setup → Reader section -------------------------------------------------------------------------
function hydrateReaderSettings() {
  const el = id => document.getElementById(id);
  if (!el('cfgReaderBuffer')) return;
  el('cfgReaderBuffer').value = cfg.readerBuffer || 4;
  el('cfgReaderTarget').value = comprehensionTarget();
  el('cfgReaderAutoKnown').checked = cfg.readerAutoKnown !== false;
  el('cfgReaderColor').value = cfg.readerColor || '';
  el('cfgReaderFont').value = cfg.readerFont ? String(cfg.readerFont) : '0';
  renderReaderBufferStatus();
}

function saveReaderSettings() {
  const int = (id, d, lo, hi) => { const n = parseInt(document.getElementById(id).value, 10); return isNaN(n) ? d : Math.min(hi, Math.max(lo, n)); };
  cfg.readerBuffer = int('cfgReaderBuffer', 4, 1, 10);
  cfg.readerTarget = int('cfgReaderTarget', 95, 50, 100);
  cfg.readerAutoKnown = document.getElementById('cfgReaderAutoKnown').checked;
  cfg.readerColor = document.getElementById('cfgReaderColor').value;
  cfg.readerFont = int('cfgReaderFont', 0, 0, 40);
  cfg.rulesUpdatedAt = nowIso();
  saveLocal(true);
  renderReaderBufferStatus();
  showToast('Reader settings saved');
}

function renderReaderBufferStatus() {
  const box = document.getElementById('readerBufferStatus');
  if (!box) return;
  const unread = readerUnread();
  const want = cfg.readerBuffer || 4;
  const rows = unread.map((s, i) => {
    const cov = storyCoverage(s);
    const lem = s.src === 'pymorphy3' ? 'pymorphy3' : 'index only (GitHub will re-check)';
    return `<div>${i + 1}. <strong>${escapeHtml(s.title)}</strong> — ${cov.pct}% understood now` +
      `${s.cov ? ` (${s.cov.pct}% when made, ${s.cov.attempts} attempt${s.cov.attempts > 1 ? 's' : ''})` : ''} • ${cov.tokens} words • lemmas: ${lem}</div>`;
  }).join('');
  const done = readerFinished().length;
  box.innerHTML = `<div class="font-semibold">${unread.length} of ${want} stories ready${unread.length < want ? ' (GitHub refills every 15 minutes)' : ''} • ${done} finished kept</div>` +
    (rows || '<div class="c-400">No story ready yet.</div>') +
    (lemmaIndexInfo ? `<div class="c-500">Lemma index: ${lemmaIndexInfo.words} words, ${lemmaIndexInfo.forms} forms (${escapeHtml(lemmaIndexInfo.tool)}, sheet ${escapeHtml(lemmaIndexInfo.sheet)})</div>` : '');
}

async function syncReaderNow() {
  const ok = await syncReaderDoc();
  renderReaderBufferStatus();
  showToast(ok ? 'Reader stories synced' : 'Could not sync reader stories (unlock your keys?)');
}

async function checkLemmaIndexNow() {
  try {
    await loadLemmaIndex();
    renderReaderBufferStatus();
    showToast(`Lemma index OK: ${lemmaIndexInfo.forms} forms`);
  } catch (err) {
    showToast(`Lemma index missing: ${err.message}`);
  }
}

async function makeReaderStoryHere() {
  const btn = document.getElementById('readerMakeBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Making a story...'; }
  try {
    await syncReaderDoc();
    const r = await generateReaderStory();
    showToast(r.ok ? `Added to the reader: ${r.message}` : `Not added: ${r.message}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Make One Reader Story Here'; }
    renderReaderBufferStatus();
  }
}

async function askGithubRefill() {
  const r = await requestStoryRefill(true);
  showToast(r.message);
}
