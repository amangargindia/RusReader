// LexiMeter: Tabs, header meter/stats, prompt-builder preferences, E-Ink mode, renderAllViews.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function toggleEink() {
  cfg.eink = !cfg.eink;
  applyEink();
  saveLocal(false);
}

function applyEink() {
  document.body.classList.toggle('eink', !!cfg.eink);
  const btn = document.getElementById('einkBtn');
  if (btn) {
    btn.textContent = cfg.eink ? 'E-Ink On' : 'E-Ink';
    btn.className = cfg.eink ? 'btn-pill btn-dark' : 'btn-pill btn-outline';
  }
}

function switchTab(tab) {
  activeTab = tab;
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.add('hidden'));
  const activePanel = document.getElementById(`tab-${tab}`);
  if (activePanel) activePanel.classList.remove('hidden');

  // Sub-pages light up the tab they belong to
  const parent = { sort: 'words', review: 'words', stats: 'words', prompt: 'setup' }[tab] || tab;
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === parent);
  });
  if (typeof window.scrollTo === 'function') window.scrollTo(0, 0);
  if (tab === 'words') { updateHeaderAndStats(); renderWordList(); }
  if (tab === 'stories') renderReaderBufferStatus();
  if (tab === 'sort') { renderSortCard(); renderWordList(); }
  if (tab === 'review') renderReviewCard();
  if (tab === 'stats') renderStatsTab();
  if (tab === 'prompt') { updatePromptBadges(); refreshFixedPromptPreview(); }
}

function isDueForReview(w) {
  if (w.deleted) return false;
  if (w.status !== 'learning' && w.status !== 'known') return false;
  return !w.nextReview || w.nextReview <= todayStr();
}

function updateHeaderAndStats() {
  const live = activeWords();
  const coreWords = live.filter(w => w.source !== 'custom');
  const coreTotal = coreWords.length || 1;
  const coreKnown = coreWords.filter(w => w.status === 'known').length;
  const coreLearning = coreWords.filter(w => w.status === 'learning').length;

  const allKnown = live.filter(w => w.status === 'known').length;
  const allLearning = live.filter(w => w.status === 'learning').length;
  const allNew = live.filter(w => w.status === 'new').length;
  const allQueued = live.filter(w => w.status === 'dont_know').length;
  const coreQueued = coreWords.filter(w => w.status === 'dont_know').length;
  const queuedPct = coreWords.length ? Math.round((coreQueued / coreTotal) * 100) : 0;
  const dueCount = live.filter(isDueForReview).length;

  const knownPct = coreWords.length ? Math.round((coreKnown / coreTotal) * 100) : 0;
  const learnPct = coreWords.length ? Math.round((coreLearning / coreTotal) * 100) : 0;

  document.getElementById('meterPct').textContent = `${knownPct}%`;
  document.getElementById('barKnown').style.width = `${knownPct}%`;
  document.getElementById('barLearning').style.width = `${learnPct}%`;
  const barQ = document.getElementById('barDontKnow');
  if (barQ) barQ.style.width = `${queuedPct}%`;
  const statQ = document.getElementById('statDontKnow');
  if (statQ) statQ.textContent = allQueued;

  document.getElementById('statKnown').textContent = allKnown;
  document.getElementById('statLearning').textContent = `${allLearning}/${cfg.learningCap}`;
  document.getElementById('statNew').textContent = allNew;
  document.getElementById('statDue').textContent = dueCount;

  const syncBtn = document.getElementById('syncBtn');
  const floatBtn = document.getElementById('floatingSyncBtn');
  const floatText = document.getElementById('floatingSyncText');
  const floatDot = document.getElementById('floatingSyncDot');
  const floatIcon = document.getElementById('floatingSyncIcon');
  const label = document.getElementById('connectionLabel');
  const isDemo = isDemoDataset(live);

  if (cloudReady()) {
    label.textContent = isDemo
      ? `Cloud Ready • Demo (${live.length} words) — Upload CSV in Setup`
      : `Cloud Sync • ${coreWords.length} core, ${live.length - coreWords.length} custom`;
    syncBtn.classList.remove('hidden');
    if (floatBtn) floatBtn.classList.remove('hidden');
    if (!isSyncing) {
      const dirty = hasUnsyncedCloud || hasUnsyncedPrompt;
      document.getElementById('syncBtnText').textContent = dirty ? 'Sync*' : 'Sync';
      if (floatIcon) floatIcon.classList.remove('spinning');
      if (floatText) floatText.textContent = dirty ? 'Sync*' : 'Synced';
      if (floatDot) floatDot.className = dirty ? 'dot dot-dirty' : 'dot dot-ok';
    }
  } else {
    label.textContent = isDemo
      ? `Not synced yet • enter your PIN to load your words`
      : `Saved Locally • ${coreWords.length} core, ${live.length - coreWords.length} custom`;
    syncBtn.classList.add('hidden');
    if (floatBtn) floatBtn.classList.add('hidden');
  }

  updatePromptBadges();
  updateCloudPill();
}

