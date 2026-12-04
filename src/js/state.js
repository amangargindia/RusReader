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
const GIST_DATA_FILE = 'leximeter_data_v5.json';          // packed v5 word database
const GIST_LEGACY_DATA_FILE = 'leximeter_data.json';      // written by older app versions (read + merged only)

// Every column stored per word (Gist DB, localStorage & CSV backup). Order = compact pack order.
const WORD_FIELDS = [
  'id', 'word', 'meaning', 'pos', 'rank', 'status', 'source', 'notes', 'exampleSentence',
  'tally', 'reps', 'lapses', 'easeFactor', 'interval', 'nextReview', 'lastSeen', 'lastReviewed',
  'createdAt', 'graduatedAt', 'updatedAt', 'deleted',
  'priorityCount', 'lastPriorityAt', 'storyUses', 'storyHits', 'learnStoryUses', 'learnHits',
  'lastStoryAt', 'learningStartedAt', 'storiesToLearn', 'daysToLearn', 'reviewCount', 'queuedAt'
];

const WORD_DEFAULTS = {
  meaning: '', pos: '', rank: null, status: 'new', source: 'core', notes: '', exampleSentence: '',
  tally: 0, reps: 0, lapses: 0, easeFactor: 2.5, interval: 0, nextReview: '', lastSeen: '', lastReviewed: '',
  graduatedAt: '', deleted: false,
  priorityCount: 0, lastPriorityAt: '', storyUses: 0, storyHits: 0, learnStoryUses: 0, learnHits: 0,
  lastStoryAt: '', learningStartedAt: '', storiesToLearn: 0, daysToLearn: 0, reviewCount: 0, queuedAt: ''
};

// Word statuses. dont_know = "Do Not Know" queue: waits (oldest first) for a free Learning slot.
const WORD_STATUSES = ['new', 'dont_know', 'learning', 'known'];

const COUNTER_FIELDS = ['tally', 'priorityCount', 'storyUses', 'storyHits', 'learnStoryUses', 'learnHits', 'reviewCount'];

const LEGACY_STYLE_PROMPT = [
  'Write a natural, engaging, complete short story or slice-of-life dialogue (2–3 paragraphs, ~150–250 words) in the target language.',
  'Give the story a clear beginning, middle, and ending with vivid, everyday scenes that are enjoyable to read on an e-reader.',
  'Weave each LEARNING WORD naturally into the story 2–4 times across different contexts so the reader acquires its meaning effortlessly.'
].join('\n');

const DEFAULT_STYLE_PROMPT = [
  'Write a simple, concrete, everyday slice-of-life story or realistic dialogue in the target language.',
  'Keep the plot clear, practical, and easy to picture (e.g., walking, cooking, visiting a shop, talking with a friend). Do NOT make it abstract, philosophical, symbolic, or overly poetic.',
  'Give the story a clear beginning, middle, and ending, weaving each LEARNING WORD naturally 2–4 times across different sentences.'
].join('\n');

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
  llmKey: '',            // entered in Setup → saved only in this browser
  kindleEmail: 'shukaman5game_0aKyzK@kindle.com',
  kindleRelayMode: 'webhook',
  kindleWebhookUrl: '',  // entered in Setup → saved only in this browser
  webhookPayloadMode: 'both',
  webhookSecret: '',
  brevoSenderEmail: 'pluralaman@gmail.com',
  brevoApiKey: '',
  gistId: 'affbc06f55b8894e113b809bb2e41e5d',
  promptGistId: '4ae4602f9f9232ee303e02e4f5c7d1fc',
  gistToken: '',         // entered in Setup → saved only in this browser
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
  dailyLastResult: ''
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

let lastOffListWords = [];

let undoSnapshot = { sort: null, review: null };

const LIST_PAGE_SIZE = 40;
let listPage = 0;

let editingWordId = null;

let pendingCsvRows = [];

let pendingCsvName = '';

let toastTimer = null;

let idCounter = 0;

let storageWarned = false;

let lastPromotedIds = new Set();

let lastStoryHits = {};

let lastRecordedStoryKey = '';

let listSearchTimer = null;

let dailyRunning = false;

let dailyRetryAfter = 0;
let remoteLegacyData = null;
let pendingManualPlan = null;   // built with "Build Prompt Only", not yet committed
