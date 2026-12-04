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

async function callLlmOnce(plan, signal, extraNudge = '', followUps = []) {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cfg.llmKey}`
  };
  const modelName = cfg.llmModel || 'gpt-6-luna';
  const isReasoningModel = /^(gpt-6|gpt-5|o1|o3|o4)/i.test(modelName);
  const userContent = extraNudge ? `${plan.prompt}\n\nIMPORTANT: ${extraNudge}` : plan.prompt;
  const reqBody = {
    model: modelName,
    messages: [
      {
        role: 'system',
        content: `You are an experienced ${cfg.language} teacher who writes graded readers for English-speaking learners. You write simple, natural, grammatically flawless ${cfg.language} and explain its grammar (cases, declension, verb aspect) accurately and clearly in English. Follow the FIXED RULES in the user's message exactly: the app parses your output. Every story line is a 3-line block (${cfg.language} sentence / EN: translation / GR: English grammar notes), then a "## Grammar Summary" section.`
      },
      { role: 'user', content: userContent }
    ].concat(followUps)
  };
  if (isReasoningModel) {
    reqBody.reasoning_effort = llmEffort();
  } else {
    reqBody.temperature = 0.7;
  }

  const res = await fetch(cfg.llmUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify(reqBody),
    signal
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error((data && data.error && data.error.message) || `LLM API error (${res.status})`);
  }
  const rawStory = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content || '').trim();
  return { rawStory, usage: data.usage };
}

