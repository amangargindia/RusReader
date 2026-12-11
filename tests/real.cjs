// REAL-API test: generates real stories with the real OpenAI API (it costs real tokens, so it is NOT part of npm test).
// The page runs with the real vocab sheet (data/russian_10000.csv) and the owner's real word statuses and settings
// (snapshot below, from the Supabase "data" doc). Only api.openai.com is let through, via the session's HTTPS proxy;
// Supabase sync and the Kindle webhook stay blocked, so the cloud data is never touched.
// The API key is never in the repo: the network proxy injects it (or set OPENAI_API_KEY for a local run).
//
// Usage: node tests/real.cjs [stories=3] [outDir]      → prints per-call token / cache stats and a quality summary,
//        writes report.json and story-N.txt (+ story-N-proofread.txt: the proofreader's reply) to outDir (default: a temp dir).
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require('playwright');

const N_STORIES = Math.max(1, parseInt(process.argv[2], 10) || 3);
const OUT = path.resolve(process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), 'leximeter-real-')));
fs.mkdirSync(OUT, { recursive: true });
const ROOT = path.join(__dirname, '..');
const ORIGIN = 'http://leximeter.test/';

// Owner's state on 2026-12-04 (Supabase leximeter_docs "data"): ranks 1–105 are sorted, everything else is new
const REAL = {
  learningRanks: [25, 32, 46, 48, 58, 71, 76, 85, 88, 93],
  dontKnowRanks: [94, 97, 103],
  sortedUpTo: 105,
  rules: { learningCap: 10, llmEffort: 'low', storyLengthWords: 250, promptNewCount: 5, promptKnownCount: 35,
    promptKnownMode: 'rotate', promptTargetPct: 7, vocabLimit: 1000, gradReps: 3 }
};

function serveLocal(route) {
  const url = route.request().url();
  if (!url.startsWith(ORIGIN)) return false;
  const rel = decodeURIComponent(new URL(url).pathname.slice(1));
  const file = path.join(ROOT, rel || 'settings.html');
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { route.fulfill({ status: 404, body: '' }); return true; }
  const type = file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.csv') ? 'text/csv; charset=utf-8' : 'application/octet-stream';
  route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file) });
  return true;
}

// Which kind of call this was, from its request body
function callKind(body) {
  const sys = typeof body.messages[0].content === 'string' ? body.messages[0].content : JSON.stringify(body.messages[0].content);
  if (/morphology/.test(sys)) return 'judge';
  const last = body.messages[body.messages.length - 1].content;
  const lastText = typeof last === 'string' ? last : JSON.stringify(last);
  if (/^PROOFREAD\./.test(lastText)) return 'proofread';
  if (body.messages.length > 2 && /@@ REPLACE/.test(lastText)) return 'repair';
  if (body.messages.length > 2) return 'continue';
  if (/IMPORTANT: /.test(lastText)) return 'retry';
  return 'story';
}

