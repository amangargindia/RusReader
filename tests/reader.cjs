// Reader page tests (index.html): story shows at once, underline statuses, tap → popup + status cycle, every form of a
// word changes together, "not this word" corrections, auto-Known on page turn (and its switch), pagination that fits
// the screen, the words page, finishing a story, cloud sync of words + reader doc (with a write conflict), the prompt
// document never touched, and old-browser mode (fetch / Promise / Map / Set removed). The cloud is mocked.
// Usage: node tests/reader.cjs
const fs = require('fs');
const path = require('path');
const launch = require('./launch.cjs');

const ROOT = path.join(__dirname, '..');
const ORIGIN = 'http://reader.test/';
let failed = 0;
const ok = (cond, label, extra) => { console.log(`${cond ? '✓' : '✗'} ${label}${extra !== undefined ? ' — ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : ''}`); if (!cond) failed++; };

// ---- test data -----------------------------------------------------------------------------------------
const T0 = '2026-12-01T00:00:00.000Z';
const W = (id, word, status, meaning, extra) => Object.assign({ id, word, status, meaning, rank: Number(id.slice(1)), createdAt: '2026-12-01', updatedAt: T0 }, extra || {});
const WORDS = [
  W('w1', 'я', 'known', 'I'), W('w2', 'видеть', 'known', 'to see'), W('w3', 'книга', 'new', 'book'),
  W('w4', 'стать', 'known', 'to become'), W('w5', 'сталь', 'new', 'steel'), W('w6', 'дом', 'learning', 'house', { learningStartedAt: '2026-12-01', nextReview: '2026-12-01' }),
  W('w7', 'кот', 'dont_know', 'cat', { queuedAt: '2026-12-02T00:00:00.000Z' }), W('w8', 'большой', 'new', 'big'), W('w9', 'идти', 'known', 'to go'),
  W('w10', 'и', 'known', 'and'), W('w11', 'в', 'known', 'in'), W('w12', 'мы', 'known', 'we'), W('w13', 'он', 'known', 'he'),
  W('w14', 'день', 'new', 'day'), W('w15', 'город', 'new', 'city'), W('w16', 'утро', 'known', 'morning')
];
const sent = (ru, en) => ({ ru, en, gr: 'note' });
const story1 = {
  id: 'st-one', createdAt: '2026-12-10T00:00:00.000Z', title: 'Книга Анны', src: 'pymorphy3',
  s: [sent('Анна видит книгу.', 'Anna sees a book.'), sent('Мы стали читать книги.', 'We started to read books.'), sent('Он идёт в большой дом.', 'He goes into a big house.')]
    .concat(Array.from({ length: 36 }, (_, i) => sent(i % 2 ? 'Утром мы видим город и дом.' : 'Мы идём в город, и день большой.', 'filler'))),
  f: { 'анна': ['анна'], 'видит': ['видеть'], 'книгу': ['книга'], 'мы': ['мы'], 'стали': ['стать', 'сталь'], 'читать': ['читать'], 'книги': ['книга'],
    'он': ['он'], 'идет': ['идти'], 'в': ['в'], 'большой': ['большой'], 'дом': ['дом'], 'утром': ['утро'], 'видим': ['видеть'], 'город': ['город'],
    'и': ['и'], 'идем': ['идти'], 'день': ['день'] },
  n: ['анна'], g: { 'читать': 'to read' }, learn: ['w6'], sum: ['Accusative: книгу'], rev: '2026-12-10T00:00:00.000Z'
};
const story2 = { id: 'st-two', createdAt: '2026-12-10T01:00:00.000Z', title: 'Второй рассказ', src: 'pymorphy3', s: [sent('Я вижу кота.', 'I see a cat.')],
  f: { 'я': ['я'], 'вижу': ['видеть'], 'кота': ['кот'] }, n: [], g: {}, learn: [], sum: [], rev: '' };

function freshCloud() {
  return {
    data: { content: { schemaVersion: 6, vocabVersion: 'v-test', bundledVocab: 'ru10k-2026-12-04', rulesUpdatedAt: T0,
      rules: { learningCap: 10, gradReps: 3, vocabLimit: 0, readerBuffer: 4, readerTarget: 95, readerAutoKnown: true }, words: WORDS }, updatedAt: '2026-12-10T00:00:00.000Z' },
    prompt: { content: { editableStylePrompt: 'Style', updatedAt: T0 }, updatedAt: '2026-12-10T00:00:00.000Z' },
    reader: { content: { schema: 1, updatedAt: T0, stories: [story1, story2], done: {}, fix: {} }, updatedAt: '2026-12-10T00:00:00.000Z' },
    posts: { data: 0, prompt: 0, reader: 0 }, events: [], conflictOnce: null
  };
}

