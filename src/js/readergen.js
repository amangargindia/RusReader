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

// ---- progress of the GitHub story job ----------------------------------------------------------------
// Only the headless GitHub job reports (window.__LEXI_HEADLESS). Every stage change, and a heartbeat every 8 s while a
// stage lasts (the AI call takes a minute or more), is saved to the cloud doc "jobprogress" through the sync function.
// The Kindle plugin shows it ("Make a story now"), so you can see the job is alive and what it is doing.
const jobProg = { runId: '', stage: '', story: 0, of: 0, attempt: 0, attempts: 0, log: [], start: 0, seq: 0, timer: null, busy: false, again: false, ended: false };

function jobStage(text, ctx) {
  if (typeof window === 'undefined' || !window.__LEXI_HEADLESS) return;
  if (!jobProg.start) { jobProg.start = Date.now(); jobProg.runId = String(window.__LEXI_RUN_ID || ''); }
  if (ctx) Object.keys(ctx).forEach(k => { jobProg[k] = ctx[k]; });
  if (text && text !== jobProg.stage) {
    if (jobProg.stage) jobProg.log.push({ t: Math.round((Date.now() - jobProg.start) / 1000), text: jobProg.stage });
    if (jobProg.log.length > 8) jobProg.log.shift();
    jobProg.stage = text;
    console.log('[progress]', (jobProg.story ? `story ${jobProg.story}/${jobProg.of} · ` : '') + text);
  }
  jobProg.ended = false;
  if (!jobProg.timer) jobProg.timer = setInterval(jobProgressSend, 8000);
  jobProgressSend();
}

function jobStageEnd(text) {
  if (typeof window === 'undefined' || !window.__LEXI_HEADLESS || !jobProg.start) return Promise.resolve();
  if (jobProg.timer) { clearInterval(jobProg.timer); jobProg.timer = null; }
  if (jobProg.stage) jobProg.log.push({ t: Math.round((Date.now() - jobProg.start) / 1000), text: jobProg.stage });
  jobProg.stage = text || jobProg.stage;
  jobProg.ended = true;
  return jobProgressSend();
}

async function jobProgressSend() {
  if (jobProg.busy) { jobProg.again = true; return; }
  if (typeof cloudReady === 'function' && !cloudReady()) return;
  jobProg.busy = true;
  try {
    jobProg.seq++;
    await cloudRequest('POST', 'jobprogress', { doc: 'jobprogress', content: {
      runId: jobProg.runId, stage: jobProg.stage, story: jobProg.story, of: jobProg.of, attempt: jobProg.attempt, attempts: jobProg.attempts,
      log: jobProg.log.slice(-4), elapsed: Math.round((Date.now() - jobProg.start) / 1000), seq: jobProg.seq, ended: jobProg.ended,
      at: new Date().toISOString()
    } });
  } catch (err) {
    console.log('[progress] could not report:', err && err.message);   // never stops the job
  }
  jobProg.busy = false;
  if (jobProg.again) { jobProg.again = false; jobProgressSend(); }
}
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
  jobStage('Looking up every word in the dictionary (pymorphy3)');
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
  jobStage('Adding short English meanings for new words');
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
    jobStage(`The AI is writing the story${attempt > 1 ? ' again' : ''}`, { attempt, attempts: maxAttempts });
    const res = await generateStoryDirect(false, {
      forceEmail: false,
      source: 'reader',
      extraNudge: nudge,
      verifyStory: async (parsedStory, plan) => {
        jobStage('Checking every word against your word list');
        built = await buildReaderStory(parsedStory, plan, activeAbortCtrl ? activeAbortCtrl.signal : undefined);
        const cov = storyCoverage(built);
        built.cov = { pct: cov.pct, known: cov.known, learning: cov.learning, unknown: cov.unknown, tokens: cov.tokens,
          target, attempts: attempt, below: cov.pct < target };
        console.log(`[reader] attempt ${attempt}: ${coverageSummary(cov)}; target ${target}%`);
        if (cov.pct >= target || isLast) {
          jobStage(`You know ${cov.pct}% of the words (needs ${target}%): ${cov.pct >= target ? 'keeping it' : 'keeping it anyway, last try'}`);
          return { ok: true };
        }
        jobStage(`You know only ${cov.pct}% of the words (needs ${target}%): writing it again with simpler words`);
        const worst = cov.unknownWords.slice(0, 25).map(x => x.lemma);
        nudge = `Your previous draft used too many words the reader does not know (${cov.unknown} of ${cov.tokens} words: ${worst.join(', ')}). ` +
          `At least ${target}% of the words must be KNOWN WORDS, LEARNING WORDS or FREE GRAMMAR WORDS. Do not use those unknown words; ` +
          `retell the scene with simpler sentences built only from the allowed words.`;
        return { ok: false, message: `${COMPREHENSION_MARK}${cov.pct}% < ${target}%` };
      }
    });
    if (res.ok && built) {
      addReaderStories([built]);
      jobStage('Saving the story to your reader');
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
  jobStage('Checking the stories you already have');
  const fixed = await reannotateReaderStories();
  if (fixed) { log(`re-annotated ${fixed} stories with pymorphy3`); await syncReaderDoc(); }
  const want = Math.max(1, Math.min(10, parseInt(cfg.readerBuffer, 10) || 4));
  const made = [];
  const maxNew = Math.max(1, opts.maxNew || want);
  const total = Math.max(1, Math.min(maxNew, want - readerUnread().length));
  while (readerUnread().length < want && made.length < maxNew) {
    if (!cfg.llmKey) return { ok: false, message: 'No OpenAI key (set OPENAI_API_KEY or VAULT_PIN)' };
    log(`buffer ${readerUnread().length}/${want}: generating...`);
    jobStage('Choosing words for the next story', { story: made.length + 1, of: total, attempt: 0, attempts: 0 });
    const r = await generateReaderStory();
    if (!r.ok) return { ok: false, made: made.length, message: r.message };
    made.push(r.message);
    log(r.message);
    jobStage(`Story ${made.length} is ready: ${r.message}`);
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
    return `<div>${i + 1}. <strong>${escapeHtml(s.title)}</strong> <span class="c-500">• ${cov.tokens} words • you know ${cov.pct}%</span></div>`;
  }).join('');
  const head = !cloudReady()
    ? 'Enter your PIN above to load your stories.'
    : unread.length >= want ? `${unread.length} stories ready.`
    : unread.length ? `${unread.length} of ${want} stories ready. More are on the way.`
    : 'No story is ready yet.';
  box.innerHTML = `<div class="font-semibold">${head}</div>${rows}` +
    (lemmaIndexInfo ? `<div class="c-500">Word-form list: ${lemmaIndexInfo.words} words, ${lemmaIndexInfo.forms} forms</div>` : '');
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
  if (btn) { btn.disabled = true; btn.textContent = 'Writing a story...'; }
  try {
    await syncReaderDoc();
    const r = await generateReaderStory();
    showToast(r.ok ? `Added to the reader: ${r.message}` : `Not added: ${r.message}`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Make a Story Now'; }
    renderReaderBufferStatus();
  }
}

async function askGithubRefill() {
  const r = await requestStoryRefill(true);
  showToast(r.message);
}
