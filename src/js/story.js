// LexiMeter: Story generation via LLM, story view (intended words + app link), pasted-story flow.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function renderVocabAppendixPreview(learningObjs, knownObjs) {
  const sumEl = document.getElementById('vocabAppendixSummary');
  const bodyEl = document.getElementById('vocabAppendixBody');
  if (!sumEl || !bodyEl) return;

  const lList = Array.isArray(learningObjs) ? learningObjs : [];
  const kList = Array.isArray(knownObjs) ? knownObjs : [];
  sumEl.textContent = `Preview Attached Database Vocabulary (${lList.length} Learning, ${kList.length} Known Used)`;

  const renderItems = (items) => items.length
    ? items.map(w => {
        const pos = w.pos ? ` <span class="tag-mini">${escapeHtml(w.pos)}</span>` : '';
        const mean = w.meaning ? ` — ${escapeHtml(w.meaning)}` : ' — <span class="c-400">(no meaning in DB)</span>';
        return `<div><strong>${escapeHtml(w.word)}</strong>${pos}${mean}</div>`;
      }).join('')
    : '<div class="c-400">None</div>';

  bodyEl.innerHTML = `
        <div>
          <div class="text-10 font-semibold uppercase c-amber" style="margin-bottom: 4px;">Target Learning Words (${lList.length})</div>
          <div class="stack-1">${renderItems(lList)}</div>
        </div>
        <div class="divider-t">
          <div class="text-10 font-semibold uppercase c-emerald" style="margin-bottom: 4px;">Known Words Used (${kList.length})</div>
          <div class="stack-1">${renderItems(kList)}</div>
        </div>
      `;
}

function updateCoverPreviewImage(title, learningObjs) {
  const imgEl = document.getElementById('coverPreviewImg');
  if (!imgEl) return;
  const cover = generateKindleCoverJpeg(title, learningObjs, todayStr());
  if (cover && cover.dataUrl) imgEl.src = cover.dataUrl;
}

let storyCancelRequested = false;

function abortStoryGeneration() {
  storyCancelRequested = true;
  if (activeAbortCtrl) {
    activeAbortCtrl.abort();
    activeAbortCtrl = null;
  }
}

// ---- One chat-completions request, with OpenAI prompt caching
// Measured on gpt-6-luna with real calls (2026-12-04): Chat Completions accepts explicit cache breakpoints
// (prompt_cache_options.mode "explicit" + prompt_cache_breakpoint on a text block); the cache lives 30 minutes
// ("12h" is refused there); explicit mode with no breakpoints writes and reads nothing (= caching off).
// Modes: 'explicit' (breakpoints on the messages marked cache: true), 'off' (Setup checkbox unticked),
// 'plain' (other providers, or a model that refused the parameters once: plain request, provider default).
const LLM_CACHE_PARAMS_KEY = 'lexi_llm_cache_params';

