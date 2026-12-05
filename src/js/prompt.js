// LexiMeter: Prompt builder: fixed rules, style prompt studio, batch planning (smart rotation) and committing.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

// Grammar notes: detailed case / declension / aspect analysis for Russian, a generic version for other languages
function buildGrammarNoteRules(lang) {
  if (!/russian/i.test(lang)) {
    return [
      `7. GR: notes, WRITTEN STRICTLY IN ENGLISH (quote ${lang} forms in "quotes"; separate items with " • "). For each line explain every inflected noun, pronoun and adjective (case or form, and WHY it is used: which preposition, verb or function), and every verb (tense, person, aspect/mood and why). Be accurate: if unsure, describe more simply rather than guess.`
    ];
  }
  return [
    `7. GR: notes, WRITTEN STRICTLY IN ENGLISH. The reader is studying cases and declension, so be thorough. Quote Russian forms in "quotes" and separate items with " • ". In every line cover:`,
    `   - Every noun, pronoun and adjective NOT in the nominative: case and number; WHY this case (the preposition and its meaning, the governing verb, negation, a number/quantity, possession, time expression, direct/indirect object...); and the declension: nouns as 1st declension (-а/-я), 2nd (masc. zero ending, neuter -о/-е), 3rd (fem. -ь) or irregular, hard/soft stem, dictionary form → this ending; adjectives as hard/soft/mixed type with the ending; pronouns with their dictionary form.`,
    `   - A nominative only when it teaches something (subject after the verb, after "это", a predicate noun).`,
    `   - Every verb: tense, person/number (gender in the past), aspect and why that aspect fits here, the aspect pair; 1st or 2nd conjugation for present/future forms; motion verbs: one-way vs. multi-directional.`,
    `   - Spelling rules (e.g. no "ы" after к/г/х/ж/ш/ч/щ) or mobile vowels when they explain an unexpected ending.`,
    `   Example: GR: "в магазине" — Prepositional sg. after "в" for location (where?); "магазин" 2nd decl. masc., hard stem: магазин → магазине • "купила" — past fem. sg. (subject "Анна"), perfective of покупать/купить: one completed purchase • "новую книгу" — Accusative sg. fem., direct object of "купила"; "книга" 1st decl. hard → книгу; adjective "новый" hard type → новую`,
    `   Be accurate: if unsure of a form, describe it more simply rather than guess.`
  ];
}

// How often each learning word should appear. The aim is as many learning words as the story can carry: every
// sentence uses at least one and many use two, so about 1.5 tags per sentence (~8 words a sentence), shared out
// over the learning words. At least 5 each, at most 10 (+3 headroom) so the story stays readable.
function learningRepeatRange(storyLength, learningCount, targetPct) {
  const n = Math.max(1, parseInt(learningCount, 10) || 1);
  const len = parseInt(storyLength, 10) || 250;
  const byDensity = (len / 8) * 1.5 / n;
  const byPct = len * Math.max(1, parseInt(targetPct, 10) || 7) / 100 / n;
  const lo = Math.min(10, Math.max(5, Math.round(Math.max(byDensity, byPct))));
  return { lo, hi: lo + 3 };
}

// PROMPT CACHING. OpenAI caches the START of a request up to a cache breakpoint (1024+ tokens) and bills reads at
// 0.1x the input price, writes at 1.25x. Measured on gpt-6-luna (tests/real.cjs): a cached prefix is only found
// again at a breakpoint, never part-way through one, and the default (implicit) breakpoint sits at the very end of
// each request, so the story text of follow-up calls gets written (1.25x) and never read. So the app sets explicit
// breakpoints (story.js) at the end of each part below, ordered from "never changes" to "changes every story":
//   system part 1: role + task → FIXED RULES (no numbers in them) → free grammar words → story style
//   system part 2: KNOWN WORDS (every known word, in the order they became known: new ones go at the end)
//   user message:  topic, STORY SETTINGS (length, repeats, coverage), learning words, priority known words
// A graduation only misses part 2; a new story only misses the user message. Retries, continuations and repairs
// send this same request first, so they read all three parts; what comes after them is never written to cache.

