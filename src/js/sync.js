// LexiMeter: GitHub Gist cloud sync for words, rules, prompt and daily-delivery state.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function showGistFeedback(msg, isError = false) {
  const box = document.getElementById('gistFeedbackBox');
  if (!box) return;
  if (!msg) {
    box.classList.add('hidden');
    return;
  }
  box.className = isError ? 'alert alert-rose' : 'alert alert-emerald';
  box.textContent = msg;
}

async function formatGithubError(res) {
  let detail = '';
  try {
    const errJson = await res.json();
    detail = errJson && errJson.message ? errJson.message : '';
  } catch (_) {}

  if (res.status === 401) return `HTTP 401 (${detail || 'Bad credentials'}): Check GitHub token.`;
  if (res.status === 403) return `HTTP 403 (${detail || 'Forbidden'}): Token missing "gist" scope.`;
  if (res.status === 404) return `HTTP 404 (${detail || 'Not Found'}): Check Gist ID.`;
  return `GitHub HTTP ${res.status}${detail ? ': ' + detail : ''}`;
}

function requestPullFromGist() {
  if (!cfg.gistId || !cfg.gistToken) return showToast('Enter Gist ID & Token in Setup first');
  if (hasUnsyncedCloud || hasUnsyncedPrompt) {
    document.getElementById('pullConfirmText').textContent = 'Unsynced local edits detected. Smart Merge combines both devices safely.';
    document.getElementById('pullConfirmBar').classList.remove('hidden');
    return;
  }
  pullFromGist(true, false, false, false);
}

function closePullConfirm() {
  document.getElementById('pullConfirmBar').classList.add('hidden');
}

async function syncThenPull() {
  closePullConfirm();
  await syncWithGist(false, false);
}

async function manualCloudSync() {
  if (!cfg.gistId || !cfg.gistToken) {
    switchTab('setup');
    return showToast('Configure GitHub Gist in Setup first');
  }
  if (isSyncing) return;
  await syncWithGist(false, false);
}

async function startupAutoSync() {
  if (!cfg.gistId || !cfg.gistToken) return;
  await syncWithGist(true, false);
}

async function fetchRemoteDataGist() {
  const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(cfg.gistId)}`, {
    headers: {
      Authorization: `Bearer ${cfg.gistToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }
  });
  if (!res.ok) throw new Error(await formatGithubError(res));
  const gist = await res.json();
  const files = gist.files || {};
  // v5 data lives in its own file, so an old cached copy of the app (which writes leximeter_data.json)
  // can never overwrite it. The legacy file is still read and merged in.
  const v5Raw = await readGistFileContent(files[GIST_DATA_FILE]);
  const legacyRaw = await readGistFileContent(files[GIST_LEGACY_DATA_FILE]);
  let legacy = null;
  try { legacy = legacyRaw ? JSON.parse(legacyRaw) : null; } catch (_) { legacy = null; }
  remoteLegacyData = legacy;
  if (v5Raw) return JSON.parse(v5Raw);
  return legacy;   // first run after upgrading: migrate from the legacy file
}

async function readGistFileContent(fileObj) {
  if (!fileObj) return '';
  let rawContent = fileObj.content || '';
  if (fileObj.truncated && fileObj.raw_url) {
    const rawRes = await fetch(fileObj.raw_url);
    if (!rawRes.ok) throw new Error(`Could not fetch full Gist file (HTTP ${rawRes.status})`);
    rawContent = await rawRes.text();
  }
  return rawContent;
}

