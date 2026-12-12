// LexiMeter: Constants, default settings, word schema and shared runtime state.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

const STORAGE_CFG = 'leximeter_cfg_v12';

const STORAGE_WORDS = 'leximeter_words_v5';

const STORAGE_DIRTY = 'leximeter_dirty_v5';

const STORAGE_PROMPT_DIRTY = 'leximeter_prompt_dirty_v5';

// Story length: accept 90%+ of the requested words; ask the model for 112–128% so it lands in range
const LENGTH_TOLERANCE_MIN = 0.9;
const LENGTH_AIM_LOW = 1.12;
const LENGTH_AIM_HIGH = 1.28;
const APP_URL = 'https://amangargindia.github.io/RusReader/';
// Supabase edge function that stores the synced data (see supabase/functions/leximeter-sync)
const CLOUD_SYNC_URL = 'https://hwttvokywncjuohcwrcb.supabase.co/functions/v1/leximeter-sync';
// The vocab sheet shipped with the site. The first device that syncs builds the word list from it (replacing
// the old list) and pushes it; every other device adopts that list. Bump the version to roll out a new sheet.
const BUNDLED_VOCAB_VERSION = 'ru10k-2026-12-04';
const BUNDLED_VOCAB_URL = 'data/russian_10000.csv';
// Every form of every sheet word -> the word (built by tools/lemmatise.py with pymorphy3)
const LEMMA_INDEX_URL = 'data/lemma_index.json';
const READER_URL = 'index.html';
const SETTINGS_URL = 'settings.html';
// Kindle email delivery (EPUB, cover, daily email) is kept in the code but hidden on the settings page.
// Set to true to show its controls again (elements with class "kindle-only").
const KINDLE_UI = false;
// AI effort slider steps, and how long a story may take at each (more reasoning = slower)
const LLM_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
const LLM_EFFORT_TIMEOUT_S = { none: 120, low: 180, medium: 300, high: 480, xhigh: 720, max: 900 };
// Unsynced changes are pushed to the cloud this long after the last edit (and right after every story)
const AUTO_SYNC_DELAY_MS = 20000;

// Every column stored per word (cloud DB, localStorage & CSV backup). Order = compact pack order.
const WORD_FIELDS = [
  'id', 'word', 'meaning', 'pos', 'rank', 'status', 'source', 'notes', 'exampleSentence',
  'headword',   // dictionary form as written in the vocab sheet, e.g. "слышать/у- (+a)" for the word "слышать"
  'tally', 'reps', 'lapses', 'easeFactor', 'interval', 'nextReview', 'lastSeen', 'lastReviewed',
  'createdAt', 'graduatedAt', 'updatedAt', 'deleted',
  'priorityCount', 'lastPriorityAt', 'storyUses', 'storyHits', 'learnStoryUses', 'learnHits',
  'lastStoryAt', 'learningStartedAt', 'storiesToLearn', 'daysToLearn', 'reviewCount', 'queuedAt',
  'storyMisses',  // times the word was a target (learning / priority known) but the story did not use it
  // Milestones (see progress.js): date the current status began, first story it appeared in, first day Known
  // (kept when it is forgotten again), first day its interval reached 21 days, last "Again", longest interval,
  // times it fell from Known back to Learning
  'statusAt', 'firstSeenAt', 'firstKnownAt', 'matureAt', 'lastLapseAt', 'maxInterval', 'relapses'
];

const WORD_DEFAULTS = {
  meaning: '', pos: '', rank: null, status: 'new', source: 'core', notes: '', exampleSentence: '',
  tally: 0, reps: 0, lapses: 0, easeFactor: 2.5, interval: 0, nextReview: '', lastSeen: '', lastReviewed: '',
  graduatedAt: '', deleted: false,
  priorityCount: 0, lastPriorityAt: '', storyUses: 0, storyHits: 0, learnStoryUses: 0, learnHits: 0,
  lastStoryAt: '', storyMisses: 0, learningStartedAt: '', storiesToLearn: 0, daysToLearn: 0, reviewCount: 0, queuedAt: '', headword: '',
  statusAt: '', firstSeenAt: '', firstKnownAt: '', matureAt: '', lastLapseAt: '', maxInterval: 0, relapses: 0
};

// Word statuses. dont_know = "Do Not Know" queue: waits (oldest first) for a free Learning slot.
// ignored = set in the reader for names and other words that should never count (not new, not known).
const WORD_STATUSES = ['new', 'dont_know', 'learning', 'known', 'ignored'];

const COUNTER_FIELDS = ['tally', 'priorityCount', 'storyUses', 'storyHits', 'learnStoryUses', 'learnHits', 'reviewCount', 'storyMisses', 'maxInterval', 'relapses'];

const LEGACY_STYLE_PROMPT = [
  'Write a natural, engaging, complete short story or slice-of-life dialogue (2–3 paragraphs, ~150–250 words) in the target language.',
  'Give the story a clear beginning, middle, and ending with vivid, everyday scenes that are enjoyable to read on an e-reader.',
  'Weave each LEARNING WORD naturally into the story 2–4 times across different contexts so the reader acquires its meaning effortlessly.'
].join('\n');

