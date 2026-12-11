// LexiMeter: Setup tab: rules, AI provider, Kindle relay, cloud sync, vocab limit, reset.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function toggleKindleRelayFields() {
  const mode = document.getElementById('cfgKindleRelayMode').value;
  document.getElementById('relayWebhookWrap').classList.toggle('hidden', mode !== 'webhook');
  document.getElementById('relayBrevoWrap').classList.toggle('hidden', mode !== 'brevo');
}

function hydrateSettingsUI() {
  const langSel = document.getElementById('cfgLang');
  const lang = cfg.language || 'Russian';
  if (langSel.tagName === 'SELECT' && ![].some.call(langSel.options, o => o.value === lang)) {
    const opt = document.createElement('option');
    opt.value = lang;
    opt.textContent = lang;
    langSel.appendChild(opt);
  }
  langSel.value = lang;
  document.getElementById('cfgCap').value = cfg.learningCap || 10;
  document.getElementById('cfgGradReps').value = cfg.gradReps || 3;
  document.getElementById('inpStoryLength').value = cfg.storyLengthWords || 250;
  renderEffortSlider();
  renderPromptCacheToggle();
  renderProofreadToggle();
  document.getElementById('inpNewCount').value = (cfg.promptNewCount === undefined || cfg.promptNewCount === null) ? 5 : cfg.promptNewCount;
  document.getElementById('inpKnownCount').value = cfg.promptKnownCount || 35;
  document.getElementById('inpTargetPct').value = cfg.promptTargetPct || 7;
  document.getElementById('inpKnownMode').value = ['rotate', 'lowest', 'top', 'random'].includes(cfg.promptKnownMode) ? cfg.promptKnownMode : 'rotate';
  document.getElementById('inpTopic').value = cfg.promptTopic || '';
  const dEn = document.getElementById('cfgDailyEnabled');
  if (dEn) {
    dEn.checked = !!cfg.dailyEnabled;
    document.getElementById('cfgDailyTime').value = cfg.dailyTime || '07:30';
    document.getElementById('cfgDailyCatchUp').checked = cfg.dailyCatchUp !== false;
    renderDailyStatus();
  }
  document.getElementById('chkAutoEmailKindle').checked = cfg.autoEmailKindle !== false;
  document.getElementById('chkIncludeGlossary').checked = cfg.includeGlossary !== false;
  document.getElementById('cfgLlmUrl').value = cfg.llmUrl || DEFAULT_CFG.llmUrl;
  document.getElementById('cfgLlmModel').value = cfg.llmModel || DEFAULT_CFG.llmModel;
  document.getElementById('cfgLlmKey').value = cfg.llmKey || DEFAULT_CFG.llmKey;
  document.getElementById('cfgKindleEmail').value = cfg.kindleEmail || DEFAULT_CFG.kindleEmail;
  document.getElementById('cfgKindleRelayMode').value = cfg.kindleRelayMode || 'webhook';
  document.getElementById('cfgKindleWebhookUrl').value = cfg.kindleWebhookUrl || DEFAULT_CFG.kindleWebhookUrl;
  document.getElementById('cfgWebhookPayloadMode').value = cfg.webhookPayloadMode || 'both';
  document.getElementById('cfgWebhookSecret').value = cfg.webhookSecret || '';
  document.getElementById('cfgBrevoSenderEmail').value = cfg.brevoSenderEmail || DEFAULT_CFG.brevoSenderEmail;
  document.getElementById('cfgBrevoApiKey').value = cfg.brevoApiKey || '';
  toggleKindleRelayFields();

  document.getElementById('cfgGistToken').value = cfg.gistToken || '';
  document.getElementById('cfgVocabLimit').value = vocabLimit() || '';
  renderVocabLimitInfo();
  document.getElementById('editablePromptInput').value = cfg.customStylePrompt || DEFAULT_STYLE_PROMPT;
  refreshFixedPromptPreview();
  updatePromptSyncPill();
  updateLlmPill();
  updateCloudPill();
  hydrateReaderSettings();
}

function updateLlmPill() {
  const pill = document.getElementById('llmStatusPill');
  if (pill) {
    pill.textContent = cfg.llmKey ? 'API Key Saved' : 'Optional';
    pill.className = `pill ${cfg.llmKey ? 'pill-emerald' : 'pill-zinc'}`;
  }
  const kPill = document.getElementById('kindleEmailPill');
  if (kPill) {
    const ok = hasKindleEmailConfigured();
    kPill.textContent = ok ? 'Ready' : 'Optional';
    kPill.className = `pill ${ok ? 'pill-emerald' : 'pill-zinc'}`;
  }
}

function updateCloudPill() {
  const pill = document.getElementById('cloudStatusPill');
  if (!pill) return;
  if (cloudReady()) {
    const dirty = hasUnsyncedCloud || hasUnsyncedPrompt;
    pill.textContent = dirty ? 'Pending Sync' : 'Synced';
    pill.className = `pill ${dirty ? 'pill-amber' : 'pill-emerald'}`;
  } else {
    pill.textContent = 'Locked';
    pill.className = 'pill pill-zinc';
  }
}