function updatePromptBadges() {
  const live = activeWords();
  const learningCount = live.filter(w => w.status === 'learning').length;
  const knownCount = live.filter(w => w.status === 'known').length;
  const slots = Math.max(0, cfg.learningCap - learningCount);
  const badge = document.getElementById('capBadge');
  if (badge) {
    badge.textContent = slots > 0 ? `${slots} learning slot${slots === 1 ? '' : 's'} free` : `Queue full (${learningCount}/${cfg.learningCap})`;
    badge.className = `pill ${slots > 0 ? 'pill-zinc' : 'pill-amber'}`;
  }

  const lenLbl = document.getElementById('storyLenLabel');
  if (lenLbl) lenLbl.textContent = `${cfg.language || 'Target'} words (excl. EN/GR)`;

  const guard = document.getElementById('compGuardBanner');
  const guardText = document.getElementById('compGuardText');
  if (guard && guardText) {
    const wantNew = Math.max(0, parseInt((document.getElementById('inpNewCount') || {}).value, 10) || 0);
    if (knownCount < 25) {
      guardText.textContent = `Beginner Scaffold active (${knownCount} known words): AI will write a complete ${getStoryLengthWords()}-word ${cfg.language || 'target'} story using simple everyday A1 words around your underlined learning words.${wantNew > 3 ? ' Tip: 3 new words is ideal while building your base.' : ''}`;
      guard.classList.remove('hidden');
    } else {
      guard.classList.add('hidden');
    }
  }
}

function savePromptPrefs() {
  const int = (id, d, lo, hi) => { const n = parseInt(document.getElementById(id).value, 10); return isNaN(n) ? d : Math.min(hi, Math.max(lo, n)); };
  cfg.promptNewCount = int('inpNewCount', 5, 0, 20);
  cfg.promptKnownCount = int('inpKnownCount', 35, 1, 200);
  cfg.promptTargetPct = int('inpTargetPct', 7, 1, 30);
  cfg.promptKnownMode = document.getElementById('inpKnownMode').value || 'rotate';
  cfg.promptTopic = document.getElementById('inpTopic').value.trim();
  cfg.rulesUpdatedAt = nowIso();
  saveLocal(true);
}

function applySafeNewCount() {
  const inp = document.getElementById('inpNewCount');
  if (inp) inp.value = '3';
  savePromptPrefs();
  updatePromptBadges();
  showToast('Set new words per story to 3');
}

function onStoryLengthChange() {
  cfg.storyLengthWords = getStoryLengthWords();
  cfg.rulesUpdatedAt = nowIso();
  saveLocal(true);
  refreshFixedPromptPreview();
}

function effortLabel(e) {
  return e === 'xhigh' ? 'Extra high' : e.charAt(0).toUpperCase() + e.slice(1);
}

// The AI effort control is a <select> of effort names (an older page used a 0-5 slider)
function renderEffortSlider() {
  const el = document.getElementById('inpEffort');
  const label = document.getElementById('effortValue');
  const e = llmEffort();
  if (el) el.value = el.tagName === 'SELECT' ? e : String(LLM_EFFORTS.indexOf(e));
  if (label) label.textContent = `${effortLabel(e)}: up to ${Math.round(LLM_EFFORT_TIMEOUT_S[e] / 60 * 10) / 10} min a story`;
}

function renderPromptCacheToggle() {
  const el = document.getElementById('chkPromptCache');
  if (el) el.checked = cfg.promptCaching !== false;
}

function onPromptCacheChange() {
  const el = document.getElementById('chkPromptCache');
  cfg.promptCaching = !el || el.checked;
  cfg.rulesUpdatedAt = nowIso();
  saveLocal(true);
}

function renderProofreadToggle() {
  const el = document.getElementById('chkProofread');
  if (el) el.checked = cfg.proofread !== false;
  const sel = document.getElementById('selProofreadEffort');
  if (sel) sel.value = proofreadEffort();
}

function onProofreadEffortChange() {
  const sel = document.getElementById('selProofreadEffort');
  if (!sel || LLM_EFFORTS.indexOf(sel.value) < 0) return;
  cfg.proofreadEffort = sel.value;
  cfg.rulesUpdatedAt = nowIso();
  saveLocal(true);
}

function onProofreadChange() {
  const el = document.getElementById('chkProofread');
  cfg.proofread = !el || el.checked;
  cfg.rulesUpdatedAt = nowIso();
  saveLocal(true);
}

function onEffortChange() {
  const el = document.getElementById('inpEffort');
  const v = el ? el.value : '';
  const e = LLM_EFFORTS.indexOf(v) >= 0 ? v : LLM_EFFORTS[Math.min(LLM_EFFORTS.length - 1, Math.max(0, parseInt(v, 10) || 0))];
  if (e === cfg.llmEffort) return renderEffortSlider();
  cfg.llmEffort = e;
  cfg.rulesUpdatedAt = nowIso();
  saveLocal(true);
  renderEffortSlider();
  showToast(`AI effort: ${effortLabel(e)} (saved for every device)`);
}

function renderAllViews() {
  updateHeaderAndStats();
  renderSortCard();
  renderWordList();
  renderReviewCard();
}