// The previous default (it repeated the "2–4 times" rule that now lives in the fixed rules)
const PREVIOUS_DEFAULT_STYLE_PROMPT = [
  'Write a simple, concrete, everyday slice-of-life story or realistic dialogue in the target language.',
  'Keep the plot clear, practical, and easy to picture (e.g., walking, cooking, visiting a shop, talking with a friend). Do NOT make it abstract, philosophical, symbolic, or overly poetic.',
  'Give the story a clear beginning, middle, and ending, weaving each LEARNING WORD naturally 2–4 times across different sentences.'
].join('\n');

const DEFAULT_STYLE_PROMPT = [
  'Write a simple, grounded, everyday story or realistic dialogue with clear actions and natural repetition: ordinary people in ordinary places (home, shop, street, work, transport, visiting friends). Easy to picture; NOT abstract, symbolic, philosophical or poetic.',
  'Vocabulary control beats an elaborate plot: simple, slightly repetitive sentences built from the allowed words are far better than creative sentences that bring in unlisted words.',
  'Still give it a clear beginning, middle and end, with a small problem or surprise that gets resolved, so it is pleasant to read.',
  'Prefer short sentences (about 5–12 words) and plenty of natural dialogue.',
  'Vary the grammar on purpose: put nouns in many different cases (after prepositions, as objects, with numbers and negation, possession with "у") so the reader meets many case forms in context.'
].join('\n');

// The owner's custom style prompt as of 2026-12-04; its intent (strict vocabulary control) is part of the new default
const PREVIOUS_CUSTOM_STYLE_PROMPT = 'Write a simple, grounded, everyday story or short dialogue with clear actions and natural repetition. Prioritize strict vocabulary control over elaborate plots: simple, slightly repetitive sentences built strictly from the allowed words are far better than creative sentences that introduce unlisted words.';

// A style prompt still at an old built-in default is upgraded to the current default; custom edits are kept
function upgradeLegacyStylePrompt(text) {
  const t = String(text || '').trim();
  if (!t || t === LEGACY_STYLE_PROMPT || t === PREVIOUS_DEFAULT_STYLE_PROMPT || t === PREVIOUS_CUSTOM_STYLE_PROMPT) return DEFAULT_STYLE_PROMPT;
  return t;
}

const DEFAULT_CFG = {
  language: 'Russian',
  learningCap: 10,
  gradReps: 3,
  storyLengthWords: 250,
  rulesUpdatedAt: '',
  eink: true,             // E-Ink mode on by default (Kindle)
  sortHideMeanings: true,
  autoEmailKindle: true,
  includeGlossary: true,
  llmUrl: 'https://api.openai.com/v1/chat/completions',
  llmModel: 'gpt-6-luna',
  proofread: true,
  proofreadEffort: 'high', // reasoning_effort of the proofreading call only (Setup); checking needs more thought than writing      // after a story is written, the model proofreads it and fixes only the blocks that are wrong (story.js)
  promptCaching: true,  // OpenAI prompt caching with explicit breakpoints (story.js); off = no cache writes or reads
  llmEffort: 'low',      // reasoning_effort: none | low | medium | high | xhigh | max (synced with the rules)
  llmKey: '',            // entered in Setup → saved only in this browser
  kindleEmail: 'shukaman5game_0aKyzK@kindle.com',
  kindleRelayMode: 'webhook',
  kindleWebhookUrl: '',  // entered in Setup → saved only in this browser
  webhookPayloadMode: 'both',
  webhookSecret: '',
  brevoSenderEmail: 'pluralaman@gmail.com',
  brevoApiKey: '',
  cloudUrl: CLOUD_SYNC_URL,
  gistToken: '',         // GitHub token from the key vault: the cloud sync key (checked by the edge function)
  vocabLimit: 1000,      // only the top N words of the vocab sheet are in play (0 = all); raise it as you progress
  vocabVersion: '',      // changes when a device replaces the whole word list; other devices then adopt it
  bundledVocab: '',      // BUNDLED_VOCAB_VERSION once the shipped sheet has been applied (here or in the cloud)
  customStylePrompt: DEFAULT_STYLE_PROMPT,
  promptUpdatedAt: '',
  promptNewCount: 5,
  promptKnownCount: 35,
  promptTargetPct: 7,
  promptKnownMode: 'rotate',
  promptTopic: '',
  dailyEnabled: false,
  dailyTime: '07:30',
  dailyCatchUp: true,
  timeZone: '',
  dailyLastDate: '',
  dailyUpdatedAt: '',
  dailyLastResult: '',
  // Reader (the front page, index.html). Synced with the rules, so the GitHub story job uses the same values.
  readerBuffer: 4,        // stories kept ready to read
  readerTarget: 95,       // comprehension target: % of a story's words you know or are learning
  readerAutoKnown: false, // off: a word is Known only when you mark it (popup or flashcards). On: turning the page marks every untapped new word on it Known (LingQ-style)
  readerColor: '',        // '' = auto (colour off on a Kindle), 'on', 'off'; this device only
  readerFont: 0           // reader font size in px (0 = auto); this device only
};

