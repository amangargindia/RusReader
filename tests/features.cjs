// Feature tests for the built page: old-browser mode (modern APIs removed), story continuation,
// Build Prompt Only / Mark Plan Read, Do Not Know queue UI and word-list pages. Network is mocked.
// Usage: node tests/features.cjs [path/to/page.html]
const path = require('path');
const launch = require('./launch.cjs');
const APP = 'file://' + path.resolve(process.argv[2] || path.join(__dirname, '..', 'index.html'));
let failed = 0;
const ok = (cond, label, extra) => { console.log(`${cond ? '✓' : '✗'} ${label}${extra ? ' — ' + extra : ''}`); if (!cond) failed++; };

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext();
  let llmCalls = 0;
  await ctx.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith('file:')) return route.continue();
    if (url.includes('openai.com')) {
      llmCalls++;
      const body = JSON.parse(route.request().postData());
      const isContinuation = body.messages.length > 2;
      const n = isContinuation ? 30 : 12;   // first draft 12 blocks (~84 words) is short; continuation adds 30 more
      const blocks = [];
      for (let i = 0; i < n; i++) blocks.push(`Мы идём в [[дом]] и видим кота ${isContinuation ? 'снова' : 'утром'}.\nEN: We go to the house and see a cat.\nGR: "идём" is first person plural of "идти".`);
      const content = (isContinuation ? '' : '# Короткая история\n\n') + blocks.join('\n\n') + '\n\nOff-list words: ' + (isContinuation ? 'кот' : 'none');
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content } }] }) });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  // Old-browser mode: remove modern APIs before the page runs; the polyfills must fill them in.
  // (Playwright's own helpers need the native Map/Set, so the page's view is checked through console output
  //  and the natives are handed back to Playwright afterwards.)
  await ctx.addInitScript(() => {
    const keep = { Map: window.Map, Set: window.Set };
    ['fetch', 'Promise', 'Map', 'Set', 'TextEncoder', 'TextDecoder', 'AbortController'].forEach(k => { try { delete window[k]; if (k in window) window[k] = undefined; } catch (_) {} });
    const removed = ['fetch', 'Promise', 'Map', 'Set'].filter(k => typeof window[k] === 'undefined');
    window.addEventListener('load', () => {
      const m = new window.Map([[1, 2]]);
      console.log('OLDMODE ' + JSON.stringify({ removed, fetch: typeof fetch, promise: typeof Promise, map: m.get(1) === 2, set: typeof Set, banner: document.getElementById('jsErrorBanner').textContent, words: typeof words !== 'undefined' && words.length }));
      Object.keys(keep).forEach(k => { if (!window[k]) window[k] = keep[k]; });
    });
  });
  const p = await ctx.newPage();
  const errors = [];
  let oldMode = null;
  p.on('pageerror', e => errors.push(e.message));
  p.on('console', m => { if (m.text().startsWith('OLDMODE ')) oldMode = JSON.parse(m.text().slice(8)); });
  await p.goto(APP);
  await p.waitForTimeout(800);
  const env = oldMode || {};
  ok(env.removed && env.removed.length === 4 && env.fetch === 'function' && env.promise === 'function' && env.map && !env.banner && env.words > 0, 'Runs without native fetch/Promise/Map/Set (polyfilled)', JSON.stringify(env));
  const audit = await p.evaluate(() => { runSelfTest(); return document.querySelector('#selfTestOutput > div').textContent; });
  ok(/0 failed/.test(audit), 'In-app audit passes in old-browser mode', audit);

  // ---- Build Prompt Only must not change anything until "Mark Plan Read"
  await p.evaluate(() => { cfg.learningCap = 10; document.getElementById('inpNewCount').value = 3; });
  const before = await p.evaluate(() => ({ learning: activeWords().filter(w => w.status === 'learning').length, prio: activeWords().reduce((s, w) => s + (w.priorityCount || 0), 0) }));
  await p.click('text=Build Prompt Only');
  const mid = await p.evaluate(() => ({ learning: activeWords().filter(w => w.status === 'learning').length, prio: activeWords().reduce((s, w) => s + (w.priorityCount || 0), 0), prompt: document.getElementById('promptText').value.length, btn: !document.getElementById('markPlanReadBtn').classList.contains('hidden') }));
  ok(mid.prompt > 100 && mid.learning === before.learning && mid.prio === before.prio && mid.btn, 'Build Prompt Only shows the prompt without committing', JSON.stringify({ before, mid }));
  await p.click('#markPlanReadBtn');
  const after = await p.evaluate(() => ({ learning: activeWords().filter(w => w.status === 'learning').length, prio: activeWords().reduce((s, w) => s + (w.priorityCount || 0), 0) }));
  ok(after.prio > before.prio, 'Mark Plan Read commits the plan (rotation counters updated)', JSON.stringify(after));

  // ---- Short story is continued rather than rejected (±10% tolerance)
  await p.evaluate(() => { cfg.llmKey = 'sk-test-dummy'; cfg.kindleWebhookUrl = ''; cfg.kindleRelayMode = 'webhook'; document.getElementById('inpStoryLength').value = 150; cfg.storyLengthWords = 150; });
  const gen = await p.evaluate(() => generateStoryDirect(false, { forceEmail: false }));
  ok(gen.ok && gen.words >= 135 && llmCalls === 2, 'Short draft extended with a continuation', JSON.stringify(gen) + ` llmCalls=${llmCalls}`);
  const prompt = await p.evaluate(() => planPromptSession(true).prompt);
  ok(/168–192 Russian words/.test(prompt) && /fewer than 135 is rejected/.test(prompt), 'Prompt asks for 112–128% and accepts 90%');

  // ---- Do Not Know queue through the Sort tab
  await p.evaluate(() => {
    cfg.learningCap = activeWords().filter(w => w.status === 'learning').length;   // learning full
    switchTab('sort');
  });
  const q = await p.evaluate(() => {
    const before = activeWords().filter(w => w.status === 'dont_know').length;
    sortDecision('learning');
    const queued = activeWords().filter(w => w.status === 'dont_know');
    const stat = document.getElementById('statDontKnow').textContent;
    const firstLearning = activeWords().find(w => w.status === 'learning');
    switchTab('review');
    // graduating a learning word frees a slot and pulls the queued word in
    currentReviewCard = firstLearning; isCardFlipped = true; rateCard('graduate');
    return { before, after: queued.length, stat, queuedWord: queued[0] && queued[0].word, nowLearning: queued[0] && words.find(w => w.id === queued[0].id).status };
  });
  ok(q.after === q.before + 1 && q.stat === String(q.after) && q.nowLearning === 'learning', 'Do Not Know: queued when full, pulled in after a graduation', JSON.stringify(q));

  // ---- Word list pages
  await p.evaluate(() => switchTab('sort'));
  const pages = await p.evaluate(() => {
    const rows = () => document.querySelectorAll('#wordListContainer .word-row').length;
    const first = rows(); const info1 = document.getElementById('listPageInfo').textContent;
    changeListPage(1);
    return { first, info1, info2: document.getElementById('listPageInfo').textContent, total: activeWords().length };
  });
  ok(pages.total <= 40 ? pages.first === pages.total : (pages.first === 40 && /Page 2/.test(pages.info2)), 'Word list shows 40 per page', JSON.stringify(pages));

  // ---- Grammar Summary: parsed out of the story (also when written after "Off-list words"), rendered, kept out of word counts
  const gs = await p.evaluate(() => {
    const raw = '# Т\n\nЯ вижу [[книгу]].\nEN: I see the book.\nGR: "вижу" — present 1sg of видеть • "книгу" — Accusative sg., direct object; 1st decl. книга → книгу\n\nOff-list words: кот\n\n## Grammar Summary\n- Accusative: "книгу" (direct object)\n- Aspect: "вижу" imperfective';
    const t = extractTitleBodyAndOffList(raw, 'x');
    const parsed = parseInterlinearBlocks(t.body);
    const html = renderSimpleMarkdown(t.body);
    const epub = formatStoryToSafeXhtmlParagraphs(t.body);
    const merged = extractTitleBodyAndOffList(mergeStoryWithContinuation(raw, 'Он читает.\nEN: He reads.\nGR: "читает" — 3sg\n\n## Grammar Summary\n- Nominative: "он"', 'x'), 'x');
    return { off: t.offListWords, blocks: parsed.blocks.length, summary: parsed.summary, words: countTargetWords(extractTargetOnlyText(t.body)),
      htmlOk: /grammar-summary/.test(html) && /<br\/>• /.test(html), epubOk: /grammar-summary/.test(epub),
      mergedBlocks: parseInterlinearBlocks(merged.body).blocks.length, mergedSummary: parseInterlinearBlocks(merged.body).summary };
  });
  ok(gs.off.join() === 'кот' && gs.blocks === 1 && gs.summary.length === 2 && gs.words === 3 && gs.htmlOk && gs.epubOk &&
     gs.mergedBlocks === 2 && gs.mergedSummary.join() === 'Nominative: "он"', 'Grammar Summary parsed, rendered and merged', JSON.stringify(gs));

  // ---- Prompt: detailed case/declension notes, one length target, Grammar Summary
  const pr = await p.evaluate(() => planPromptSession(true).prompt);
  ok(/declension/.test(pr) && /## Grammar Summary/.test(pr) && !/1\.15|target \d+;/.test(pr) && (pr.match(/never fewer than 4\)/g) || []).length === 1, 'Prompt asks for case/declension notes once, without conflicting length targets');

  // ---- All known words are sent: the chosen count as the priority list, the rest as the fallback list
  const kw = await p.evaluate(() => {
    for (let i = 0; i < 40; i++) words.push(normalizeWord({ id: 'kx' + i, word: 'слово' + 'абвгдежзиклмнопрстуфхцчшщэюяабвгдежзиклмн'[i] + 'ка', status: 'known', rank: 900 + i }));
    const known = activeWords().filter(w => w.status === 'known');
    const pr = planPromptSession(false);
    const other = (pr.prompt.match(/OTHER KNOWN WORDS —[^\n]*\n([^\n]*)/) || [])[1] || '';
    const n = other ? other.split(', ').length : 0;
    return { known: known.length, priority: pr.pickedKnown.length, other: n, rule: /never take one from your own vocabulary/.test(pr.prompt) };
  });
  ok(kw.known > 0 && kw.priority + kw.other === kw.known && kw.rule, 'Prompt sends every known word (priority + fallback list)', JSON.stringify(kw));

  // ---- Learning-word glosses in the story view and the EPUB, AI effort slider, repeat range scales with room
  const gl = await p.evaluate(() => {
    const objs = [{ id: 'a', word: 'книга', meaning: 'book; volume' }, { id: 'b', word: 'писать', meaning: 'to write (by hand)' }];
    const md = 'Я вижу [[книгу]] и [[пишу]].\nEN: x\nGR: y';
    const html = renderSimpleMarkdown(md, objs), xhtml = formatStoryToSafeXhtmlParagraphs(md, objs);
    document.getElementById('inpEffort').value = '2'; onEffortChange();
    return { html: /книгу<\/u><span class="gloss"> \(book\)/.test(html) && /пишу<\/u><span class="gloss"> \(to write\)/.test(html),
      xhtml: /\(book\)/.test(xhtml), effort: cfg.llmEffort, rulesEffort: buildRulesPayload().llmEffort,
      reps10: learningRepeatRange(250, 10, 7).lo, reps2: learningRepeatRange(250, 2, 7).lo, reps1: learningRepeatRange(1000, 1, 10).lo };
  });
  ok(gl.html && gl.xhtml && gl.effort === 'medium' && gl.rulesEffort === 'medium' && gl.reps10 === 4 && gl.reps2 === 8 && gl.reps1 === 8, 'Learning-word glosses, effort slider, repeat range', JSON.stringify(gl));

  // ---- Story usage is recorded for every word in the list, not just the batch; unused targets get a miss
  const us = await p.evaluate(() => {
    const by = w => words.find(x => x.word === w);
    const known = by('город'), fresh = by('окно'), learn = by('утро'), missed = by('дорога');
    known.status = 'known'; fresh.status = 'new'; learn.status = 'learning'; missed.status = 'learning';
    const before = [known, fresh, learn, missed].map(w => [w.storyUses || 0, w.storyHits || 0, w.storyMisses || 0]);
    recordStoryUsage('Утром я вижу город. В городе есть окно и [[утро]].', [learn.id, missed.id], []);
    const after = [known, fresh, learn, missed].map(w => [w.storyUses || 0, w.storyHits || 0, w.storyMisses || 0]);
    return { before, after };
  });
  const d = us.after.map((a, i) => a.map((v, j) => v - us.before[i][j]));
  ok(JSON.stringify(d) === JSON.stringify([[1, 2, 0], [1, 1, 0], [1, 2, 0], [0, 0, 1]]), 'Story usage recorded for all words (known, new, learning) and misses for unused targets', JSON.stringify(d));

  // ---- Tab names
  const tabs = await p.evaluate(() => [].map.call(document.querySelectorAll('.tab-btn'), b => b.textContent.trim()).join(','));
  ok(tabs === 'Read,Sort,Review,Setup', 'Tabs: Read, Sort, Review, Setup', tabs);

  ok(errors.length === 0, 'No page errors', errors.join(' | '));
  await browser.close();
  console.log(failed ? `${failed} feature check(s) failed` : 'All feature checks passed');
  process.exit(failed ? 1 : 0);
})();
