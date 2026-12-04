// LexiMeter: Daily auto-delivery scheduler and the entry points the GitHub cron job (headless browser) calls.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function parseDailyTime() {
  const m = String(cfg.dailyTime || '07:30').match(/^(\d{1,2}):(\d{2})/);
  const h = m ? Math.min(23, parseInt(m[1], 10)) : 7;
  const mi = m ? Math.min(59, parseInt(m[2], 10)) : 30;
  return [h, mi];
}

function isDailyDueNow() {
  if (!cfg.dailyEnabled) return false;
  if (cfg.dailyLastDate === todayStr()) return false;
  const [h, m] = parseDailyTime();
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const sched = h * 60 + m;
  if (nowMin < sched) return false;
  if (!cfg.dailyCatchUp && nowMin - sched > 20) return false;
  return true;
}

function renderDailyStatus() {
  const pill = document.getElementById('dailyStatusPill');
  const txt = document.getElementById('dailyStatusText');
  if (!pill || !txt) return;
  const today = todayStr();
  const [h, m] = parseDailyTime();
  const timeLabel = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  if (!cfg.dailyEnabled) {
    pill.textContent = 'Off';
    pill.className = 'pill pill-zinc';
  } else if (cfg.dailyLastDate === today) {
    pill.textContent = 'Sent today';
    pill.className = 'pill pill-emerald';
  } else {
    pill.textContent = `Daily ${timeLabel}`;
    pill.className = 'pill pill-amber';
  }
  const next = !cfg.dailyEnabled ? 'Daily delivery is off.'
    : cfg.dailyLastDate === today ? `Next delivery: tomorrow at ${timeLabel}.`
    : `Next delivery: today at ${timeLabel}${isDailyDueNow() ? ' (due now)' : ''}.`;
  txt.textContent = `${next}${cfg.dailyLastResult ? ` Last run: ${cfg.dailyLastResult}` : ''}`;
}

async function saveDailySettings() {
  cfg.dailyEnabled = document.getElementById('cfgDailyEnabled').checked;
  cfg.dailyTime = document.getElementById('cfgDailyTime').value || '07:30';
  cfg.dailyCatchUp = document.getElementById('cfgDailyCatchUp').checked;
  try { cfg.timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) {}
  cfg.rulesUpdatedAt = nowIso();
  saveLocal(true);
  renderDailyStatus();
  showToast(cfg.dailyEnabled ? `Daily delivery set for ${cfg.dailyTime}` : 'Daily delivery switched off');
  if (cloudReady()) await syncWithCloud(true, false);
  checkDailyDelivery();
}

async function waitForSyncIdle(maxMs = 90000) {
  const t0 = Date.now();
  while (isSyncing && Date.now() - t0 < maxMs) {
    await new Promise(r => setTimeout(r, 250));
  }
}

async function syncForDaily() {
  if (!(cloudReady())) return true;
  await waitForSyncIdle();
  return await syncWithCloud(true, false);
}

