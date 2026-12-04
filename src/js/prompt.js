// LexiMeter: Prompt builder: fixed rules, style prompt studio, batch planning (smart rotation) and committing.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function buildFixedRulesText(knownRatio = 93, targetPct = 7, knownCount = 30, storyLength = 250) {
  const lang = cfg.language || 'Russian';
  const len = Math.min(1500, Math.max(50, parseInt(storyLength, 10) || 250));
  const maxLen = Math.round(len * 1.15);
  const isBeginnerScaffold = Number(knownCount) < 25;
  const whitelistRule = isBeginnerScaffold
    ? `3. Beginner Scaffold Vocabulary Rule: Your KNOWN WORDS list is still small (${knownCount} words). Build the story primarily from the LEARNING WORDS and KNOWN WORDS below, and connect them into a complete, concrete ${len}–${maxLen} word ${lang} story using simple, high-frequency everyday A1 words. Never write short disconnected fragments.`
    : `3. Strict Content Word Whitelist: Every noun, verb, adjective, and adverb in the ${lang} story MUST come strictly from the LEARNING WORDS and KNOWN WORDS lists below. Do NOT introduce unlisted content words.`;

  return [
    `FIXED SYSTEM & OUTPUT RULES (UNEDITABLE):`,
    `1. Title Line: Start line 1 with a short, concrete title in ${lang} formatted as: # Title`,
    `2. Strict ${lang} Word Count & Clarity: The ${lang} story sentences ALONE must total at least ${len} ${lang} words (aim for ${len}–${maxLen} ${lang} words). Do NOT count the EN: translations or GR: grammar explanations toward this ${len}-word limit—those are completely extra on top of the ${len} ${lang} words. Keep the plot simple, concrete, and grounded in everyday life—NOT abstract, philosophical, or poetic. Use EVERY LEARNING WORD 2–4 times naturally (targeting ${knownRatio}% familiar / ~${targetPct}% learning density).`,
    whitelistRule,
    `4. Free Pass for Prepositions & Grammar Glue: Freely use prepositions, pronouns, articles, conjunctions, particles, numbers, and basic auxiliary/linking verbs to form natural ${lang} sentences.`,
    `5. Free Pass for Inflection & Declension: Freely inflect and decline any listed word across all natural grammatical forms (noun/adjective cases, gender, singular/plural, verb conjugations, tenses, aspect pairs).`,
    `6. Mandatory Underline Tagging: Wrap EVERY occurrence of any LEARNING WORD (including all its inflected or declined forms!) in double square brackets like [[word]] ONLY inside the ${lang} story sentence lines so the EPUB underlines them. Do NOT wrap them in **bold**, do NOT bracket known words, and NEVER put [[brackets]] inside EN: or GR: lines.`,
    `7. Mandatory Line-by-Line English Translation & English Grammar Format: Present the story ONE SENTENCE (or short dialogue line) per block, separated by a blank line, using this exact 3-line structure for EVERY single line:`,
    `   <${lang} sentence with [[learning words]] bracketed>`,
    `   EN: <Clear, natural English translation of that exact line (no [[brackets]])>`,
    `   GR: <Brief grammar explanation WRITTEN STRICTLY IN ENGLISH — NEVER write the explanation in ${lang}! Use 1–2 short English clauses explaining cases, prepositions, verb conjugations/aspect, or endings in that line; quote target words in quotes (e.g., "будет" is future tense of "быть"; "времени" is genitive after "нет"). No [[brackets]].>`,
    isBeginnerScaffold
      ? `8. Output Cleanliness: Do NOT add a vocabulary list or glossary at the end (the app attaches one automatically from the database). Output ONLY "# Title" followed by the 3-line story blocks.`
      : `8. Output Cleanliness & Leakage Guard: Do NOT add a vocabulary list at the end (the app attaches one automatically from the database). Only if an off-list content word was completely unavoidable, list it on the final line as: Off-list words: word1, word2`
  ].join('\n');
}

function refreshFixedPromptPreview() {
  const el = document.getElementById('fixedPromptPreview');
  if (!el) return;
  const targetPct = Math.min(30, Math.max(1, parseInt((document.getElementById('inpTargetPct') || {}).value, 10) || 7));
  const knownCount = activeWords().filter(w => w.status === 'known').length;
  el.value = buildFixedRulesText(100 - targetPct, targetPct, knownCount, getStoryLengthWords());
}

function syncQuickKindlePrefs() {
  cfg.includeGlossary = document.getElementById('chkIncludeGlossary').checked;
  saveLocal(false);
}

