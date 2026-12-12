// Run by .github/workflows/daily_kindle.yml (every 15 minutes, and on demand when the reader asks for more):
// keeps the reader's buffer of ready stories full. It opens the live settings page in a headless browser, unlocks
// the key vault with the VAULT_PIN secret, and calls the app's own refillReaderBuffer(). So the story prompt, smart
// rotation, usage counts, repair and proofread are exactly the app's. The page's lemmatiser is wired to
// tools/lemmatise.py (pymorphy3) here, so every story gets a real form -> dictionary word table, and its
// comprehension is checked word by word against your word list before it is kept (readergen.js).
//
// Env: VAULT_PIN (required) • OPENAI_API_KEY (optional: overrides the vault's OpenAI key) •
//      APP_URL (default: the live settings page) • MAX_NEW (most stories made in one run, default: buffer size) •
//      LEXI_TEST_ROUTES (tests only: a module whose handle(route) mocks the network)
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const env = process.env;
const HERE = dirname(fileURLToPath(import.meta.url));
const APP_URL = env.APP_URL || 'https://amangargindia.github.io/RusReader/settings.html';
if (!env.VAULT_PIN) {
  console.log('VAULT_PIN secret is not set: nothing to do.');
  process.exit(0);
}

// ---- pymorphy3 lemmatiser: one long-lived python process, JSON lines -------------------------------------
function startLemmatiser() {
  const py = spawn(env.PYTHON || 'python3', [join(HERE, 'lemmatise.py'), 'serve'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = [];
  let buf = '';
  py.stdout.setEncoding('utf8');
  py.stdout.on('data', chunk => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const w = waiting.shift();
      if (w) { try { w.resolve(JSON.parse(line)); } catch (e) { w.resolve({ ok: false, error: String(e) }); } }
    }
  });
  py.on('exit', code => { while (waiting.length) waiting.shift().resolve({ ok: false, error: `lemmatiser exited (${code})` }); });
  const ask = msg => new Promise(resolve => { waiting.push({ resolve }); py.stdin.write(JSON.stringify(msg) + '\n'); });
  return { ask, stop: () => { try { py.stdin.end(); py.kill(); } catch (_) {} } };
}

let browser;
try {
  browser = await chromium.launch({ channel: 'chrome' });   // Chrome is preinstalled on GitHub's ubuntu runners
} catch (_) {
  browser = await chromium.launch();
}

let lem = null;
let exitCode = 0;
try {
  const context = await browser.newContext();
  const overrides = { __vaultPin: env.VAULT_PIN, __runId: env.GITHUB_RUN_ID || '' };
  if (env.OPENAI_API_KEY) overrides.llmKey = env.OPENAI_API_KEY;
  await context.addInitScript(o => {
    window.__LEXI_HEADLESS = true;
    window.__LEXI_RUN_ID = o.__runId || '';   // the GitHub run: the Kindle matches its progress to this run
    window.__LEXI_NO_AUTOSYNC = true;   // this run syncs explicitly
    window.__LEXI_OVERRIDES = o;
    window.__lexiLemmatise = req => window.__lexiLemmatiseNode(req);
  }, overrides);
  // Tests only (tests/generator.cjs): route every request through a mock module instead of the network
  if (env.LEXI_TEST_ROUTES) {
    const mod = await import(env.LEXI_TEST_ROUTES);
    await context.route('**/*', (mod.default || mod).handle);
  }
  const page = await context.newPage();
  page.on('console', m => console.log('[app]', m.text()));
  page.on('pageerror', e => console.log('[app error]', e.message));
  await page.exposeFunction('__lexiLemmatiseNode', req => (lem ? lem.ask({ cmd: 'annotate', forms: req.forms || [], caps: req.caps || [] }) : { ok: false, error: 'lemmatiser not started' }));
  const url = new URL(APP_URL);
  url.searchParams.set('stories', String(Date.now()));   // bypass the Pages cache
  await page.goto(url.toString(), { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => typeof window.refillReaderBuffer === 'function', null, { timeout: 30000 });

  // Sync first, then teach the lemmatiser your current word list (custom words added while reading included)
  const pre = await page.evaluate(async () => {
    if (typeof jobStage === 'function') setTimeout(() => jobStage('Unlocking your keys and syncing your words'), 0);
    if (!cloudReady()) return { ok: false, message: 'No sync key: the VAULT_PIN secret did not unlock the vault' };
    await waitForSyncIdle();
    if (!(await syncWithCloud(true, false))) return { ok: false, message: 'Could not sync with the cloud' };
    await syncReaderDoc();
    const want = Math.max(1, Math.min(10, parseInt(cfg.readerBuffer, 10) || 4));
    const unread = readerUnread();
    return { ok: true, want, ready: unread.length, needsLemmas: unread.filter(s => s.src !== 'pymorphy3').length,
      words: liveWords().map(w => ({ w: w.word, h: w.headword || '' })) };
  });
  if (!pre.ok) throw new Error(pre.message);
  console.log(`Buffer: ${pre.ready}/${pre.want} ready, ${pre.needsLemmas} to re-annotate, ${pre.words.length} words in your list`);
  if (pre.ready >= pre.want && !pre.needsLemmas) {
    console.log('Buffer is full: nothing to do.');
  } else {
    lem = startLemmatiser();
    await page.evaluate(n => jobStage(`Loading your ${n} words into the word checker`), pre.words.length);
    const loaded = await lem.ask({ cmd: 'words', words: pre.words });
    if (!loaded.ok) throw new Error(`Lemmatiser failed to start: ${loaded.error}`);
    console.log(`pymorphy3 ready: ${loaded.lemmas} dictionary words`);
    const maxNew = parseInt(env.MAX_NEW, 10) || pre.want;
    const result = await page.evaluate(o => window.refillReaderBuffer(o), { maxNew });
    console.log('Result: ' + JSON.stringify(result));
    if (!result || !result.ok) exitCode = 1;
    await page.evaluate(r => jobStageEnd(r && r.ok ? `Finished: ${r.made} new ${r.made === 1 ? 'story' : 'stories'}, ${r.ready} ready` : 'Stopped: ' + ((r && r.message) || 'unknown problem')), result).catch(() => {});
  }
  await context.close();
} catch (err) {
  console.log('Failed: ' + ((err && err.message) || err));
  exitCode = 1;
} finally {
  if (lem) lem.stop();
}
await browser.close();
process.exit(exitCode);