async function pushPromptToGist(silent = false) {
  if (!cfg.promptGistId || !cfg.gistToken) return false;
  const targetPct = Math.min(30, Math.max(1, parseInt((document.getElementById('inpTargetPct') || {}).value, 10) || 7));
  const storyLen = getStoryLengthWords();
  const knownCount = activeWords().filter(w => w.status === 'known').length;
  const ts = cfg.promptUpdatedAt || nowIso();
  cfg.promptUpdatedAt = ts;
  const payload = {
    schemaVersion: 4,
    language: cfg.language,
    updatedAt: ts,
    editableStylePrompt: cfg.customStylePrompt || DEFAULT_STYLE_PROMPT,
    stylePrompt: cfg.customStylePrompt || DEFAULT_STYLE_PROMPT,   // field name used by the earlier repo version
    fixedRulesTemplate: buildFixedRulesText(100 - targetPct, targetPct, knownCount, storyLen)
  };
  const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(cfg.promptGistId)}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${cfg.gistToken}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28'
    },
    body: JSON.stringify({
      files: {
        'leximeter_prompt.json': { content: JSON.stringify(payload, null, 2) }
      }
    })
  });
  if (!res.ok) throw new Error(`Prompt Gist: ${await formatGithubError(res)}`);
  hasUnsyncedPrompt = false;
  saveLocal(false);
  updatePromptSyncPill();
  if (!silent) showToast('Prompt synced to GitHub Gist');
  return true;
}

async function syncPromptGist(silent = false) {
  if (!cfg.promptGistId || !cfg.gistToken) return false;
  const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(cfg.promptGistId)}`, {
    headers: {
      Authorization: `Bearer ${cfg.gistToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }
  });
  if (!res.ok) throw new Error(`Prompt Gist: ${await formatGithubError(res)}`);
  const gist = await res.json();
  const fileObj = gist.files && gist.files['leximeter_prompt.json'];
  if (!fileObj || !fileObj.content) {
    return await pushPromptToGist(silent);
  }
  const parsed = JSON.parse(fileObj.content);
  const remoteTs = Date.parse(parsed.updatedAt || '') || 0;
  const localTs = Date.parse(cfg.promptUpdatedAt || '') || 0;

  if (hasUnsyncedPrompt && localTs >= remoteTs) {
    return await pushPromptToGist(silent);
  } else if (parsed && String(parsed.editableStylePrompt || parsed.stylePrompt || '').trim()) {
    cfg.customStylePrompt = String(parsed.editableStylePrompt || parsed.stylePrompt).trim();
    cfg.promptUpdatedAt = parsed.updatedAt || nowIso();
    hasUnsyncedPrompt = false;
    const inp = document.getElementById('editablePromptInput');
    if (inp) inp.value = cfg.customStylePrompt;
    refreshFixedPromptPreview();
    updatePromptSyncPill();
  }
  return true;
}