function llmCacheMode(model) {
  if (!/(^|\/\/)api\.openai\.com\//i.test(cfg.llmUrl || '')) return 'plain';
  try {
    if (JSON.parse(localStorage.getItem(LLM_CACHE_PARAMS_KEY) || '{}')[model] === 'plain') return 'plain';
  } catch (_) {}
  return cfg.promptCaching === false ? 'off' : 'explicit';
}

function rememberLlmCacheParams(model, level) {
  try {
    const m = JSON.parse(localStorage.getItem(LLM_CACHE_PARAMS_KEY) || '{}');
    m[model] = level;
    localStorage.setItem(LLM_CACHE_PARAMS_KEY, JSON.stringify(m));
  } catch (_) {}
}

// The API body for a mode. Messages may carry app-only fields (parts, cache), which never reach the API.
function shapeLlmRequest(reqBody, mode, cacheKey) {
  const body = Object.assign({}, reqBody);
  body.messages = reqBody.messages.map(m => {
    const parts = m.parts || [m.content];
    if (mode !== 'explicit' || !m.cache) return { role: m.role, content: parts.join('') };
    return { role: m.role, content: parts.map(t => ({ type: 'text', text: t, prompt_cache_breakpoint: { mode: 'explicit' } })) };
  });
  if (mode !== 'plain') body.prompt_cache_options = { mode: 'explicit' };
  if (mode === 'explicit' && cacheKey) body.prompt_cache_key = cacheKey;
  return body;
}

// Token use of one story run, summed over every call (draft, retries, repair, off-list judge)
let llmUsageRun = null;

function newLlmUsageTally() {
  return { calls: 0, prompt_tokens: 0, cached_tokens: 0, cache_write_tokens: 0, completion_tokens: 0, reasoning_tokens: 0, total_tokens: 0 };
}

function addLlmUsage(u) {
  if (!llmUsageRun || !u) return;
  const n = v => (typeof v === 'number' && isFinite(v) ? v : 0);
  const pd = u.prompt_tokens_details || {}, cd = u.completion_tokens_details || {};
  llmUsageRun.calls++;
  llmUsageRun.prompt_tokens += n(u.prompt_tokens);
  llmUsageRun.cached_tokens += n(pd.cached_tokens);
  llmUsageRun.cache_write_tokens += n(pd.cache_write_tokens);
  llmUsageRun.completion_tokens += n(u.completion_tokens);
  llmUsageRun.reasoning_tokens += n(cd.reasoning_tokens);
  llmUsageRun.total_tokens += n(u.total_tokens) || (n(u.prompt_tokens) + n(u.completion_tokens));
}

// " • 12345 tok • 80% of input cached" (the cache share is shown once the API reports input tokens)
function formatLlmUsage(u) {
  if (!u || !u.total_tokens) return '';
  const pct = u.prompt_tokens ? Math.round(100 * u.cached_tokens / u.prompt_tokens) : -1;
  return ` • ${u.total_tokens} tok${pct >= 0 ? ` • ${pct}% of input cached` : ''}`;
}

async function postChatCompletion(reqBody, signal, cacheKey) {
  const model = reqBody.model;
  const send = async body => {
    const res = await fetch(cfg.llmUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.llmKey}` },
      body: JSON.stringify(body),
      signal
    });
    let data = null;
    try { data = await res.json(); } catch (_) {}
    return { res, data };
  };
  let mode = llmCacheMode(model);
  let out = await send(shapeLlmRequest(reqBody, mode, cacheKey));
  const errText = d => (d && d.error ? `${d.error.param || ''} ${d.error.message || ''}` : '');
  // A model that refuses the cache parameters: send it plain from now on (remembered per model)
  if (!out.res.ok && out.res.status === 400 && mode !== 'plain' && /prompt_cache|messages\[\d+\]\.content/i.test(errText(out.data))) {
    mode = 'plain';
    rememberLlmCacheParams(model, mode);
    out = await send(shapeLlmRequest(reqBody, mode, cacheKey));
  }
  const data = out.data;
  if (!out.res.ok) throw new Error((data && data.error && data.error.message) || `LLM API error (${out.res.status})`);
  addLlmUsage(data && data.usage);
  return data || {};
}

// The story request. plan.messages is [system: 2 cached parts, user: this story, cached too] (prompt.js). A nudge
// goes at the very end; follow-ups (continuation, repair) come after the cached messages and are never written.
async function callLlmOnce(plan, signal, extraNudge = '', followUps = [], effort) {
  const modelName = cfg.llmModel || 'gpt-6-luna';
  const isReasoningModel = /^(gpt-6|gpt-5|o1|o3|o4)/i.test(modelName);
  const base = plan.messages || [{ role: 'user', content: plan.prompt }];
  const messages = base.map((m, i) => (extraNudge && i === base.length - 1
    ? { role: m.role, content: `${m.content}\n\nIMPORTANT: ${extraNudge}`, cache: m.cache }
    : m));
  const reqBody = { model: modelName, messages: messages.concat(followUps) };
  if (isReasoningModel) {
    reqBody.reasoning_effort = effort || llmEffort();
  } else {
    reqBody.temperature = effort ? 0.2 : 0.7;
  }
  const data = await postChatCompletion(reqBody, signal, `leximeter-story-${(cfg.language || 'russian').toLowerCase()}`);
  const rawStory = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || '').trim();
  return { rawStory, usage: data.usage };
}

// One surgical pass for three problems: learning words the story never used, sentences that use words outside
// your lists without declaring them (vocabcheck.js), and sentences with no learning word at all. The model gets the numbered sentence list and replies with a
// few "@@ REPLACE n" / "@@ INSERT AFTER n" blocks; the app applies them to its own copy, so unnamed sentences stay
// exactly as they were. Kept only if it fixes something, loses no learning word the story used, passes the length
// and GR checks, and adds at most one new off-list word per missing word it fixed. Otherwise returns null.
// Repair reworks bare sentences (no learning word) once more than this share of the story is bare
const REPAIR_BARE_SHARE = 0.1;

// 1-based numbers of the blocks whose sentence uses no learning word
function bareSentenceNumbers(blocks, learn) {
  const out = [];
  blocks.forEach((b, i) => {
    const hits = countLearningHits(b.target || '', learn);
    if (!learn.some(w => hits[w.id])) out.push(i + 1);
  });
  return out;
}

async function repairStory(plan, rawStory, parsedStory, sig, onStatus, vocab) {
  const learn = (plan.activeLearning || []).filter(w => w && w.word);
  const oldBlocks = parseInterlinearBlocks(parsedStory.body);
  if (!oldBlocks.isInterlinear) return null;
  const hitsBefore = countLearningHits(extractTargetOnlyText(parsedStory.body), learn);
  const missing = learn.filter(w => !hitsBefore[w.id]);

  const nBlocks = oldBlocks.blocks.length;
  const maxReplace = Math.max(1, Math.floor(nBlocks * 0.2));
  // Sentences with undeclared off-list words, the ones with the most such words first
  const offByBlock = {};
  (vocab ? vocab.undeclared : []).forEach(r => r.blocks.forEach(n => { (offByBlock[n] = offByBlock[n] || []).push(r); }));
  const offBlocks = Object.keys(offByBlock).map(Number)
    .sort((x, y) => offByBlock[y].length - offByBlock[x].length || x - y).slice(0, maxReplace);
  // Sentences without any learning word (the reader learns nothing from them): reworked when more than
  // REPAIR_BARE_SHARE of the story is bare, within the same REPLACE cap
  const bareAll = bareSentenceNumbers(oldBlocks.blocks, learn);
  const bareBlocks = bareAll.length > nBlocks * REPAIR_BARE_SHARE
    ? bareAll.filter(n => offBlocks.indexOf(n) === -1).slice(0, Math.max(1, Math.floor(nBlocks * 0.3)))
    : [];
  const replaceCap = maxReplace + bareBlocks.length;
  if (!missing.length && !offBlocks.length && !bareBlocks.length) return null;

  const maxEdits = Math.min(20, missing.length * 2 + offBlocks.length + bareBlocks.length);
  const parts = [];
  if (missing.length) {
    parts.push(`${missing.length === 1 ? 'This learning word is' : 'These learning words are'} not used anywhere in it:
${missing.map(w => `- ${w.word}${w.pos ? ` (${w.pos})` : ''}${w.meaning ? ` — ${shortGloss(w.meaning)}` : ''}`).join('\n')}
Use each one at least twice in total, in whatever forms fit, tagged [[like this]].`);
  }
  if (offBlocks.length) {
    parts.push(`${offBlocks.length === 1 ? 'This sentence uses' : 'These sentences use'} words that are not on the lists and were not declared:
${offBlocks.map(n => `- sentence ${n}: ${offByBlock[n].map(r => `«${r.form}»${r.lemma ? ` (${r.lemma}${r.meaning ? `, ${r.meaning}` : ''})` : ''}`).join(', ')}`).join('\n')}
REPLACE each of these sentences with one that says the same thing using only allowed words (learning, known and free grammar words).`);
  }
  if (bareBlocks.length) {
    parts.push(`${bareBlocks.length === 1 ? 'This sentence has' : 'These sentences have'} no learning word, so the reader learns nothing from ${bareBlocks.length === 1 ? 'it' : 'them'}: sentence${bareBlocks.length === 1 ? '' : 's'} ${bareBlocks.join(', ')}.
REPLACE each one with a sentence that keeps its meaning and plot role but also uses one or two learning words (tagged [[like this]]): ${learn.map(w => w.word).join(', ')}.`);
  }
  if (onStatus) onStatus(missing.length ? `Adding ${missing.length} missing word${missing.length > 1 ? 's' : ''}...`
    : offBlocks.length ? `Fixing ${offBlocks.length} off-list sentence${offBlocks.length > 1 ? 's' : ''}...`
    : `Adding learning words to ${bareBlocks.length} sentence${bareBlocks.length > 1 ? 's' : ''}...`);

  const ask = `The story is good: keep it. Fix ONLY the problems below, with the smallest possible change. Do NOT rewrite, resend or reorder the story.

${parts.join('\n\n')}

Here are the story's sentence blocks, numbered:
${numberedStoryOutline(parsedStory.body)}

Reply with edits only, nothing else, in this exact format:
@@ REPLACE <n>
<${cfg.language} sentence>
EN: <translation>
GR: <grammar notes in English>

@@ INSERT AFTER <n>
<${cfg.language} sentence>
EN: <translation>
GR: <grammar notes in English>

- REPLACE <n> swaps block n for a better version. Keep its meaning and plot role, and keep every [[learning]] word it already had.
- INSERT AFTER <n> adds one or two new blocks that fit right after block n (INSERT AFTER 0 = at the start).
- For a missing word, prefer INSERT when a new sentence fits naturally; use REPLACE only when a small change reads better.
- At most ${maxEdits} edits and at most ${replaceCap} REPLACE edits. The same vocabulary, tagging and GR rules as before apply.
- If an edit still needs a word outside the lists, end with one line: Off-list words: word1, word2`;

  const res = await callLlmOnce(plan, sig, '', [
    { role: 'assistant', content: rawStory },
    { role: 'user', content: ask }
  ]);
  if (!res.rawStory) return null;
  const patch = parseRepairPatch(res.rawStory);
  // A REPLACE must keep every learning word the block it replaces already had
  const edits = patch.edits.filter(e => {
    if (e.op !== 'replace' || !oldBlocks.blocks[e.at - 1]) return true;
    const had = countLearningHits(oldBlocks.blocks[e.at - 1].target, learn);
    const has = countLearningHits(e.blocks.map(b => b.target).join('\n'), learn);
    return learn.every(w => !had[w.id] || has[w.id]);
  });
  if (!edits.length) return null;
  const applied = applyRepairPatch(parsedStory.body, edits, maxEdits, replaceCap);
  if (!applied.applied) return null;

  const hitsAfter = countLearningHits(extractTargetOnlyText(applied.body), learn);
  const missingAfter = learn.filter(w => !hitsAfter[w.id]);
  const lostWord = learn.some(w => hitsBefore[w.id] && !hitsAfter[w.id]);
  const quality = checkInterlinearQuality(applied.body, plan.storyLen);
  if (missingAfter.length > missing.length || lostWord || quality.tooShort || quality.grNotEnglish) return null;

  const offList = parsedStory.offListWords.slice();
  patch.offListWords.forEach(w => { if (offList.indexOf(w) === -1) offList.push(w); });
  // Off-list words before and after (new forms in the patch are judged too; anything unjudged counts as off-list)
  let vocabAfter = null;
  if (vocab) vocabAfter = await checkStoryVocabulary(learn, applied.body, offList, sig, true);
  const bad = v => (v ? v.offListTokens + v.unresolvedTokens : 0);
  const fixedMissing = missing.length - missingAfter.length;
  const fixedOff = vocab ? Math.max(0, bad(vocab) - bad(vocabAfter)) : 0;
  const fixedBare = Math.max(0, bareAll.length - bareSentenceNumbers(parseInterlinearBlocks(applied.body).blocks, learn).length);
  if (!(fixedMissing > 0 || fixedOff > 0 || fixedBare > 0)) return null;
  // Each fixed missing word may bring one new off-list word; denser sentences one per four
  if (vocab && bad(vocabAfter) > bad(vocab) + fixedMissing + Math.ceil(fixedBare / 4)) return null;

  return {
    parsedStory: { title: parsedStory.title, body: applied.body, offListWords: offList },
    quality,
    vocab: vocabAfter,
    rawOutput: `${rawStory}\n\n--- Surgical repair (${applied.replaced} replaced, ${applied.inserted} inserted) ---\n${res.rawStory}`,
    usage: res.usage,
    fixed: fixedMissing,
    fixedOff,
    fixedBare,
    stillMissing: missingAfter.map(w => w.word),
    replaced: applied.replaced,
    inserted: applied.inserted
  };
}

// Proofreading pass: the model rereads the finished story as an editor and fixes only what is wrong. The ask is
// deliberately general (no list of specific mistakes): a list only covers the mistakes someone has already seen.
// The model replies with "@@ REPLACE n" blocks (and "@@ SUMMARY" for the Grammar Summary); the app applies them to
// its own copy, one block for one block, and undoes any fix that brings in a word outside the lists or would leave a
// learning word with fewer than 3 uses (or fewer than before, if it had less). Returns null when nothing was changed.
const PROOFREAD_MIN_USES = 3;

async function proofreadStory(plan, parsedStory, sig, onStatus, vocab) {
  if (cfg.proofread === false) return null;
  const learn = (plan.activeLearning || []).filter(w => w && w.word);
  const oldParsed = parseInterlinearBlocks(parsedStory.body);
  if (!oldParsed.isInterlinear || !oldParsed.blocks.length) return null;
  const n = oldParsed.blocks.length;
  const lang = cfg.language || 'Russian';
  if (onStatus) onStatus('Proofreading...');

  const ask = `PROOFREAD. Below is the finished draft of the story, as numbered blocks. Before it goes to the learner, check it the way a careful native ${lang} editor and teacher would.

Read the whole story first, then judge every block on its own:
- The ${lang} sentence: is it correct ${lang} in every respect, does each word mean here what it is meant to mean, would a native speaker naturally say it this way, and does it make sense in the story?
- EN: is it an accurate translation of this sentence?
- GR: is every statement in it true of this sentence?
Then check the Grammar Summary the same way: every statement must be true and must match the story.
Also check the story as a whole: if a sentence contradicts another one or does not follow from what came before, fix that sentence.

Fix only what is wrong. Leave correct blocks alone and do not rewrite for style. A fix is a corrected version of the same block, with the same role in the story.
The same rules as before apply to a fixed block: the same word lists, the same [[learning word]] tagging, the same GR detail, and GR in English. Keep each [[learning]] word the block has if it can be used correctly there; if it cannot, it is better to write the sentence correctly without it than to keep a wrong sentence.

${numberedStoryBlocks(parsedStory.body)}

Reply with fixes only, in this exact format, or with the single line NO CHANGES if everything is correct:
@@ REPLACE <n>
<${lang} sentence>
EN: <translation>
GR: <grammar notes in English>

@@ SUMMARY
- <every line of the corrected Grammar Summary>

Use @@ SUMMARY only if the Grammar Summary needs a fix.`;

  const res = await callLlmOnce(plan, sig, '', [{ role: 'user', content: ask }], proofreadEffort());
  if (!res.rawStory || /^\s*NO CHANGES\s*$/i.test(res.rawStory)) return null;
  const reply = parseProofreadReply(res.rawStory);
  let edits = reply.edits.filter(e => e.at >= 1 && e.at <= n && e.blocks.length === 1);
  const isEnglishLine = l => (l.match(/[a-zA-Z]/g) || []).length > (l.match(/[Ѐ-ӿ]/g) || []).length;
  const summary = reply.summary && reply.summary.filter(isEnglishLine).length * 2 > reply.summary.length ? reply.summary : null;
  if (!edits.length && !summary) return null;

  const build = list => {
    const byAt = {};
    list.forEach(e => { byAt[e.at] = e.blocks[0]; });
    return serializeInterlinearBlocks(oldParsed.blocks.map((b, i) => byAt[i + 1] || b), summary || oldParsed.summary);
  };

  // Learning words: a fix may drop a use only while the word keeps at least PROOFREAD_MIN_USES (or all it had)
  const hitsBefore = countLearningHits(extractTargetOnlyText(parsedStory.body), learn);
  for (;;) {
    const hits = countLearningHits(extractTargetOnlyText(build(edits)), learn);
    const short = learn.find(w => hits[w.id] < Math.min(hitsBefore[w.id] || 0, PROOFREAD_MIN_USES));
    if (!short) break;
    const one = [short];
    const dropping = edits.filter(e => (countLearningHits(oldParsed.blocks[e.at - 1].target, one)[short.id] || 0) >
      (countLearningHits(e.blocks[0].target, one)[short.id] || 0));
    if (!dropping.length) break;
    const drop = dropping[dropping.length - 1];
    edits = edits.filter(e => e !== drop);
  }

  // Off-list words: a fixed block may not contain a word outside the lists that its original did not have
  const declared = parsedStory.offListWords || [];
  const badForms = (det, block) => {
    const out = new Set();
    if (det) det.offList.concat(det.unresolved).forEach(r => { if (r.blocks.indexOf(block) >= 0) out.add(r.form); });
    return out;
  };
  const before = vocab || detectOffList(parsedStory.body, learn, declared);
  let after = edits.length ? await checkStoryVocabulary(learn, build(edits), declared, sig, true) : before;
  const introducesWord = e => {
    const had = badForms(before, e.at);
    return Array.from(badForms(after, e.at)).some(f => !had.has(f));
  };
  if (edits.some(introducesWord)) {
    edits = edits.filter(e => !introducesWord(e));
    after = edits.length ? detectOffList(build(edits), learn, declared) : before;
  }
  if (!edits.length && !summary) return null;

  const body = build(edits);
  const quality = checkInterlinearQuality(body, plan.storyLen);
  if (quality.tooShort || quality.grNotEnglish) return null;
  return {
    parsedStory: { title: parsedStory.title, body, offListWords: declared.slice() },
    quality,
    vocab: after,
    rawOutput: `--- Proofread (${edits.length} block${edits.length === 1 ? '' : 's'} fixed${summary ? ', summary fixed' : ''}) ---\n${res.rawStory}`,
    usage: res.usage,
    fixedBlocks: edits.map(e => e.at),
    summaryFixed: !!summary
  };
}

async function generateStoryDirect(reuseLastBatch = false, opts = {}) {
  if (isGenerating) return { ok: false, message: 'A story is already being generated' };
  if (!cfg.llmKey) {
    showToast('Add your OpenAI / LLM API key in Setup Section 3 first');
    if (!opts.forceEmail) switchTab('setup');
    return { ok: false, message: 'No LLM API key configured' };
  }

  const plan = planPromptSession(reuseLastBatch);
  if (!plan.activeLearning.length && !plan.pickedKnown.length) {
    showToast('Sort or import some words first');
    return { ok: false, message: 'No learning or known words to build a story from' };
  }

  isGenerating = true;
  storyCancelRequested = false;
  const btn1 = document.getElementById('kindleSendBtn');
  const btn2 = document.getElementById('regenKindleBtn');
  const cancelRow = document.getElementById('cancelGenRow');
  btn1.disabled = true;
  btn2.disabled = true;
  btn1.textContent = 'Generating Story...';
  if (cancelRow) cancelRow.classList.remove('hidden');

  activeAbortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  // The proofread runs at its own effort, so it gets its own time on top of the story's
  const timeoutS = (LLM_EFFORT_TIMEOUT_S[llmEffort()] || 180) + (cfg.proofread === false ? 0 : (LLM_EFFORT_TIMEOUT_S[proofreadEffort()] || 480));
  const timeoutId = setTimeout(() => {
    if (activeAbortCtrl) activeAbortCtrl.abort();
  }, timeoutS * 1000);

  let result = { ok: false, message: '' };
  llmUsageRun = newLlmUsageTally();
  try {
    const sig = activeAbortCtrl ? activeAbortCtrl.signal : undefined;
    // opts.extraNudge: a retry of a reader story that missed its comprehension target (readergen.js)
    if (typeof jobStage === 'function') jobStage('The AI is writing the story (this takes a minute or two)');
    let { rawStory, usage } = await callLlmOnce(plan, sig, opts.extraNudge || '');
    let parsedStory = extractTitleBodyAndOffList(rawStory, plan.title);
    let quality = checkInterlinearQuality(parsedStory.body, plan.storyLen);

    const maxQualityRetries = 2;
    for (let attempt = 1; attempt <= maxQualityRetries && (quality.tooShort || quality.grNotEnglish); attempt++) {
      // A good but short story is continued (same story, new scene) instead of thrown away
      if (quality.tooShort && !quality.grNotEnglish && quality.targetWordCount >= Math.floor(plan.storyLen * 0.45)) {
        const neededExtra = Math.max(80, plan.storyLen - quality.targetWordCount + Math.round(plan.storyLen * 0.12));
        btn1.textContent = `Extending story ${attempt}/${maxQualityRetries} (${quality.targetWordCount}/${plan.storyLen}w)...`;
        if (typeof jobStage === 'function') jobStage(`The story is short (${quality.targetWordCount} of ${plan.storyLen} words): the AI is adding a scene`);
        const contRes = await callLlmOnce(plan, sig, '', [
          { role: 'assistant', content: rawStory },
          { role: 'user', content: `Great start (${quality.targetWordCount} ${cfg.language} words so far). Continue the exact same story with a new follow-up scene adding AT LEAST ${neededExtra} MORE ${cfg.language} words. Do not repeat the title or earlier sentences. Use the exact same 3-line format (${cfg.language} sentence with [[learning]] words, EN: ..., GR: detailed notes strictly in English). Then write a new "## Grammar Summary" that covers the WHOLE story (earlier part included), and, only if needed, the Off-list words line.` }
        ]);
        if (contRes.rawStory) {
          const mergedRaw = mergeStoryWithContinuation(rawStory, contRes.rawStory, plan.title);
          const mergedParsed = extractTitleBodyAndOffList(mergedRaw, plan.title);
          const mergedQuality = checkInterlinearQuality(mergedParsed.body, plan.storyLen);
          if (!mergedQuality.grNotEnglish && mergedQuality.targetWordCount > quality.targetWordCount) {
            rawStory = mergedRaw;
            usage = contRes.usage || usage;
            parsedStory = mergedParsed;
            quality = mergedQuality;
          }
        }
        continue;
      }
      const fixes = [];
      if (quality.grNotEnglish) {
        fixes.push(`Every GR: grammar note MUST be written strictly in ENGLISH (your previous draft wrote GR: in ${cfg.language}—never do that; only quote short ${cfg.language} words inside quotes while explaining in English).`);
      }
      if (quality.tooShort) {
        fixes.push(`Your previous draft only had ${quality.targetWordCount} ${cfg.language} words—short by ${quality.shortBy} words. The ${plan.storyLen}-word minimum applies STRICTLY to the ${cfg.language} story sentences ALONE (do NOT count EN: or GR: lines toward the limit). Write a longer story with AT LEAST ${plan.storyLen} ${cfg.language} words (aim for ${Math.round(plan.storyLen * 1.15)} ${cfg.language} words) across the story sentences.`);
      }

      btn1.textContent = `Retrying ${attempt}/${maxQualityRetries} (${quality.targetWordCount}/${plan.storyLen}w)...`;
      if (typeof jobStage === 'function') jobStage(`The story needs a fix (${quality.targetWordCount} of ${plan.storyLen} words): the AI is rewriting it`);
      const retryRes = await callLlmOnce(plan, sig, fixes.join(' '));
      if (retryRes.rawStory) {
        const retryParsed = extractTitleBodyAndOffList(retryRes.rawStory, plan.title);
        const retryQuality = checkInterlinearQuality(retryParsed.body, plan.storyLen);
        const retryPassesAll = !retryQuality.tooShort && !retryQuality.grNotEnglish;
        const betterLang = quality.grNotEnglish && !retryQuality.grNotEnglish;
        const sameLangBetterLen = (quality.grNotEnglish === retryQuality.grNotEnglish) && retryQuality.targetWordCount > quality.targetWordCount;
        if (retryPassesAll || betterLang || sameLangBetterLen) {
          rawStory = retryRes.rawStory;
          usage = retryRes.usage || usage;
          parsedStory = retryParsed;
          quality = retryQuality;
        }
      }
    }

    if (!parsedStory.body || parsedStory.body.trim().length < 25) {
      throw new Error('AI returned an empty story — check model or try again');
    }
    if (quality.grNotEnglish) {
      throw new Error(`Grammar notes were still not in English after ${maxQualityRetries} retries — tallies unchanged. Try again.`);
    }
    if (quality.tooShort) {
      throw new Error(`Story fell short of minimum (${quality.targetWordCount}/${quality.minExpectedWords} ${cfg.language} words after ${maxQualityRetries} retries) — tallies unchanged. Try again.`);
    }

    // Off-list check (code finds suspects, the model judges them), then one surgical repair pass for
    // missing learning words and undeclared off-list words. Neither can lose the story: on failure it is kept as is.
    const setStatus = t => {
      btn1.textContent = t;
      if (typeof jobStage === 'function') jobStage(t === 'Proofreading...' ? 'Proofreading: the AI rereads the story like an editor' : t.replace(/\.\.\.$/, ''));
    };
    let repairNote = '';
    let historyRaw = rawStory;
    let vocab = null;
    try {
      setStatus('Checking vocabulary...');
      vocab = await checkStoryVocabulary(plan.activeLearning, parsedStory.body, parsedStory.offListWords, sig, true);
    } catch (err) {
      if (storyCancelRequested) throw err;
    }
    try {
      const fix = await repairStory(plan, rawStory, parsedStory, sig, setStatus, vocab);
      if (fix) {
        parsedStory = fix.parsedStory;
        quality = fix.quality;
        historyRaw = fix.rawOutput;
        usage = fix.usage || usage;
        if (fix.vocab) vocab = fix.vocab;
        const what = [];
        if (fix.fixed) what.push(`${fix.fixed} missing word${fix.fixed > 1 ? 's' : ''}`);
        if (fix.fixedOff) what.push(`${fix.fixedOff} off-list word${fix.fixedOff > 1 ? 's' : ''}`);
        if (fix.fixedBare) what.push(`${fix.fixedBare} sentence${fix.fixedBare > 1 ? 's' : ''} without a learning word`);
        repairNote = ` • fixed ${what.join(' + ')} (${fix.replaced} replaced, ${fix.inserted} added)`;
      }
    } catch (err) {
      // A failed repair keeps the good story as it was, unless the person cancelled
      if (storyCancelRequested) throw err;
    }
    try {
      const proof = await proofreadStory(plan, parsedStory, sig, setStatus, vocab);
      if (proof) {
        parsedStory = proof.parsedStory;
        quality = proof.quality;
        historyRaw = `${historyRaw}\n\n${proof.rawOutput}`;
        if (proof.vocab) vocab = proof.vocab;
        const nb = proof.fixedBlocks.length;
        repairNote += ` • proofread: ${nb} sentence${nb === 1 ? '' : 's'} fixed${proof.summaryFixed ? ' + summary' : ''}`;
      }
    } catch (err) {
      // A failed proofread keeps the story as it was, unless the person cancelled
      if (storyCancelRequested) throw err;
    }
    lastVocabCheck = vocab;

    // Learning-word forms the model forgot to tag ("по" in "по улице") get underlined too
    parsedStory.body = autoTagLearningWords(parsedStory.body, plan.activeLearning);
    // Reader stories: lemmatise and check comprehension before anything is counted. A story that misses the
    // target throws here, so no tally, rotation or status changes (the caller regenerates it).
    if (typeof opts.verifyStory === 'function') {
      setStatus('Checking comprehension...');
      const verdict = await opts.verifyStory(parsedStory, plan, vocab);
      if (!verdict || !verdict.ok) throw new Error((verdict && verdict.message) || 'Story failed the comprehension check');
    }
    plan.title = parsedStory.title;
    commitPromptPlan(plan, parsedStory.body);
    lastGeneratedStory = parsedStory.body;
    lastGeneratedTitle = parsedStory.title;
    lastOffListWords = parsedStory.offListWords;

    const wordCount = quality.targetWordCount;
    const offInfo = vocab ? ` • off-list ${vocab.offList.length} (${vocab.rate}%)${vocab.undeclared.length ? `, ${vocab.undeclared.length} undeclared` : ''}` : '';
    // Tokens of every call in this run (draft, retries, repair, judge), with the share of input served from cache
    const runUsage = llmUsageRun && llmUsageRun.calls ? llmUsageRun : null;
    if (runUsage) usage = runUsage;
    const tokenInfo = runUsage ? formatLlmUsage(runUsage) : (usage && usage.total_tokens ? ` • ${usage.total_tokens} tok` : '');
    const vocabInfo = ` • ${lastGeneratedLearningObjs.length} learn + ${lastGeneratedKnownObjs.length} known in DB vocab${offInfo}${repairNote}`;

    showStoryOutput(parsedStory.title, parsedStory.body, `${wordCount} ${cfg.language} words${vocabInfo}${tokenInfo}`, offListChipItems(vocab, parsedStory.offListWords));
    await recordStoryHistory({
      source: opts.source || 'generated', title: parsedStory.title, body: parsedStory.body, rawOutput: historyRaw,
      prompt: plan.prompt, model: cfg.llmModel || '', topic: (document.getElementById('inpTopic') || {}).value || '',
      requestedLength: plan.storyLen, learningObjs: lastGeneratedLearningObjs, knownObjs: lastGeneratedKnownObjs,
      offList: parsedStory.offListWords, usage, vocabCheck: summarizeVocabCheck(vocab), wordCount
    });
    result = { ok: true, title: parsedStory.title, words: wordCount, emailed: false, message: 'Story ready' };

    // Generate & Email Kindle / daily run: forceEmail true • Generate Story Here: false
    const wantEmail = opts.forceEmail === undefined ? cfg.autoEmailKindle !== false : !!opts.forceEmail;
    if (wantEmail && hasKindleEmailConfigured()) {
      result.emailed = await emailCurrentStoryToKindle();
      if (!result.emailed) result.message = document.getElementById('storyDeliveryStatus').textContent || 'Kindle email failed';
    } else {
      showToast(`Story ready (${wordCount} words)`);
    }
    // Word counts from this story go to the cloud right away (the daily run syncs on its own)
    if (opts.source !== 'daily') scheduleAutoSync(1500);
  } catch (err) {
    const msg = err && err.name === 'AbortError'
      ? `Request cancelled or timed out (${timeoutS}s) — tallies unchanged. Try a lower AI effort.`
      : (err.message || 'Story generation failed — tallies unchanged');
    showToast(msg);
    result = { ok: false, message: msg };
  } finally {
    clearTimeout(timeoutId);
    activeAbortCtrl = null;
    llmUsageRun = null;
    isGenerating = false;
    btn1.disabled = false;
    btn2.disabled = false;
    btn1.textContent = 'Generate & Send to Kindle';
    if (cancelRow) cancelRow.classList.add('hidden');
  }
  return result;
}

function appLinkHtml() {
  return `<p class="text-center text-xs" style="margin: 14px 0 0 0;"><a href="${APP_URL}" class="font-medium c-800 underline">Open LexiMeter / RusReader ↗</a></p>`;
}

function usageLabel(w) {
  if (typeof w.hits !== 'number') return '';
  return w.hits > 0 ? `used ${w.hits}× in this story` : 'not used in this story';
}

function renderIntendedWordsHtml(list) {
  const arr = Array.isArray(list) ? list : [];
  const items = arr.length
    ? arr.map(w => {
        const tag = w.isNew ? ' <span class="pill pill-amber" style="padding: 0 6px; font-size: 10px;">NEW</span>' : '';
        const pos = w.pos ? ` <em class="c-500">(${escapeHtml(w.pos)})</em>` : '';
        const mean = w.meaning ? ` — ${escapeHtml(w.meaning)}` : '';
        const use = usageLabel(w);
        const notes = w.notes ? `<br/><span class="text-11 c-500">${escapeHtml(w.notes)}</span>` : '';
        return `<li style="margin-bottom: 4px;"><strong>${escapeHtml(w.word)}</strong>${tag}${pos}${mean}${use ? ` <span class="text-11 c-400">• ${use}</span>` : ''}${notes}</li>`;
      }).join('')
    : '<li class="c-400">No learning words in this batch</li>';
  return `<div class="divider-t" style="margin-top: 14px;">
          <div class="text-xs font-semibold uppercase c-amber" style="margin-bottom: 6px;">Intended New &amp; Learning Words (${arr.length})</div>
          <ul style="padding-left: 18px; margin: 0;">${items}</ul>
        </div>`;
}

// offList: [{ word, meaning, declared }] (or plain words, from older callers)
function renderOffListGlossaryHtml(items) {
  if (!items || !items.length) return '';
  return `<div class="divider-t" style="margin-top: 14px;">
          <div class="text-xs font-semibold uppercase c-500" style="margin-bottom: 6px;">Other Words in This Story (${items.length})</div>
          <ul style="padding-left: 18px; margin: 0;">${items.map(w => `<li><strong>${escapeHtml(w.word)}</strong>${w.meaning ? ` — ${escapeHtml(w.meaning)}` : ''}${w.declared ? '' : ' <span class="text-11 c-400">• not declared</span>'}</li>`).join('')}</ul>
        </div>`;
}

function showStoryOutput(title, body, statusText, offList) {
  lastOffListItems = (offList || []).map(x => (typeof x === 'string' ? { word: x, meaning: '', declared: true } : x)).filter(x => x && x.word);
  document.getElementById('storyTitle').textContent = title;
  document.getElementById('storyDeliveryStatus').textContent = statusText;
  document.getElementById('storyBody').innerHTML = renderSimpleMarkdown(body, lastGeneratedLearningObjs) + renderIntendedWordsHtml(lastGeneratedLearningObjs) + renderOffListGlossaryHtml(lastOffListItems) + appLinkHtml();
  renderVocabAppendixPreview(lastGeneratedLearningObjs, lastGeneratedKnownObjs);
  renderOffListChips(lastOffListItems);
  updateCoverPreviewImage(title, lastGeneratedLearningObjs);
  document.getElementById('storyOutputCard').classList.remove('hidden');
}

function buildStoryPlainText() {
  const lines = [`# ${lastGeneratedTitle}`, '', lastGeneratedStory, '', `Intended New & Learning Words (${lastGeneratedLearningObjs.length}):`];
  lastGeneratedLearningObjs.forEach(w => {
    const use = usageLabel(w);
    lines.push(`- ${w.word}${w.isNew ? ' [NEW]' : ''}${w.pos ? ` (${w.pos})` : ''}${w.meaning ? ` — ${w.meaning}` : ''}${use ? ` • ${use}` : ''}`);
  });
  lines.push('', APP_URL);
  return lines.join('\n');
}

async function loadManualStoryToEpub() {
  // A prompt built with "Build Prompt Only" is committed now that its story has arrived
  if (pendingManualPlan) commitManualPromptPlan(true);
  const txt = document.getElementById('manualStoryInput').value.trim();
  if (!txt) return showToast('Paste a story first');
  const topic = document.getElementById('inpTopic').value.trim();
  const fallback = topic ? `${cfg.language}: ${topic.slice(0, 48)}` : `${cfg.language} Reader (${todayStr()})`;
  const parsed = extractTitleBodyAndOffList(txt, lastGeneratedTitle || fallback);
  lastGeneratedTitle = parsed.title;
  lastGeneratedStory = parsed.body;
  lastOffListWords = parsed.offListWords;

  const live = activeWords();
  const byId = new Map(words.map(w => [w.id, w]));
  const learnIds = lastPromptBatch ? lastPromptBatch.learningIds : live.filter(w => w.status === 'learning').map(w => w.id);
  const knownIds = lastPromptBatch ? lastPromptBatch.knownIds : [];
  const targetOnly = extractTargetOnlyText(lastGeneratedStory);

  const key = storyKeyOf(lastGeneratedStory);
  let recorded = false;
  if (key !== lastRecordedStoryKey) {
    recordStoryUsage(targetOnly, learnIds, knownIds);
    lastRecordedStoryKey = key;
    harvestContextSentences(targetOnly, learnIds.map(id => byId.get(id)).filter(Boolean));
    saveLocal(true);
    recorded = true;
  }

  lastGeneratedLearningObjs = learnIds.map(id => byId.get(id)).filter(w => w && !w.deleted).map(toLearnObj);
  lastGeneratedKnownObjs = collectUsedKnownWordsFromDb(targetOnly, lastGeneratedLearningObjs, []);

  const status = `EPUB + Cover + DB Vocab (${lastGeneratedLearningObjs.length} learn, ${lastGeneratedKnownObjs.length} known) ready${recorded ? ' • tallies verified' : ''}`;
  showStoryOutput(lastGeneratedTitle, lastGeneratedStory, status, lastOffListWords);
  // Off-list check (the model judges suspects when a key is set); the story is already usable meanwhile
  let vocab = null;
  try {
    vocab = await checkStoryVocabulary(lastGeneratedLearningObjs, lastGeneratedStory, lastOffListWords, undefined, true);
    lastVocabCheck = vocab;
    showStoryOutput(lastGeneratedTitle, lastGeneratedStory, `${status} • off-list ${vocab.offList.length} (${vocab.rate}%)`, offListChipItems(vocab, lastOffListWords));
  } catch (err) {
    console.log('[vocab] check failed:', err && err.message);
  }
  if (recorded) {
    recordStoryHistory({
      source: 'pasted', title: lastGeneratedTitle, body: lastGeneratedStory, rawOutput: txt,
      prompt: (document.getElementById('promptText') || {}).value || '', topic,
      requestedLength: getStoryLengthWords(), learningObjs: lastGeneratedLearningObjs, knownObjs: lastGeneratedKnownObjs,
      offList: lastOffListWords, vocabCheck: summarizeVocabCheck(vocab), wordCount: countTargetWords(targetOnly)
    });
  }
  if (recorded) scheduleAutoSync(1500);
  showToast(recorded ? 'Story loaded — tallies & usage stats recorded' : 'Story reloaded (already counted)');
}

function formatInlineToSafeHtml(line, gloss) {
  const glossOf = typeof gloss === 'function' ? gloss : null;
  const tokenRe = /<u>([^<\n]+?)<\/u>|\[\[([^\[\]\n]+?)\]\]|\*\*([^*\n]+?)\*\*|\*([^*\n]+?)\*/gi;
  let out = '';
  let lastIdx = 0;
  let m;
  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > lastIdx) out += escapeHtml(line.slice(lastIdx, m.index));
    if (m[1] !== undefined) out += `<u>${escapeHtml(m[1])}</u>`;
    else if (m[2] !== undefined) {
      const g = glossOf ? glossOf(m[2]) : '';
      out += `<u>${escapeHtml(m[2])}</u>${g ? `<span class="gloss"> (${escapeHtml(g)})</span>` : ''}`;
    }
    else if (m[3] !== undefined) out += `<strong>${escapeHtml(m[3])}</strong>`;
    else if (m[4] !== undefined) out += `<em>${escapeHtml(m[4])}</em>`;
    lastIdx = tokenRe.lastIndex;
  }
  if (lastIdx < line.length) out += escapeHtml(line.slice(lastIdx));
  return out;
}