function updatePromptSyncPill() {
  const pill = document.getElementById('promptSyncPill');
  const hint = document.getElementById('promptGistHint');
  if (hint) hint.textContent = cfg.promptGistId ? `Gist: ${cfg.promptGistId}` : 'No Prompt Gist set';
  if (!pill) return;
  if (!cfg.promptGistId || !cfg.gistToken) {
    pill.textContent = 'Local Only';
    pill.className = 'pill pill-zinc';
  } else if (hasUnsyncedPrompt) {
    pill.textContent = 'Unsaved Edit';
    pill.className = 'pill pill-amber';
  } else {
    pill.textContent = 'Gist Synced';
    pill.className = 'pill pill-emerald';
  }
}

function onEditablePromptChange() {
  cfg.customStylePrompt = document.getElementById('editablePromptInput').value;
  cfg.promptUpdatedAt = nowIso();
  hasUnsyncedPrompt = true;
  saveLocal(false);
  updatePromptSyncPill();
}

function resetEditablePrompt() {
  cfg.customStylePrompt = DEFAULT_STYLE_PROMPT;
  cfg.promptUpdatedAt = nowIso();
  document.getElementById('editablePromptInput').value = DEFAULT_STYLE_PROMPT;
  hasUnsyncedPrompt = true;
  saveLocal(false);
  updatePromptSyncPill();
  showToast('Restored default style prompt');
}

async function saveAndSyncPromptGist() {
  cfg.customStylePrompt = document.getElementById('editablePromptInput').value.trim() || DEFAULT_STYLE_PROMPT;
  cfg.promptUpdatedAt = nowIso();
  document.getElementById('editablePromptInput').value = cfg.customStylePrompt;
  hasUnsyncedPrompt = true;
  saveLocal(false);
  if (!cfg.promptGistId || !cfg.gistToken) {
    hasUnsyncedPrompt = false;
    saveLocal(false);
    updatePromptSyncPill();
    return showToast('Prompt saved locally');
  }
  try {
    await pushPromptToGist(false);
    updateHeaderAndStats();
  } catch (err) {
    showToast(err.message || 'Could not sync prompt to Gist');
  }
}

