// Stress test for the learning history (progress.js) and the off-list check (vocabcheck.js) on the real vocab sheet.
// Simulates DAYS days of use (sorting, reviews with mixed grades, stories, periodic syncs) against an in-memory
// stand-in for the leximeter-sync edge function, then checks invariants:
//  - every word's status events replay exactly to its current status (no missed or phantom status changes)
//  - no event is lost or duplicated; daily counters match the events; milestone fields are consistent
//  - a second device gets identical stats; two devices working offline on the same day merge exactly
//  - a failed upload is retried without duplicates; stats and the off-list scan stay fast on the full list
// Usage: node tests/stress.cjs [path/to/page.html]
const fs = require('fs');
const path = require('path');
const launch = require('./launch.cjs');
const ROOT = path.join(__dirname, '..');
const PAGE_FILE = path.resolve(process.argv[2] || path.join(ROOT, 'settings.html'));
const ORIGIN = 'http://leximeter.test/';
const APP = ORIGIN + 'settings.html';
const DAYS = 60;
const START = '2027-01-01';
let failed = 0;
const ok = (cond, label, extra) => { console.log(`${cond ? '✓' : '✗'} ${label}${extra ? ' — ' + extra : ''}`); if (!cond) failed++; };

const cloud = { docs: {}, events: new Map(), stories: [], failEvents: 0, eventPosts: 0 };
let stamp = 0;
function cloudHandler(req) {
  if (req.method() === 'GET') {
    const doc = new URL(req.url()).searchParams.get('doc');
    if (doc === 'events') return { status: 200, body: { content: [...cloud.events.values()] } };
    const d = cloud.docs[doc];
    return { status: 200, body: { content: d ? d.content : null, updatedAt: d ? d.updatedAt : null } };
  }
  const b = JSON.parse(req.postData());
  if (b.doc === 'events') {
    cloud.eventPosts++;
    if (cloud.failEvents > 0) { cloud.failEvents--; return { status: 500, body: { error: 'temporary failure' } }; }
    b.content.forEach(e => { if (!cloud.events.has(e.id)) cloud.events.set(e.id, e); });
    return { status: 200, body: { saved: b.content.length } };
  }
  if (b.doc === 'story') { cloud.stories.push(b.content); return { status: 200, body: { id: cloud.stories.length } }; }
  const cur = cloud.docs[b.doc];
  if ((cur ? cur.updatedAt : null) !== (b.baseUpdatedAt || null)) return { status: 409, body: { conflict: true } };
  const updatedAt = `2027-06-01T00:00:00.${String(++stamp).padStart(6, '0')}+00:00`;
  cloud.docs[b.doc] = { content: b.content, updatedAt };
  return { status: 200, body: { updatedAt } };
}

async function newDevice(browser, label) {
  const ctx = await browser.newContext();
  await ctx.addInitScript(k => { window.__LEXI_OVERRIDES = k; window.__LEXI_NO_AUTOSYNC = true; },
    { llmKey: 'sk-test', gistToken: 'test-token-0123456789abcdef', kindleWebhookUrl: '' });
  await ctx.route('**/*', route => {
    const req = route.request(), url = req.url();
    if (url.startsWith(ORIGIN)) {
      const rel = decodeURIComponent(new URL(url).pathname.slice(1));
      const file = rel === 'settings.html' ? PAGE_FILE : path.join(ROOT, rel);
      if (!fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ status: 200, contentType: file.endsWith('.csv') ? 'text/csv' : 'text/html', body: fs.readFileSync(file) });
    }
    if (url.includes('leximeter-sync')) { const r = cloudHandler(req); return route.fulfill({ status: r.status, contentType: 'application/json', body: JSON.stringify(r.body) }); }
    if (url.includes('openai.com')) {   // off-list judge: every suspect is its own unlisted word
      const body = JSON.parse(req.postData());
      const txt = c => (typeof c === 'string' ? c : (c || []).map(b => b.text).join(''));   // content may be cache-breakpoint blocks
      const results = txt(body.messages[1].content).split('\n').map(l => l.match(/^(\d+)\. (\S+) — /)).filter(Boolean)
        .map(m => ({ n: Number(m[1]), form: m[2], lemma: m[2], kind: 'word', meaning: 'm' }));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results }) } }] }) });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(`${label}: ${e.message}`));
  await page.goto(APP);
  await page.waitForFunction(() => typeof isSyncing !== 'undefined' && !isSyncing && liveWords().length > 5000, null, { timeout: 60000 });
  // Simulated calendar: every date and timestamp the app uses comes from here
  await page.evaluate(start => {
    window.__day = start; window.__tick = 0;
    todayStr = () => window.__day;
    nowIso = () => new Date(Date.parse(`${window.__day}T08:00:00Z`) + (window.__tick++) * 7).toISOString();
  }, START);
  return page;
}

