// Feature tests for the built page: old-browser mode (modern APIs removed), story continuation,
// Build Prompt Only / Mark Plan Read, Do Not Know queue UI and word-list pages. Network is mocked.
// Usage: node tests/features.cjs [path/to/page.html]
const path = require('path');
const launch = require('./launch.cjs');
const APP = 'file://' + path.resolve(process.argv[2] || path.join(__dirname, '..', 'settings.html'));
let failed = 0;
const ok = (cond, label, extra) => { console.log(`${cond ? '✓' : '✗'} ${label}${extra ? ' — ' + extra : ''}`); if (!cond) failed++; };

(async () => {
  const browser = await launch();
  const ctx = await browser.newContext();
  let llmCalls = 0, repairCalls = 0, repairAsk = '', judgeCalls = 0, judgeAsk = '';
  const storyBodies = [], judgeBodies = [];
  let rejectCache = false, rejected400 = 0;
  let repairReply = null;
  let proofCalls = 0, proofEffort = '', proofAsk = '', proofReply = 'NO CHANGES';   // the proofreading pass   // null: insert two uses of each missing word after block 1; else the literal reply
  // The judge: form → [lemma, kind, meaning]; forms not listed here get their own form as lemma
  let judgeMap = { 'кота': ['кот', 'word', 'cat'], 'шел': ['идти', 'word', 'to go'], 'анна': ['анна', 'name', ''],
    'людей': ['человек', 'word', 'person'], 'кошку': ['кошка', 'word', 'cat'], 'вижу': ['видеть', 'word', 'to see'] };
  await ctx.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith('file:')) return route.continue();
    if (url.includes('openai.com')) {
      const body = JSON.parse(route.request().postData());
      const txt = c => (typeof c === 'string' ? c : (c || []).map(b => b.text).join(''));   // content may be cache-breakpoint blocks
      const last = txt(body.messages[body.messages.length - 1].content);
      // A provider/model that refuses the cache parameters: the app must send it plain, remember that, and carry on
      if (rejectCache && body.prompt_cache_options) {
        rejected400++;
        return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: { param: 'prompt_cache_options', message: "Unknown parameter: 'prompt_cache_options'." } }) });
      }
      if (/morphology/.test(txt(body.messages[0].content))) {
        judgeBodies.push(body);
        judgeCalls++;
        judgeAsk = last;
        const results = [];
        last.split('\n').forEach(l => {
          const m = l.match(/^(\d+)\. (\S+) — /);
          if (!m) return;
          const j = judgeMap[m[2]] || [m[2], 'word', 'meaning of ' + m[2]];
          results.push({ n: Number(m[1]), form: m[2], lemma: j[0], kind: j[1], meaning: j[2] });
        });
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results }) } }] }) });
      }
      if (/^PROOFREAD\./.test(last)) {
        proofCalls++;
        proofEffort = body.reasoning_effort;
        proofAsk = last;
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: proofReply } }] }) });
      }
      if (body.messages.length > 2 && /@@ REPLACE/.test(last)) {
        repairCalls++;
        repairAsk = last;
        const missing = (last.split('not used anywhere in it:\n')[1] || '').split('\n\n')[0].split('\n')
          .map(l => l.replace(/^- /, '').replace(/\s*[(—].*$/, '').trim()).filter(Boolean);
        const content = repairReply !== null ? repairReply : missing.map(w =>
          `@@ INSERT AFTER 1\nЭто [[${w}]], и это [[${w}]] тоже.\nEN: This is the ${w}, and this is the ${w} too.\nGR: "это" is a demonstrative pronoun.`).join('\n\n');
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content } }] }) });
      }
      llmCalls++;
      storyBodies.push(body);
      const isContinuation = body.messages.length > 2;
      const n = isContinuation ? 30 : 12;   // first draft 12 blocks (~84 words) is short; continuation adds 30 more
      const blocks = [];
      for (let i = 0; i < n; i++) blocks.push(`Мы идём в [[дом]] и видим кота ${isContinuation ? 'снова' : 'утром'}.\nEN: We go to the house and see a cat.\nGR: "идём" is first person plural of "идти".`);
      const content = (isContinuation ? '' : '# Короткая история\n\n') + blocks.join('\n\n') + '\n\nOff-list words: ' + (isContinuation ? 'кот' : 'none');
      const usage = { prompt_tokens: 4000, prompt_tokens_details: { cached_tokens: isContinuation ? 3840 : 0 }, completion_tokens: 500, total_tokens: 4500 };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content } }], usage }) });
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
  await p.evaluate(() => switchTab('prompt'));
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
  const cache = await p.evaluate(() => ({ status: document.getElementById('storyDeliveryStatus').textContent }));
  // Breakpoints: end of the static rules, end of the known-word list, end of the story request; follow-ups plain
  const first = storyBodies[0], cont = storyBodies[1];
  const bp = b => !!(b && b.prompt_cache_breakpoint && b.prompt_cache_breakpoint.mode === 'explicit');
  const sysBlocks = first && Array.isArray(first.messages[0].content) ? first.messages[0].content : [];
  const userBlocks = first && Array.isArray(first.messages[1].content) ? first.messages[1].content : [];
  const shape = { options: first && first.prompt_cache_options, key: first && first.prompt_cache_key, sys: sysBlocks.length, sysBp: sysBlocks.every(bp), userBp: userBlocks.length === 1 && bp(userBlocks[0]),
    knownInPart2: sysBlocks.length === 2 && /^\n\nKNOWN WORDS —/.test(sysBlocks[1].text), appOnlyFields: JSON.stringify(first).indexOf('"parts"') >= 0 || JSON.stringify(first).indexOf('"cache"') >= 0,
    contSame: !!cont && JSON.stringify(cont.messages.slice(0, 2)) === JSON.stringify(first.messages.slice(0, 2)), followUpsPlain: !!cont && cont.messages.slice(2).every(m => typeof m.content === 'string'),
    judgeNoBp: judgeBodies.length > 0 && judgeBodies.every(b => b.messages.every(m => typeof m.content === 'string') && b.prompt_cache_options && !b.prompt_cache_key) };
  ok(shape.options && shape.options.mode === 'explicit' && shape.key === 'leximeter-story-russian' && shape.sys === 2 && shape.sysBp && shape.userBp && shape.knownInPart2 && !shape.appOnlyFields,
    'Prompt cache: explicit breakpoints after the rules, after the known words and after the story request', JSON.stringify(shape));
  ok(shape.contSame && shape.followUpsPlain && shape.judgeNoBp, 'Prompt cache: continuation reuses the exact cached messages; follow-ups and the judge are never written to cache', JSON.stringify(shape));
  ok(/9000 tok • 48% of input cached/.test(cache.status), 'Story status sums tokens over all calls and shows the cached share', cache.status);
  // Caching off (Setup checkbox): explicit mode with no breakpoints at all; a refusing model: sent plain, remembered
  const offOn = await p.evaluate(() => {
    cfg.promptCaching = false;
    const off = shapeLlmRequest({ model: 'm', messages: planPromptSession(true).messages }, llmCacheMode('m'), 'k');
    cfg.promptCaching = true;
    const on = shapeLlmRequest({ model: 'm', messages: planPromptSession(true).messages }, llmCacheMode('m'), 'k');
    const s = JSON.stringify(off);
    return { offOptions: off.prompt_cache_options, offBp: s.indexOf('prompt_cache_breakpoint') >= 0, offKey: !!off.prompt_cache_key, onBp: (JSON.stringify(on).match(/prompt_cache_breakpoint/g) || []).length };
  });
  ok(offOn.offOptions && offOn.offOptions.mode === 'explicit' && !offOn.offBp && !offOn.offKey && offOn.onBp === 3, 'Prompt caching checkbox: off sends no breakpoints (no cache writes)', JSON.stringify(offOn));

  // ---- Learning words the story never used are added by a surgical patch; the rest of the story is untouched
  const rep = await p.evaluate(() => {
    const blocks = parseInterlinearBlocks(lastGeneratedStory).blocks;
    return { blocks: blocks.length, original: blocks.filter(b => /^Мы идём в \[\[дом\]\]/.test(b.target)).length,
      added: blocks.filter(b => /^Это \[\[/.test(b.target)).length, secondIsAdded: /^Это \[\[/.test(blocks[1].target),
      hits: lastGeneratedLearningObjs.map(w => w.hits), status: document.getElementById('storyDeliveryStatus').textContent,
      misses: lastGeneratedLearningObjs.map(w => words.find(x => x.id === w.id).storyMisses || 0) };
  });
  ok(repairCalls === 1 && /numbered/.test(repairAsk) && /^1\. Мы идём/m.test(repairAsk) && rep.original === 42 && rep.added >= 1 && rep.secondIsAdded &&
    rep.hits.every(h => h > 0) && rep.misses.every(m => m === 0) && /fixed \d+ missing word/.test(rep.status),
    'Missing learning words added by a surgical patch (all 42 original blocks kept)', JSON.stringify(rep) + ` repairCalls=${repairCalls}`);

  // ---- Patches that would lose a learning word, resend the whole story, or overreach are not kept
  const guard = async reply => {
    repairReply = reply;
    return p.evaluate(async () => {
      const story = '# T\n\n' + Array.from({ length: 10 }, (_, i) => `Мы видим [[дом]] номер ${i + 1}.\nEN: We see house ${i + 1}.\nGR: "дом" is accusative.`).join('\n\n');
      const plan = { prompt: 'p', storyLen: 20, activeLearning: [{ id: 'g1', word: 'дом', meaning: 'house' }, { id: 'g2', word: 'кошка', meaning: 'cat' }] };
      const parsed = extractTitleBodyAndOffList(story, 'T');
      const fix = await repairStory(plan, story, parsed, undefined, null, null);
      return fix ? { kept: true, blocks: parseInterlinearBlocks(fix.parsedStory.body).blocks.map(b => b.target), replaced: fix.replaced, inserted: fix.inserted, off: fix.parsedStory.offListWords } : { kept: false };
    });
  };
  const lose = await guard('@@ REPLACE 1\nЯ вижу [[кошку]].\nEN: I see the cat.\nGR: "кошку" is accusative.\n\n' +
    Array.from({ length: 10 }, (_, i) => `@@ REPLACE ${i + 1}\nЯ вижу [[кошку]].\nEN: I see the cat.\nGR: "кошку" is accusative.`).join('\n\n'));
  const resend = await guard('# T\n\nМы видим [[дом]] и [[кошку]].\nEN: We see the house and the cat.\nGR: accusative.');
  const good = await guard('@@ REPLACE 3\nМы видим [[дом]] номер 3 и [[кошку]].\nEN: We see house 3 and the cat.\nGR: "кошку" is accusative of "кошка".\n\n' +
    '@@ INSERT AFTER 10\nПотом [[кошка]] спит.\nEN: Then the cat sleeps.\nGR: "спит" is third person singular.\n\n' +
    '@@ REPLACE 4\nТам [[кошка]].\nEN: There is the cat.\nGR: "кошка" is nominative.\n\nOff-list words: спать');
  ok(!lose.kept && !resend.kept, 'Patches that drop a learning word from its sentence or resend the story are rejected', JSON.stringify({ lose, resend }));
  ok(good.kept && good.replaced === 1 && good.inserted === 1 && good.blocks.length === 11 && good.blocks[0] === 'Мы видим [[дом]] номер 1.' &&
    /кошку/.test(good.blocks[2]) && good.blocks[3] === 'Мы видим [[дом]] номер 4.' && good.blocks[10] === 'Потом [[кошка]] спит.' && good.off.indexOf('спать') >= 0,
    'Edit cap (2 per missing word) enforced; untouched blocks kept verbatim; off-list words merged', JSON.stringify(good));
  const cap = await p.evaluate(() => {
    const body = Array.from({ length: 5 }, (_, i) => `С${i}.\nEN: e${i}.\nGR: g${i}.`).join('\n\n');
    const blk = t => [{ target: t, en: 'x', gr: 'y' }];
    const r = applyRepairPatch(body, [{ op: 'replace', at: 1, blocks: blk('A') }, { op: 'replace', at: 2, blocks: blk('B') },
      { op: 'replace', at: 9, blocks: blk('C') }, { op: 'insert', at: 0, blocks: blk('D') }], 8, 1);
    return { applied: r.applied, targets: parseInterlinearBlocks(r.body).blocks.map(b => b.target) };
  });
  ok(cap.applied === 2 && cap.targets.join(',') === 'D,A,С1.,С2.,С3.,С4.', 'Replace limit and out-of-range edits enforced; INSERT AFTER 0 goes first', JSON.stringify(cap));
  // Sentences with no learning word are reworked by the repair pass; untagged learning-word forms get tagged
  repairReply = '@@ REPLACE 2\nМы идём в [[дом]].\nEN: We go into the house.\nGR: "дом" is accusative.\n\n@@ REPLACE 4\nТам [[дом]].\nEN: There is the house.\nGR: "дом" is nominative.';
  const bare = await p.evaluate(async () => {
    const story = '# T\n\n' + Array.from({ length: 10 }, (_, i) => i % 2 ? `Мы идём ${i}.\nEN: We go.\nGR: "идём" is present.` : `Мы видим [[дом]] ${i}.\nEN: We see a house.\nGR: "дом" is accusative.`).join('\n\n');
    const learn = [{ id: 'g1', word: 'дом', meaning: 'house' }];
    const plan = { prompt: 'p', storyLen: 20, activeLearning: learn };
    const parsed = extractTitleBodyAndOffList(story, 'T');
    const before = bareSentenceNumbers(parseInterlinearBlocks(parsed.body).blocks, learn);
    const fix = await repairStory(plan, story, parsed, undefined, null, null);
    const tagged = autoTagLearningWords('Утром мы идём по улице, а дома тихо.\nEN: x\nGR: y\n\nМы видим [[дом]].\nEN: x\nGR: y', [{ id: 'p', word: 'по' }, { id: (words.find(w => w.word === 'дом') || {}).id || 'd', word: 'дом' }]);
    return { before, fixedBare: fix && fix.fixedBare, after: fix && bareSentenceNumbers(parseInterlinearBlocks(fix.parsedStory.body).blocks, learn), tagged };
  });
  ok(bare.before.join() === '2,4,6,8,10' && bare.fixedBare === 2 && bare.after.join() === '6,8,10', 'Repair reworks sentences that have no learning word', JSON.stringify(bare));
  ok(/\[\[по\]\] улице/.test(bare.tagged) && /\[\[дома\]\] тихо/.test(bare.tagged) && /видим \[\[дом\]\]\./.test(bare.tagged) && !/\[\[\[\[/.test(bare.tagged), 'Untagged learning-word forms are tagged', bare.tagged);
  repairReply = null;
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
  ok(/declension/.test(pr) && /## Grammar Summary/.test(pr) && !/1\.15|target \d+;/.test(pr) && (pr.match(/never fewer than \d+\)/g) || []).length === 1 && /EVERY sentence must contain at least one learning word/.test(pr), 'Prompt asks for case/declension notes once, without conflicting length targets');

  // ---- All known words are sent, in a cache-friendly layout: everything stable in the system message
  const kw = await p.evaluate(() => {
    for (let i = 0; i < 40; i++) words.push(normalizeWord({ id: 'kx' + i, word: 'слово' + 'абвгдежзиклмнопрстуфхцчшщэюяабвгдежзиклмн'[i] + 'ка', status: 'known', rank: 900 + i }));
    const known = activeWords().filter(w => w.status === 'known');
    document.getElementById('inpTopic').value = 'ТЕМАодин';
    const a = planPromptSession(false);
    const listOf = pr => ((pr.messages[0].content.match(/\nKNOWN WORDS —[^\n]*\n([^\n]*)/) || [])[1] || '');
    const n = listOf(a) ? listOf(a).split(', ').length : 0;
    // A word that becomes known later is appended at the end: the earlier prefix stays byte-identical
    words.push(normalizeWord({ id: 'kxnew', word: 'аавокзал', status: 'known', rank: 1, firstKnownAt: '2999-01-01' }));
    document.getElementById('inpTopic').value = 'ТЕМАдва';
    const b = planPromptSession(false);
    document.getElementById('inpTopic').value = '';
    const sysA = a.messages[0].content, sysB = b.messages[0].content;
    return { known: known.length, listed: n, rule: /never take one from your own vocabulary/.test(a.prompt),
      appended: sysB.indexOf(sysA) === 0 && /, аавокзал$/.test(sysB),
      dynamicOutOfSystem: !/ТЕМА|STORY SETTINGS \(|LEARNING WORDS —|PRIORITY KNOWN WORDS —/.test(sysA),
      dynamicInUser: /Topic \/ scene: ТЕМАдва/.test(b.messages[1].content) && /STORY SETTINGS/.test(b.messages[1].content) && /PRIORITY KNOWN WORDS —/.test(b.messages[1].content) };
  });
  ok(kw.known > 0 && kw.listed === kw.known && kw.rule, 'Prompt sends every known word', JSON.stringify(kw));
  ok(kw.appended && kw.dynamicOutOfSystem && kw.dynamicInUser, 'Prompt caching: stable system prefix, new known words appended, per-story parts only in the user message', JSON.stringify(kw));

  // ---- Learning-word glosses in the story view and the EPUB, AI effort slider, repeat range scales with room
  const gl = await p.evaluate(() => {
    const objs = [{ id: 'a', word: 'книга', meaning: 'book; volume' }, { id: 'b', word: 'писать', meaning: 'to write (by hand)' }];
    const md = 'Я вижу [[книгу]] и [[пишу]].\nEN: x\nGR: y';
    const html = renderSimpleMarkdown(md, objs), xhtml = formatStoryToSafeXhtmlParagraphs(md, objs);
    document.getElementById('inpEffort').value = 'medium'; onEffortChange();
    return { html: /книгу<\/u><span class="gloss"> \(book\)/.test(html) && /пишу<\/u><span class="gloss"> \(to write\)/.test(html),
      xhtml: /\(book\)/.test(xhtml), effort: cfg.llmEffort, rulesEffort: buildRulesPayload().llmEffort,
      reps10: learningRepeatRange(250, 10, 7).lo, reps2: learningRepeatRange(250, 2, 7).lo, reps1: learningRepeatRange(1000, 1, 10).lo };
  });
  ok(gl.html && gl.xhtml && gl.effort === 'medium' && gl.rulesEffort === 'medium' && gl.reps10 === 5 && gl.reps2 === 10 && gl.reps1 === 10, 'Learning-word glosses, effort slider, repeat range', JSON.stringify(gl));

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

  // ---- Off-list check: the code finds suspects, the judge names lemmas, the code verifies (vocabcheck.js)
  const useWords = () => p.evaluate(() => {
    window.__savedWords = window.__savedWords || words;
    words = [['дом', 'known'], ['человек', 'known'], ['идти', 'known'], ['видеть', 'known'], ['говорить', 'known'], ['друг', 'known'],
      ['город', 'known'], ['большой', 'known'], ['дорога', 'learning']].map(([w, st], i) => normalizeWord({ id: `t${i}`, word: w, meaning: w === 'дорога' ? 'road' : '', status: st }));
    rebuildStatusShadow();
  });
  await useWords();
  await p.evaluate(() => { formJudgements = {}; });
  const j0 = judgeCalls;
  const vc = await p.evaluate(async () => {
    const learn = [words.find(w => w.word === 'дорога')];
    const body = 'Мы видим [[дорогу]] и кота.\nEN: We see the road and a cat.\nGR: "кота" accusative.\n\n' +
      'Он шёл домой.\nEN: He walked home.\nGR: past tense.\n\n— Анна говорит с другом.\nEN: Anna talks with a friend.\nGR: instrumental.\n\n' +
      'Людей много в городе, и Москва большая.\nEN: Many people in the city, and Moscow is big.\nGR: genitive.';
    const before = detectOffList(body, learn, []);
    const after = await checkStoryVocabulary(learn, body, [], undefined, true);
    const again = await checkStoryVocabulary(learn, body, [], undefined, true);
    return { before: before.unresolved.map(r => r.form).sort(), off: after.offList.map(r => `${r.form}>${r.lemma}:${r.meaning}`),
      undeclared: after.undeclared.length, unresolved: after.unresolved.length, names: after.names, tokens: after.tokens,
      again: again.offList.length, rate: after.rate, cache: Object.keys(formJudgements).sort() };
  });
  ok(JSON.stringify(vc.before) === JSON.stringify(['анна', 'кота', 'людей', 'шел']) && vc.off.join() === 'кота>кот:cat' && vc.undeclared === 1 &&
    vc.unresolved === 0 && vc.names === 2 && vc.again === 1 && judgeCalls === j0 + 1 && vc.rate > 0,
    'Undeclared off-list word found; irregular forms (шёл, людей) and names cleared by the judge; asked once (remembered)', JSON.stringify(vc) + ` judgeCalls=${judgeCalls - j0}`);

  judgeMap = Object.assign({}, judgeMap, { 'кошку': ['дом', 'word', 'house'], 'роза': ['роза', 'name', ''] });
  const liar = await p.evaluate(async () => {
    const r = await checkStoryVocabulary([], 'Я вижу кошку.\nEN: I see a cat.\nGR: acc.\n\nЭто роза.\nEN: It is a rose.\nGR: nom.', [], undefined, true);
    return { off: r.offList.map(x => `${x.form}>${x.lemma}`), unresolved: r.unresolved.map(x => x.form), names: r.names };
  });
  ok(liar.off.join() === 'кошку>кошку' && liar.unresolved.join() === 'роза' && liar.names === 0,
    'Judge cannot clear an off-list word by naming an unrelated listed word, or call a lowercase word a name', JSON.stringify(liar));

  const decl = await p.evaluate(() => {
    const body = 'Мы видим кота.\nEN: We see a cat.\nGR: acc.';
    const a = detectOffList(body, [], ['кот']);
    words.push(normalizeWord({ id: 'tk', word: 'кот', status: 'known' }));
    const b = detectOffList(body, [], []);
    return { declared: a.offList.map(r => r.declared), undeclared: a.undeclared.length, afterLearning: b.offList.length + b.unresolved.length };
  });
  ok(decl.declared.join() === 'true' && decl.undeclared === 0 && decl.afterLearning === 0,
    'Declared off-list words are not "undeclared"; a remembered form becomes allowed once you know the word', JSON.stringify(decl));

  // ---- Off-list repair: only the offending sentence is replaced; swapping one off-list word for another is not a fix
  await useWords();
  const offFix = async reply => {
    repairReply = reply;
    return p.evaluate(async () => {
      const learn = [words.find(w => w.word === 'дорога')];
      const body = Array.from({ length: 10 }, (_, i) => i === 3 ? 'Мы видим [[дорогу]] и кота.\nEN: We see the road and a cat.\nGR: acc.'
        : 'Мы видим [[дорогу]] и дом.\nEN: We see the road and the house.\nGR: acc.').join('\n\n');
      const plan = { prompt: 'p', storyLen: 20, activeLearning: learn };
      const parsed = extractTitleBodyAndOffList('# T\n\n' + body, 'T');
      const vocab = await checkStoryVocabulary(learn, parsed.body, [], undefined, true);
      const fix = await repairStory(plan, '# T\n\n' + body, parsed, undefined, null, vocab);
      return fix ? { kept: true, fixedOff: fix.fixedOff, replaced: fix.replaced, off: fix.vocab.offList.length,
        blocks: parseInterlinearBlocks(fix.parsedStory.body).blocks.map(b => b.target) } : { kept: false, undeclared: vocab.undeclared.length };
    });
  };
  const r0 = repairCalls;
  const goodFix = await offFix('@@ REPLACE 4\nМы видим [[дорогу]] и друга.\nEN: We see the road and a friend.\nGR: "друга" is accusative of "друг".');
  const swapFix = await offFix('@@ REPLACE 4\nМы видим [[дорогу]] и собаку.\nEN: We see the road and a dog.\nGR: acc.');
  ok(goodFix.kept && goodFix.fixedOff === 1 && goodFix.off === 0 && goodFix.replaced === 1 && goodFix.blocks[3] === 'Мы видим [[дорогу]] и друга.' &&
    goodFix.blocks.filter(b => b === 'Мы видим [[дорогу]] и дом.').length === 9 && /sentence 4: «кота» \(кот, cat\)/.test(repairAsk),
    'Undeclared off-list sentence replaced surgically (other 9 sentences untouched)', JSON.stringify(goodFix));
  ok(!swapFix.kept && repairCalls === r0 + 2, 'A patch that swaps one off-list word for another is rejected', JSON.stringify(swapFix));
  repairReply = null;

  // ---- Proofreading pass: only the named blocks change; fixes that lose a learning word or add an off-list word are undone
  const proof = async (reply, opts) => {
    proofReply = reply;
    return p.evaluate(async o => {
      cfg.proofread = o.off ? false : true;
      const learn = [words.find(w => w.word === 'дорога')];
      const body = Array.from({ length: 6 }, (_, i) => i < 3 ? `Мы видим [[дорогу]] и дом ${i + 1}.\nEN: We see the road and house ${i + 1}.\nGR: acc.`
        : `Мы видим дом ${i + 1}.\nEN: We see house ${i + 1}.\nGR: acc.`).join('\n\n') + '\n\n## Grammar Summary\n- Old summary line.';
      const plan = { prompt: 'p', storyLen: 10, activeLearning: learn, messages: [{ role: 'user', content: 'write' }] };
      const parsed = extractTitleBodyAndOffList('# T\n\n' + body, 'T');
      const fix = await proofreadStory(plan, parsed, undefined, null, null);
      cfg.proofread = true;
      if (!fix) return { kept: false };
      const pb = parseInterlinearBlocks(fix.parsedStory.body);
      return { kept: true, blocks: pb.blocks.map(b => b.target), en: pb.blocks.map(b => b.en), summary: pb.summary, fixed: fix.fixedBlocks, summaryFixed: fix.summaryFixed };
    }, opts || {});
  };
  const pc0 = proofCalls;
  const pNone = await proof('NO CHANGES');
  const pOff = await proof('@@ REPLACE 4\nМы видим дом.\nEN: x.\nGR: y.', { off: true });
  const storyEffort = await p.evaluate(() => llmEffort());
  ok(!pNone.kept && !pOff.kept && proofCalls === pc0 + 1 && proofEffort === 'high' && storyEffort !== 'high' && /numbered blocks/.test(proofAsk) && /^1\. Мы видим \[\[дорогу\]\] и дом 1\.\nEN: We see/m.test(proofAsk) && /## Grammar Summary\n- Old summary line\./.test(proofAsk),
    'Proofread: runs at its own effort (high), sends every block with EN/GR and the summary; NO CHANGES keeps the story; the Setup switch turns it off', JSON.stringify({ pNone, pOff, calls: proofCalls - pc0, proofEffort, storyEffort }));
  const pGood = await proof('@@ REPLACE 5\nМы видим большой дом.\nEN: We see a big house.\nGR: "большой" agrees with "дом".\n\n@@ REPLACE 5\nДубль.\nEN: d.\nGR: d.\n\n@@ REPLACE 99\nX.\nEN: x.\nGR: x.\n\n@@ SUMMARY\n- Accusative: "дорогу".\n- New second line.');
  ok(pGood.kept && pGood.fixed.join() === '5' && pGood.blocks[4] === 'Мы видим большой дом.' && pGood.en[4] === 'We see a big house.' &&
    pGood.blocks.filter((b, i) => i !== 4 && b === (i < 3 ? `Мы видим [[дорогу]] и дом ${i + 1}.` : `Мы видим дом ${i + 1}.`)).length === 5 &&
    pGood.summaryFixed && pGood.summary.join('|') === 'Accusative: "дорогу".|New second line.',
    'Proofread: the named block and the summary are replaced, every other block kept verbatim, bad block numbers ignored', JSON.stringify(pGood));
  const pDrop = await proof('@@ REPLACE 1\nМы видим дом.\nEN: We see the house.\nGR: acc.\n\n@@ REPLACE 6\nМы видим кота.\nEN: We see a cat.\nGR: acc.\n\n@@ REPLACE 4\nМы видим большой дом.\nEN: We see a big house.\nGR: acc.');
  ok(pDrop.kept && pDrop.fixed.join() === '4' && pDrop.blocks[0] === 'Мы видим [[дорогу]] и дом 1.' && pDrop.blocks[5] === 'Мы видим дом 6.',
    'Proofread: a fix that leaves a learning word with too few uses, or adds an off-list word, is undone; the good fix stays', JSON.stringify(pDrop));
  proofReply = 'NO CHANGES';
  const tag = await p.evaluate(() => {
    const learn = [{ id: 'lk', word: 'который' }, { id: 'lp', word: 'писать' }];
    words.push(normalizeWord({ id: 'kt', word: 'тот', status: 'known' }));
    const r = [countLearningHits('Это [[тот]] дом, [[который]] большой.', learn).lk, countLearningHits('Я [[пишу]].', learn).lp];
    words = words.filter(w => w.id !== 'kt');
    return r;
  });
  ok(tag.join() === '1,1', 'A wrongly tagged known word ([[тот]]) is not credited to a learning word; a stem-changed form ([[пишу]]) still is', JSON.stringify(tag));

  // ---- Progress: review / status events, milestones, daily activity, undo (progress.js)
  const prog = await p.evaluate(() => {
    words = [normalizeWord({ id: 'p1', word: 'утро', status: 'learning', learningStartedAt: '2026-11-20' }),
      normalizeWord({ id: 'p2', word: 'вода', status: 'known', interval: 10, firstKnownAt: '2026-10-01' }),
      normalizeWord({ id: 'p3', word: 'день', status: 'known', interval: 20, easeFactor: 2.5 }),
      normalizeWord({ id: 'p4', word: 'жизнь', status: 'learning', learningStartedAt: '2026-11-25' })];
    rebuildStatusShadow();
    eventOutbox = []; activityLog = {};
    const rate = (id, grade) => { currentReviewCard = words.find(w => w.id === id); isCardFlipped = true; rateCard(grade); };
    rate('p1', 'graduate');
    rate('p2', 'again');
    rate('p3', 'good');
    rate('p4', 'graduate');
    undoLastAction('review');
    const t = todayStr(), by = id => words.find(w => w.id === id);
    return { events: eventOutbox.map(e => `${e.wordId}:${e.type}:${e.via}:${e.from || ''}>${e.to || ''}${e.grade ? ':' + e.grade : ''}${e.milestone ? ':' + e.milestone : ''}`),
      act: activityByDay()[t], p1: [by('p1').firstKnownAt === t, by('p1').statusAt === t], p2: [by('p2').relapses, by('p2').lastLapseAt === t, by('p2').firstKnownAt],
      p3: [by('p3').matureAt === t, by('p3').maxInterval], p4: by('p4').status, stats: computeProgressStats().counts };
  });
  const ev = prog.events.join(' | ');
  ok(/p1:review:review:learning>known:graduate/.test(ev) && /p1:status:review:learning>known/.test(ev) && /p2:status:review:known>learning/.test(ev) &&
    /p3:milestone:review:>:mature/.test(ev) && /p4:status:undo:known>learning/.test(ev) && prog.events.filter(e => /:review:review:/.test(e)).length === 4,
    'Every review and status change is logged as an event (with what caused it), including undo', ev);
  ok(prog.act.reviews === 4 && prog.act.again === 1 && prog.act.learned === 2 && prog.p1.every(Boolean) && prog.p2[0] === 1 && prog.p2[1] && prog.p2[2] === '2026-10-01' &&
    prog.p3[0] && prog.p3[1] >= 21 && prog.p4 === 'learning' && prog.stats.learnedAll === 1,
    'Milestones: first known, relapse, last lapse, mature, longest interval; undo is not counted as learned', JSON.stringify(prog));

  const pure = await p.evaluate(() => {
    const st = computeStreaks({ '2026-01-01': { reviews: 1 }, '2026-01-02': { sorted: 1 }, '2026-01-03': { delivered: 1 },
      '2026-01-04': { stories: 1 }, '2026-01-05': { reviews: 2 } }, '2026-01-06');
    const st2 = computeStreaks({ '2026-01-05': { reviews: 1 }, '2026-01-06': { reviews: 1 } }, '2026-01-06');
    const A = { d1: { '2026-01-01': [3, 1] } }, B = { d1: { '2026-01-01': [2, 2] }, d2: { '2026-01-01': [5], 'bad-day': [1] }, 'x y': {} };
    const ab = mergeActivityLogs(A, B), ba = mergeActivityLogs(B, A), again = mergeActivityLogs(ab.merged, ab.merged);
    const n = normalizeWord({ word: 'x', status: 'known', graduatedAt: '2026-01-05', interval: 9, matureAt: 'garbage' });
    const m = mergeSingleWord(
      normalizeWord({ id: 'm', word: 'm', firstKnownAt: '2026-02-01', relapses: 1, lastLapseAt: '2026-03-01', updatedAt: '2026-05-01T00:00:00Z' }),
      normalizeWord({ id: 'm', word: 'm', firstKnownAt: '2026-01-01', relapses: 2, lastLapseAt: '2026-04-01', matureAt: '2026-02-02', updatedAt: '2026-04-01T00:00:00Z' }));
    const rt = unpackWords(packWords([m]))[0];
    return { st, st2, ab: JSON.stringify(ab.merged), same: JSON.stringify(ab.merged) === JSON.stringify(ba.merged), idem: !again.changedLocal && !again.changedRemote,
      n: [n.firstKnownAt, n.maxInterval, n.matureAt], m: [m.firstKnownAt, m.relapses, m.lastLapseAt, m.matureAt], rt: [rt.firstKnownAt, rt.relapses, rt.lastLapseAt, rt.matureAt] };
  });
  ok(pure.st.current === 2 && pure.st.best === 2 && pure.st.activeDays === 4 && pure.st2.current === 2 && pure.st2.todayDone,
    'Streaks: current (alive until the day ends), best, active days; a delivered-only day does not count', JSON.stringify([pure.st, pure.st2]));
  ok(pure.ab === '{"d1":{"2026-01-01":[3,2]},"d2":{"2026-01-01":[5]}}' && pure.same && pure.idem,
    'Daily activity merge is exact across devices (max per device), order-independent, idempotent, drops malformed data', pure.ab);
  ok(pure.n.join() === '2026-01-05,9,' && pure.m.join() === '2026-01-01,2,2026-04-01,2026-02-02' && pure.rt.join() === pure.m.join(),
    'Milestone fields: backfilled from old data, merged (earliest first-dates, latest last-dates, max counts), survive packing', JSON.stringify(pure));

  const outCap = await p.evaluate(() => {
    eventOutbox = [];
    const w = { id: 'cap', word: 'cap' };
    for (let i = 0; i < EVENT_OUTBOX_MAX + 250; i++) logWordEvent(w, 'review', { grade: 'good' });
    saveEventOutbox(true);
    const stored = JSON.parse(localStorage.getItem(STORAGE_EVENT_OUTBOX)).length;
    const ids = new Set(eventOutbox.map(e => e.id)).size;
    eventOutbox = []; saveEventOutbox(true);
    return { stored, ids };
  });
  ok(outCap.stored === 3000 && outCap.ids === 3000, 'Event outbox keeps the newest 3,000 events with unique ids', JSON.stringify(outCap));

  const statsUi = await p.evaluate(() => { words = window.__savedWords; rebuildStatusShadow(); switchTab('stats'); return document.getElementById('statsBody').textContent; });
  ok(/day streak/.test(statsUi) && /Hardest words/.test(statsUi) && /Last 14 days/.test(statsUi), 'Stats tab renders', statsUi.slice(0, 120));

  // ---- Tab names
  const tabs = await p.evaluate(() => [].map.call(document.querySelectorAll('.tab-btn'), b => b.textContent.trim()).join(','));
  ok(tabs === 'Stories,Words,Advanced', 'Tabs: Stories, Words, Advanced', tabs);
  const kindleHidden = await p.evaluate(() => [].every.call(document.querySelectorAll('.kindle-only'), el => el.classList.contains('hidden') && !el.offsetParent));
  ok(kindleHidden, 'Kindle delivery controls are hidden (KINDLE_UI off)');

  // ---- Each setting syncs on its own: another device's older copy can't bring back an old AI effort
  const rules = await p.evaluate(() => {
    const t0 = new Date(Date.now() - 3600e3).toISOString();
    const t2 = new Date(Date.now() + 60e3).toISOString();
    document.getElementById('inpEffort').value = 'low'; onEffortChange();          // chosen here, now
    const remoteRules = { ...buildRulesPayload(), llmEffort: 'xhigh', promptTopic: 'cafe' };
    const remoteTs = { ...cfg.rulesTs, llmEffort: t0, promptTopic: t2 };           // stale effort, newer topic
    const push = mergeRemoteRules({ rules: remoteRules, rulesTs: remoteTs, rulesUpdatedAt: t2 });
    const a = { effort: cfg.llmEffort, topic: cfg.promptTopic, push };
    // Remote has a newer effort: it wins
    const t3 = new Date(Date.now() + 120e3).toISOString();
    mergeRemoteRules({ rules: { ...buildRulesPayload(), llmEffort: 'high' }, rulesTs: { ...cfg.rulesTs, llmEffort: t3 }, rulesUpdatedAt: t3 });
    a.effort2 = cfg.llmEffort;
    a.payloadTs = !!buildDataPayload().rulesTs.llmEffort;
    return a;
  });
  ok(rules.effort === 'low' && rules.topic === 'cafe' && rules.push && rules.effort2 === 'high' && rules.payloadTs, 'Settings merge one by one (old effort from another device is ignored, newer topic taken)', JSON.stringify(rules));

  // ---- Kindle outbox (kobox): the KOReader plugin's events are applied once, by whichever device syncs first
  const kb = await p.evaluate(() => {
    words = window.__savedWords;
    invalidateLexIndex();
    const fresh = words.find(w => !w.deleted && w.status === 'new' && w.word && !w.statusAt);   // not touched by the checks above
    const later = words.find(w => !w.deleted && w.status === 'known' && w.word && w !== fresh);
    const lemma = normForm(fresh.word);
    later.statusAt = '2099-01-01';
    later.updatedAt = '2099-01-01T00:00:00.000Z';   // changed on another device after the Kindle event
    const ev = [
      { id: 'kt1', k: 's', at: '2026-12-12T01:00:00.000Z', l: lemma, to: 'known', m: '' },
      { id: 'kt2', k: 's', at: '2026-12-12T01:00:01.000Z', l: 'кошечка', to: 'learning', m: 'kitty' },
      { id: 'kt3', k: 's', at: '2026-12-12T01:00:02.000Z', l: normForm(later.word), to: 'new', m: '' },
      { id: 'kt4', k: 'd', at: '2026-12-12T01:00:03.000Z', sid: 'story-x' },
      { id: 'kt5', k: 'f', at: '2026-12-12T01:00:04.000Z', f: 'стали', l: 'стать' },
      { junk: true }
    ];
    const r1 = applyKindleBox(ev);
    const custom = wordForLemma('кошечка');
    const r2 = applyKindleBox(ev);
    const payload = buildDataPayload();
    const more = mergeKindleApplied({ other: '2026-12-12T00:00:00.000Z' });
    return {
      r1, r2, freshStatus: fresh.status, laterStatus: later.status,
      custom: custom ? [custom.status, custom.meaning, custom.source] : null,
      done: readerDoc.done['story-x'], fix: readerDoc.fix['стали'] && readerDoc.fix['стали'].l,
      applied: Object.keys(payload.kindleApplied).filter(k => /^kt/.test(k)).length,
      merged: !!kindleApplied().other, more
    };
  });
  ok(kb.r1.count === 5 && kb.r2.count === 0 && kb.freshStatus === 'known' && kb.laterStatus === 'known' &&
     kb.custom && kb.custom[1] === 'kitty' && kb.custom[2] === 'custom' && ['learning', 'dont_know'].includes(kb.custom[0]) &&
     kb.done === '2026-12-12T01:00:03.000Z' && kb.fix === 'стать' && kb.applied === 5 && kb.merged && kb.more,
     'Kindle outbox: events applied once (status, new word, story done, correction), a later change elsewhere wins, ids synced', JSON.stringify(kb));

  // Kindle setting changes ('r' events): a newer change is taken, an older one loses to a later change here
  const kr = await p.evaluate(() => {
    stampRuleFields();
    cfg.rulesTs.promptTopic = '2026-12-12T05:00:00.000Z';
    cfg.promptTopic = 'here';
    cfg.rulesSeen.promptTopic = 'here';
    const later = s => new Date(Date.now() + 60e3 + s * 1000).toISOString();   // after the settings stamped just now
    const kr1At = later(0);
    const r = applyKindleBox([
      { id: 'kr1', k: 'r', at: kr1At, key: 'storyLengthWords', v: 700 },
      { id: 'kr2', k: 'r', at: '2026-12-12T04:00:00.000Z', key: 'promptTopic', v: 'kindle' },
      { id: 'kr3', k: 'r', at: later(1), key: 'readerAutoKnown', v: true },
      { id: 'kr4', k: 'r', at: later(2), key: 'language', v: 'de' }
    ]);
    const payload = buildDataPayload();
    return { r, len: cfg.storyLengthWords, topic: cfg.promptTopic, auto: payload.rules.readerAutoKnown,
      ts: payload.rulesTs.storyLengthWords === kr1At, lang: cfg.language, applied: !!payload.kindleApplied.kr4 };
  });
  ok(kr.r.rules === 2 && kr.len === 700 && kr.topic === 'here' && kr.auto === true && kr.ts === true && kr.lang !== 'de' && kr.applied,
    'Kindle settings: newer changes taken with their time, older ones lose, unknown keys ignored', JSON.stringify(kr));

  // Kindle flashcards ('v' events): graded with the Flashcards page's own rules, once; a later review here wins
  const kv = await p.evaluate(() => {
    const live = words.filter(w => !w.deleted && w.word);
    const lw = live.find(w => w.status === 'learning') || live[0];
    lw.status = 'learning'; lw.reps = 0; lw.lastReviewed = '2026-12-10'; lw.nextReview = '2026-12-11';
    const kw = live.find(w => w.status === 'known' && w !== lw) || live[1];
    kw.status = 'known'; kw.interval = 3; kw.easeFactor = 2.5; kw.lastReviewed = '2026-12-13'; kw.nextReview = '2026-12-16';
    const nw = live.find(w => w.status === 'new' && w !== lw && w !== kw);
    invalidateLexIndex();
    const ev = [
      { id: 'kv1', k: 'v', at: '2026-12-12T09:00:00.000Z', day: '2026-12-12', l: normForm(lw.word), g: 'good' },
      { id: 'kv2', k: 'v', at: '2026-12-12T09:00:01.000Z', day: '2026-12-12', l: normForm(kw.word), g: 'again' },
      { id: 'kv3', k: 'v', at: '2026-12-12T09:00:02.000Z', day: '2026-12-12', l: normForm(nw.word), g: 'good' },
      { id: 'kv4', k: 'v', at: '2026-12-12T09:00:03.000Z', day: '2026-12-12', l: normForm(lw.word), g: 'bogus' }
    ];
    const r1 = applyKindleBox(ev);
    const r2 = applyKindleBox(ev);
    return { r1, r2, lReps: lw.reps, lNext: lw.nextReview, lLast: lw.lastReviewed, kStatus: kw.status, kIv: kw.interval, nStatus: nw.status,
      applied: ['kv1', 'kv2', 'kv3', 'kv4'].every(id => !!kindleApplied()[id]) };
  });
  ok(kv.r1.count === 4 && kv.r1.reviews === 1 && kv.r2.count === 0 && kv.lReps === 1 && kv.lNext === '2026-12-13' && kv.lLast === '2026-12-12' &&
     kv.kStatus === 'known' && kv.kIv === 3 && kv.nStatus === 'new' && kv.applied,
    'Kindle flashcards: a review is graded once with the same rules; a later review here wins; new words and bad grades are skipped', JSON.stringify(kv));

  // Events applied days after they were made: each counts on its own day, so a later one is not taken for old news
  const kd = await p.evaluate(() => {
    const fresh = words.filter(w => !w.deleted && w.status === 'new' && w.word).slice(0, 2);
    fresh.forEach(w => { w.statusAt = ''; });   // as if last changed before the events (the checks above did it today)
    const la = normForm(fresh[0].word), lb = normForm(fresh[1].word);
    const r = applyKindleBox([
      { id: 'kd1', k: 's', at: '2026-12-10T09:00:00.000Z', l: la, to: 'learning', m: '' },
      { id: 'kd2', k: 's', at: '2026-12-10T09:05:00.000Z', l: la, to: 'known', m: '' },
      { id: 'kd3', k: 's', at: '2026-12-10T09:06:00.000Z', l: lb, to: 'known', m: '' },
      { id: 'kd4', k: 'v', at: '2026-12-11T09:00:00.000Z', day: '2026-12-11', l: lb, g: 'good' }
    ]);
    const r2 = applyKindleBox([{ id: 'kd5', k: 's', at: '2026-12-11T10:00:00.000Z', l: la, to: 'ignored', m: '' }]);
    const b = wordForLemma(lb);
    return { words: r.words, reviews: r.reviews, r2: r2.words, a: wordForLemma(la).status, bLast: b.lastReviewed, bReps: b.reps, need: cfg.gradReps, since: b.statusAt };
  });
  ok(kd.words === 3 && kd.reviews === 1 && kd.r2 === 1 && kd.a === 'ignored' && kd.bLast === '2026-12-11' && kd.bReps === kd.need + 1 && kd.since === '2026-12-10',
    'Kindle events applied days later count on the day they were made: two changes of one word, and an answer after Known, are all kept', JSON.stringify(kd));

  // Kindle story tags ('t' events): kept in the reader doc, the newest change wins, merged across devices
  const kt = await p.evaluate(() => {
    const r1 = applyKindleBox([
      { id: 'kt-a', k: 't', at: '2026-12-12T10:00:00.000Z', sid: 'story-t', tags: ['кафе', 'travel'] },
      { id: 'kt-b', k: 't', at: '2026-12-12T09:00:00.000Z', sid: 'story-t', tags: ['older'] }
    ]);
    const tags = readerDoc.tags['story-t'] && readerDoc.tags['story-t'].t.join(',');
    const merged = mergeReaderDocs(cleanReaderDoc(JSON.parse(JSON.stringify(readerDoc))),
      cleanReaderDoc({ stories: [], done: {}, fix: {}, tags: { 'story-t': { t: ['newest'], at: '2026-12-12T11:00:00.000Z' }, other: { t: ['x'], at: '2026-12-01T00:00:00.000Z' } } }));
    return { r1, tags, merged: merged.tags['story-t'].t.join(','), other: !!merged.tags.other, key: readerDocKey(merged).indexOf('newest') > 0 };
  });
  ok(kt.r1.reader === 2 && kt.tags === 'кафе,travel' && kt.merged === 'newest' && kt.other && kt.key,
    'Kindle story tags: kept in the reader doc, newest wins, merged across devices', JSON.stringify(kt));

  ok(errors.length === 0, 'No page errors', errors.join(' | '));
  // ---- A model that refuses the cache parameters (run last: it generates another story)
  rejectCache = true;
  const bodiesBefore = storyBodies.length;
  const plainGen = await p.evaluate(() => generateStoryDirect(true, { forceEmail: false }));
  rejectCache = false;
  const saved = await p.evaluate(() => localStorage.getItem('lexi_llm_cache_params'));
  const plainBodies = storyBodies.slice(bodiesBefore);
  ok(plainGen.ok && rejected400 === 1 && /"gpt-6-luna":"plain"/.test(saved || '') && plainBodies.length > 0 && plainBodies.every(b => !b.prompt_cache_options && typeof b.messages[0].content === 'string'),
    'A model that refuses the cache parameters is sent plain from then on', JSON.stringify({ ok: plainGen.ok, rejected400, saved, sent: plainBodies.length }));
  await p.evaluate(() => localStorage.removeItem('lexi_llm_cache_params'));
  await browser.close();
  console.log(failed ? `${failed} feature check(s) failed` : 'All feature checks passed');
  process.exit(failed ? 1 : 0);
})();
