// LexiMeter reader (index.html, the front page): open it and read. Shows the next ready story, paginated to the
// screen (no scrolling: e-ink friendly). Every Russian word is tappable:
//   • first tap: a small popup with the dictionary form and English meaning; a NEW word becomes LEARNING
//   • tapping the same word again cycles LEARNING → KNOWN → NEW (the popup also has New / Learning / Known / Ignore)
//   • turning the page marks every NEW word on it you did not tap as KNOWN (LingQ-style; Setup → Reader can turn it off)
// Status is stored per dictionary word (lemma.js), so every form of a word changes together. Changes save at once
// and reach the cloud through the normal sync (sync.js). Status is shown with underlines (dotted = new,
// solid = learning, none = known), plus colour on colour screens.
// Kept deliberately small for the Kindle's old, slow browser: no animation, one layout pass per story.
// Classic script: shares globals with the other js/*.js files. Load order is set in reader.html.

const READER_TAP_CYCLE = { new: 'learning', learning: 'known', known: 'new', ignored: 'new' };
const READER_PARA_SENTENCES = 3;

let rdStory = null;      // the story being read
let rdPages = [];        // [[first sentence, last sentence]] per text page; one more page after them lists the words
let rdPage = 0;
let rdPopLemma = '';
let rdPopForm = '';
let rdPopSentence = -1;
let rdPopShowSentence = false;
let rdTouched = {};      // dictionary words tapped on this page: never auto-marked Known
let rdLayoutKey = '';
let rdResizeTimer = null;

function $rd(id) {
  return document.getElementById(id);
}

function readerIsKindle() {
  return /Kindle|Silk|KFAPWI|KFTT/i.test(navigator.userAgent || '');
}

function readerColorOn() {
  if (cfg.readerColor === 'on') return true;
  if (cfg.readerColor === 'off') return false;
  return !readerIsKindle();
}

function readerFontPx() {
  if (cfg.readerFont > 0) return cfg.readerFont;
  if (readerIsKindle()) return 24;
  return (window.innerWidth || 600) < 500 ? 20 : 22;
}

function applyReaderLook() {
  document.body.className = readerColorOn() ? 'rd-color' : '';
  const px = `${readerFontPx()}px`;
  $rd('rdPage').style.fontSize = px;
  $rd('rdMeasure').style.fontSize = px;
}

// ---- statuses -----------------------------------------------------------------------------------------
function readerStatusOfLemma(lemma, form) {
  const w = wordForLemma(lemma);
  if (!w && form && isStoryName(rdStory, form)) return 'ignored';   // a name, not vocabulary
  return readerStatusOfWord(w);
}

function statusClass(st) {
  return st === 'new' ? 'w wn' : st === 'learning' ? 'w wl' : st === 'ignored' ? 'w wi' : 'w';
}

// Words you tap while reading jump the Do Not Know queue: they are the ones your next stories should teach
function frontOfQueueIso() {
  let min = '';
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w && !w.deleted && w.status === 'dont_know' && w.queuedAt && (!min || w.queuedAt < min)) min = w.queuedAt;
  }
  const t = min ? Date.parse(min) - 1000 : Date.now();
  return new Date(isFinite(t) ? t : Date.now()).toISOString();
}