async function syncWithGist(silent = false, forceReplaceRemote = false) {
  if (!cfg.gistId || !cfg.gistToken) {
    if (!silent) showToast('Enter Gist ID & Token in Setup first');
    return false;
  }
  if (isSyncing) return false;

  if (!silent) showGistFeedback('');
  isSyncing = true;
  setSyncBusy('Syncing...');

  try {
    let shouldPushData = forceReplaceRemote || hasUnsyncedCloud;
    const remoteParsed = forceReplaceRemote ? null : await fetchRemoteDataGist();

    if (!remoteParsed) {
      shouldPushData = true;
    } else {
      const remoteList = extractWordListFromStore(remoteParsed) || [];
      const mergeRes = mergeWordLists(words, remoteList);
      words = mergeRes.merged;
      // Pick up changes an older app version wrote to the legacy file since we last looked
      const legacy = remoteLegacyData;
      if (legacy && legacy !== remoteParsed) {
        const legacyStamp = String(legacy.updatedAt || '');
        const legacyList = extractWordListFromStore(legacy);
        if (legacyList && legacyList.length && legacyStamp !== (cfg.legacyGistSeenAt || '')) {
          words = mergeWordLists(words, legacyList).merged;
          cfg.legacyGistSeenAt = legacyStamp;
          shouldPushData = true;
        }
      }
      if (remoteParsed === legacy) shouldPushData = true;   // migrate into the v5 file
      if (refillLearningQueueFromDontKnow().length) shouldPushData = true;
      if (mergeRes.changedFromRemote) shouldPushData = true;

      if (!Array.isArray(remoteParsed) && remoteParsed.rules && typeof remoteParsed.rules === 'object') {
        const remoteRuleTs = Date.parse(remoteParsed.rulesUpdatedAt || remoteParsed.updatedAt || '') || 0;
        const localRuleTs = Date.parse(cfg.rulesUpdatedAt || '') || 0;
        if (remoteRuleTs > localRuleTs) {
          applyRemoteRules(remoteParsed.rules);
          cfg.rulesUpdatedAt = remoteParsed.rulesUpdatedAt || remoteParsed.updatedAt || nowIso();
        } else if (localRuleTs > remoteRuleTs) {
          shouldPushData = true;
        }
      }
      if (!Array.isArray(remoteParsed) && remoteParsed.daily && typeof remoteParsed.daily === 'object') {
        const rDailyTs = Date.parse(remoteParsed.daily.updatedAt || '') || 0;
        const lDailyTs = Date.parse(cfg.dailyUpdatedAt || '') || 0;
        if (rDailyTs > lDailyTs) {
          cfg.dailyLastDate = String(remoteParsed.daily.lastDate || '');
          cfg.dailyLastResult = String(remoteParsed.daily.lastResult || '');
          cfg.dailyUpdatedAt = remoteParsed.daily.updatedAt;
        } else if (lDailyTs > rDailyTs) {
          shouldPushData = true;
        }
      } else if (cfg.dailyUpdatedAt) {
        shouldPushData = true;
      }
      if (!Array.isArray(remoteParsed) && remoteParsed.kindle && remoteParsed.kindle.email && !cfg.kindleEmail) {
        cfg.kindleEmail = String(remoteParsed.kindle.email);
      }
    }

    if (shouldPushData) {
      const cutoff = Date.now() - 30 * 86400 * 1000;
      words = words.filter(w => !w.deleted || (Date.parse(w.updatedAt || '') || Date.now()) > cutoff);

      const payload = {
        schemaVersion: 5,
        language: cfg.language,
        rulesUpdatedAt: cfg.rulesUpdatedAt || nowIso(),
        rules: buildRulesPayload(),
        kindle: {
          email: cfg.kindleEmail || DEFAULT_CFG.kindleEmail
        },
        daily: {
          lastDate: cfg.dailyLastDate || '',
          lastResult: cfg.dailyLastResult || '',
          updatedAt: cfg.dailyUpdatedAt || ''
        },
        updatedAt: nowIso(),
        wordCount: words.filter(w => !w.deleted).length,
        packed: packWords(words)
      };
      const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(cfg.gistId)}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${cfg.gistToken}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28'
        },
        body: JSON.stringify({
          files: {
            [GIST_DATA_FILE]: { content: JSON.stringify(payload) }
          }
        })
      });
      if (!res.ok) throw new Error(await formatGithubError(res));
    }

    if (cfg.promptGistId) {
      await syncPromptGist(true);
    }

    hasUnsyncedCloud = false;
    saveLocal(false);
    hydrateSettingsUI();
    renderAllViews();

    const liveCount = activeWords().length;
    const actionLabel = shouldPushData ? 'Merged & pushed' : 'Pulled & verified';
    const msg = `${actionLabel} ${liveCount} words, rules & prompt (${new Date().toLocaleTimeString()}).`;
    showGistFeedback(msg, false);
    if (!silent || shouldPushData) showToast(`${actionLabel} (${liveCount} words)`);
    return true;
  } catch (err) {
    const msg = err.message || 'Gist sync failed';
    if (!silent) {
      showGistFeedback(msg, true);
      showToast(msg);
    }
    return false;
  } finally {
    isSyncing = false;
    updateHeaderAndStats();
  }
}

function buildRulesPayload() {
  return {
    language: cfg.language,
    learningCap: cfg.learningCap,
    gradReps: cfg.gradReps,
    storyLengthWords: cfg.storyLengthWords || 250,
    promptNewCount: cfg.promptNewCount,
    promptKnownCount: cfg.promptKnownCount,
    promptTargetPct: cfg.promptTargetPct,
    promptKnownMode: cfg.promptKnownMode,
    promptTopic: cfg.promptTopic || '',
    dailyEnabled: !!cfg.dailyEnabled,
    dailyTime: cfg.dailyTime || '07:30',
    dailyCatchUp: cfg.dailyCatchUp !== false,
    timeZone: cfg.timeZone || ''
  };
}

