// End-to-end test with a synthetic 10,000-word CSV. OpenAI, the Supabase sync function and the Kindle webhook are mocked:
// nothing leaves the machine. Usage: node tests/e2e.cjs [path/to/page.html]
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leximeter-e2e-'));
// Served from a mocked http origin so the page can fetch the bundled vocab sheet (data/russian_10000.csv)
const ROOT = path.join(__dirname, '..');
const PAGE_FILE = path.resolve(process.argv[2] || path.join(ROOT, 'settings.html'));
const ORIGIN = 'http://leximeter.test/';
const APP = ORIGIN + 'settings.html';
function serveLocal(route) {
  const url = route.request().url();
  if (!url.startsWith(ORIGIN)) return false;
  const rel = decodeURIComponent(new URL(url).pathname.slice(1));
  const file = rel === 'settings.html' ? PAGE_FILE : path.join(ROOT, rel);
  if (!file.startsWith(ROOT) || !fs.existsSync(file)) { route.fulfill({ status: 404, body: '' }); return true; }
  const type = file.endsWith('.html') ? 'text/html; charset=utf-8' : file.endsWith('.csv') ? 'text/csv; charset=utf-8' : 'application/octet-stream';
  route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file) });
  return true;
}

// ---- synthetic 10,000-word CSV, with a banner row, quoted commas, Google-Sheets style name
const cyr = 'абвгдежзиклмнопрстуфхцчшщэюя';
function fakeWord(i) {
  let s = '', n = i + 7;
  for (let k = 0; k < 6; k++) { s += cyr[n % cyr.length]; n = Math.floor(n / cyr.length) + k * 3 + 1; }
  return s + cyr[i % 5];
}
const rows = ['10,000 Most Common Russian Words,,,', 'Rank,Russian,English,Part of Speech'];
const posL = ['noun', 'verb', 'adj', 'adv'];
const seen = new Set();
for (let i = 1; i <= 10000; i++) {
  let w = fakeWord(i); while (seen.has(w)) w += 'а'; seen.add(w);
  rows.push(`${i},${w},"meaning ${i}, also sense ${i % 7}",${posL[i % 4]}`);
}
const csvPath = path.join(DIR, '10,000 most common russian words_2.csv');
fs.writeFileSync(csvPath, rows.join('\r\n'));