// Sets a dictionary word to a reader status (new | learning | known | ignored). A word that is not in your list
// yet is added as a custom word (with the story's meaning). Logged like any other status change (via 'reader').
function setLemmaStatus(lemma, target, meaningHint) {
  return withEventVia('reader', () => {
    let w = wordForLemma(lemma);
    const today = todayStr();
    if (!w) {
      if (target === 'new') return null;   // not in your list already means new
      w = normalizeWord({ id: genWordId(), word: normForm(lemma), meaning: meaningHint || '', source: 'custom', status: 'new', createdAt: today, updatedAt: nowIso() });
      words.push(w);
      invalidateLexIndex();
      statusShadow.set(w.id, 'new');
      logWordEvent(w, 'add', { to: target, detail: { source: 'reader' } });
      bumpActivity('added');
    }
    if (readerStatusOfWord(w) === target) return w;
    const prev = w.status;
    if (target === 'known') {
      w.status = 'known';
      w.reps = Math.max(w.reps || 0, cfg.gradReps);
      w.interval = Math.max(w.interval || 0, 7);
      w.nextReview = addDays(today, w.interval);
      w.lastReviewed = today;
      w.graduatedAt = w.graduatedAt || today;
      w.queuedAt = '';
      if (prev === 'learning' && w.learningStartedAt) stampGraduation(w, today);
      touchWord(w);
    } else if (target === 'learning') {
      w.queuedAt = frontOfQueueIso();
      queueAsDontKnow(w);
    } else {
      w.status = target === 'ignored' ? 'ignored' : 'new';
      w.reps = 0;
      w.interval = 0;
      w.nextReview = '';
      w.lastReviewed = '';
      w.graduatedAt = '';
      w.queuedAt = '';
      touchWord(w);
    }
    refillLearningQueueFromDontKnow();
    return w;
  });
}