function cloudRoute(cloud) {
  return (route) => {
    const req = route.request();
    const url = req.url();
    const reply = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'GET') {
      const doc = new URL(url).searchParams.get('doc');
      if (!cloud[doc]) return reply(400, { error: 'Unknown doc' });
      return reply(200, { content: cloud[doc].content, updatedAt: cloud[doc].updatedAt });
    }
    const body = JSON.parse(req.postData());
    if (body.doc === 'events') { cloud.events.push(...body.content); return reply(200, { saved: body.content.length }); }
    if (body.doc === 'story') return reply(200, { id: 1 });
    if (body.doc === 'refill') { cloud.dispatches = (cloud.dispatches || 0) + 1; cloud.dispatchBody = '{"inputs":{"refill":"true"}}'; return reply(200, { ok: true, status: 204, using: 'server' }); }
    const d = cloud[body.doc];
    cloud.posts[body.doc]++;
    if (cloud.conflictOnce === body.doc) {   // another device writes first: a story arrives in between
      cloud.conflictOnce = null;
      d.content = JSON.parse(JSON.stringify(d.content));
      d.content.stories.push({ id: 'st-three', createdAt: '2026-12-10T02:00:00.000Z', title: 'Третий', src: 'pymorphy3', s: [sent('Мы видим дом.', 'We see the house.')], f: {}, n: [], g: {} });
      d.updatedAt = new Date(Date.parse(d.updatedAt) + 1000).toISOString();
      return reply(409, { conflict: true });
    }
    if ((body.baseUpdatedAt || null) !== (d.updatedAt || null)) return reply(409, { conflict: true });
    d.content = body.content;
    d.updatedAt = new Date(Date.parse(d.updatedAt || T0) + 2000).toISOString();
    return reply(200, { updatedAt: d.updatedAt });
  };
}