(async () => {
  const browser = await require('./launch.cjs')();
  const ctx = await browser.newContext({ acceptDownloads: true });
  // Keys are never in the source: inject dummy ones (all endpoints below are mocked)
  const TEST_KEYS = { llmKey: 'sk-test', gistToken: 'test-token-0123456789abcdef', kindleWebhookUrl: 'https://cloud.activepieces.com/api/v1/webhooks/test', vocabLimit: 0 };
  await ctx.addInitScript(k => { window.__LEXI_OVERRIDES = k; }, TEST_KEYS);
  // In-memory stand-in for the leximeter-sync edge function: GET ?doc=, POST {doc, content, baseUpdatedAt} (compare-and-set)
  const cloud = { docs: {}, writes: 0, beforeWrite: null, stories: [], events: new Map() };
  let stampN = 0;
  const cloudHandler = (req, readOnly) => {
    if (req.headers()['x-lexi-token'] !== TEST_KEYS.gistToken) return { status: 401, body: { error: 'bad token' } };
    if (req.method() === 'GET') {
      const docName = new URL(req.url()).searchParams.get('doc');
      if (docName === 'events') return { status: 200, body: { content: [...cloud.events.values()] } };
      const d = cloud.docs[docName];
      return { status: 200, body: { content: d ? d.content : null, updatedAt: d ? d.updatedAt : null } };
    }
    if (readOnly) return { status: 200, body: {} };
    const b = JSON.parse(req.postData());
    if (b.doc === 'events') {
      b.content.forEach(e => { if (!cloud.events.has(e.id)) cloud.events.set(e.id, e); });
      return { status: 200, body: { saved: b.content.length } };
    }
    if (b.doc === 'story') {
      if (!cloud.stories.some(x => x.clientId === b.content.clientId)) cloud.stories.push(b.content);
      return { status: 200, body: { id: cloud.stories.length } };
    }
    if (cloud.beforeWrite) { const f = cloud.beforeWrite; cloud.beforeWrite = null; f(); }
    const cur = cloud.docs[b.doc];
    if ((cur ? cur.updatedAt : null) !== (b.baseUpdatedAt || null)) return { status: 409, body: { conflict: true } };
    const updatedAt = `2026-01-01T00:00:${String(++stampN).padStart(2, '0')}.000001+00:00`;
    cloud.docs[b.doc] = { content: b.content, updatedAt };
    cloud.writes++;
    return { status: 200, body: { updatedAt } };
  };
  const cloudData = () => cloud.docs.data && cloud.docs.data.content;
  const webhookCalls = [];
  const llmPrompts = [];
  const external = new Set();

  await ctx.route('**/*', async route => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    if (serveLocal(route)) return;
    external.add(new URL(url).host);
    if (url.includes('leximeter-sync')) {
      const r = cloudHandler(req, false);
      return route.fulfill({ status: r.status, contentType: 'application/json', body: JSON.stringify(r.body) });
    }
    if (url.includes('openai.com')) {
      const body = JSON.parse(req.postData());
      const txt = c => (typeof c === 'string' ? c : (c || []).map(b => b.text).join(''));   // content may be cache-breakpoint blocks
      if (/morphology/.test(txt(body.messages[0].content))) {   // off-list judge: every form is its own unlisted word
        const results = txt(body.messages[1].content).split('\n').map(l => l.match(/^(\d+)\. (\S+) — /)).filter(Boolean)
          .map(m => ({ n: Number(m[1]), form: m[2], lemma: m[2], kind: 'word', meaning: 'm' }));
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results }) } }] }) });
      }
      const prompt = txt(body.messages[1].content);
      llmPrompts.push(prompt);
      const learn = (prompt.match(/LEARNING WORDS —[^\n]*\n([^\n]*)/) || [])[1] || '';
      const known = (prompt.match(/KNOWN WORDS —[^\n]*\n([^\n]*)/) || [])[1] || '';
      const lw = learn.split(/,\s*(?![^()]*\))/).map(x => x.replace(/\s*\(.*$/, '').trim()).filter(Boolean);
      const kw = known.split(',').map(x => x.trim()).filter(Boolean);
      const blocks = [];
      for (let i = 0; i < 40; i++) {
        const l = lw.length ? lw[i % lw.length] : 'дом';
        const k1 = kw[(2 * i) % kw.length], k2 = kw[(2 * i + 1) % kw.length];
        blocks.push(`Я вижу [[${l}]] и ${k1} и ${k2} утром сегодня.\nEN: I see the ${l} and things this morning.\nGR: "вижу" is first person singular present of "видеть".`);
      }
      const content = `# Тестовая история\n\n${blocks.join('\n\n')}\n\n## Grammar Summary\n- Accusative: direct objects after "вижу".\n- Aspect: "вижу" is imperfective present.`;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content } }], usage: { total_tokens: 1234 } }) });
    }
    if (url.includes('activepieces.com')) {
      webhookCalls.push(JSON.parse(req.postData()));
      return route.fulfill({ status: 200, body: 'ok' });
    }
    return route.fulfill({ status: 404, body: '' });
  });

  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(APP);
  await page.waitForTimeout(800);
  await page.waitForFunction(() => !isSyncing, null, { timeout: 30000 });

  // ---- 0. First sync against an empty cloud: the bundled vocab sheet replaces the demo list and is pushed
  const boot = await page.evaluate(() => {
    const w = liveWords().find(x => x.word === 'слышать');
    return { n: liveWords().length, active: activeWords().length, limit: vocabLimit(), version: cfg.vocabVersion,
      sample: w && [w.rank, w.word, w.headword, w.meaning, w.exampleSentence].join(' | ') };
  });
  console.log('BUNDLED VOCAB', JSON.stringify(boot), 'cloud bundledVocab', cloudData() && cloudData().bundledVocab, 'rows', cloudData() && cloudData().packed.rows.length);
  if (boot.n < 9000 || !cloudData() || cloudData().bundledVocab !== boot.version || !/слышать\/у-/.test(boot.sample || '')) {
    console.log('FAIL bundled vocab bootstrap'); process.exitCode = 1;
  }

  // ---- 1. Load a 10k sheet (banner row, quoted commas) through the same parser as the bundled vocab sheet
  let t0 = Date.now();
  await page.evaluate(async text => {
    words = buildWordsFromVocabCsv(text);
    cfg.vocabVersion = `v${Date.now().toString(36)}`;
    saveLocal(true);
    renderAllViews();
    await waitForSyncIdle();
    await syncWithCloud(true, true);
  }, fs.readFileSync(csvPath, 'utf8'));
  await page.waitForFunction(() => activeWords().length >= 10000, null, { timeout: 30000 });
  console.log('IMPORT ms', Date.now() - t0);
  const afterImport = await page.evaluate(() => ({
    n: activeWords().length,
    sample: activeWords().find(w => w.rank === 2),
    lsWordsChars: (flushLocalSave(), localStorage.getItem('leximeter_words_v5').length)
  }));
  console.log('AFTER IMPORT', afterImport.n, 'localStorage chars', afterImport.lsWordsChars, JSON.stringify(afterImport.sample));
  await page.waitForTimeout(500);
  console.log('CLOUD words', cloudData() && cloudData().packed.rows.length, 'vocabVersion', cloudData() && cloudData().vocabVersion);
  if (!cloudData() || cloudData().packed.rows.length !== 10000 || !cloudData().vocabVersion) { console.log('FAIL cloud push after replace import'); process.exitCode = 1; }

  // ---- Another device saves between our read and our write: the 409 must trigger re-read + merge, losing nothing
  const conflict = await page.evaluate(async () => {
    const w = activeWords().find(x => x.rank === 5); w.meaning = 'local edit'; touchWord(w); saveLocal(true); return w.id;
  });
  cloud.beforeWrite = () => {
    const c = JSON.parse(JSON.stringify(cloudData()));
    const k = c.packed.k, iWord = k.indexOf('rank'), iMeaning = k.indexOf('meaning'), iUpd = k.indexOf('updatedAt');
    const row = c.packed.rows.find(r => r[iWord] === 7);
    row[iMeaning] = 'edited on other device'; row[iUpd] = new Date(Date.now() + 5000).toISOString();
    cloud.docs.data = { content: c, updatedAt: 'other-device-stamp' };
  };
  const conflictOk = await page.evaluate(() => syncWithCloud(true));
  const conflictRes = await page.evaluate(() => ({ r5: activeWords().find(x => x.rank === 5).meaning, r7: activeWords().find(x => x.rank === 7).meaning, n: activeWords().length }));
  const cloudRows = cloudData().packed;
  const cloudR5 = cloudRows.rows.find(r => r[cloudRows.k.indexOf('rank')] === 5)[cloudRows.k.indexOf('meaning')];
  console.log('CONFLICT MERGE', conflictOk, JSON.stringify(conflictRes), 'cloud #5:', cloudR5);
  if (!conflictOk || conflictRes.r5 !== 'local edit' || conflictRes.r7 !== 'edited on other device' || cloudR5 !== 'local edit' || conflictRes.n !== 10000) {
    console.log('FAIL conflict merge'); process.exitCode = 1;
  }

  // ---- Vocab limit: only the top N untouched words are in play; raising it brings the rest back
  const lim = await page.evaluate(async () => {
    const w = activeWords().find(x => x.rank === 3000); w.status = 'known'; touchWord(w);
    await saveVocabLimit(1000);
    const at1000 = { n: activeWords().length, keptKnown: !!activeWords().find(x => x.rank === 3000), sortLeft: document.getElementById('sortRemaining').textContent };
    await saveVocabLimit(0);
    return { at1000, all: activeWords().length, info: document.getElementById('vocabLimitInfo').textContent };
  });
  console.log('VOCAB LIMIT', JSON.stringify(lim), 'cloud rules.vocabLimit', cloudData().rules.vocabLimit);
  if (!lim.at1000 || lim.at1000.n !== 1001 || !lim.at1000.keptKnown || lim.all !== 10000) { console.log('FAIL vocab limit'); process.exitCode = 1; }

  // ---- search perf
  t0 = Date.now();
  await page.evaluate(() => { switchTab('sort'); document.getElementById('listSearch').value = 'meaning 99'; resetListPageAndRender(); });
  console.log('SEARCH ms', Date.now() - t0, await page.evaluate(() => document.getElementById('listCountTag').textContent));

  // ---- 2. make 400 known, then generate stories and check rotation
  await page.evaluate(() => {
    const today = todayStr();
    activeWords().slice(0, 400).forEach(w => { w.status = 'known'; w.reps = 3; w.interval = 7; w.nextReview = addDays(today, 7); touchWord(w); });
    saveLocal(true);
    switchTab('prompt');
    document.getElementById('inpNewCount').value = 3;
    document.getElementById('inpKnownCount').value = 40;
    savePromptPrefs();
  });
  const batches = [];
  for (let i = 0; i < 4; i++) {
    const r = await page.evaluate(() => generateStoryDirect(false));
    batches.push(await page.evaluate(() => lastPromptBatch.knownIds.slice()));
    console.log('GEN', i, JSON.stringify(r), 'learning', await page.evaluate(() => lastGeneratedLearningObjs.map(w => `${w.word}${w.isNew ? '*' : ''}:${w.hits}`).join(' ')));
  }
  const overlap = (a, b) => a.filter(x => b.includes(x)).length;
  console.log('KNOWN OVERLAP between consecutive stories:', overlap(batches[0], batches[1]), overlap(batches[1], batches[2]), overlap(batches[2], batches[3]));
  const stats = await page.evaluate(() => {
    const learning = activeWords().filter(w => w.status === 'learning');
    const sent = activeWords().filter(w => w.priorityCount > 0);
    return { learning: learning.map(w => `${w.word} stories=${w.learnStoryUses} hits=${w.learnHits} since=${w.learningStartedAt}`),
      sentCount: sent.length, maxPriority: Math.max(...sent.map(w => w.priorityCount)), sampleSent: JSON.stringify(sent[0]) };
  });
  console.log('STATS', JSON.stringify(stats, null, 1));

  // ---- the story's word counts reach the cloud on their own (no Sync tap)
  await page.waitForTimeout(2500);
  await page.waitForFunction(() => !isSyncing && !hasUnsyncedCloud, null, { timeout: 30000 }).catch(() => {});
  const cloudUses = (() => {
    const p = cloudData() && cloudData().packed;
    if (!p) return 0;
    const i = p.k.indexOf('storyUses');
    return p.rows.filter(r => r[i] > 0).length;
  })();
  console.log('AUTO-SYNC words with story uses in the cloud', cloudUses);
  if (!cloudUses) { console.log('FAIL story word counts were not auto-synced'); process.exitCode = 1; }
  console.log('WEBHOOK calls', webhookCalls.length, 'filename', webhookCalls[0] && webhookCalls[0].filename);

  // ---- EPUB content
  const epub = await page.evaluate(() => {
    const pkg = buildEpubPackage(lastGeneratedTitle, lastGeneratedStory, lastGeneratedLearningObjs, true, lastGeneratedKnownObjs);
    const x = pkg.chapterXhtml;
    return { intended: x.includes('Intended New &amp; Learning Words'), link: (x.match(/amangargindia\.github\.io\/RusReader/g) || []).length,
      newTag: x.includes('new-tag'), used: (x.match(/used \d+× in this story/g) || []).length, known: x.includes('Known Words Used'),
      valid: new DOMParser().parseFromString(x, 'application/xhtml+xml').getElementsByTagName('parsererror').length === 0,
      tail: x.slice(x.indexOf('intended-section') - 20, x.indexOf('intended-section') + 700) };
  });
  console.log('EPUB', JSON.stringify(epub, null, 1));

  // ---- story view & cover screenshot
  await page.setViewportSize({ width: 600, height: 1400 });
  await page.evaluate(() => document.getElementById('coverPreviewDetails').open = true);
  const coverUrl = await page.evaluate(() => document.getElementById('coverPreviewImg').src);
  fs.writeFileSync(path.join(DIR, 'cover.jpg'), Buffer.from(coverUrl.split(',')[1], 'base64'));
  // cover with 14 words incl. long meanings
  const cover2 = await page.evaluate(() => generateKindleCoverJpeg('Длинное название истории про утро в городе', activeWords().slice(400, 414).map((w, i) => ({ ...w, meaning: i % 3 ? w.meaning : 'a much longer translation that has to wrap onto a second line nicely', isNew: i < 3 })), todayStr()).dataUrl);
  fs.writeFileSync(path.join(DIR, 'cover14.jpg'), Buffer.from(cover2.split(',')[1], 'base64'));
  const storyEl = await page.$('#storyOutputCard');
  await storyEl.screenshot({ path: path.join(DIR, 'story.png') });

  // ---- copy prompt -> paste path records usage once
  const pasteRes = await page.evaluate(() => {
    generateCopyPrompt(false);
    const b = lastPromptBatch;
    const l = words.find(w => w.id === b.learningIds[0]);
    const before = l.learnStoryUses;
    document.getElementById('manualStoryInput').value = `# Paste\n\nЯ вижу [[${l.word}]] и [[${l.word}]].\nEN: x\nGR: y`;
    loadManualStoryToEpub();
    const mid = l.learnStoryUses, hits = l.learnHits;
    loadManualStoryToEpub();
    return { before, mid, after: l.learnStoryUses, hits };
  });
  console.log('PASTE usage', JSON.stringify(pasteRes));

  // ---- 3. daily delivery: due now, runs once, second check skips
  const before = webhookCalls.length;
  const daily = await page.evaluate(async () => {
    const d = new Date(Date.now() - 5 * 60000);
    document.getElementById('cfgDailyEnabled').checked = true;
    document.getElementById('cfgDailyTime').value = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    await saveDailySettings();
    await new Promise(r => setTimeout(r, 300));
    while (dailyRunning) await new Promise(r => setTimeout(r, 200));
    const r2 = await runDailyDelivery({});
    return { status: document.getElementById('dailyStatusText').textContent, lastDate: cfg.dailyLastDate, second: r2 };
  });
  console.log('DAILY', JSON.stringify(daily), 'new webhook calls:', webhookCalls.length - before, 'cloud daily:', JSON.stringify(cloudData().daily));

  // ---- headless runner in a fresh browser context (like GitHub Actions) — must skip, already sent today
  const ctx2 = await browser.newContext();
  await ctx2.route('**/*', r => ctx.routes ? r.continue() : r.continue());
  await ctx2.unroute('**/*');
  await ctx2.route('**/*', async route => {
    const url = route.request().url();
    if (url.startsWith('file:')) return route.continue();
    if (serveLocal(route)) return;
    if (url.includes('leximeter-sync')) {
      const r = cloudHandler(route.request(), true);
      return route.fulfill({ status: r.status, contentType: 'application/json', body: JSON.stringify(r.body) });
    }
    return route.fulfill({ status: 200, body: '{}' });
  });
  await ctx2.addInitScript(o => { window.__LEXI_HEADLESS = true; window.__LEXI_OVERRIDES = o; }, TEST_KEYS);
  const p2 = await ctx2.newPage();
  await p2.goto(APP);
  const headless = await p2.evaluate(() => runDailyDelivery({ headless: true }));
  const sched = await p2.evaluate(() => dailyScheduleCheck());
  console.log('SCHEDULE CHECK', JSON.stringify(sched));
  if (!sched.ok || sched.due || !sched.enabled) { console.log('FAIL schedule check (already sent today, must not be due)'); process.exitCode = 1; }
  console.log('HEADLESS', JSON.stringify(headless), 'words', await p2.evaluate(() => activeWords().length));

  // ---- A device that still has an old word list adopts a list another device replaced (no old words merged back)
  const ctx3 = await browser.newContext();
  await ctx3.route('**/*', async route => {
    const url = route.request().url();
    if (url.startsWith('file:')) return route.continue();
    if (serveLocal(route)) return;
    if (url.includes('leximeter-sync')) {
      const r = cloudHandler(route.request(), true);
      return route.fulfill({ status: r.status, contentType: 'application/json', body: JSON.stringify(r.body) });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  await ctx3.addInitScript(o => { window.__LEXI_OVERRIDES = o; }, TEST_KEYS);
  const p3 = await ctx3.newPage();
  await p3.goto(APP);
  const adopt = await p3.evaluate(async () => {
    await waitForSyncIdle();
    words = normalizeWordList([{ word: 'староеслово', meaning: 'old list word', status: 'known', updatedAt: new Date(Date.now() + 9e6).toISOString() }]);
    cfg.vocabVersion = '';
    const ok = await syncWithCloud(true);
    return { ok, n: liveWords().length, old: !!liveWords().find(w => w.word === 'староеслово'), version: cfg.vocabVersion };
  });
  console.log('ADOPT replaced list', JSON.stringify(adopt));
  if (adopt.old || adopt.n !== 10000 || adopt.version !== cloudData().vocabVersion) { console.log('FAIL adopt replaced list'); process.exitCode = 1; }

  // ---- 4. export full CSV backup
  const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportCsvBackup())]);
  const exp = path.join(DIR, 'export.csv'); await dl.saveAs(exp);
  console.log('EXPORT header', fs.readFileSync(exp, 'utf8').split('\n')[0]);
  // ---- self test
  await page.evaluate(() => runSelfTest());
  console.log('SELFTEST', await page.evaluate(() => document.getElementById('selfTestOutput').innerText.split('\n')[0]));
  console.log('PAGE ERRORS', errors);
  // ---- usage scan over the full 10k list stays fast
  const scanMs = await page.evaluate(() => {
    const t = performance.now();
    recordStoryUsage(liveWords().slice(0, 300).map(w => w.word).join(' '), [], []);
    return Math.round(performance.now() - t);
  });
  console.log('USAGE SCAN ms (10k words, 300-token story)', scanMs);
  if (scanMs > 1500) { console.log('FAIL usage scan too slow'); process.exitCode = 1; }

  // ---- story history: every generated / daily / pasted story reached the cloud, linked to its word ids
  const hist = cloud.stories.map(x => ({ source: x.source, learn: x.learningWords.length, ids: x.learningWords.every(w => w.id && w.word), blocks: x.blocks.length, summary: x.grammarSummary.length, prompt: x.prompt.length > 100,
    vocab: !!(x.vocabCheck && x.vocabCheck.tokens > 0 && Array.isArray(x.vocabCheck.offList)) }));
  console.log('HISTORY', JSON.stringify(hist));
  const outboxLeft = await page.evaluate(() => loadStoryOutbox().length);
  if (!hist.length || !hist.some(h => h.source === 'daily') || !hist.some(h => h.source === 'pasted') ||
      !hist.every(h => h.ids && h.blocks > 0 && h.vocab) || !hist.filter(h => h.source !== 'pasted').every(h => h.summary === 2 && h.prompt) || outboxLeft) {
    console.log('FAIL story history', outboxLeft); process.exitCode = 1;
  }
  console.log('EXTERNAL hosts (all mocked)', [...external]);
  await browser.close();
})();