// ---- story text → HTML ----------------------------------------------------------------------------------
function sentenceHtml(si) {
  const text = String(rdStory.s[si].ru || '');
  const re = new RegExp(RU_WORD_SRC, 'g');
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    out += escapeHtml(text.slice(last, m.index));
    const f = normForm(m[0]);
    const st = readerStatusOfLemma(storyLemmaOf(rdStory, f), f);
    out += `<span class="${statusClass(st)}" data-f="${escapeHtml(f)}" data-s="${si}">${escapeHtml(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + escapeHtml(text.slice(last));
}

// Paragraphs: a new one for each line of dialogue (starts with a dash) and every few sentences otherwise
function readerParagraphs(story) {
  const paras = [];
  let cur = [];
  story.s.forEach((sent, i) => {
    const dialogue = /^\s*[—–-]/.test(sent.ru);
    if (cur.length && (dialogue || cur.length >= READER_PARA_SENTENCES || /^\s*[—–-]/.test(story.s[cur[0]].ru))) {
      paras.push(cur);
      cur = [];
    }
    cur.push(i);
  });
  if (cur.length) paras.push(cur);
  return paras;
}

function rangeHtml(from, to, withMarkers) {
  let html = '';
  readerParagraphs(rdStory).forEach(p => {
    const inRange = p.filter(i => i >= from && i <= to);
    if (!inRange.length) return;
    html += '<p>' + inRange.map(i => (withMarkers ? `<i class="mk" id="mks${i}"></i>` : '') + sentenceHtml(i) +
      (withMarkers ? `<i class="mk" id="mke${i}"></i>` : '')).join(' ') + '</p>';
  });
  return html;
}

// ---- pagination: one off-screen layout of the whole story, then split at sentence ends --------------------
function availableHeight(firstPage) {
  const winH = window.innerHeight || document.documentElement.clientHeight || 700;
  const top = $rd('rdTop').offsetHeight + ($rd('pinUnlockCard').offsetHeight || 0);
  const nav = $rd('rdNav').offsetHeight;
  const title = firstPage ? $rd('rdTitle').offsetHeight + 8 : 0;
  return Math.max(120, winH - top - nav - title - 28);
}

function paginateStory() {
  const page = $rd('rdPage');
  const meas = $rd('rdMeasure');
  const n = rdStory.s.length;
  meas.style.width = `${page.clientWidth || (window.innerWidth - 32)}px`;
  meas.innerHTML = rangeHtml(0, n - 1, true);
  const lineH = Math.ceil(readerFontPx() * 1.75);
  const starts = [], ends = [];
  for (let i = 0; i < n; i++) {
    starts.push(($rd(`mks${i}`) || {}).offsetTop || 0);
    ends.push(($rd(`mke${i}`) || {}).offsetTop || 0);
  }
  meas.innerHTML = '';
  const pages = [];
  let from = 0;
  let pageTop = starts[0];
  let avail = availableHeight(true) - lineH;   // one line of slack: a page re-wraps slightly differently
  for (let i = 0; i < n; i++) {
    if (i > from && ends[i] + lineH - pageTop > avail) {
      pages.push([from, i - 1]);
      from = i;
      pageTop = starts[i];
      avail = availableHeight(false) - lineH;
    }
  }
  pages.push([from, n - 1]);
  return pages;
}

function layoutKey() {
  return [rdStory ? rdStory.id : '', window.innerWidth, window.innerHeight, readerFontPx()].join('|');
}

function ensureLayout() {
  if (!rdStory) { rdPages = []; return; }
  const key = layoutKey();
  if (key === rdLayoutKey && rdPages.length) return;
  // Keep the reading position across a re-layout: stay on the page holding the same first sentence
  const firstSentence = rdPages[rdPage] ? rdPages[rdPage][0] : -1;
  rdPages = paginateStory();
  rdLayoutKey = key;
  if (firstSentence >= 0) {
    for (let p = 0; p < rdPages.length; p++) if (rdPages[p][0] <= firstSentence && firstSentence <= rdPages[p][1]) rdPage = p;
  }
  rdPage = Math.min(rdPage, rdPages.length);
}

// ---- rendering ------------------------------------------------------------------------------------------
function isWordsPage() {
  return rdStory && rdPage >= rdPages.length;
}

function renderReader() {
  hidePop();
  rdTouched = {};
  const pageEl = $rd('rdPage');
  const titleEl = $rd('rdTitle');
  if (!rdStory) {
    titleEl.textContent = '';
    pageEl.innerHTML = emptyHtml();
    $rd('rdPrev').disabled = true;
    $rd('rdNext').disabled = !readerFinished().length && !readerUnread().length;
    $rd('rdNext').innerHTML = 'Check again';
    $rd('rdPageNo').textContent = '';
    readerUpdateProgress();
    return;
  }
  ensureLayout();
  titleEl.textContent = rdPage === 0 ? rdStory.title : '';
  titleEl.style.display = rdPage === 0 ? '' : 'none';
  if (isWordsPage()) {
    pageEl.innerHTML = wordsPageHtml();
  } else {
    const r = rdPages[rdPage];
    pageEl.innerHTML = rangeHtml(r[0], r[1], false);
    trimOverflow();
  }
  const total = rdPages.length + 1;
  $rd('rdPrev').disabled = rdPage === 0;
  $rd('rdNext').disabled = false;
  $rd('rdNext').innerHTML = isWordsPage() ? 'Next story &#8250;' : rdPage === rdPages.length - 1 ? 'Words &#8250;' : 'Next &#8250;';
  $rd('rdPageNo').textContent = `${rdPage + 1} / ${total}`;
  saveReaderPos();
  readerUpdateProgress();
}

// A page that re-wrapped taller than the screen loses its last sentence(s) to the next page
function trimOverflow() {
  const pageEl = $rd('rdPage');
  const avail = availableHeight(rdPage === 0);
  let r = rdPages[rdPage];
  let guard = 0;
  while (pageEl.offsetHeight > avail && r[1] > r[0] && guard++ < 20) {
    r = [r[0], r[1] - 1];
    pageEl.innerHTML = rangeHtml(r[0], r[1], false);
  }
  if (r[1] !== rdPages[rdPage][1]) {
    const moved = rdPages[rdPage][1];
    rdPages[rdPage] = r;
    // The cut sentences start the next page; later pages keep their own breaks
    if (rdPages[rdPage + 1]) rdPages[rdPage + 1] = [r[1] + 1, rdPages[rdPage + 1][1]];
    else rdPages.push([r[1] + 1, moved]);
  }
}

// Updates the underlines on the current page in place (no re-layout: kinder to e-ink)
function refreshPageStatuses() {
  const spans = $rd('rdPage').getElementsByTagName('span');
  for (let i = 0; i < spans.length; i++) {
    const f = spans[i].getAttribute('data-f');
    if (!f) continue;
    const cls = statusClass(readerStatusOfLemma(storyLemmaOf(rdStory, f), f));
    if (spans[i].className !== cls) spans[i].className = cls;
  }
}

// ---- no story ready: "Make a story now" asks GitHub to write one, then this page checks back --------
const RD_WAIT_MS = 15 * 60000;        // keep checking for this long after asking
const RD_WAIT_EVERY_MS = 30000;
let rdWaitUntil = 0;
let rdWaitTimer = null;
let rdMakeNote = '';
let rdMakeFailed = false;

function emptyHtml() {
  const done = readerFinished();
  const again = done.length
    ? `<p class="rd-muted">Or read one again:</p>${done.map(s => `<p><a href="#" class="rd-again" data-id="${escapeHtml(s.id)}">${escapeHtml(s.title)}</a></p>`).join('')}`
    : '';
  if (!cloudReady()) return `<p>Enter your PIN above once on this device to load your stories.</p>${again}`;
  const here = `<p class="rd-muted">You can also <a href="${SETTINGS_URL}" class="rd-again-link">write one on this device in Settings</a>.</p>`;
  if (rdWaitUntil > Date.now()) {
    return `<p><strong>Your story is being written.</strong></p>` +
      `<p>It usually takes 3 to 6 minutes. Keep this page open: it checks every 30 seconds and opens the story when it arrives.</p>` +
      (rdMakeNote ? `<p class="rd-muted">${escapeHtml(rdMakeNote)}</p>` : '') + here + again;
  }
  return `<p>No story is ready yet.</p>` +
    `<p><button type="button" class="rd-btn rd-make" data-make="1">Make a story now</button></p>` +
    (rdMakeNote ? `<p class="rd-muted">${escapeHtml(rdMakeNote)}</p>` : '') +
    (rdMakeFailed ? here : '') + again;
}

function readerMakeStory() {
  rdMakeNote = 'Asking GitHub...';
  rdMakeFailed = false;
  renderReader();
  return Promise.resolve(requestStoryRefill(true)).then(r => {
    rdMakeNote = r.ok ? '' : r.message;
    rdMakeFailed = !r.ok;
    if (r.ok) startStoryWait();
    renderReader();
    return r;
  });
}

function startStoryWait() {
  rdWaitUntil = Date.now() + RD_WAIT_MS;
  if (rdWaitTimer) clearInterval(rdWaitTimer);
  rdWaitTimer = setInterval(checkForNewStory, RD_WAIT_EVERY_MS);
}

function stopStoryWait() {
  rdWaitUntil = 0;
  if (rdWaitTimer) { clearInterval(rdWaitTimer); rdWaitTimer = null; }
}

function checkForNewStory() {
  if (Date.now() > rdWaitUntil) {
    stopStoryWait();
    rdMakeNote = 'No story arrived yet. GitHub may be busy: try again, or write one in Settings.';
    rdMakeFailed = true;
    if (!rdStory) renderReader();
    return Promise.resolve(false);
  }
  return Promise.resolve(syncReaderDoc()).catch(() => false).then(() => {
    if (readerUnread().length) {
      stopStoryWait();
      rdMakeNote = '';
      if (!rdStory) openSavedOrNext();
      readerUpdateProgress();
      return true;
    }
    return false;
  });
}

// The last page of every story: its learning words and the words still new to you, with meanings
function wordsPageHtml() {
  const seen = {};
  const learning = [], fresh = [];
  storyWordTokens(rdStory).forEach(t => {
    const f = normForm(t.form);
    const lemma = storyLemmaOf(rdStory, f);
    if (seen[lemma]) return;
    seen[lemma] = true;
    const st = readerStatusOfLemma(lemma, f);
    if (st === 'learning') learning.push(lemma);
    else if (st === 'new') fresh.push(lemma);
  });
  (rdStory.learn || []).forEach(id => {
    const w = words.find(x => x.id === id);
    if (w && !seen[normForm(w.word)] && readerStatusOfWord(w) === 'learning') learning.push(normForm(w.word));
  });
  const row = l => {
    const m = meaningForLemma(rdStory, l);
    return `<li><b>${escapeHtml(l)}</b>${m ? ` &mdash; ${escapeHtml(m)}` : ''}</li>`;
  };
  let html = `<h2 class="rd-h2">Words in this story</h2>`;
  html += learning.length ? `<p class="rd-muted">Learning (${learning.length})</p><ul class="rd-list">${learning.map(row).join('')}</ul>` : '<p class="rd-muted">No learning words in this story.</p>';
  if (fresh.length) html += `<p class="rd-muted">Still new (${fresh.length})</p><ul class="rd-list">${fresh.map(row).join('')}</ul>`;
  if (rdStory.sum && rdStory.sum.length) {
    html += `<p class="rd-muted">Grammar</p><ul class="rd-list rd-small">${rdStory.sum.slice(0, 6).map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul>`;
  }
  return html;
}

function readerUpdateProgress() {
  const el = $rd('rdProgress');
  if (!el) return;
  let known = 0, learning = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!w || w.deleted) continue;
    if (w.status === 'known') known++;
    else if (w.status === 'learning') learning++;
  }
  const ready = readerUnread().filter(s => !rdStory || s.id !== rdStory.id).length;
  el.textContent = `${known.toLocaleString()} known · ${learning} learning · ${ready} more ${ready === 1 ? 'story' : 'stories'} ready`;
}

// ---- popup ----------------------------------------------------------------------------------------------
function hidePop() {
  const pop = $rd('rdPop');
  if (pop) pop.className = 'rd-pop hidden';
  rdPopLemma = '';
  rdPopForm = '';
}

function popHtml() {
  const lemma = rdPopLemma;
  const st = readerStatusOfLemma(lemma, rdPopForm);
  const meaning = meaningForLemma(rdStory, lemma);
  const btn = (s, label) => `<a href="#" class="rd-st${st === s ? ' on' : ''}" data-st="${s}">${label}</a>`;
  let html = `<div class="rd-pop-h"><b>${escapeHtml(lemma)}</b>${rdPopForm !== lemma ? ` <span class="rd-muted">(${escapeHtml(rdPopForm)})</span>` : ''}` +
    `<a href="#" class="rd-x" data-x="1">&times;</a></div>` +
    `<div class="rd-mean">${meaning ? escapeHtml(meaning) : '<span class="rd-muted">no translation yet</span>'}</div>` +
    `<div class="rd-sts">${btn('new', 'New')}${btn('learning', 'Learning')}${btn('known', 'Known')}${btn('ignored', 'Ignore')}</div>`;
  const readings = storyReadingsOf(rdStory, rdPopForm).filter(r => r !== lemma);
  if (readings.length) {
    html += `<div class="rd-alt">Not this word? ${readings.map(r => `<a href="#" data-alt="${escapeHtml(r)}">${escapeHtml(r)}</a>`).join(' ')}</div>`;
  }
  const sent = rdStory.s[rdPopSentence];
  if (sent && (sent.en || sent.gr)) {
    html += rdPopShowSentence
      ? `<div class="rd-sent">${escapeHtml(sent.en)}${sent.gr ? `<br><span class="rd-small">${escapeHtml(sent.gr)}</span>` : ''}</div>`
      : '<div class="rd-alt"><a href="#" data-sent="1">Translate the sentence</a></div>';
  }
  return html;
}

function showPop(span) {
  const pop = $rd('rdPop');
  pop.innerHTML = popHtml();
  pop.className = 'rd-pop';
  const wrapH = $rd('rdWrap').offsetHeight;
  const below = span.offsetTop + span.offsetHeight + 6;
  const h = pop.offsetHeight;
  pop.style.top = `${below + h > Math.max(wrapH, availableHeight(rdPage === 0) + 40) && span.offsetTop - h - 6 > 0 ? span.offsetTop - h - 6 : below}px`;
}

function onWordTap(span) {
  const form = span.getAttribute('data-f');
  const lemma = storyLemmaOf(rdStory, form);
  const st = readerStatusOfLemma(lemma, form);
  const meaning = meaningForLemma(rdStory, lemma);
  if (rdPopLemma === lemma) {
    setLemmaStatus(lemma, READER_TAP_CYCLE[st] || 'learning', meaning);   // tapped again: cycle
    saveLocal(true);
  } else if (st === 'new') {
    setLemmaStatus(lemma, 'learning', meaning);   // looked up = not known yet
    bumpActivity('sorted');
    saveLocal(true);
  }
  rdTouched[lemma] = true;
  rdPopLemma = lemma;
  rdPopForm = form;
  rdPopSentence = parseInt(span.getAttribute('data-s'), 10);
  rdPopShowSentence = false;
  refreshPageStatuses();
  showPop(span);
}

function currentPopSpan() {
  const spans = $rd('rdPage').getElementsByTagName('span');
  for (let i = 0; i < spans.length; i++) {
    if (spans[i].getAttribute('data-f') === rdPopForm && parseInt(spans[i].getAttribute('data-s'), 10) === rdPopSentence) return spans[i];
  }
  return null;
}

function onPopTap(e) {
  const t = e.target;
  if (!t || !t.getAttribute) return;
  if (t.tagName === 'A') e.preventDefault();
  const st = t.getAttribute('data-st');
  const alt = t.getAttribute('data-alt');
  if (t.getAttribute('data-x')) return hidePop();
  if (st) {
    setLemmaStatus(rdPopLemma, st, meaningForLemma(rdStory, rdPopLemma));
    rdTouched[rdPopLemma] = true;
    saveLocal(true);
  } else if (alt) {
    // "Not this word": every form like this one now links to the other dictionary word, in every story
    setReaderFix(rdPopForm, alt);
    rdPopLemma = storyLemmaOf(rdStory, rdPopForm);
    rdTouched[rdPopLemma] = true;
    scheduleAutoSync(1500);
  } else if (t.getAttribute('data-sent')) {
    rdPopShowSentence = true;
  } else {
    return;
  }
  refreshPageStatuses();
  const span = currentPopSpan();
  if (span) showPop(span);
}

function onPageTap(e) {
  let t = e.target;
  if (t && t.className === 'rd-again') {
    e.preventDefault();
    return openStory(t.getAttribute('data-id'), 0);
  }
  if (t && t.getAttribute && t.getAttribute('data-make')) {
    e.preventDefault();
    if (!t.disabled) { t.disabled = true; readerMakeStory(); }
    return;
  }
  if (t && t.className === 'rd-again-link') return;   // a normal link
  while (t && t !== this && !(t.getAttribute && t.getAttribute('data-f'))) t = t.parentNode;
  if (!t || t === this) return hidePop();
  onWordTap(t);
}

// ---- navigation -----------------------------------------------------------------------------------------
// Every new word on the page you are leaving that you did not tap becomes Known (Setup → Reader can turn it off)
function autoMarkPageKnown() {
  if (cfg.readerAutoKnown === false || !rdStory || isWordsPage()) return 0;
  const r = rdPages[rdPage];
  const seen = {};
  let n = 0;
  for (let si = r[0]; si <= r[1]; si++) {
    const re = new RegExp(RU_WORD_SRC, 'g');
    const text = String(rdStory.s[si].ru || '');
    let m;
    while ((m = re.exec(text)) !== null) {
      const f = normForm(m[0]);
      const lemma = storyLemmaOf(rdStory, f);
      if (seen[lemma] || rdTouched[lemma]) continue;
      seen[lemma] = true;
      if (readerStatusOfLemma(lemma, f) !== 'new') continue;
      setLemmaStatus(lemma, 'known', meaningForLemma(rdStory, lemma));
      n++;
    }
  }
  if (n) {
    bumpActivity('sorted', n);
    saveLocal(true);
  }
  return n;
}

function readerNext() {
  if (!rdStory) {
    return readerStartupSync();
  }
  if (isWordsPage()) return finishStory();
  autoMarkPageKnown();
  rdPage++;
  renderReader();
}

function readerPrev() {
  if (!rdStory || rdPage === 0) return;
  rdPage--;
  renderReader();
}

function finishStory() {
  const id = rdStory.id;
  markReaderStoryDone(id);
  const next = readerUnread().filter(s => s.id !== id)[0];
  openStory(next ? next.id : '', 0);
  scheduleAutoSync(1500);
  Promise.resolve(syncReaderDoc()).then(() => {
    readerUpdateProgress();
    if (readerUnread().length < (cfg.readerBuffer || 4)) return requestStoryRefill(false);
  }).catch(() => {});
}

function saveReaderPos() {
  safeSet(STORAGE_READER_POS, JSON.stringify({ id: rdStory ? rdStory.id : '', page: rdPage }));
}

function openStory(id, page) {
  const s = id ? readerStoryById(id) : null;
  rdStory = s;
  rdPage = page || 0;
  rdPages = [];
  rdLayoutKey = '';
  renderReader();
}

// The story you were reading (if it is still here), else the oldest unread one
function openSavedOrNext() {
  let pos = null;
  try { pos = JSON.parse(safeGet(STORAGE_READER_POS) || 'null'); } catch (_) {}
  const saved = pos && pos.id ? readerStoryById(pos.id) : null;
  if (saved) return openStory(saved.id, pos.page || 0);
  const next = readerUnread()[0];
  openStory(next ? next.id : '', 0);
}

// After a sync changed words or stories
function readerAfterDataChange() {
  invalidateLexIndex();
  if (!rdStory) {
    if (readerUnread().length) openSavedOrNext();
    else renderReader();
    return;
  }
  if (!readerStoryById(rdStory.id)) return openSavedOrNext();
  rdStory = readerStoryById(rdStory.id);   // may have been re-annotated
  refreshPageStatuses();
  readerUpdateProgress();
}

function readerStartupSync() {
  return Promise.resolve(startupAutoSync()).catch(() => {}).then(() => {
    readerAfterDataChange();
    // Running low (or empty): ask GitHub to make more right away
    if (cloudReady() && readerUnread().length < (cfg.readerBuffer || 4)) requestStoryRefill(false);
  });
}

function readerUnlock() {
  unlockVaultWithPin();
  if (cloudReady()) readerStartupSync();
}

function onReaderResize() {
  if (rdResizeTimer) clearTimeout(rdResizeTimer);
  rdResizeTimer = setTimeout(() => {
    applyReaderLook();
    if (rdStory && layoutKey() !== rdLayoutKey) renderReader();
  }, 400);
}

window.addEventListener('DOMContentLoaded', () => {
  loadLocal();
  loadReaderDoc();
  applyReaderLook();
  updateVaultBanner();
  $rd('rdPage').onclick = onPageTap;
  $rd('rdPop').onclick = onPopTap;
  openSavedOrNext();
  readerStartupSync();
  window.addEventListener('resize', onReaderResize);
  document.addEventListener('keydown', e => {
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input') return;
    if (e.keyCode === 39 || e.keyCode === 34) readerNext();
    else if (e.keyCode === 37 || e.keyCode === 33) readerPrev();
    else if (e.keyCode === 27) hidePop();
  });
  const flush = () => { if (wordsSaveTimer) flushLocalSave(); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') flush(); });
  window.addEventListener('pagehide', flush);
  window.addEventListener('beforeunload', flush);
});
