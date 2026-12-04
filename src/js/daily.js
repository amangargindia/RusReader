// LexiMeter: Daily auto-delivery scheduler, headless runner entry point and GitHub workflow generator.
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
  if (cfg.gistId && cfg.gistToken) await syncWithGist(true, false);
  checkDailyDelivery();
}

async function waitForSyncIdle(maxMs = 90000) {
  const t0 = Date.now();
  while (isSyncing && Date.now() - t0 < maxMs) {
    await new Promise(r => setTimeout(r, 250));
  }
}

async function syncForDaily() {
  if (!(cfg.gistId && cfg.gistToken)) return true;
  await waitForSyncIdle();
  return await syncWithGist(true, false);
}

async function runDailyDelivery(opts = {}) {
  if (dailyRunning || isGenerating) return { ok: false, busy: true, message: 'Busy: a story is already being generated' };
  dailyRunning = true;
  const today = todayStr();
  const hasGist = !!(cfg.gistId && cfg.gistToken);
  const prevDate = cfg.dailyLastDate;
  let claimed = false;
  const log = m => { if (opts.headless) console.log('[daily]', m); };
  try {
    if (opts.headless && !hasGist) throw new Error('Headless run needs the Gist ID and GitHub token');
    log('Syncing with Gist...');
    if (hasGist && !(await syncForDaily())) throw new Error('Could not sync with Gist (needed to prevent double delivery)');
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
    const res = await generateStoryDirect(false, { forceEmail: true });
    if (!res.ok) throw new Error(res.message || 'Story generation failed');
    if (!res.emailed) throw new Error(`Story generated but Kindle email failed: ${res.message || ''}`);

    const stamp = new Date().toTimeString().slice(0, 5);
    cfg.dailyLastResult = `${today} ${stamp}: sent "${res.title}"${opts.headless ? ' (GitHub cron)' : ''}`;
    cfg.dailyUpdatedAt = nowIso();
    saveLocal(true);
    log('Pushing tallies to Gist...');
    if (hasGist && !(await syncForDaily())) throw new Error('Story sent, but the final Gist sync failed (stats are saved on this device)');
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

function buildDailyWorkflowYml() {
  const [h, m] = parseDailyTime();
  const offsetMin = -new Date().getTimezoneOffset();
  const utcMin = (((h * 60 + m - offsetMin) % 1440) + 1440) % 1440;
  const uh = Math.floor(utcMin / 60);
  const um = utcMin % 60;
  let tz = 'UTC';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (_) {}
  const hhmm = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  const script = [
    "import { chromium } from 'playwright';",
    'const env = process.env;',
    'const overrides = {};',
    'if (env.GIST_ID) overrides.gistId = env.GIST_ID;',
    'if (env.VAULT_PIN) overrides.__vaultPin = env.VAULT_PIN;',
    'if (env.GIST_TOKEN) overrides.gistToken = env.GIST_TOKEN;',
    'if (env.OPENAI_API_KEY) overrides.llmKey = env.OPENAI_API_KEY;',
    'if (env.KINDLE_WEBHOOK_URL) overrides.kindleWebhookUrl = env.KINDLE_WEBHOOK_URL;',
    'const browser = await chromium.launch();',
    "const context = await browser.newContext({ timezoneId: env.APP_TZ || 'UTC' });",
    'await context.addInitScript(o => { window.__LEXI_HEADLESS = true; window.__LEXI_OVERRIDES = o; }, overrides);',
    'const page = await context.newPage();',
    "page.on('console', m => console.log('[app]', m.text()));",
    "page.on('pageerror', e => console.log('[app error]', e.message));",
    "const url = new URL(env.APP_URL || 'https://amangargindia.github.io/RusReader/');",
    "url.searchParams.set('daily', String(Date.now()));",
    "await page.goto(url.toString(), { waitUntil: 'load', timeout: 60000 });",
    "await page.waitForFunction(() => typeof window.runDailyDelivery === 'function', null, { timeout: 30000 });",
    "const result = await page.evaluate(force => window.runDailyDelivery({ headless: true, force }), env.FORCE === 'true');",
    "console.log('Result: ' + JSON.stringify(result));",
    'await browser.close();',
    'process.exit(result && result.ok ? 0 : 1);'
  ];
  const lines = [
    `# LexiMeter daily Kindle delivery (generated ${todayStr()})`,
    `# Delivers at ${hhmm} ${tz}  =  ${String(uh).padStart(2, '0')}:${String(um).padStart(2, '0')} UTC  (GitHub may start scheduled runs 5-30 min late)`,
    '# 1. Save this file in your RusReader repo as  .github/workflows/daily_kindle.yml',
    '# 2. REQUIRED repo secrets (Settings > Secrets and variables > Actions > New repository secret):',
    '#    EITHER  VAULT_PIN  (your vault PIN: unlocks the encrypted keys built into the site)',
    '#    OR      GIST_TOKEN, OPENAI_API_KEY, KINDLE_WEBHOOK_URL   (these override the vault)',
    '# 3. Actions tab > "LexiMeter Daily Kindle Story" > Run workflow, to test it once.',
    '# It skips automatically if a story was already delivered today from any device.',
    'name: LexiMeter Daily Kindle Story',
    'on:',
    '  schedule:',
    `    - cron: '${um} ${uh} * * *'`,
    '  workflow_dispatch:',
    '    inputs:',
    '      force:',
    "        description: 'Send even if a story was already delivered today'",
    '        type: boolean',
    '        default: false',
    'permissions:',
    '  contents: read',
    'concurrency:',
    '  group: leximeter-daily',
    '  cancel-in-progress: false',
    'jobs:',
    '  deliver:',
    '    runs-on: ubuntu-latest',
    '    timeout-minutes: 20',
    '    steps:',
    '      - uses: actions/setup-node@v4',
    '        with:',
    "          node-version: '20'",
    '      - name: Install headless Chromium',
    '        run: |',
    '          npm init -y > /dev/null',
    '          npm install playwright@1 > /dev/null',
    '          npx playwright install --with-deps chromium',
    '      - name: Write runner',
    '        run: |',
    "          cat > run_daily.mjs <<'EOF'",
    ...script.map(l => '          ' + l),
    '          EOF',
    '      - name: Generate story, email Kindle, sync Gist',
    '        env:',
    `          APP_URL: '${APP_URL}'`,
    `          APP_TZ: '${tz}'`,
    `          GIST_ID: '${cfg.gistId || ''}'`,
    '          VAULT_PIN: ${{ secrets.VAULT_PIN }}',
    '          GIST_TOKEN: ${{ secrets.GIST_TOKEN }}',
    '          OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}',
    '          KINDLE_WEBHOOK_URL: ${{ secrets.KINDLE_WEBHOOK_URL }}',
    '          FORCE: ${{ github.event.inputs.force }}',
    '        run: node run_daily.mjs'
  ];
  return lines.join('\n') + '\n';
}

function downloadDailyWorkflowYml() {
  const yml = buildDailyWorkflowYml();
  const blob = new Blob([yml], { type: 'text/yaml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'daily_kindle.yml';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  showToast('daily_kindle.yml downloaded: add it to .github/workflows/ in RusReader');
}