// Static rules: identical for every story (only the language and the beginner switch change them)
function buildStaticRulesText(lang, isBeginnerScaffold) {
  lang = lang || 'Russian';
  const isRussian = /russian/i.test(lang);
  const vocabRule = isBeginnerScaffold
    ? `3. Beginner Scaffold Vocabulary Rule: the reader knows very few words so far. Build the story from the LEARNING and KNOWN WORDS, connected with the simplest, most frequent everyday A1 words. Write one connected story, never disconnected fragments.`
    : `3. Vocabulary (the reader must understand every word except the learning words): every noun, verb, adjective and adverb must be a LEARNING WORD or a KNOWN WORD: mainly the PRIORITY KNOWN WORDS, and another KNOWN WORD only when the priority words cannot make a natural sentence. ${isRussian ? 'Besides those, only the FREE GRAMMAR WORDS listed below may be used.' : 'Outside the lists only grammar words are free (pronouns, prepositions, conjunctions, particles, numbers, auxiliary verbs).'} The reader knows NO other words, so never take one from your own vocabulary: rephrase the sentence instead. If an unlisted word is truly unavoidable, list it at the end (rule 9).`;
  return [
    `FIXED RULES (the app parses your output: follow them exactly)`,
    `1. Length: the story must have the number of ${lang} words given under STORY SETTINGS. Count ONLY the ${lang} sentence lines; the title, EN: lines, GR: lines and the Grammar Summary do NOT count. Models usually undercount, so aim for the range given there; fewer than its minimum is rejected.`,
    `2. Learning words: use EVERY learning word as many times as STORY SETTINGS says (never fewer than its minimum), in the meaning given in brackets, spread across the whole story (beginning, middle and end) and in different grammatical forms where natural (different cases, tenses). DENSITY: the reader learns only from sentences that contain a learning word, so EVERY sentence must contain at least one learning word, and as many sentences as possible should contain two or more. Before writing each sentence, decide which learning word(s) it will use; a sentence with no learning word is wasted, so rewrite it until it has one.`,
    vocabRule,
    `4. Inflection: inflect any listed word freely (case, number, gender, conjugation, tense, its aspect partner).`,
    `5. Tagging: wrap every occurrence of a learning word, in whatever form, in double square brackets: [[книгу]], [[книги]]. Tag only forms of that same word (not other words that merely share letters). Tag only inside the ${lang} sentence lines: never in the title, EN:, GR: or summary. Do not tag known words and do not use **bold**.`,
    `6. Format: line 1 is "# " followed by a short ${lang} title. Then one block per sentence (split very long sentences; each line of dialogue is its own block), blocks separated by one blank line, each block exactly 3 lines with no line breaks inside a line:`,
    `   <${lang} sentence>`,
    `   EN: <natural English translation of that line>`,
    `   GR: <grammar notes, rule 7>`,
    ...buildGrammarNoteRules(lang),
    `8. After the last block write the heading "## Grammar Summary", then 4–8 lines starting with "- ": one per case used in the story${isRussian ? '' : ' (or per main grammar point)'}, plus one on verb aspect (and motion verbs, if any). Each line: the case, why it appeared in this story, 2–3 example phrases from the story in "quotes", and the endings seen with their declension type.`,
    isBeginnerScaffold
      ? `9. Nothing else: no vocabulary list or glossary (the app attaches one from its database).`
      : `9. Nothing else: no vocabulary list or glossary (the app attaches one from its database). Only if you used an off-list word (rule 3), end with one final line: Off-list words: word1, word2`
  ].join('\n');
}