function renderSimpleMarkdown(md, learningObjs) {
  const parsed = parseInterlinearBlocks(md);
  const gloss = makeLearningGlosser(learningObjs);
  const stripBrackets = s => String(s || '').replace(/\[\[|\]\]/g, '');
  if (parsed.isInterlinear) {
    return parsed.blocks.map(b => {
      const parts = [];
      if (b.target) parts.push(`<p class="line-target">${formatInlineToSafeHtml(b.target, gloss)}</p>`);
      if (b.en) parts.push(`<p class="line-en">${formatInlineToSafeHtml(stripBrackets(b.en))}</p>`);
      if (b.gr) parts.push(`<p class="line-gr"><strong>Grammar:</strong> ${splitGrammarItems(stripBrackets(b.gr)).map(formatInlineToSafeHtml).join('<br/>• ')}</p>`);
      return `<div class="line-block">${parts.join('')}</div>`;
    }).join('') + renderGrammarSummaryHtml(parsed.summary, formatInlineToSafeHtml);
  }

  const normalized = splitGrammarSummary(md).story
    .trim()
    .replace(/\*{1,2}\[\[([^\[\]\n]+?)\]\]\*{1,2}/g, '[[$1]]')
    .replace(/\[\[\*{1,2}([^\[\]*\n]+?)\*{1,2}\]\]/g, '[[$1]]');
  const blocks = normalized.split(/\r?\n{2,}/);
  return blocks.map(block => {
    const lines = block.split(/\r?\n/).map(l => formatInlineToSafeHtml(l, gloss));
    return `<p>${lines.join('<br/>')}</p>`;
  }).join('') + renderGrammarSummaryHtml(parsed.summary, formatInlineToSafeHtml);
}