async function openReader(browser, cloud, opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 600, height: 800 }, userAgent: opts.ua });
  await ctx.addInitScript(o => {
    window.__LEXI_OVERRIDES = { gistToken: 'test-token-0123456789abcdef' };
    if (o.oldMode) {
      const keep = { Map: window.Map, Set: window.Set };
      ['fetch', 'Promise', 'Map', 'Set', 'TextEncoder', 'TextDecoder', 'AbortController'].forEach(k => { try { delete window[k]; if (k in window) window[k] = undefined; } catch (_) {} });
      window.__removed = ['fetch', 'Promise', 'Map', 'Set'].filter(k => typeof window[k] === 'undefined');
      window.addEventListener('load', () => { window.__polyOk = typeof fetch === 'function' && typeof Promise === 'function' && new window.Map([[1, 2]]).get(1) === 2; Object.keys(keep).forEach(k => { if (!window[k]) window[k] = keep[k]; }); });
    }
  }, { oldMode: !!opts.oldMode });
  await ctx.route('**/*', route => {
    const url = route.request().url();
    if (url.includes('leximeter-sync')) return cloudRoute(cloud)(route);
    if (url.includes('api.github.com')) { cloud.dispatches = (cloud.dispatches || 0) + 1; return route.fulfill({ status: 204, body: '' }); }
    if (url.startsWith(ORIGIN)) {
      const rel = decodeURIComponent(new URL(url).pathname.slice(1)) || 'index.html';
      const file = path.join(ROOT, rel);
      if (!file.startsWith(ROOT) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ status: 200, contentType: file.endsWith('.html') ? 'text/html; charset=utf-8' : 'application/octet-stream', body: fs.readFileSync(file) });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(ORIGIN + 'index.html');
  await page.waitForFunction(() => typeof rdStory !== 'undefined' && rdStory && !readerSyncing && !isSyncing, null, { timeout: 15000 });
  await page.waitForTimeout(300);
  return { ctx, page, errors };
}

const cls = (page, f, s) => page.evaluate(([f, s]) => {
  const el = document.querySelector(`#rdPage span[data-f="${f}"]${s !== undefined ? `[data-s="${s}"]` : ''}`);
  return el ? el.className : null;
}, [f, s]);
const statusOf = (page, w) => page.evaluate(w => { const x = wordForLemma(w); return x ? x.status : null; }, w);
const tap = (page, f, s) => page.click(`#rdPage span[data-f="${f}"]${s !== undefined ? `[data-s="${s}"]` : ''}`);

(async () => {
  const browser = await launch();

  // ---- 1. Kindle-sized reader -------------------------------------------------------------------------
  const cloud = freshCloud();
  const { ctx, page, errors } = await openReader(browser, cloud, { viewport: { width: 600, height: 800 }, ua: 'Mozilla/5.0 (X11; U; Linux armv7l like Android; en-us) AppleWebKit/531.2+ (KHTML, like Gecko) Version/5.0 Safari/533.2+ Kindle/3.0+' });
  const first = await page.evaluate(() => ({ title: document.getElementById('rdTitle').textContent, progress: document.getElementById('rdProgress').textContent,
    pages: rdPages.length, color: document.body.className, font: document.getElementById('rdPage').style.fontSize }));
  ok(first.title === 'Книга Анны', 'Opening the site shows the next story straight away', first);
  ok(/known/.test(first.progress) && /ready/.test(first.progress), 'Only a tiny progress line', first.progress);
  ok(first.color === '' && first.font === '24px', 'Kindle: no colour, large type', first);
  ok(await cls(page, 'книгу') === 'w wn' && await cls(page, 'дом', 2) === 'w wl' && await cls(page, 'видит') === 'w' && await cls(page, 'анна') === 'w wi',
    'Underlines: dotted = new, solid = learning, plain = known; names plain', [await cls(page, 'книгу'), await cls(page, 'дом', 2), await cls(page, 'видит'), await cls(page, 'анна')]);

  // Tap a new word: popup with dictionary form + meaning; it becomes learning, and so does every other form
  await tap(page, 'книгу');
  const pop1 = await page.evaluate(() => ({ cls: document.getElementById('rdPop').className, text: document.getElementById('rdPop').textContent }));
  ok(pop1.cls === 'rd-pop' && /книга/.test(pop1.text) && /book/.test(pop1.text), 'Tapping a word shows the dictionary form and translation', pop1.text.slice(0, 60));
  ok(['learning', 'dont_know'].includes(await statusOf(page, 'книга')) && await cls(page, 'книгу') === 'w wl' && await cls(page, 'книги') === 'w wl',
    'A new word becomes learning; every form of it (книгу, книги) changes together', [await statusOf(page, 'книга'), await cls(page, 'книги')]);
  await tap(page, 'книгу');
  ok(await statusOf(page, 'книга') === 'known' && await cls(page, 'книги') === 'w', 'Tapping again: learning → known');
  await tap(page, 'книгу');
  ok(await statusOf(page, 'книга') === 'new' && await cls(page, 'книги') === 'w wn', 'Again: known → new');
  await page.click('#rdPop a[data-st="learning"]');
  ok(['learning', 'dont_know'].includes(await statusOf(page, 'книга')), 'Popup buttons set the status directly');
  await page.click('#rdPop a[data-sent]');
  ok(/Anna sees a book/.test(await page.textContent('#rdPop')), 'Popup can translate the sentence');

  // Ambiguous form: "Not this word?" switches стали from стать to сталь, saved as a correction for every story
  await tap(page, 'стали');
  ok(/стать/.test(await page.textContent('#rdPop .rd-pop-h')) && /сталь/.test(await page.textContent('#rdPop .rd-alt')), 'Ambiguous form offers its other reading');
  await page.click('#rdPop a[data-alt="сталь"]');
  const fix = await page.evaluate(() => ({ head: document.querySelector('#rdPop .rd-pop-h').textContent, fix: readerDoc.fix['стали'], lemma: storyLemmaOf(rdStory, 'стали') }));
  ok(fix.lemma === 'сталь' && fix.fix && fix.fix.l === 'сталь' && /сталь/.test(fix.head), 'Correction saved per form (synced)', fix);

  // A word not in the list: tapping adds it (with the story's meaning)
  await tap(page, 'читать');
  const added = await page.evaluate(() => { const w = wordForLemma('читать'); return w && { status: w.status, meaning: w.meaning, source: w.source }; });
  ok(added && ['learning', 'dont_know'].includes(added.status) && added.meaning === 'to read' && added.source === 'custom', 'Unlisted word is added to the list when tapped', added);

  // Ignore (names etc.)
  await tap(page, 'анна');
  await page.click('#rdPop a[data-st="ignored"]');
  ok(await statusOf(page, 'анна') === 'ignored', 'Ignore marks a word as ignored');

  // Next page: untapped new words → known; tapped ones and the corrected сталь stay as they were
  const p0 = await page.evaluate(() => rdPages[0]);
  await page.click('#rdNext');
  const after = { big: await statusOf(page, 'большой'), steel: await statusOf(page, 'сталь'), book: await statusOf(page, 'книга'), page: await page.evaluate(() => rdPage) };
  ok(after.big === 'known' && after.steel === 'new' && ['learning', 'dont_know'].includes(after.book) && after.page === 1,
    'Turning the page marks the untapped new words Known (tapped ones keep their status)', { firstPage: p0, ...after });

  // Auto-Known switch off: turning the page changes nothing
  await page.evaluate(() => { cfg.readerAutoKnown = false; });
  const before2 = await page.evaluate(() => words.filter(w => w.status === 'known').length);
  await page.click('#rdNext');
  const after2 = await page.evaluate(() => words.filter(w => w.status === 'known').length);
  ok(after2 === before2, 'With the setting off, turning the page marks nothing', { before2, after2 });
  await page.evaluate(() => { cfg.readerAutoKnown = true; });

  // Pagination: several pages, each fits the screen (no scrolling)
  const fits = await page.evaluate(() => {
    const out = [];
    for (let p = 0; p < rdPages.length; p++) {
      rdPage = p; renderReader();
      out.push([document.getElementById('rdPage').offsetHeight, availableHeight(p === 0)]);
    }
    return { pages: rdPages.length, sentences: rdStory.s.length, out, covered: rdPages.map(r => r.join('-')).join(' ') };
  });
  const contiguous = await page.evaluate(() => rdPages.every((r, i) => i === 0 ? r[0] === 0 : r[0] === rdPages[i - 1][1] + 1) && rdPages[rdPages.length - 1][1] === rdStory.s.length - 1);
  ok(fits.pages >= 3 && fits.out.every(([h, a]) => h <= a + 2) && contiguous, 'Paginated to the screen: every page fits, every sentence on exactly one page', fits);

  // Words page at the end, then the next story
  await page.evaluate(() => { rdPage = rdPages.length - 1; renderReader(); });
  await page.click('#rdNext');
  const wp = await page.evaluate(() => ({ text: document.getElementById('rdPage').textContent, next: document.getElementById('rdNext').textContent }));
  ok(/Words in this story/.test(wp.text) && /книга/.test(wp.text) && /book/.test(wp.text) && /дом/.test(wp.text) && /Next story/.test(wp.next), 'Vocabulary list with translations at the end of the story', wp.text.slice(0, 120));
  cloud.conflictOnce = 'reader';   // the reader doc write meets another device's write first
  await page.click('#rdNext');
  await page.waitForTimeout(2500);
  await page.waitForFunction(() => !readerSyncing && !isSyncing, null, { timeout: 15000 });
  const fin = await page.evaluate(() => ({ title: rdStory && rdStory.title, done: !!readerDoc.done['st-one'] }));
  ok(fin.title === 'Второй рассказ' && fin.done, 'Finishing a story opens the next one', fin);

  // Cloud: reader doc merged through the conflict; words synced; events say "reader"; prompt never written
  const rc = cloud.reader.content;
  ok(rc.done && rc.done['st-one'] && rc.stories.some(s => s.id === 'st-three') && rc.fix['стали'] && rc.fix['стали'].l === 'сталь',
    'Reader doc synced; a story another device added during a conflict is kept', { done: Object.keys(rc.done || {}), ids: rc.stories.map(s => s.id) });
  const cw = (await page.evaluate(() => 0)) || (cloud.data.content.packed ? (() => {
    const k = cloud.data.content.packed.k, rows = cloud.data.content.packed.rows;
    const iw = k.indexOf('word'), is = k.indexOf('status');
    const o = {}; rows.forEach(r => { o[r[iw]] = r[is] || 'new'; }); return o;
  })() : null);
  ok(cw && cw['большой'] === 'known' && ['learning', 'dont_know'].includes(cw['книга']) && cw['анна'] === 'ignored' && ['learning', 'dont_know'].includes(cw['читать']),
    'Every change reached the cloud word list without a save button', cw && { большой: cw['большой'], книга: cw['книга'], анна: cw['анна'], читать: cw['читать'] });
  const viaReader = cloud.events.filter(e => e.via === 'reader');
  ok(viaReader.length >= 5 && viaReader.some(e => e.type === 'add'), 'Status changes are logged in the history as "reader"', viaReader.length);
  ok(cloud.posts.prompt === 0, 'The reader never writes the prompt document', cloud.posts);
  ok((cloud.dispatches || 0) >= 1, 'Running low on stories asks GitHub to refill', cloud.dispatches);
  ok(errors.length === 0, 'No page errors (Kindle size)', errors);
  await ctx.close();

  // ---- 2. Phone with colour, and old-browser mode ---------------------------------------------------------
  const cloud2 = freshCloud();
  const r2 = await openReader(browser, cloud2, { viewport: { width: 390, height: 740 }, oldMode: true });
  const o = await r2.page.evaluate(() => ({ removed: window.__removed, poly: window.__polyOk, title: document.getElementById('rdTitle').textContent, color: document.body.className }));
  await tap(r2.page, 'книгу');
  const st2 = await statusOf(r2.page, 'книга');
  ok(o.removed.length === 4 && o.poly && o.title === 'Книга Анны' && ['learning', 'dont_know'].includes(st2) && r2.errors.length === 0,
    'Old-browser mode (no fetch / Promise / Map / Set): reader loads and taps work', { ...o, st2, errors: r2.errors });
  ok(o.color === 'rd-color', 'Colour screens get colour as well as underlines');
  await r2.ctx.close();

  // ---- 3. Empty buffer and locked vault ----------------------------------------------------------------------
  const cloud3 = freshCloud();
  cloud3.reader.content.stories = [];
  const r3 = await openReader(browser, cloud3, {}).catch(e => ({ fail: e }));
  if (r3.fail) {
    // No story: rdStory stays null, so wait differently
    const ctx3 = await browser.newContext();
    await ctx3.addInitScript(() => { window.__LEXI_OVERRIDES = { gistToken: 'test-token-0123456789abcdef' }; });
    await ctx3.route('**/*', route => {
      const url = route.request().url();
      if (url.includes('leximeter-sync')) return cloudRoute(cloud3)(route);
      if (url.includes('api.github.com')) { cloud3.dispatches = (cloud3.dispatches || 0) + 1; cloud3.dispatchBody = route.request().postData(); return route.fulfill({ status: 204, body: '' }); }
      const rel = decodeURIComponent(new URL(url).pathname.slice(1)) || 'index.html';
      const file = path.join(ROOT, rel);
      return fs.existsSync(file) ? route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fs.readFileSync(file) }) : route.fulfill({ status: 404, body: '' });
    });
    const p3 = await ctx3.newPage();
    const e3 = [];
    p3.on('pageerror', e => e3.push(e.message));
    await p3.goto(ORIGIN + 'index.html');
    await p3.waitForTimeout(1500);
    const t3 = await p3.textContent('#rdPage');
    ok(/No story is ready yet/.test(t3) && e3.length === 0, 'Empty buffer: a clear message instead of an error', t3.slice(0, 80));
    // "Make a story now" asks GitHub (even if the page asked a minute ago), then opens the story when it arrives
    const before3 = cloud3.dispatches || 0;
    await p3.click('#rdPage button[data-make]');
    await p3.waitForTimeout(500);
    const w3 = await p3.textContent('#rdPage');
    ok((cloud3.dispatches || 0) === before3 + 1 && /"refill":"true"/.test(cloud3.dispatchBody || '') && /being written/.test(w3), 'Make a story now: asks GitHub and shows that it is being written', { dispatches: cloud3.dispatches, w3: w3.slice(0, 60) });
    cloud3.reader.content = JSON.parse(JSON.stringify(cloud3.reader.content));
    cloud3.reader.content.stories.push({ id: 'st-new', createdAt: '2026-12-11T02:00:00.000Z', title: 'Новая история', src: 'pymorphy3', s: [sent('Мы видим дом.', 'We see the house.')], f: {}, n: [], g: {} });
    cloud3.reader.updatedAt = new Date(Date.parse(cloud3.reader.updatedAt || T0) + 5000).toISOString();
    const got3 = await p3.evaluate(() => checkForNewStory());
    const title3 = await p3.textContent('#rdTitle');
    ok(got3 === true && title3 === 'Новая история' && e3.length === 0, 'The new story opens by itself when it arrives', { got3, title3, e3 });
    await ctx3.close();
  } else {
    ok(false, 'Empty buffer should leave no story open');
    await r3.ctx.close();
  }

  await browser.close();
  console.log(failed ? `${failed} reader check(s) FAILED` : 'All reader checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
