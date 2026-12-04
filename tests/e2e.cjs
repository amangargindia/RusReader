// End-to-end test with a synthetic 10,000-word CSV. OpenAI, GitHub Gist and the Kindle webhook are mocked:
// nothing leaves the machine. Usage: node tests/e2e.cjs [path/to/page.html]
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const os = require('os');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'leximeter-e2e-'));
const APP = 'file://' + path.resolve(process.argv[2] || path.join(__dirname, '..', 'index.html'));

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
const utf16Path = path.join(DIR, 'utf16 list.csv');
fs.writeFileSync(utf16Path, Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(rows.slice(1, 200).join('\n').replace(/,/g, '\t'), 'utf16le')]));

(async () => {
  const browser = await require('./launch.cjs')();
  const ctx = await browser.newContext({ acceptDownloads: true });
  // Keys are never in the source: inject dummy ones (all endpoints below are mocked)
  const TEST_KEYS = { llmKey: 'sk-test', gistToken: 'test-token', kindleWebhookUrl: 'https://cloud.activepieces.com/api/v1/webhooks/test' };
  await ctx.addInitScript(k => { window.__LEXI_OVERRIDES = k; }, TEST_KEYS);
  const gist = { data: null, prompt: null, files: {} };
  const webhookCalls = [];
  const llmPrompts = [];
  const external = new Set();

  await ctx.route('**/*', async route => {
    const req = route.request();
    const url = req.url();
    if (url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:')) return route.continue();
    external.add(new URL(url).host);
    if (url.includes('api.github.com/gists/')) {
      const isPrompt = url.includes('4ae4602f');
      if (req.method() === 'PATCH') {
        const body = JSON.parse(req.postData());
        for (const [name, f] of Object.entries(body.files)) {
          if (isPrompt) gist.prompt = { name, content: f.content };
          else { gist.files[name] = f.content; if (name === 'leximeter_data_v5.json') gist.data = f.content; }
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      }
      const files = {};
      if (isPrompt && gist.prompt) files[gist.prompt.name] = { content: gist.prompt.content };
      if (!isPrompt) Object.keys(gist.files).forEach(n => { files[n] = { content: gist.files[n] }; });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ files }) });
    }
    if (url.includes('openai.com')) {
      const body = JSON.parse(req.postData());
      const prompt = body.messages[1].content;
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
      const content = `# Тестовая история\n\n${blocks.join('\n\n')}`;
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

  // ---- 1. CSV import (10k, banner row, quoted commas)
  await page.evaluate(() => switchTab('setup'));
  let t0 = Date.now();
  await page.setInputFiles('#csvFileInput', csvPath);
  await page.waitForFunction(() => !document.getElementById('csvMapperBox').classList.contains('hidden'));
  const mapper = await page.evaluate(() => ({
    summary: document.getElementById('csvRowSummary').textContent,
    header: document.getElementById('chkCsvHeader').checked,
    word: document.getElementById('csvColWord').value, meaning: document.getElementById('csvColMeaning').value,
    pos: document.getElementById('csvColPos').value, rank: document.getElementById('csvColRank').value,
    status: document.getElementById('csvParseStatus').textContent, btn: document.getElementById('csvConfirmBtn').textContent,
    preview: document.getElementById('csvPreviewRows').innerText.slice(0, 200)
  }));
  console.log('MAPPER', JSON.stringify(mapper));
  await page.click('#csvConfirmBtn');
  await page.waitForFunction(() => activeWords().length >= 10000, null, { timeout: 30000 });
  console.log('IMPORT ms', Date.now() - t0);
  const afterImport = await page.evaluate(() => ({
    n: activeWords().length,
    sample: activeWords().find(w => w.rank === 2),
    lsWordsChars: localStorage.getItem('leximeter_words_v5').length,
    gistChars: 0
  }));
  console.log('AFTER IMPORT', afterImport.n, 'localStorage chars', afterImport.lsWordsChars, JSON.stringify(afterImport.sample));
  await page.waitForTimeout(500);
  console.log('GIST data chars', gist.data && gist.data.length, 'parsed words', gist.data && JSON.parse(gist.data).packed.rows.length, 'files', Object.keys(gist.files).join(','));

  // ---- An old app version (still cached on another device) writes the legacy file: its newer edit must merge in
  const legacyWord = await page.evaluate(() => { const w = activeWords().find(x => x.rank === 7); return { ...w }; });
  gist.files['leximeter_data.json'] = JSON.stringify({ schema: 4, updatedAt: new Date().toISOString(),
    words: [{ ...legacyWord, status: 'dont_know', queuedAt: new Date().toISOString(), meaning: 'edited on old device', updatedAt: new Date(Date.now() + 5000).toISOString() }] });
  await page.evaluate(() => syncWithGist(true));
  const legacyRes = await page.evaluate(() => { const w = activeWords().find(x => x.rank === 7); return { meaning: w.meaning, status: w.status, n: activeWords().length }; });
  console.log('LEGACY MERGE', JSON.stringify(legacyRes), 'v5 file updated:', JSON.parse(gist.files['leximeter_data_v5.json']).packed.rows.length);
  if (legacyRes.meaning !== 'edited on old device' || legacyRes.n !== 10000) { console.log('FAIL legacy merge'); process.exitCode = 1; }

  // ---- UTF-16 tab file
  await page.setInputFiles('#csvFileInput', utf16Path);
  await page.waitForTimeout(300);
  console.log('UTF16', await page.evaluate(() => document.getElementById('csvRowSummary').textContent + ' | ' + document.getElementById('csvPreviewRows').innerText.split('\n')[0]));
  await page.evaluate(() => cancelCsvImport());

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
  console.log('DAILY', JSON.stringify(daily), 'new webhook calls:', webhookCalls.length - before, 'gist daily:', JSON.stringify(JSON.parse(gist.data).daily));

  // ---- headless runner in a fresh browser context (like GitHub Actions) — must skip, already sent today
  const ctx2 = await browser.newContext();
  await ctx2.route('**/*', r => ctx.routes ? r.continue() : r.continue());
  await ctx2.unroute('**/*');
  await ctx2.route('**/*', async route => {
    const url = route.request().url();
    if (url.startsWith('file:')) return route.continue();
    if (url.includes('api.github.com/gists/') && route.request().method() === 'GET') {
      const isPrompt = url.includes('4ae4602f');
      const files = {}; if (!isPrompt) Object.keys(gist.files).forEach(n => { files[n] = { content: gist.files[n] }; });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ files }) });
    }
    return route.fulfill({ status: 200, body: '{}' });
  });
  await ctx2.addInitScript(o => { window.__LEXI_HEADLESS = true; window.__LEXI_OVERRIDES = o; }, TEST_KEYS);
  const p2 = await ctx2.newPage();
  await p2.goto(APP);
  const headless = await p2.evaluate(() => runDailyDelivery({ headless: true }));
  console.log('HEADLESS', JSON.stringify(headless), 'words', await p2.evaluate(() => activeWords().length));

  // ---- 4. export full CSV & re-import restores stats
  const [dl] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => exportCsvBackup())]);
  const exp = path.join(DIR, 'export.csv'); await dl.saveAs(exp);
  console.log('EXPORT header', fs.readFileSync(exp, 'utf8').split('\n')[0]);
  const restored = await page.evaluate(() => { const s = activeWords().filter(w => w.priorityCount > 0).length; return s; });
  await page.evaluate(() => { localStorage.clear(); words = createDemoWords(); saveLocal(false); switchTab('setup'); });
  await page.setInputFiles('#csvFileInput', exp);
  await page.waitForTimeout(500);
  console.log('REIMPORT summary', await page.evaluate(() => document.getElementById('csvRowSummary').textContent));
  await page.evaluate(() => { document.getElementById('csvImportMode').value = 'replace'; });
  await page.click('#csvConfirmBtn');
  await page.waitForTimeout(800);
  console.log('REIMPORT priority words', restored, '->', await page.evaluate(() => activeWords().filter(w => w.priorityCount > 0).length),
    'learning stats', await page.evaluate(() => activeWords().filter(w => w.learnStoryUses > 0).length));

  // ---- self test
  await page.evaluate(() => runSelfTest());
  console.log('SELFTEST', await page.evaluate(() => document.getElementById('selfTestOutput').innerText.split('\n')[0]));
  console.log('PAGE ERRORS', errors);
  console.log('EXTERNAL hosts (all mocked)', [...external]);
  await browser.close();
})();