// Per-story numbers: these go in the user message (after everything cacheable)
function buildStorySettingsText(knownRatio = 93, targetPct = 7, storyLength = 250, learningCount = 5) {
  const lang = cfg.language || 'Russian';
  const len = Math.min(1500, Math.max(50, parseInt(storyLength, 10) || 250));
  const aimLow = Math.round(len * LENGTH_AIM_LOW), aimHigh = Math.round(len * LENGTH_AIM_HIGH);
  const minFloor = Math.max(1, Math.floor(len * LENGTH_TOLERANCE_MIN));
  const reps = learningRepeatRange(len, learningCount, targetPct);
  return [
    `STORY SETTINGS (this story only):`,
    `- Length (rule 1): about ${len} ${lang} words. Aim for ${aimLow}–${aimHigh} ${lang} words; fewer than ${minFloor} is rejected.`,
    `- Learning words (rule 2): use each one ${reps.lo}–${reps.hi} times (never fewer than ${reps.lo}), so that every sentence has at least one learning word and many have two.`,
    `- Coverage (rule 3): apart from the learning words, the reader must understand every word.`
  ].join('\n');
}

// Rules + this story's settings as one text (rules preview, cloud prompt template, self-test)
function buildFixedRulesText(knownRatio = 93, targetPct = 7, knownCount = 30, storyLength = 250, learningCount = 5) {
  return buildStaticRulesText(cfg.language || 'Russian', Number(knownCount) < 25) + '\n\n' +
    buildStorySettingsText(knownRatio, targetPct, storyLength, learningCount);
}

// Known words in a cache-stable order: the date each first became known, then rank. A newly known word lands at
// the end of the list, so the cached prefix before it survives; the order is the same on every device.
function knownWordsInCacheOrder(live) {
  return live
    .filter(w => w.status === 'known' && w.word)
    .sort((a, b) => (a.firstKnownAt || '9999').localeCompare(b.firstKnownAt || '9999') ||
      (a.rank || 999999) - (b.rank || 999999) || (a.word < b.word ? -1 : a.word > b.word ? 1 : 0));
}

function refreshFixedPromptPreview() {
  const el = document.getElementById('fixedPromptPreview');
  if (!el) return;
  const targetPct = Math.min(30, Math.max(1, parseInt((document.getElementById('inpTargetPct') || {}).value, 10) || 7));
  const knownCount = activeWords().filter(w => w.status === 'known').length;
  const learningCount = activeWords().filter(w => w.status === 'learning').length || 5;
  el.value = buildFixedRulesText(100 - targetPct, targetPct, knownCount, getStoryLengthWords(), learningCount);
}

function syncQuickKindlePrefs() {
  cfg.includeGlossary = document.getElementById('chkIncludeGlossary').checked;
  saveLocal(false);
}