function planPromptSession(reuseLastBatch = false) {
  let live = activeWords();
  const wantNew = Math.max(0, parseInt(document.getElementById('inpNewCount').value, 10) || 0);
  const wantKnown = Math.max(1, parseInt(document.getElementById('inpKnownCount').value, 10) || 35);
  const targetPct = Math.min(30, Math.max(1, parseInt(document.getElementById('inpTargetPct').value, 10) || 7));
  const knownMode = document.getElementById('inpKnownMode').value;
  const topic = document.getElementById('inpTopic').value.trim();
  const today = todayStr();

  let activeLearning = [];
  let promoted = [];
  let pickedKnown = [];
  let capMessage = '';

  if (reuseLastBatch && lastPromptBatch) {
    const learnSet = new Set(lastPromptBatch.learningIds);
    const knownSet = new Set(lastPromptBatch.knownIds);
    activeLearning = live.filter(w => learnSet.has(w.id));
    pickedKnown = live.filter(w => knownSet.has(w.id));
  } else {
    // Queued "Do Not Know" words always get free Learning slots before brand-new words
    if (refillLearningQueueFromDontKnow().length) {
      saveLocal(true);
      live = activeWords();
    }
    const currentLearning = live.filter(w => w.status === 'learning');
    const freeSlots = Math.max(0, cfg.learningCap - currentLearning.length);
    const toPromoteCount = Math.min(wantNew, freeSlots);

    const newPool = live
      .filter(w => w.status === 'new')
      .sort((a, b) => (a.rank || 999999) - (b.rank || 999999));
    promoted = newPool.slice(0, toPromoteCount);
    activeLearning = [...currentLearning, ...promoted];

    if (wantNew > 0 && toPromoteCount < wantNew) {
      capMessage = freeSlots === 0
        ? `Learning cap reached (${currentLearning.length}/${cfg.learningCap}). Reusing your current learning words with fresh known words. Graduate words in Review to unlock new ones.`
        : `Only ${toPromoteCount} new word(s) added to respect your ${cfg.learningCap}-word learning cap.`;
    }

    const knownPool = live.filter(w => w.status === 'known');
    const shuffledKnown = shuffleArray(knownPool);
    if (knownMode === 'lowest') {
      pickedKnown = shuffledKnown
        .sort((a, b) => (a.tally || 0) - (b.tally || 0) || (a.lastPriorityAt || '').localeCompare(b.lastPriorityAt || ''))
        .slice(0, wantKnown);
    } else if (knownMode === 'top') {
      // Top rank first: the most frequent known words (rank 1, 2, 3 ...)
      pickedKnown = shuffledKnown.slice().sort((a, b) => (a.rank || 999999) - (b.rank || 999999)).slice(0, wantKnown);
    } else if (knownMode === 'random') {
      pickedKnown = shuffledKnown.slice(0, wantKnown);
    } else {
      // Smart rotate: words sent as priority the fewest times, then least recently, random tie-break.
      // Every word gets its turn before any word repeats, so the same 40 words never get stuck.
      pickedKnown = shuffledKnown
        .sort((a, b) => (a.priorityCount || 0) - (b.priorityCount || 0) ||
          (a.lastPriorityAt || '').localeCompare(b.lastPriorityAt || ''))
        .slice(0, wantKnown);
    }
  }

  const knownRatio = 100 - targetPct;
  const totalKnownAvailable = live.filter(w => w.status === 'known').length;
  const storyLen = getStoryLengthWords();
  const aimLow = Math.round(storyLen * LENGTH_AIM_LOW), aimHigh = Math.round(storyLen * LENGTH_AIM_HIGH);
  const minFloor = Math.max(1, Math.floor(storyLen * LENGTH_TOLERANCE_MIN));
  const lengthHint = `Strict Length Target: Write ${aimLow}–${aimHigh} words of ${cfg.language} story sentences ONLY (never fewer than ${minFloor}; target ${storyLen} ±10%). Count ONLY the ${cfg.language} lines; the EN: translations and GR: English grammar notes are additional and do NOT count toward the ${storyLen}-word target). Keep the story simple and concrete. Repeat each LEARNING WORD 2–4 times naturally.`;

  const learnListText = activeLearning.length
    ? activeLearning.map(w => {
        const meta = [w.pos, w.meaning].filter(Boolean).join(' — ');
        return meta ? `${w.word} (${meta})` : w.word;
      }).join(', ')
    : '(none — use only the known words below)';
  const knownListText = pickedKnown.length
    ? pickedKnown.map(w => w.word).join(', ')
    : '(none yet — use basic A1 everyday words to connect the learning words into a full story)';

  const styleSection = (cfg.customStylePrompt || DEFAULT_STYLE_PROMPT).trim();
  const fixedRules = buildFixedRulesText(knownRatio, targetPct, totalKnownAvailable, storyLen);

  const prompt = [
    `Target Language: ${cfg.language}`,
    topic ? `Topic / Scene: ${topic}` : '',
    lengthHint,
    ``,
    `STYLE & STORYTELLING INSTRUCTIONS:`,
    styleSection,
    ``,
    fixedRules,
    ``,
    `LEARNING WORDS — Wrap ALL occurrences & inflected/declined forms in [[word]] inside ${cfg.language} lines ONLY (use each 2–4 times):`,
    learnListText,
    ``,
    `KNOWN WORDS — Do NOT bracket (${totalKnownAvailable < 25 ? 'supplement with simple A1 words for a complete ' + storyLen + '+ word concrete ' + cfg.language + ' story' : '~' + knownRatio + '% comprehension base'}):`,
    knownListText
  ].filter(Boolean).join('\n');

  const title = topic ? `${cfg.language}: ${topic.slice(0, 48)}` : `${cfg.language} Reader (${today})`;

  return {
    prompt, title, activeLearning, pickedKnown, promoted, capMessage, reuseLastBatch, storyLen
  };
}