function applyProviderPreset() {
  const p = document.getElementById('cfgProviderPreset').value;
  const presets = {
    openai: { url: 'https://api.openai.com/v1/chat/completions', model: 'gpt-6-luna' },
    groq: { url: 'https://api.groq.com/openai/v1/chat/completions', model: 'llama-3.3-70b-versatile' },
    openrouter: { url: 'https://openrouter.ai/api/v1/chat/completions', model: 'meta-llama/llama-3.3-70b-instruct' },
    together: { url: 'https://api.together.xyz/v1/chat/completions', model: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' }
  };
  if (presets[p]) {
    document.getElementById('cfgLlmUrl').value = presets[p].url;
    document.getElementById('cfgLlmModel').value = presets[p].model;
  }
}

// Status changes made here are logged with via 'rules' (progress.js)
function saveCoreRules() {
  return withEventVia('rules', () => saveCoreRulesInner());
}

async function saveCoreRulesInner() {
  cfg.language = document.getElementById('cfgLang').value.trim() || 'Russian';
  cfg.learningCap = Math.max(1, parseInt(document.getElementById('cfgCap').value, 10) || 10);
  cfg.gradReps = Math.max(1, parseInt(document.getElementById('cfgGradReps').value, 10) || 3);
  cfg.rulesUpdatedAt = nowIso();

  const today = todayStr();
  let autoGraduated = 0;
  activeWords().forEach(w => {
    if (w.status === 'learning' && (w.reps || 0) >= cfg.gradReps) {
      w.status = 'known';
      w.interval = Math.max(w.interval || 0, (w.lapses || 0) >= 3 ? 2 : 3);
      w.nextReview = addDays(today, w.interval);
      w.graduatedAt = w.graduatedAt || today;
      stampGraduation(w, today);
      touchWord(w);
      autoGraduated++;
    }
  });

  saveLocal(true);
  renderAllViews();
  showToast(autoGraduated ? `Rules saved (${autoGraduated} word(s) graduated!)` : 'Rules saved');
  if (cloudReady()) {
    await syncWithCloud(true, false);
  }
}

async function saveLlmSettings() {
  cfg.llmUrl = document.getElementById('cfgLlmUrl').value.trim() || DEFAULT_CFG.llmUrl;
  cfg.llmModel = document.getElementById('cfgLlmModel').value.trim() || DEFAULT_CFG.llmModel;
  cfg.llmKey = document.getElementById('cfgLlmKey').value.trim();
  cfg.kindleEmail = document.getElementById('cfgKindleEmail').value.trim() || DEFAULT_CFG.kindleEmail;
  cfg.kindleRelayMode = document.getElementById('cfgKindleRelayMode').value;
  cfg.kindleWebhookUrl = document.getElementById('cfgKindleWebhookUrl').value.trim();
  cfg.webhookPayloadMode = document.getElementById('cfgWebhookPayloadMode').value || 'both';
  cfg.webhookSecret = document.getElementById('cfgWebhookSecret').value.trim();
  cfg.brevoSenderEmail = document.getElementById('cfgBrevoSenderEmail').value.trim();
  cfg.brevoApiKey = document.getElementById('cfgBrevoApiKey').value.trim();
  saveLocal(false);
  updateLlmPill();
  showToast('AI & Kindle settings saved');
}

async function saveCloudSettings() {
  cfg.gistToken = document.getElementById('cfgGistToken').value.trim();
  updatePromptSyncPill();
  saveLocal(false);
  if (cloudReady()) {
    await syncWithCloud(false, false);
  } else {
    showToast('Sync key cleared: cloud sync is off on this device');
  }
}

// ---- Vocab limit: only the top N words of the sheet are in play -----------------------------
function renderVocabLimitInfo() {
  const el = document.getElementById('vocabLimitInfo');
  if (!el) return;
  const live = liveWords();
  const sheet = live.filter(w => w.source !== 'custom' && w.rank != null);
  const maxRank = sheet.reduce((m, w) => Math.max(m, w.rank || 0), 0);
  const parked = live.length - activeWords().length;
  const lim = vocabLimit();
  el.textContent = lim && maxRank <= lim
    ? `All ${maxRank.toLocaleString()} sheet words are within the limit of ${lim.toLocaleString()}.`
    : lim
    ? `Using the top ${lim.toLocaleString()} of ${maxRank.toLocaleString()} sheet words. ${parked.toLocaleString()} untouched words past #${lim.toLocaleString()} are parked until you raise the limit.`
    : `No limit: all ${maxRank.toLocaleString()} sheet words are in play.`;
}

async function saveVocabLimit(preset) {
  const inp = document.getElementById('cfgVocabLimit');
  if (preset !== undefined) inp.value = preset || '';
  cfg.vocabLimit = Math.max(0, parseInt(inp.value, 10) || 0);
  cfg.rulesUpdatedAt = nowIso();
  currentSortIndex = 0;
  isSortRevealed = false;
  listPage = 0;
  saveLocal(true);
  renderAllViews();
  renderVocabLimitInfo();
  showToast(cfg.vocabLimit ? `Vocab limited to the top ${cfg.vocabLimit.toLocaleString()} words` : 'Vocab limit off: all words in play');
  if (cloudReady()) await syncWithCloud(true, false);
}

function toggleResetConfirm(show) {
  document.getElementById('resetConfirmBar').classList.toggle('hidden', !show);
}

function resetDemo() {
  safeRemove(STORAGE_WORDS);
  safeRemove(STORAGE_DIRTY);
  hasUnsyncedCloud = false;
  lastPromptBatch = null;
  isSortRevealed = false;
  practiceAheadMode = false;
  practiceAheadDoneIds.clear();
  sessionRequeueOrder.clear();
  words = createDemoWords();
  rebuildStatusShadow();
  toggleResetConfirm(false);
  saveLocal(false);
  renderAllViews();
  showToast('Reset to starter demo words');
}
