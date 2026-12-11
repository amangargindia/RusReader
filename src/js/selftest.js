// LexiMeter: In-app audit self-test (Setup → Run Full Audit).
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function runSelfTest() {
  const out = document.getElementById('selfTestOutput');
  const results = [];
  let passCount = 0;
  let failCount = 0;
  const check = (name, fn) => {
    try {
      const detail = fn();
      passCount++;
      results.push(`<div class="c-emerald">✓ ${escapeHtml(name)}${detail ? ' — ' + escapeHtml(detail) : ''}</div>`);
    } catch (err) {
      failCount++;
      results.push(`<div class="c-rose">✗ ${escapeHtml(name)} — ${escapeHtml(err.message || String(err))}</div>`);
    }
  };

  check('No Secrets in Source & Zero-CDN CSS', () => {
    if (DEFAULT_CFG.llmKey || DEFAULT_CFG.gistToken || DEFAULT_CFG.kindleWebhookUrl || DEFAULT_CFG.brevoApiKey) {
      throw new Error('A secret is hardcoded in DEFAULT_CFG (js/state.js)');
    }
    if (document.querySelector('script[src*="tailwindcss"]')) throw new Error('Tailwind CDN still present');
    const missing = [!cfg.llmKey && 'LLM key', !cfg.gistToken && 'GitHub token', !hasKindleEmailConfigured() && 'Kindle relay'].filter(Boolean);
    return missing.length ? `Source clean • not yet set on this device: ${missing.join(', ')}` : `Source clean • this device has its keys (${cfg.llmModel})`;
  });

  check('Encrypted Key Vault (no plaintext keys in page)', () => {
    const leak = PRISTINE_HTML_SOURCE.match(/ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|sk-(?:proj-)?[A-Za-z0-9_-]{30,}/);
    if (leak) throw new Error('A plaintext key is visible in the page source');
    const sample = '{"g":"ghp_test","k":"sk-test","w":"https://hook"}';
    if (xorHexDecrypt(xorHexEncrypt(sample, 'pin-123'), 'pin-123') !== sample) throw new Error('Legacy vault round-trip failed');
    const v2 = vaultEncryptV2(sample, 'long passphrase');
    if (vaultDecrypt(v2, 'long passphrase') !== sample) throw new Error('v2 vault round-trip failed');
    if (vaultDecrypt(v2, 'wrong passphrase') !== null) throw new Error('v2 vault accepted a wrong passphrase');
    const fmt = ENCRYPTED_VAULT ? (ENCRYPTED_VAULT.indexOf('v2:') === 0 ? 'strong v2' : 'legacy') : 'none';
    return `Vault present (${fmt} format) • locked=${vaultNeedsUnlock()} • legacy + v2 round-trips OK`;
  });

  check('Beginner Scaffold Prompt Mode & Strict Word/English-GR Guard', () => {
    const rules = buildFixedRulesText(93, 7, 5, 350);
    if (!rules.includes('Beginner Scaffold Vocabulary Rule') || !rules.includes('350') || !rules.includes('WRITTEN STRICTLY IN ENGLISH') || !rules.includes('Count ONLY')) {
      throw new Error('Strict English GR or target-only length rule missing');
    }
    const badDraft = 'Он идёт домой.\nEN: He walks home.\nGR: Глагол идти стоит в настоящем времени.';
    const shortDraft = 'Он идёт домой. Она ждёт его.\nEN: He walks home. She waits for him.\nGR: "идёт" and "ждёт" are present tense verbs.';
    if (!checkInterlinearQuality(badDraft, 200).grNotEnglish || !checkInterlinearQuality(badDraft, 200).tooShort) {
      throw new Error('Quality guard failed to flag Russian GR or short Russian text');
    }
    const qUnder = checkInterlinearQuality(shortDraft, 8);   // 90% of 8 = 7 words needed
    if (!qUnder.tooShort || qUnder.targetWordCount !== 6 || qUnder.minExpectedWords !== 7) {
      throw new Error(`Expected 6 words to fail the 90% minimum of 8 (got ${qUnder.targetWordCount}/${qUnder.minExpectedWords})`);
    }
    if (checkInterlinearQuality(shortDraft, 7).tooShort) throw new Error('6 of 7 words is within the ±10% tolerance and should pass');
    const qExact = checkInterlinearQuality(shortDraft, 6);
    if (qExact.tooShort || qExact.grNotEnglish) {
      throw new Error('Exact minimum length with English GR should pass');
    }
    return '±10% target-only length + English GR guard verified';
  });

  check('3-Way Cloud Conflict Merge & Tombstones', () => {
    const localMock = [
      normalizeWord({ id: 'a1', word: 'дом', status: 'known', reps: 4, updatedAt: '2026-11-27T10:00:00Z' }),
      normalizeWord({ id: 'a2', word: 'лес', status: 'new', reps: 0, updatedAt: '2026-11-26T08:00:00Z' })
    ];
    const remoteMock = [
      normalizeWord({ id: 'a1', word: 'дом', status: 'learning', reps: 1, updatedAt: '2026-11-27T08:00:00Z' }),
      normalizeWord({ id: 'a2', word: 'лес', status: 'known', reps: 3, updatedAt: '2026-11-27T09:00:00Z' }),
      normalizeWord({ id: 'a3', word: 'река', status: 'new', deleted: true, updatedAt: '2026-11-27T09:30:00Z' })
    ];
    const m = mergeWordLists(localMock, remoteMock).merged;
    if (m.find(x => x.id === 'a1').status !== 'known' || m.find(x => x.id === 'a2').status !== 'known' || !m.find(x => x.id === 'a3').deleted) {
      throw new Error('Merge chose stale state');
    }
    return 'Newer device wins per word + deletions preserved';
  });

  check('Adaptive SM-2 & Practice-Ahead Guard', () => {
    const today = todayStr();
    const card = normalizeWord({ id: 't1', word: 'книга', status: 'known', interval: 7, easeFactor: 2.5, lastReviewed: today });
    const out1 = applyCardRating(card, 'good', today, true);
    if (card.interval !== 7 || out1 !== 'known_practiced_same_day') throw new Error(`Interval ballooned to ${card.interval}`);
    const card2 = normalizeWord({ id: 't2', word: 'окно', status: 'known', interval: 7, easeFactor: 2.5, lastReviewed: '2026-11-20' });
    applyCardRating(card2, 'again', today, false);
    if (card2.lapses !== 1 || card2.easeFactor >= 2.5) throw new Error('SM-2 ease penalty failed');
    return 'Same-day interval locked; lapse lowers EF to ' + card2.easeFactor;
  });

  check('Verified Passive-SRS Stem Scanner & Interlinear Filter', () => {
    const sample = 'Я иду по [[дороге]] и вижу дом.\nEN: I walk along the road and see a book.\nGR: Prepositional/dative note about книга.';
    const targetOnly = extractTargetOnlyText(sample);
    const toks = tokenizeStoryLower(targetOnly);
    if (!wordMatchesInText('дорога', toks) || !wordMatchesInText('дом', toks) || wordMatchesInText('книга', toks)) {
      throw new Error('Interlinear target filter or stem match failed');
    }
    return 'Ignores EN/GR lines & matches inflected Russian stems';
  });

  check('Russian Inflection Matcher (no prefix false positives)', () => {
    const t = s => tokenizeStoryLower(s);
    const cases = [
      ['дом', 'дома домой дому', 3], ['дом', 'домашний', 0], ['стол', 'на столе столица сто', 1],
      ['книга', 'книгу книгами книжка', 2], ['говорить', 'говорю говорил говоришь', 3],
      ['читать', 'читаешь читала', 2], ['время', 'времени временем', 2], ['новый', 'новая нового новость', 2],
      ['учиться', 'учусь учится', 2], ['рисовать', 'рисую рисовал', 2], ['стать', 'сто стал', 1]
    ];
    for (const [lemma, text, want] of cases) {
      const got = countWordHits(lemma, t(text));
      if (got !== want) throw new Error(`"${lemma}" in "${text}": expected ${want}, got ${got}`);
    }
    return `${cases.length} lemma/inflection cases correct`;
  });

  check('Do Not Know Queue (FIFO refill within learning cap)', () => {
    const saved = words;
    try {
      words = Array.from({ length: cfg.learningCap }, (_, i) => normalizeWord({ id: `l${i}`, word: `учу${i}`, status: 'learning' }));
      words.push(normalizeWord({ id: 'q2', word: 'второй', status: 'dont_know', queuedAt: '2026-11-28T00:00:02Z', rank: 1 }));
      words.push(normalizeWord({ id: 'q1', word: 'первый', status: 'dont_know', queuedAt: '2026-11-28T00:00:01Z', rank: 9 }));
      if (refillLearningQueueFromDontKnow().length !== 0) throw new Error('Refilled past learningCap');
      words[0].status = 'known';
      const pulled = refillLearningQueueFromDontKnow();
      if (pulled.length !== 1 || pulled[0].id !== 'q1') throw new Error('Oldest queued word was not pulled first');
      if (!pulled[0].learningStartedAt) throw new Error('Pulled word has no learning start date');
      const restored = unpackWords(packWords(words)).find(w => w.id === 'q2');
      if (restored.status !== 'dont_know' || !restored.queuedAt) throw new Error('Queue status lost in packed storage');
      return `Cap respected • oldest pulled first • queue survives packing`;
    } finally {
      words = saved;
    }
  });

  check('Learning Cap Respected on "Again"', () => {
    const saved = words;
    try {
      const today = todayStr();
      words = Array.from({ length: cfg.learningCap }, (_, i) => normalizeWord({ id: `cap${i}`, word: `слово${i}`, status: 'learning' }));
      const k = normalizeWord({ id: 'capK', word: 'окно', status: 'known', interval: 9 });
      words.push(k);
      if (applyCardRating(k, 'again', today, false) !== 'again_kept_known' || k.status !== 'known' || k.interval !== 0) throw new Error('Known word was demoted past the cap');
      words.shift();
      const k2 = normalizeWord({ id: 'capK2', word: 'дверь', status: 'known', interval: 9 });
      words.push(k2);
      if (applyCardRating(k2, 'again', today, false) !== 'again' || k2.status !== 'learning') throw new Error('Known word not demoted when a slot was free');
      return 'Full queue keeps word Known; free slot moves it to Learning';
    } finally {
      words = saved;
    }
  });

  check('EPUB 3 Interlinear, DB Vocab (Learning+Known) & Webhook Payload', () => {
    const interlinear = 'Это [[утро]] тихое.\nEN: This morning is quiet.\nGR: Neuter nominative singular.';
    const pkg = buildEpubPackage(
      'Утренняя дорога',
      interlinear,
      [{ word: 'утро', pos: 'noun', meaning: 'morning' }],
      true,
      [{ word: 'дом', pos: 'noun', meaning: 'house' }]
    );
    if (!pkg.blob || pkg.blob.size < 4000) throw new Error('EPUB too small');
    if (!pkg.chapterXhtml.includes('line-en') || !pkg.chapterXhtml.includes('line-gr') || !pkg.chapterXhtml.includes('Known Words Used')) {
      throw new Error('Missing interlinear or Known Words DB section');
    }
    const dp = new DOMParser();
    if (dp.parseFromString(pkg.contentOpf, 'application/xml').getElementsByTagName('parsererror').length) throw new Error('Invalid content.opf');
    if (dp.parseFromString(pkg.chapterXhtml, 'application/xhtml+xml').getElementsByTagName('parsererror').length) throw new Error('Invalid chapter1.xhtml');
    const wh = buildWebhookPayloadObject('UEsDBBQAAAAI', 'test.epub', 'Test');
    if (!wh.dataUri || !wh.base64) throw new Error('Webhook missing dataUri or base64');
    return `${Math.round(pkg.blob.size / 1024)} KB valid EPUB 3 + Dual dataUri/base64 payload OK`;
  });

  check('Reader: word forms → dictionary word, comprehension & story-buffer merge', () => {
    // Runs on a scratch word list and reader doc; your own are put back afterwards
    const savedWords = words, savedDoc = readerDoc;
    try {
      words = [normalizeWord({ id: 't1', word: 'книга', status: 'known' }), normalizeWord({ id: 't2', word: 'стать', status: 'learning' }),
        normalizeWord({ id: 't3', word: 'сталь', status: 'new' })];
      invalidateLexIndex();
      readerDoc = emptyReaderDoc();
      const story = { id: 'x', s: [{ ru: 'Анна читает книгу. Мы стали.' }], f: { 'книгу': ['книга'], 'стали': ['стать', 'сталь'], 'читает': ['читать'], 'мы': ['мы'] }, n: ['анна'] };
      const cov = storyCoverage(story);
      if (cov.tokens !== 5 || cov.known !== 3 || cov.learning !== 1 || cov.unknown !== 1) throw new Error(`Coverage miscounted: ${JSON.stringify(cov)}`);
      if (storyLemmaOf(story, 'Книгу') !== 'книга' || readerStatusOfWord(wordForLemma(storyLemmaOf(story, 'книгу'))) !== 'known') throw new Error('Form → word lookup failed');
      readerDoc.fix = { 'стали': { l: 'сталь', t: '2026-01-01' } };
      if (storyLemmaOf(story, 'стали') !== 'сталь') throw new Error('A correction ("not this word") was not applied');
      const s1 = cleanReaderStory({ id: 'a', createdAt: '1', s: [{ ru: 'Да.' }] }), s2 = cleanReaderStory({ id: 'b', createdAt: '2', s: [{ ru: 'Нет.' }] });
      const m = mergeReaderDocs({ stories: [s1], done: {}, fix: {}, updatedAt: '' }, { stories: [s2], done: { a: '2026-01-01' }, fix: {}, updatedAt: '' });
      if (m.stories.length !== 2 || !m.done.a) throw new Error('Story buffer merge lost a story or a finished mark');
      return `${cov.tokens} words → ${cov.pct}% understood • correction applied • merge keeps both devices' stories`;
    } finally {
      words = savedWords;
      readerDoc = savedDoc;
      invalidateLexIndex();
    }
  });

  const summaryHtml = failCount === 0
    ? `<div class="c-emerald font-semibold" style="margin-bottom: 4px;">Summary: ${passCount}/${results.length} diagnostics passed (0 failed)</div>`
    : `<div class="c-rose font-semibold" style="margin-bottom: 4px;">Summary: ${failCount} of ${results.length} diagnostics failed (${passCount} passed)</div>`;

  out.innerHTML = summaryHtml + results.join('');
  out.classList.remove('hidden');
  if (failCount === 0) {
    showToast(`All ${passCount} audit diagnostics passed!`);
  } else {
    showToast(`${failCount} of ${results.length} audit diagnostics failed`);
  }
}