async function runDailyDelivery(opts = {}) {
  if (dailyRunning || isGenerating) return { ok: false, busy: true, message: 'Busy: a story is already being generated' };
  dailyRunning = true;
  const today = todayStr();
  const hasGist = cloudReady();
  const prevDate = cfg.dailyLastDate;
  let claimed = false;
  const log = m => { if (opts.headless) console.log('[daily]', m); };
  try {
    if (opts.headless && !hasGist) throw new Error('Headless run needs the sync key: set the VAULT_PIN secret');
    log('Syncing with the cloud...');
    if (hasGist && !(await syncForDaily())) throw new Error('Could not sync with the cloud (needed to prevent double delivery)');
    log(`Words loaded: ${activeWords().length}`);
    if (opts.headless && !cfg.dailyEnabled && !opts.force) {
      return { ok: true, skipped: true, message: 'Daily delivery is switched off in the app' };
    }
    if (!opts.force && cfg.dailyLastDate === today) {
      return { ok: true, skipped: true, message: `Already delivered today (${today})` };
    }
    if (!cfg.llmKey) throw new Error('No LLM API key configured');
    if (!hasKindleEmailConfigured()) throw new Error('Kindle delivery (webhook / Brevo) is not configured');

    // Claim today first so no other device or the GitHub cron sends a second story
    cfg.dailyLastDate = today;
    cfg.dailyUpdatedAt = nowIso();
    cfg.dailyLastResult = `${today}: generating...`;
    claimed = true;
    saveLocal(true);
    await syncForDaily();

    log('Generating story...');
    const res = await generateStoryDirect(false, { forceEmail: true, source: 'daily' });
    if (!res.ok) throw new Error(res.message || 'Story generation failed');
    if (!res.emailed) throw new Error(`Story generated but Kindle email failed: ${res.message || ''}`);

    const stamp = new Date().toTimeString().slice(0, 5);
    cfg.dailyLastResult = `${today} ${stamp}: sent "${res.title}"${opts.headless ? ' (GitHub cron)' : ''}`;
    cfg.dailyUpdatedAt = nowIso();
    saveLocal(true);
    log('Pushing tallies to the cloud...');
    if (hasGist && !(await syncForDaily())) throw new Error('Story sent, but the final cloud sync failed (stats are saved on this device)');
    showToast('Daily story delivered to Kindle');
    return { ok: true, message: cfg.dailyLastResult };
  } catch (err) {
    const msg = (err && err.message) || String(err);
    if (claimed && cfg.dailyLastResult.endsWith('generating...')) {
      cfg.dailyLastDate = prevDate === today ? '' : prevDate;   // release the claim so it can retry
    }
    cfg.dailyLastResult = `${today}: FAILED: ${msg}`;
    if (claimed) cfg.dailyUpdatedAt = nowIso();
    saveLocal(claimed);
    if (claimed && hasGist) { try { await syncForDaily(); } catch (_) {} }
    showToast(`Daily delivery failed: ${msg}`);
    return { ok: false, message: msg };
  } finally {
    dailyRunning = false;
    renderDailyStatus();
  }
}

async function runDailyNowManual() {
  const btn = document.getElementById('dailyRunNowBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Running...'; }
  const res = await runDailyDelivery({ force: true });
  if (btn) { btn.disabled = false; btn.textContent = 'Run Daily Delivery Now'; }
  if (res.ok) showToast(res.message || 'Delivered');
}

async function checkDailyDelivery() {
  renderDailyStatus();
  if (typeof window !== 'undefined' && window.__LEXI_HEADLESS) return;
  if (dailyRunning || isGenerating || Date.now() < dailyRetryAfter) return;
  if (!isDailyDueNow()) return;
  const res = await runDailyDelivery({});
  if (!res.ok) dailyRetryAfter = Date.now() + (res.busy ? 2 : 15) * 60000;
}

// Clock in the delivery time zone (the one saved with the schedule), whatever zone this browser runs in
function zonedNow(tz) {
  try {
    const parts = {};
    new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date()).forEach(p => { parts[p.type] = p.value; });
    return { date: `${parts.year}-${parts.month}-${parts.day}`, min: (parseInt(parts.hour, 10) % 24) * 60 + parseInt(parts.minute, 10) };
  } catch (_) {
    return null;
  }
}

// Called by the GitHub job (.github/workflows/daily_kindle.yml) every 15 minutes: syncs, then says whether
// today's story is due in the schedule's time zone. GitHub runs late, so a missed time is always caught up.
async function dailyScheduleCheck() {
  if (!cloudReady()) return { ok: false, message: 'No sync key: the VAULT_PIN secret did not unlock the vault' };
  await waitForSyncIdle();
  if (!(await syncWithCloud(true, false))) return { ok: false, message: 'Could not sync with the cloud' };
  const timeZone = cfg.timeZone || 'UTC';
  const now = zonedNow(timeZone);
  const [h, m] = parseDailyTime();
  const due = !!(cfg.dailyEnabled && now && cfg.dailyLastDate !== now.date && now.min >= h * 60 + m);
  return { ok: true, due, timeZone, enabled: !!cfg.dailyEnabled, time: cfg.dailyTime, lastDate: cfg.dailyLastDate, today: now && now.date };
}