// Shared by the app view and the EPUB (fmt escapes for HTML or XHTML)
function renderGrammarSummaryHtml(summary, fmt) {
  if (!summary || !summary.length) return '';
  return `<div class="grammar-summary"><h2>Grammar Summary</h2><ul>${summary.map(l => `<li>${fmt(l)}</li>`).join('')}</ul></div>`;
}

// Off-list words as "+ word" chips. A word already in your sheet but still New is queued (Do Not Know);
// a word not in it is added as a custom word with the meaning the check found.
function renderOffListChips(items) {
  const wrap = document.getElementById('offListWrap');
  const box = document.getElementById('offListChips');
  const byWord = new Map();
  liveWords().forEach(w => { const k = normLemma(w.word); if (!byWord.has(k)) byWord.set(k, w); });
  const candidates = (Array.isArray(items) ? items : [])
    .map(x => (typeof x === 'string' ? { word: x, meaning: '' } : x))
    .filter(x => x && x.word)
    .filter(x => { const ex = byWord.get(normLemma(x.word)); return !ex || ex.status === 'new'; });

  if (!candidates.length) {
    wrap.classList.add('hidden');
    return;
  }
  box.innerHTML = candidates.map(x => `
        <button type="button" data-word="${escapeHtml(x.word)}" data-meaning="${escapeHtml(x.meaning || '')}" onclick="quickAddOffList(this)" class="btn btn-xs btn-outline" style="border-radius: 9999px;">
          + ${escapeHtml(x.word)}${x.meaning ? ` <span class="c-500">(${escapeHtml(shortGloss(x.meaning))})</span>` : ''}
        </button>
      `).join('');
  wrap.classList.remove('hidden');
}