function updatePromptSyncPill() {
  const pill = document.getElementById('promptSyncPill');
  const hint = document.getElementById('promptCloudHint');
  if (hint) hint.textContent = cloudReady() ? 'Stored in Supabase' : 'Cloud locked (enter PIN)';
  if (!pill) return;
  if (!cloudReady()) {
    pill.textContent = 'Local Only';
    pill.className = 'pill pill-zinc';
  } else if (hasUnsyncedPrompt) {
    pill.textContent = 'Unsaved Edit';
    pill.className = 'pill pill-amber';
  } else {
    pill.textContent = 'Cloud Synced';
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

async function saveAndSyncPrompt() {
  cfg.customStylePrompt = document.getElementById('editablePromptInput').value.trim() || DEFAULT_STYLE_PROMPT;
  cfg.promptUpdatedAt = nowIso();
  document.getElementById('editablePromptInput').value = cfg.customStylePrompt;
  hasUnsyncedPrompt = true;
  saveLocal(false);
  if (!cloudReady()) {
    hasUnsyncedPrompt = false;
    saveLocal(false);
    updatePromptSyncPill();
    return showToast('Prompt saved locally');
  }
  try {
    await pushPromptToCloud(false);
    updateHeaderAndStats();
  } catch (err) {
    showToast(err.message || 'Could not sync prompt to the cloud');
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

  const lang = cfg.language || 'Russian';
  const isBeginnerScaffold = totalKnownAvailable < 25;
  const learnListText = activeLearning.length
    ? activeLearning.map(w => {
        const meta = [w.pos, w.meaning].filter(Boolean).join(' — ');
        return meta ? `${w.word} (${meta})` : w.word;
      }).join(', ')
    : '(none — use only the known words)';
  const knownListText = pickedKnown.length
    ? pickedKnown.map(w => w.word).join(', ')
    : '(none yet — use basic A1 everyday words to connect the learning words into a full story)';
  // Every known word goes along, so the model never has to reach for words you don't know
  const allKnown = knownWordsInCacheOrder(live);
  const styleSection = upgradeLegacyStylePrompt(cfg.customStylePrompt).trim();

  // Cached prefix (see the PROMPT CACHING note above): nothing in here may change from one story to the next
  const system = [
    `You are an experienced ${lang} teacher who writes graded readers for English-speaking learners. You write simple, natural, grammatically flawless ${lang} and explain its grammar (cases, declension, verb aspect) accurately and clearly in English.`,
    `TASK: write a graded ${lang} reader story for an English-speaking learner, with a line-by-line translation and grammar notes. Follow the FIXED RULES exactly: the app parses your output. Every story line is a 3-line block (${lang} sentence / EN: translation / GR: English grammar notes), then a "## Grammar Summary" section. The user's message gives this story's settings, its LEARNING WORDS and its PRIORITY KNOWN WORDS.`,
    ``,
    buildStaticRulesText(lang, isBeginnerScaffold),
    ``,
    /russian/i.test(lang) && !isBeginnerScaffold
      ? `FREE GRAMMAR WORDS — the only other words that may be used (in all their forms), untagged:\n${RU_GRAMMAR_WORDS.filter((w, i, a) => a.indexOf(w) === i).join(', ')}\n`
      : null,
    `STORY STYLE:`,
    styleSection
  ].filter(x => x !== null).join('\n');
  const knownPart = allKnown.length
    ? `\n\nKNOWN WORDS — every word the reader knows, in the order they learned them. Use them in any form, untagged; prefer the PRIORITY KNOWN WORDS from the user's message:\n${allKnown.map(w => w.word).join(', ')}`
    : '';

  // Changes every story: kept after the cached prefix
  const user = [
    topic ? `Topic / scene: ${topic}` : null,
    buildStorySettingsText(knownRatio, targetPct, storyLen, activeLearning.length),
    ``,
    `LEARNING WORDS — the words being taught; tag them [[like this]] (rule 5):`,
    learnListText,
    ``,
    `PRIORITY KNOWN WORDS — build the story mainly from these and use them often, untagged:`,
    knownListText,
    ``,
    `Write the story now, following the FIXED RULES.`
  ].filter(x => x !== null).join('\n');

  // parts: the cache breakpoints (story.js); content is always the parts joined
  const systemParts = knownPart ? [system, knownPart] : [system];
  const messages = [
    { role: 'system', content: systemParts.join(''), parts: systemParts, cache: true },
    { role: 'user', content: user, cache: true }
  ];
  // The whole prompt as one text: shown for copy-paste and kept in the story history
  const prompt = `${messages[0].content}\n\n${user}`;

  const title = topic ? `${cfg.language}: ${topic.slice(0, 48)}` : `${cfg.language} Reader (${today})`;

  return {
    prompt, messages, title, activeLearning, pickedKnown, promoted, capMessage, reuseLastBatch, storyLen
  };
}

// Status changes made here are logged with via 'story' (progress.js)
function commitPromptPlan(plan, verifiedStoryBody = null) {
  return withEventVia('story', () => commitPromptPlanInner(plan, verifiedStoryBody));
}

function commitPromptPlanInner(plan, verifiedStoryBody = null) {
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