(async () => {
  const browser = await launch();
  const A = await newDevice(browser, 'A');
  const t0 = Date.now();
  let totals = { reviews: 0, again: 0, sorted: 0, stories: 0, maxLearning: 0 };

  // ---- DAYS days of use on device A
  for (let d = 0; d < DAYS; d++) {
    const day = await A.evaluate(async ({ d, start }) => {
      window.__day = addDays(start, d);
      let seed = d * 7919 + 13;
      const rnd = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
      const out = { reviews: 0, again: 0, sorted: 0, stories: 0, maxLearning: 0 };
      // Sort 8 new words: every other one "already known", the rest "do not know"
      for (let i = 0; i < 8; i++) {
        currentSortIndex = 0; isSortRevealed = true;
        sortDecision(i % 2 ? 'known' : 'learning');
        out.sorted++;
      }
      // Review up to 50 due cards
      for (let i = 0; i < 50; i++) {
        const q = getDueQueue();
        if (!q.length) break;
        currentReviewCard = q[0]; isCardFlipped = true;
        const r = rnd();
        const grade = r < 0.15 ? 'again' : (r > 0.95 && q[0].status === 'learning' ? 'graduate' : 'good');
        rateCard(grade);
        out.reviews++;
        if (grade === 'again') out.again++;
        out.maxLearning = Math.max(out.maxLearning, activeWords().filter(w => w.status === 'learning').length);
      }
      if (d % 5 === 4) {
        await recordStoryHistory({ source: 'generated', title: `День ${d}`, body: 'Я вижу дом.\nEN: I see the house.\nGR: acc.',
          learningObjs: [], knownObjs: [], vocabCheck: { tokens: 120, offListTokens: 3, rate: 2.5, offList: [] }, wordCount: 120 });
        out.stories++;
      }
      if (d % 10 === 9) await syncWithCloud(true);
      return out;
    }, { d, start: START });
    Object.keys(totals).forEach(k => { totals[k] = k === 'maxLearning' ? Math.max(totals[k], day[k]) : totals[k] + day[k]; });
  }
  await A.evaluate(() => syncWithCloud(true));
  console.log(`SIMULATED ${DAYS} days in ${Math.round((Date.now() - t0) / 1000)} s:`, JSON.stringify(totals));

  // ---- Invariants on device A
  const inv = await A.evaluate(({ days }) => {
    const bad = [];
    const today = todayStr();
    const dateOk = d => !d || (/^\d{4}-\d{2}-\d{2}$/.test(d) && d <= today);
    liveWords().forEach(w => {
      if (w.status === 'known' && !w.firstKnownAt) bad.push(`${w.word}: known without firstKnownAt`);
      if (w.status === 'learning' && !w.learningStartedAt) bad.push(`${w.word}: learning without learningStartedAt`);
      if (w.matureAt && w.maxInterval < MATURE_INTERVAL_DAYS) bad.push(`${w.word}: mature but maxInterval ${w.maxInterval}`);
      if ((w.maxInterval || 0) < (w.interval || 0)) bad.push(`${w.word}: maxInterval < interval`);
      if ((w.relapses || 0) > (w.lapses || 0)) bad.push(`${w.word}: relapses > lapses`);
      if (w.status !== 'new' && !w.statusAt && w.source !== 'demo') bad.push(`${w.word}: changed status but no statusAt`);
      ['statusAt', 'firstSeenAt', 'firstKnownAt', 'matureAt', 'lastLapseAt', 'learningStartedAt'].forEach(k => { if (!dateOk(w[k])) bad.push(`${w.word}: bad ${k} ${w[k]}`); });
    });
    const t = performance.now();
    const stats = computeProgressStats();
    const statsMs = Math.round(performance.now() - t);
    const t2 = performance.now();
    switchTab('stats');
    const renderMs = Math.round(performance.now() - t2);
    const words = liveWords().filter(w => w.status !== 'new').map(w => ({ id: w.id, status: w.status, firstKnownAt: w.firstKnownAt, matureAt: w.matureAt, relapses: w.relapses }));
    return { bad: bad.slice(0, 10), nBad: bad.length, stats, statsMs, renderMs, outbox: eventOutbox.length, words,
      act: activityByDay(), mature: liveWords().filter(w => w.matureAt).length };
  }, { days: DAYS });
  ok(inv.nBad === 0, `Milestone fields consistent on every word (${inv.words.length} words touched)`, inv.bad.join('; '));
  ok(totals.maxLearning <= 10, 'Learning cap never exceeded during the simulation', `max ${totals.maxLearning}`);
  ok(inv.stats.streak.current === DAYS && inv.stats.streak.best === DAYS && inv.stats.streak.activeDays === DAYS, `Streak is ${DAYS} days`, JSON.stringify(inv.stats.streak));
  ok(inv.stats.counts.reviewsAll === totals.reviews && inv.stats.counts.learnedAll > 0 && inv.mature > 0,
    'Daily counters match the reviews done; words were learned and matured', JSON.stringify({ counts: inv.stats.counts, retention30: inv.stats.retention30, avgDays: inv.stats.avgDaysToLearn }));
  ok(inv.statsMs < 1500 && inv.renderMs < 3000, 'Stats over the full word list compute and render fast', `${inv.statsMs} ms compute, ${inv.renderMs} ms render`);

  // ---- The cloud event log: nothing lost or duplicated, and it replays to the current state of every word
  const events = [...cloud.events.values()];
  const reviewEvents = events.filter(e => e.type === 'review');
  ok(inv.outbox === 0 && reviewEvents.length === totals.reviews && new Set(events.map(e => e.id)).size === events.length,
    'Every review reached the cloud exactly once', `${reviewEvents.length}/${totals.reviews} reviews, ${events.length} events, outbox ${inv.outbox}`);
  const byWord = new Map();
  events.filter(e => e.type === 'status').forEach(e => { if (!byWord.has(e.wordId)) byWord.set(e.wordId, []); byWord.get(e.wordId).push(e); });
  const statusNow = new Map(inv.words.map(w => [w.id, w.status]));
  let chainErrors = [];
  byWord.forEach((list, id) => {
    list.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    for (let i = 1; i < list.length; i++) if (list[i].from !== list[i - 1].to) chainErrors.push(`${list[i].word}: ${list[i - 1].to} then from ${list[i].from}`);
    if (statusNow.has(id) && list[list.length - 1].to !== statusNow.get(id)) chainErrors.push(`${list[0].word}: ends ${list[list.length - 1].to}, is ${statusNow.get(id)}`);
  });
  const changedWithoutEvents = inv.words.filter(w => !byWord.has(w.id)).length;
  ok(!chainErrors.length && changedWithoutEvents === 0, `Status events replay exactly to every word's current status (${byWord.size} words)`, chainErrors.slice(0, 5).join('; ') + ` unexplained=${changedWithoutEvents}`);
  const actRev = Object.values(inv.act).reduce((s, x) => s + x.reviews, 0);
  const evLearned = events.filter(e => e.type === 'status' && e.from === 'learning' && e.to === 'known').length;
  const actLearned = Object.values(inv.act).reduce((s, x) => s + x.learned, 0);
  ok(actRev === reviewEvents.length && actLearned === evLearned, 'Daily counters agree with the event log (reviews, learned)', `reviews ${actRev}/${reviewEvents.length}, learned ${actLearned}/${evLearned}`);

  // ---- Device B starts fresh and syncs: same history and stats
  const B = await newDevice(browser, 'B');
  await B.evaluate(start => { window.__day = addDays(start, 59); }, START);
  await B.evaluate(() => syncWithCloud(true));
  const bView = await B.evaluate(() => ({ act: activityByDay(), stats: computeProgressStats(), words: liveWords().filter(w => w.status !== 'new').map(w => ({ id: w.id, status: w.status, firstKnownAt: w.firstKnownAt, matureAt: w.matureAt, relapses: w.relapses })) }));
  const sortById = a => a.slice().sort((x, y) => (x.id < y.id ? -1 : 1));
  ok(JSON.stringify(bView.act) === JSON.stringify(inv.act) && JSON.stringify(bView.stats.streak) === JSON.stringify(inv.stats.streak) &&
    JSON.stringify(sortById(bView.words)) === JSON.stringify(sortById(inv.words)),
    'A second device gets the identical activity, streak and per-word milestones', JSON.stringify(bView.stats.streak));

  // ---- Both devices work offline on the same day, then sync: counters add up, no event lost
  const offlineDay = async (pg, seed) => pg.evaluate(({ seed, start }) => {
    window.__day = addDays(start, 60);
    let n = 0;
    for (let i = 0; i < 20; i++) {
      const q = getDueQueue();
      if (!q.length) break;
      currentReviewCard = q[(i * seed) % q.length]; isCardFlipped = true;
      rateCard(i % 4 === 0 ? 'again' : 'good');
      n++;
    }
    return n;
  }, { seed, start: START });
  const before = cloud.events.size;
  const nA = await offlineDay(A, 1), nB = await offlineDay(B, 3);
  cloud.failEvents = 1;   // A's first upload of events fails: they must stay queued and go up on the next sync
  await A.evaluate(() => syncWithCloud(true));
  const queuedAfterFail = await A.evaluate(() => eventOutbox.length);
  await B.evaluate(() => syncWithCloud(true));
  await A.evaluate(() => syncWithCloud(true));
  await B.evaluate(() => syncWithCloud(true));
  const merged = await Promise.all([A, B].map(pg => pg.evaluate(() => { const d = activityByDay()[todayStr()]; return { reviews: d.reviews, again: d.again, outbox: eventOutbox.length }; })));
  const day60 = await A.evaluate(() => todayStr());
  const dayReviews = [...cloud.events.values()].filter(e => e.type === 'review' && e.day === day60).length;
  ok(queuedAfterFail > 0 && merged[0].reviews === nA + nB && merged[1].reviews === nA + nB && merged[0].outbox === 0 && merged[1].outbox === 0 &&
    dayReviews === nA + nB && cloud.events.size >= before + nA + nB,
    'Two devices offline on the same day: counters add up on both, events from both arrive once (after a failed upload)',
    JSON.stringify({ nA, nB, merged, queuedAfterFail, dayReviews }));

  // ---- Off-list scan over a realistic story with ~2,000 known words stays fast; judge runs once per form
  const scan = await A.evaluate(async () => {
    liveWords().slice(0, 2000).forEach(w => { if (w.status === 'new') w.status = 'known'; });
    const sents = liveWords().slice(0, 300).map(w => w.word);
    const body = Array.from({ length: 40 }, (_, i) => `${sents.slice(i * 7, i * 7 + 7).join(' ')} и кошка.\nEN: x.\nGR: y.`).join('\n\n');
    const t = performance.now();
    const det = detectOffList(body, [], []);
    const ms = Math.round(performance.now() - t);
    const checked = await checkStoryVocabulary([], body, [], undefined, true);
    const t2 = performance.now();
    const again = detectOffList(body, [], []);
    return { ms, ms2: Math.round(performance.now() - t2), tokens: det.tokens, suspects: det.unresolved.length, afterJudge: checked.unresolved.length, off: again.offList.length };
  });
  ok(scan.ms < 1000 && scan.afterJudge === 0 && scan.off >= 1, 'Off-list scan of a 40-sentence story against 2,000+ known words is fast; every suspect gets judged',
    JSON.stringify(scan));

  const errors = A.errors.concat(B.errors);
  ok(errors.length === 0, 'No page errors on either device', errors.slice(0, 3).join(' | '));
  await browser.close();
  console.log(failed ? `${failed} stress check(s) failed` : 'All stress checks passed');
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