let cfg = { ...DEFAULT_CFG };

let words = [];

let hasUnsyncedCloud = false;

let hasUnsyncedPrompt = false;

let isSyncing = false;

let isGenerating = false;

let activeAbortCtrl = null;

let activeTab = 'prompt';

let reviewFilter = 'all';

let practiceAheadMode = false;

let practiceAheadDoneIds = new Set();

let sessionRequeueOrder = new Map();

let currentSortIndex = 0;

let isSortRevealed = false;

let currentReviewCard = null;

let isCardFlipped = false;

let lastPromptBatch = null;

let lastLearningBatch = [];

let lastGeneratedStory = '';

let lastGeneratedTitle = '';

let lastGeneratedLearningObjs = [];

let lastGeneratedKnownObjs = [];

let lastOffListWords = [];       // what the model declared in its "Off-list words:" line

let lastOffListItems = [];       // [{ word, meaning, declared }]: every confirmed off-list word (declared or not)

let lastVocabCheck = null;       // vocabcheck.js result for the last story

let undoSnapshot = { sort: null, review: null };

const LIST_PAGE_SIZE = 40;
let listPage = 0;

let editingWordId = null;

let toastTimer = null;

let idCounter = 0;

let storageWarned = false;

let lastPromotedIds = new Set();

let lastStoryHits = {};

let lastRecordedStoryKey = '';

let listSearchTimer = null;

let dailyRunning = false;

let dailyRetryAfter = 0;
let cloudDataStamp = '';     // updatedAt of the cloud data doc as last read (compare-and-set base)
let cloudPromptStamp = '';
let pendingManualPlan = null;   // built with "Build Prompt Only", not yet committed

// The only words outside your known/learning lists the story may use: Russian grammar "glue" (dictionary forms;
// all their forms are allowed). No nouns, verbs or adjectives with real content, so every content word in a
// story is one you know or are learning. Edit this list to tighten or loosen what the model may add.
const RU_GRAMMAR_WORDS = [
  // personal, reflexive, possessive pronouns
  'я', 'ты', 'он', 'она', 'оно', 'мы', 'вы', 'они', 'себя', 'мой', 'твой', 'его', 'её', 'наш', 'ваш', 'их', 'свой',
  // demonstrative, question, relative, indefinite, negative pronouns
  'этот', 'тот', 'такой', 'сам', 'весь', 'каждый', 'другой', 'кто', 'что', 'какой', 'который', 'чей',
  'кто-то', 'что-то', 'какой-то', 'никто', 'ничто', 'ничего', 'никакой', 'всё', 'все',
  // prepositions
  'в', 'на', 'с', 'к', 'по', 'о', 'об', 'из', 'от', 'до', 'за', 'для', 'без', 'под', 'над', 'перед', 'при',
  'через', 'про', 'у', 'между', 'около', 'после', 'вокруг', 'против', 'среди',
  // conjunctions
  'и', 'а', 'но', 'или', 'что', 'чтобы', 'если', 'когда', 'потому что', 'поэтому', 'как', 'хотя', 'пока', 'тоже', 'также', 'то есть',
  // particles and short answers
  'не', 'ни', 'да', 'нет', 'же', 'ли', 'бы', 'вот', 'вон', 'только', 'уже', 'ещё', 'даже', 'просто', 'разве', 'ну', 'ведь',
  // pronominal adverbs (where / when / how), degree and quantity words
  'здесь', 'тут', 'там', 'сюда', 'туда', 'где', 'куда', 'откуда', 'когда', 'тогда', 'сейчас', 'теперь', 'потом',
  'всегда', 'никогда', 'иногда', 'почему', 'зачем', 'как', 'так', 'очень', 'много', 'мало', 'немного', 'сколько', 'столько',
  // numbers
  'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять', 'десять', 'первый', 'второй', 'третий',
  // auxiliary / linking verbs
  'быть', 'это', 'есть'
];

// Settings read by both pages (the synced rules use them), so they live here rather than in ui.js
function getStoryLengthWords() {
  const inp = typeof document !== 'undefined' ? document.getElementById('inpStoryLength') : null;
  const val = parseInt(inp ? inp.value : cfg.storyLengthWords, 10);
  if (isNaN(val)) return cfg.storyLengthWords || 250;
  return Math.min(1500, Math.max(50, val));
}

function llmEffort() {
  if (cfg.llmEffort === 'minimal') return 'none';   // older setting name
  return LLM_EFFORTS.indexOf(cfg.llmEffort) >= 0 ? cfg.llmEffort : 'low';
}

function proofreadEffort() {
  return LLM_EFFORTS.indexOf(cfg.proofreadEffort) >= 0 ? cfg.proofreadEffort : 'high';
}
