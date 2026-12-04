// LexiMeter: Setup tab: rules, AI provider, Kindle relay, Gist settings, reset.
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

  document.getElementById('cfgGistId').value = cfg.gistId || '';
  document.getElementById('cfgPromptGistId').value = cfg.promptGistId || '';
  document.getElementById('cfgGistToken').value = cfg.gistToken || '';
  document.getElementById('editablePromptInput').value = cfg.customStylePrompt || DEFAULT_STYLE_PROMPT;
  refreshFixedPromptPreview();
  updatePromptSyncPill();
  updateLlmPill();
  updateGistPill();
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

function updateGistPill() {
  const pill = document.getElementById('gistStatusPill');
  if (!pill) return;
  if (cfg.gistId && cfg.gistToken) {
    const dirty = hasUnsyncedCloud || hasUnsyncedPrompt;
    pill.textContent = dirty ? 'Pending Sync' : 'Synced';
    pill.className = `pill ${dirty ? 'pill-amber' : 'pill-emerald'}`;
  } else {
    pill.textContent = 'Optional';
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

async function saveCoreRules() {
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
  if (cfg.gistId && cfg.gistToken) {
    await syncWithGist(true, false);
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

async function saveGistSettings() {
  const cleanedId = extractGistId(document.getElementById('cfgGistId').value);
  const cleanedPromptId = extractGistId(document.getElementById('cfgPromptGistId').value);
  cfg.gistId = cleanedId;
  cfg.promptGistId = cleanedPromptId;
  cfg.gistToken = document.getElementById('cfgGistToken').value.trim();
  document.getElementById('cfgGistId').value = cleanedId;
  document.getElementById('cfgPromptGistId').value = cleanedPromptId;
  updatePromptSyncPill();
  saveLocal(false);
  if (cfg.gistId && cfg.gistToken) {
    await syncWithGist(false, false);
  } else {
    showToast('Gist credentials cleared');
  }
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
  toggleResetConfirm(false);
  saveLocal(false);
  renderAllViews();
  showToast('Reset to starter demo words');
}

// Copies any keys typed into Setup into cfg (used before encrypting them into the vault)
function readKeyInputsIntoCfg() {
  const val = id => { const el = document.getElementById(id); return el ? el.value.trim() : ''; };
  if (val('cfgLlmKey')) cfg.llmKey = val('cfgLlmKey');
  if (val('cfgGistToken')) cfg.gistToken = val('cfgGistToken');
  if (val('cfgKindleWebhookUrl')) cfg.kindleWebhookUrl = val('cfgKindleWebhookUrl');
  saveLocal(false);
}