function applyRemoteRules(r) {
  if (!r || typeof r !== 'object') return;
  const int = (v, d, lo, hi) => { const n = parseInt(v, 10); return isNaN(n) ? d : Math.min(hi, Math.max(lo, n)); };
  if (r.language) cfg.language = String(r.language);
  if (r.learningCap) cfg.learningCap = int(r.learningCap, 10, 1, 500);
  if (r.gradReps) cfg.gradReps = int(r.gradReps, 3, 1, 50);
  if (r.storyLengthWords) cfg.storyLengthWords = int(r.storyLengthWords, 250, 50, 1500);
  if (r.promptNewCount !== undefined) cfg.promptNewCount = int(r.promptNewCount, 5, 0, 20);
  if (r.promptKnownCount !== undefined) cfg.promptKnownCount = int(r.promptKnownCount, 35, 1, 200);
  if (r.promptTargetPct !== undefined) cfg.promptTargetPct = int(r.promptTargetPct, 7, 1, 30);
  if (['rotate', 'lowest', 'random'].includes(r.promptKnownMode)) cfg.promptKnownMode = r.promptKnownMode;
  if (typeof r.promptTopic === 'string') cfg.promptTopic = r.promptTopic;
  if (r.dailyEnabled !== undefined) cfg.dailyEnabled = !!r.dailyEnabled;
  if (/^\d{1,2}:\d{2}$/.test(String(r.dailyTime || ''))) cfg.dailyTime = r.dailyTime;
  if (r.dailyCatchUp !== undefined) cfg.dailyCatchUp = !!r.dailyCatchUp;
  if (typeof r.timeZone === 'string' && r.timeZone) cfg.timeZone = r.timeZone;
}

async function pullFromGist(force = false, silent = false, pushIfMissing = false, overwriteLocal = false) {
  if (!cfg.gistId || !cfg.gistToken) {
    if (!silent) showToast('Enter Gist ID & Token in Setup first');
    return false;
  }
  if (!force && (hasUnsyncedCloud || hasUnsyncedPrompt)) return requestPullFromGist();
  closePullConfirm();

  if (!overwriteLocal) {
    return await syncWithGist(silent, false);
  }

  if (isSyncing) return false;
  isSyncing = true;
  setSyncBusy('Pulling...');
  try {
    const parsed = await fetchRemoteDataGist();
    if (!parsed) {
      throw new Error('No LexiMeter data found in Gist yet.');
    }
    const list = extractWordListFromStore(parsed);
    if (!Array.isArray(list)) throw new Error('Invalid JSON structure in Gist');
    words = normalizeWordList(list);
    if (refillLearningQueueFromDontKnow().length) hasUnsyncedCloud = true;
    if (parsed.rules) {
      applyRemoteRules(parsed.rules);
      cfg.rulesUpdatedAt = parsed.rulesUpdatedAt || parsed.updatedAt || cfg.rulesUpdatedAt;
    }
    if (parsed.daily && typeof parsed.daily === 'object') {
      cfg.dailyLastDate = String(parsed.daily.lastDate || '');
      cfg.dailyLastResult = String(parsed.daily.lastResult || '');
      cfg.dailyUpdatedAt = parsed.daily.updatedAt || '';
    }
    hasUnsyncedCloud = false;
    hasUnsyncedPrompt = false;
    if (cfg.promptGistId) await syncPromptGist(true);
    saveLocal(false);
    hydrateSettingsUI();
    renderAllViews();
    showGistFeedback(`Replaced local cache with ${activeWords().length} words from Gist.`, false);
    showToast(`Loaded ${activeWords().length} words from Gist`);
    return true;
  } catch (err) {
    showGistFeedback(err.message || 'Pull failed', true);
    showToast(err.message || 'Pull failed');
    return false;
  } finally {
    isSyncing = false;
    updateHeaderAndStats();
  }
}

function setSyncBusy(label) {
  const btnText = document.getElementById('syncBtnText');
  if (btnText) btnText.textContent = label;
  const floatText = document.getElementById('floatingSyncText');
  const floatIcon = document.getElementById('floatingSyncIcon');
  const floatDot = document.getElementById('floatingSyncDot');
  if (floatText) floatText.textContent = label;
  if (floatIcon) floatIcon.classList.add('spinning');
  if (floatDot) floatDot.className = 'dot dot-busy';
}