(async () => {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  const opts = proxy ? { proxy: { server: proxy } } : {};
  let browser;
  try { browser = await chromium.launch(opts); } catch (e) {
    browser = await chromium.launch(Object.assign({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'] }, opts));
  }
  const ctx = await browser.newContext({ ignoreHTTPSErrors: false });
  const key = process.env.OPENAI_API_KEY || 'proxy-injected';
  await ctx.addInitScript(k => { window.__LEXI_OVERRIDES = k; }, { llmKey: key, gistToken: '', kindleWebhookUrl: '', vocabLimit: REAL.rules.vocabLimit });

  const calls = [];
  let story = 0;
  const proofReplies = {};   // story → the proofreader's raw reply (saved as story-N-proofread.txt)
  await ctx.route('**/*', async route => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    if (serveLocal(route)) return;
    if (url.startsWith('https://api.openai.com/')) {
      const body = JSON.parse(req.postData());
      const t0 = Date.now();
      const res = await route.fetch({ timeout: 900000 });   // a story call can take minutes
      const json = await res.json().catch(() => null);
      if (callKind(body) === 'proofread' && json && json.choices) proofReplies[story] = (proofReplies[story] || '') + json.choices[0].message.content + '\n';
      const u = (json && json.usage) || {};
      const pd = u.prompt_tokens_details || {}, cd = u.completion_tokens_details || {};
      calls.push({ story, kind: callKind(body), status: res.status(), ms: Date.now() - t0,
        prompt: u.prompt_tokens || 0, cached: pd.cached_tokens || 0, write: pd.cache_write_tokens || 0,
        output: u.completion_tokens || 0, reasoning: cd.reasoning_tokens || 0,
        cacheParams: { key: body.prompt_cache_key || null, retention: body.prompt_cache_retention || null, options: body.prompt_cache_options || null },
        error: json && json.error ? json.error.message : null });
      return route.fulfill({ response: res, json: json || undefined });
    }
    return route.fulfill({ status: 404, body: '' });   // Supabase, Kindle webhook, everything else: blocked
  });

  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(ORIGIN + 'settings.html');
  await page.waitForFunction(() => typeof planPromptSession === 'function' && !isSyncing, null, { timeout: 30000 });

  // Real vocab sheet + real statuses + real settings
  const setup = await page.evaluate(async real => {
    await applyBundledVocab();
    const today = todayStr();
    const learn = new Set(real.learningRanks), dk = new Set(real.dontKnowRanks);
    words.forEach(w => {
      if (!w.rank || w.rank > real.sortedUpTo) return;
      if (learn.has(w.rank)) { w.status = 'learning'; w.learningStartedAt = today; w.reps = 1; w.interval = 1; }
      else if (dk.has(w.rank)) { w.status = 'dont_know'; w.queuedAt = new Date().toISOString(); }
      else { w.status = 'known'; w.graduatedAt = today; w.firstKnownAt = today; w.reps = 3; w.interval = 7; }
    });
    Object.assign(cfg, real.rules, { language: 'Russian', customStylePrompt: DEFAULT_STYLE_PROMPT, autoEmailKindle: false });
    document.getElementById('inpNewCount').value = real.rules.promptNewCount;
    document.getElementById('inpKnownCount').value = real.rules.promptKnownCount;
    document.getElementById('inpTargetPct').value = real.rules.promptTargetPct;
    document.getElementById('inpKnownMode').value = real.rules.promptKnownMode;
    document.getElementById('inpTopic').value = '';
    saveLocal(false);
    const live = activeWords();
    const count = s => live.filter(w => w.status === s).length;
    return { words: live.length, known: count('known'), learning: count('learning'), dontKnow: count('dont_know'), model: cfg.llmModel, url: cfg.llmUrl };
  }, REAL);
  console.log('SETUP', JSON.stringify(setup));

  const stories = [];
  for (story = 1; story <= N_STORIES; story++) {
    // Between stories a learning word graduates (as in real use): the known list grows at its end
    if (story > 1) {
      const g = await page.evaluate(() => {
        const w = activeWords().find(x => x.status === 'learning');
        if (!w) return null;
        w.status = 'known'; w.firstKnownAt = todayStr(); w.graduatedAt = todayStr(); touchWord(w); saveLocal(false);
        return w.word;
      });
      console.log(`  (graduated "${g}" before story ${story})`);
    }
    const t0 = Date.now();
    const res = await page.evaluate(() => generateStoryDirect(false, { forceEmail: false }));
    const info = await page.evaluate(() => {
      const learn = lastGeneratedLearningObjs || [];
      const hits = countLearningHits(extractTargetOnlyText(lastGeneratedStory || ''), learn);
      const v = lastVocabCheck;
      return {
        title: lastGeneratedTitle, status: document.getElementById('storyDeliveryStatus').textContent,
        learning: learn.map(w => ({ word: w.word, hits: hits[w.id] || 0 })),
        offList: v ? v.offList.map(r => r.lemma || r.form) : null, offRate: v ? v.rate : null, undeclared: v ? v.undeclared.length : null,
        body: lastGeneratedStory, prompt: (document.getElementById('promptText') || {}).value || ''
      };
    });
    const mine = calls.filter(c => c.story === story);
    const sum = k => mine.reduce((a, c) => a + c[k], 0);
    const s = { n: story, ok: res.ok, message: res.message, words: res.words, seconds: Math.round((Date.now() - t0) / 1000),
      calls: mine.map(c => c.kind).join(' → '), prompt: sum('prompt'), cached: sum('cached'), write: sum('write'), output: sum('output'), reasoning: sum('reasoning'),
      title: info.title, status: info.status, learning: info.learning, offList: info.offList, offRate: info.offRate, undeclared: info.undeclared };
    stories.push(s);
    fs.writeFileSync(path.join(OUT, `story-${story}.txt`), `# ${info.title}\n\n${info.body}\n`);
    if (proofReplies[story]) fs.writeFileSync(path.join(OUT, `story-${story}-proofread.txt`), proofReplies[story]);
    console.log(`STORY ${story}: ${res.ok ? 'ok' : 'FAILED ' + res.message} • ${res.words} words • ${s.seconds}s • calls: ${s.calls}`);
    console.log(`  status: ${info.status}`);
    console.log(`  learning hits: ${info.learning.map(w => `${w.word}×${w.hits}`).join(', ')}`);
    console.log(`  off-list: ${info.offList ? `${info.offList.length} (${info.offRate}%), ${info.undeclared} undeclared: ${info.offList.slice(0, 15).join(', ')}` : 'n/a'}`);
  }

  console.log('\nCALLS (tokens)  story kind       prompt  cached   write  output  reasoning  ms');
  calls.forEach(c => console.log(`  ${String(c.story).padStart(2)}  ${c.kind.padEnd(9)} ${String(c.prompt).padStart(7)} ${String(c.cached).padStart(7)} ${String(c.write).padStart(7)} ${String(c.output).padStart(7)} ${String(c.reasoning).padStart(9)}  ${c.ms}${c.error ? '  ERROR ' + c.error : ''}`));
  const tot = k => calls.reduce((a, c) => a + c[k], 0);
  const P = tot('prompt'), C = tot('cached'), W = tot('write'), O = tot('output');
  // gpt-6-luna list prices per 1M tokens (OpenAI pricing page, 2026-12-04): input 0.10, cached 0.01, 30m write 0.125, output 0.50
  const cost = ((P - C - W) * 0.10 + C * 0.01 + W * 0.125 + O * 0.50) / 1e6;
  const noCache = (P * 0.10 + O * 0.50) / 1e6;
  console.log(`\nTOTAL ${calls.length} calls • input ${P} (cached ${C} = ${P ? Math.round(100 * C / P) : 0}%, written ${W}) • output ${O} • ≈ $${cost.toFixed(4)} (without caching ≈ $${noCache.toFixed(4)})`);
  if (errors.length) console.log('PAGE ERRORS', errors);
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ setup, stories, calls, cost, noCache }, null, 2));
  console.log('OUT', OUT);
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