function quickAddOffList(btn) {
  withEventVia('offlist', () => quickAddOffListInner(btn));
}

function quickAddOffListInner(btn) {
  const wordVal = String(btn.dataset.word || '').trim();
  const meaningVal = String(btn.dataset.meaning || '').trim();
  if (!wordVal) return;
  const exists = liveWords().find(w => normLemma(w.word) === normLemma(wordVal));
  if (exists && exists.status !== 'new') return showToast(`"${wordVal}" is already ${exists.status}`);
  if (exists) {
    if (!exists.meaning && meaningVal) exists.meaning = meaningVal;
    queueAsDontKnow(exists);
  } else {
    const w = normalizeWord({
      id: genWordId(), rank: null, word: wordVal, meaning: meaningVal, pos: '', notes: 'Flagged off-list from reading',
      exampleSentence: '', status: 'dont_know', queuedAt: nowIso(), source: 'custom', createdAt: todayStr(),
      updatedAt: nowIso(), deleted: false
    });
    words.push(w);
    statusShadow.set(w.id, w.status);
    logWordEvent(w, 'add', { to: 'dont_know', detail: { source: 'offlist' } });
    bumpActivity('added');
  }
  refillLearningQueueFromDontKnow();
  saveLocal(true);
  btn.disabled = true;
  btn.textContent = `✓ ${wordVal}`;
  btn.className = 'pill pill-emerald';
  showToast(exists ? `Queued "${wordVal}" to learn` : `Added "${wordVal}" as custom word`);
}

function copyFullPrompt() {
  copyText(document.getElementById('promptText').value, 'Full AI prompt copied');
}

function copyLearningOnly() {
  if (!lastLearningBatch.length) return showToast('No learning words in batch');
  copyText(lastLearningBatch.join(', '), 'Learning words copied');
}