// One surgical pass for learning words the story never used: the model gets the numbered sentence list and
// replies with a few "@@ REPLACE n" / "@@ INSERT AFTER n" blocks; the app applies them to its own copy.
// Kept only if fewer words are missing, no learning word the story already used is lost, and the length
// and GR checks still pass. Returns null when there is nothing to fix or the patch is not kept.
async function repairMissingLearningWords(plan, rawStory, parsedStory, sig, onStatus) {
  const learn = (plan.activeLearning || []).filter(w => w && w.word);
  if (!learn.length || !parseInterlinearBlocks(parsedStory.body).isInterlinear) return null;
  const hitsBefore = countLearningHits(extractTargetOnlyText(parsedStory.body), learn);
  const missing = learn.filter(w => !hitsBefore[w.id]);
  if (!missing.length) return null;

  const nBlocks = parseInterlinearBlocks(parsedStory.body).blocks.length;
  const maxEdits = Math.min(8, missing.length * 2);
  const maxReplace = Math.max(1, Math.floor(nBlocks * 0.2));
  const list = missing.map(w => `- ${w.word}${w.pos ? ` (${w.pos})` : ''}${w.meaning ? ` — ${shortGloss(w.meaning)}` : ''}`).join('\n');
  if (onStatus) onStatus(`Adding ${missing.length} missing word${missing.length > 1 ? 's' : ''}...`);

  const ask = `The story is good: keep it. But ${missing.length === 1 ? 'this learning word is' : 'these learning words are'} not used anywhere in it:
${list}

Fix ONLY that, with the smallest possible change. Do NOT rewrite, resend or reorder the story. Here are its sentence blocks, numbered:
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

- REPLACE <n> swaps block n for a version that naturally uses a missing word. Keep its meaning and plot role, and keep every [[learning]] word it already had.
- INSERT AFTER <n> adds one or two new blocks that fit right after block n (INSERT AFTER 0 = at the start).
- Prefer INSERT when a new sentence fits naturally; use REPLACE only when a small change to an existing sentence reads better.
- Use each missing word at least twice in total, in whatever forms fit, tagged [[like this]].
- At most ${maxEdits} edits and at most ${maxReplace} REPLACE edits. The same vocabulary, tagging and GR rules as before apply.
- If an edit needs a word outside the lists, end with one line: Off-list words: word1, word2`;

  const res = await callLlmOnce(plan, sig, '', [
    { role: 'assistant', content: rawStory },
    { role: 'user', content: ask }
  ]);
  if (!res.rawStory) return null;
  const patch = parseRepairPatch(res.rawStory);
  // A REPLACE must keep every learning word the block it replaces already had
  const oldBlocks = parseInterlinearBlocks(parsedStory.body).blocks;
  const edits = patch.edits.filter(e => {
    if (e.op !== 'replace' || !oldBlocks[e.at - 1]) return true;
    const had = countLearningHits(oldBlocks[e.at - 1].target, learn);
    const has = countLearningHits(e.blocks.map(b => b.target).join('\n'), learn);
    return learn.every(w => !had[w.id] || has[w.id]);
  });
  if (!edits.length) return null;
  const applied = applyRepairPatch(parsedStory.body, edits, maxEdits, maxReplace);
  if (!applied.applied) return null;

  const hitsAfter = countLearningHits(extractTargetOnlyText(applied.body), learn);
  const missingAfter = learn.filter(w => !hitsAfter[w.id]);
  const lostWord = learn.some(w => hitsBefore[w.id] && !hitsAfter[w.id]);
  const quality = checkInterlinearQuality(applied.body, plan.storyLen);
  if (missingAfter.length >= missing.length || lostWord || quality.tooShort || quality.grNotEnglish) return null;

  const offList = parsedStory.offListWords.slice();
  patch.offListWords.forEach(w => { if (offList.indexOf(w) === -1) offList.push(w); });
  return {
    parsedStory: { title: parsedStory.title, body: applied.body, offListWords: offList },
    quality,
    rawOutput: `${rawStory}\n\n--- Surgical repair (${applied.replaced} replaced, ${applied.inserted} inserted) ---\n${res.rawStory}`,
    usage: res.usage,
    fixed: missing.length - missingAfter.length,
    stillMissing: missingAfter.map(w => w.word),
    replaced: applied.replaced,
    inserted: applied.inserted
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
  const timeoutS = LLM_EFFORT_TIMEOUT_S[llmEffort()] || 180;
  const timeoutId = setTimeout(() => {
    if (activeAbortCtrl) activeAbortCtrl.abort();
  }, timeoutS * 1000);

  let result = { ok: false, message: '' };
  try {
    const sig = activeAbortCtrl ? activeAbortCtrl.signal : undefined;
    let { rawStory, usage } = await callLlmOnce(plan, sig);
    let parsedStory = extractTitleBodyAndOffList(rawStory, plan.title);
    let quality = checkInterlinearQuality(parsedStory.body, plan.storyLen);

    const maxQualityRetries = 2;
    for (let attempt = 1; attempt <= maxQualityRetries && (quality.tooShort || quality.grNotEnglish); attempt++) {
      // A good but short story is continued (same story, new scene) instead of thrown away
      if (quality.tooShort && !quality.grNotEnglish && quality.targetWordCount >= Math.floor(plan.storyLen * 0.45)) {
        const neededExtra = Math.max(80, plan.storyLen - quality.targetWordCount + Math.round(plan.storyLen * 0.12));
        btn1.textContent = `Extending story ${attempt}/${maxQualityRetries} (${quality.targetWordCount}/${plan.storyLen}w)...`;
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

    // Learning words the story never used are worked in with a few surgical edits (one pass)
    let repairNote = '';
    let historyRaw = rawStory;
    try {
      const fix = await repairMissingLearningWords(plan, rawStory, parsedStory, sig, t => { btn1.textContent = t; });
      if (fix) {
        parsedStory = fix.parsedStory;
        quality = fix.quality;
        historyRaw = fix.rawOutput;
        usage = fix.usage || usage;
        repairNote = ` • fixed ${fix.fixed} missing word${fix.fixed > 1 ? 's' : ''} (${fix.replaced} replaced, ${fix.inserted} added)`;
      }
    } catch (err) {
      // A failed repair keeps the good story as it was, unless the person cancelled
      if (storyCancelRequested) throw err;
    }

    plan.title = parsedStory.title;
    commitPromptPlan(plan, parsedStory.body);
    lastGeneratedStory = parsedStory.body;
    lastGeneratedTitle = parsedStory.title;
    lastOffListWords = parsedStory.offListWords;

    const wordCount = quality.targetWordCount;
    const tokenInfo = usage && usage.total_tokens ? ` • ${usage.total_tokens} tok` : '';
    const vocabInfo = ` • ${lastGeneratedLearningObjs.length} learn + ${lastGeneratedKnownObjs.length} known in DB vocab${repairNote}`;

    showStoryOutput(parsedStory.title, parsedStory.body, `${wordCount} ${cfg.language} words${vocabInfo}${tokenInfo}`, parsedStory.offListWords);
    await recordStoryHistory({
      source: opts.source || 'generated', title: parsedStory.title, body: parsedStory.body, rawOutput: historyRaw,
      prompt: plan.prompt, model: cfg.llmModel || '', topic: (document.getElementById('inpTopic') || {}).value || '',
      requestedLength: plan.storyLen, learningObjs: lastGeneratedLearningObjs, knownObjs: lastGeneratedKnownObjs,
      offList: parsedStory.offListWords, usage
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

function showStoryOutput(title, body, statusText, offList) {
  document.getElementById('storyTitle').textContent = title;
  document.getElementById('storyDeliveryStatus').textContent = statusText;
  document.getElementById('storyBody').innerHTML = renderSimpleMarkdown(body, lastGeneratedLearningObjs) + renderIntendedWordsHtml(lastGeneratedLearningObjs) + appLinkHtml();
  renderVocabAppendixPreview(lastGeneratedLearningObjs, lastGeneratedKnownObjs);
  renderOffListChips(offList || []);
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

function loadManualStoryToEpub() {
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

  showStoryOutput(
    lastGeneratedTitle,
    lastGeneratedStory,
    `EPUB + Cover + DB Vocab (${lastGeneratedLearningObjs.length} learn, ${lastGeneratedKnownObjs.length} known) ready${recorded ? ' • tallies verified' : ''}`,
    lastOffListWords
  );
  if (recorded) {
    recordStoryHistory({
      source: 'pasted', title: lastGeneratedTitle, body: lastGeneratedStory, rawOutput: txt,
      prompt: (document.getElementById('promptText') || {}).value || '', topic,
      requestedLength: getStoryLengthWords(), learningObjs: lastGeneratedLearningObjs, knownObjs: lastGeneratedKnownObjs,
      offList: lastOffListWords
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

function renderOffListChips(offListArr) {
  const wrap = document.getElementById('offListWrap');
  const box = document.getElementById('offListChips');
  const existing = new Set(liveWords().map(w => w.word.toLowerCase()));
  const candidates = (Array.isArray(offListArr) ? offListArr : [])
    .filter(w => w && !existing.has(w.toLowerCase()));

  if (!candidates.length) {
    wrap.classList.add('hidden');
    return;
  }
  box.innerHTML = candidates.map(w => `
        <button type="button" data-word="${escapeHtml(w)}" onclick="quickAddOffList(this)" class="btn btn-xs btn-outline" style="border-radius: 9999px;">
          + ${escapeHtml(w)}
        </button>
      `).join('');
  wrap.classList.remove('hidden');
}

function quickAddOffList(btn) {
  const wordVal = String(btn.dataset.word || '').trim();
  if (!wordVal) return;
  const exists = liveWords().find(w => w.word.toLowerCase() === wordVal.toLowerCase());
  if (exists) return showToast(`"${wordVal}" already exists`);
  words.push(normalizeWord({
    id: genWordId(),
    rank: null,
    word: wordVal,
    meaning: '',
    pos: '',
    notes: 'Flagged off-list from reading',
    exampleSentence: '',
    status: 'dont_know',
    queuedAt: nowIso(),
    source: 'custom',
    tally: 0,
    reps: 0,
    lapses: 0,
    easeFactor: 2.5,
    interval: 0,
    nextReview: '',
    lastSeen: '',
    lastReviewed: '',
    createdAt: todayStr(),
    graduatedAt: '',
    updatedAt: nowIso(),
    deleted: false
  }));
  refillLearningQueueFromDontKnow();
  saveLocal(true);
  btn.disabled = true;
  btn.textContent = `✓ ${wordVal}`;
  btn.className = 'pill pill-emerald';
  showToast(`Added "${wordVal}" as custom word`);
}

function copyFullPrompt() {
  copyText(document.getElementById('promptText').value, 'Full AI prompt copied');
}

function copyLearningOnly() {
  if (!lastLearningBatch.length) return showToast('No learning words in batch');
  copyText(lastLearningBatch.join(', '), 'Learning words copied');
}