function commitPromptPlan(plan, verifiedStoryBody = null) {
  const today = todayStr();
  const byId = new Map(words.map(w => [w.id, w]));
  let verifiedKnownHits = 0;
  const targetOnlyBody = verifiedStoryBody ? extractTargetOnlyText(verifiedStoryBody) : null;

  if (!plan.reuseLastBatch) {
    plan.promoted.forEach(p => {
      const target = byId.get(p.id);
      if (target) {
        target.status = 'learning';
        target.reps = 0;
        target.interval = 0;
        target.nextReview = today;
        target.lastSeen = today;
        target.lastReviewed = '';
        target.graduatedAt = '';
        stampLearningStart(target, today);
        touchWord(target);
      }
    });
    // Mark every known word that was SENT as a priority word (drives Smart Rotate)
    plan.pickedKnown.forEach(k => {
      const target = byId.get(k.id);
      if (target) {
        target.priorityCount = (target.priorityCount || 0) + 1;
        target.lastPriorityAt = today;
        touchWord(target);
      }
    });
    lastPromotedIds = new Set(plan.promoted.map(w => w.id));
    if (plan.promoted.length || plan.pickedKnown.length) markDirty();
  }

  if (targetOnlyBody) {
    verifiedKnownHits = recordStoryUsage(targetOnlyBody, plan.activeLearning.map(w => w.id), plan.pickedKnown.map(w => w.id));
    lastRecordedStoryKey = storyKeyOf(verifiedStoryBody);
    const liveLearningTargets = plan.activeLearning.map(l => byId.get(l.id)).filter(Boolean);
    harvestContextSentences(targetOnlyBody, liveLearningTargets);
    markDirty();
  } else {
    lastStoryHits = {};
  }

  lastPromptBatch = {
    learningIds: plan.activeLearning.map(w => w.id),
    knownIds: plan.pickedKnown.map(w => w.id)
  };
  lastLearningBatch = plan.activeLearning.map(w => w.word);
  lastGeneratedLearningObjs = plan.activeLearning.map(w => toLearnObj(byId.get(w.id) || w));
  lastGeneratedKnownObjs = targetOnlyBody
    ? collectUsedKnownWordsFromDb(targetOnlyBody, lastGeneratedLearningObjs, plan.pickedKnown)
    : plan.pickedKnown.map(w => {
        const fresh = byId.get(w.id) || w;
        return { id: fresh.id, word: fresh.word, meaning: fresh.meaning, pos: fresh.pos, notes: fresh.notes };
      });
  lastGeneratedTitle = plan.title;

  saveLocal(false);
  document.getElementById('regenRow').classList.remove('hidden');

  const warnEl = document.getElementById('capWarning');
  if (plan.capMessage) {
    warnEl.textContent = plan.capMessage;
    warnEl.classList.remove('hidden');
  } else {
    warnEl.classList.add('hidden');
  }

  return verifiedKnownHits;
}

// Build Prompt Only: shows the prompt without changing anything. Nothing is counted until you either
// paste the story back (Build Kindle EPUB) or tap "Mark Plan Read".
function buildPromptOnly() {
  const plan = planPromptSession(false);
  pendingManualPlan = plan;
  showPromptOutput(plan);
  document.getElementById('markPlanReadBtn').classList.remove('hidden');
  showToast(`Prompt built (${plan.activeLearning.length} learning + ${plan.pickedKnown.length} known). Copy it, then paste the story back or tap Mark Plan Read.`);
}

function commitManualPromptPlan(silent = false) {
  if (!pendingManualPlan) return silent ? null : showToast('Build a prompt first');
  const plan = pendingManualPlan;
  pendingManualPlan = null;
  commitPromptPlan(plan, null);
  saveLocal(true);
  const btn = document.getElementById('markPlanReadBtn');
  if (btn) btn.classList.add('hidden');
  renderAllViews();
  if (!silent) showToast(`Plan marked read: ${plan.promoted.length} new learning word(s), ${plan.pickedKnown.length} known words rotated`);
  return plan;
}

function showPromptOutput(plan) {
  document.getElementById('outLearnCount').textContent = plan.activeLearning.length;
  document.getElementById('outLearnPills').innerHTML = plan.activeLearning.length
    ? plan.activeLearning.map(w => `<span class="pill pill-amber">${escapeHtml(w.word)}</span>`).join('')
    : '<span class="text-xs c-400">No active learning words</span>';
  document.getElementById('promptText').value = plan.prompt;
  document.getElementById('promptOutputCard').classList.remove('hidden');
}

function generateCopyPrompt(reuseLastBatch = false) {
  const plan = planPromptSession(reuseLastBatch);
  commitPromptPlan(plan, null);

  document.getElementById('outLearnCount').textContent = plan.activeLearning.length;
  document.getElementById('outLearnPills').innerHTML = plan.activeLearning.length
    ? plan.activeLearning.map(w => `<span class="pill pill-amber">${escapeHtml(w.word)}</span>`).join('')
    : '<span class="text-xs c-400">No active learning words</span>';
  document.getElementById('promptText').value = plan.prompt;
  document.getElementById('promptOutputCard').classList.remove('hidden');

  showToast(reuseLastBatch ? 'Rebuilt prompt with same words' : `Prompt ready (+${plan.pickedKnown.length} known batch)`);
}
