// LexiMeter: Sort tab, custom words, word list and word editor.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

// wordObj may be one word or an array (e.g. the rated card + the queued word it may pull into Learning)
function saveUndo(scope, wordObj) {
  const list = (Array.isArray(wordObj) ? wordObj : [wordObj]).filter(Boolean);
  undoSnapshot[scope] = {
    wordId: list[0].id,
    prev: { ...list[0] },
    extra: list.slice(1).map(x => ({ ...x })),
    prevSortIndex: currentSortIndex,
    hadRequeue: sessionRequeueOrder.has(list[0].id)
  };
  const btn = document.getElementById(`${scope}UndoBtn`);
  if (btn) btn.classList.remove('hidden');
}

// Status changes made here are logged with via 'undo' (progress.js)
function undoLastAction(scope) {
  return withEventVia('undo', () => undoLastActionInner(scope));
}

function undoLastActionInner(scope) {
  const snap = undoSnapshot[scope];
  if (!snap) return;
  const target = words.find(w => w.id === snap.wordId);
  [snap.prev].concat(snap.extra || []).forEach(prev => {
    const t = words.find(w => w.id === prev.id);
    if (t) { Object.assign(t, prev); touchWord(t); }
  });
  if (scope === 'sort') {
    currentSortIndex = snap.prevSortIndex;
    isSortRevealed = false;
  } else if (scope === 'review') {
    practiceAheadDoneIds.delete(snap.wordId);
    if (!snap.hadRequeue) sessionRequeueOrder.delete(snap.wordId);
  }
  undoSnapshot[scope] = null;
  const btn = document.getElementById(`${scope}UndoBtn`);
  if (btn) btn.classList.add('hidden');
  saveLocal(true);
  renderAllViews();
  showToast(`Undid "${snap.prev.word}"`);
}

function toggleSortHideMode() {
  cfg.sortHideMeanings = !cfg.sortHideMeanings;
  isSortRevealed = !cfg.sortHideMeanings;
  saveLocal(false);
  renderSortCard();
}

function revealSortMeaning() {
  if (isSortRevealed) return;
  isSortRevealed = true;
  document.getElementById('sortRevealHint').classList.add('hidden');
  document.getElementById('sortAnswerWrap').classList.remove('hidden');
}

function renderSortCard() {
  const toggleBtn = document.getElementById('sortPeekToggleBtn');
  if (toggleBtn) toggleBtn.textContent = cfg.sortHideMeanings ? 'Anki Hide: On' : 'Anki Hide: Off';

  const newWords = activeWords()
    .filter(w => w.status === 'new')
    .sort((a, b) => (a.rank || 999999) - (b.rank || 999999));
  document.getElementById('sortRemaining').textContent = `${newWords.length} left`;

  if (!newWords.length) {
    document.getElementById('sortMeta').textContent = '';
    document.getElementById('sortWord').textContent = 'All sorted';
    document.getElementById('sortRevealHint').classList.add('hidden');
    document.getElementById('sortAnswerWrap').classList.remove('hidden');
    document.getElementById('sortMeaning').textContent = 'No new words remaining in your list.';
    document.getElementById('sortNotes').textContent = '';
    document.getElementById('sortActions').classList.add('hidden');
    return;
  }

  document.getElementById('sortActions').classList.remove('hidden');
  if (currentSortIndex >= newWords.length) currentSortIndex = 0;
  const w = newWords[currentSortIndex];
  const metaParts = [];
  if (w.rank) metaParts.push(`#${w.rank}`);
  if (w.headword) metaParts.push(w.headword);
  if (w.pos) metaParts.push(w.pos);
  if (w.source === 'custom') metaParts.push('custom');
  document.getElementById('sortMeta').textContent = metaParts.join(' • ');
  document.getElementById('sortWord').textContent = w.word;
  document.getElementById('sortMeaning').textContent = w.meaning || 'No meaning added';
  document.getElementById('sortNotes').textContent = [w.notes, formatExamples(w.exampleSentence)].filter(Boolean).join(' • ');

  const shouldShow = !cfg.sortHideMeanings || isSortRevealed;
  document.getElementById('sortRevealHint').classList.toggle('hidden', shouldShow);
  document.getElementById('sortAnswerWrap').classList.toggle('hidden', !shouldShow);
}

// Status changes made here are logged with via 'sort' (progress.js)
function sortDecision(action) {
  return withEventVia('sort', () => sortDecisionInner(action));
}

function sortDecisionInner(action) {
  const newWords = activeWords()
    .filter(w => w.status === 'new')
    .sort((a, b) => (a.rank || 999999) - (b.rank || 999999));
  if (!newWords.length) return;
  const w = newWords[currentSortIndex];

  if (action === 'skip') {
    currentSortIndex = (currentSortIndex + 1) % newWords.length;
    isSortRevealed = false;
    renderSortCard();
    return;
  }

  const today = todayStr();
  if (action === 'learning') {
    // "Do Not Know": the word joins the queue and moves into Learning as soon as a slot is free
    saveUndo('sort', w);
    bumpActivity('sorted');
    queueAsDontKnow(w);
    const promoted = refillLearningQueueFromDontKnow();
    isSortRevealed = false;
    saveLocal(true);
    const queued = activeWords().filter(x => x.status === 'dont_know').length;
    showToast(promoted.some(p => p.id === w.id)
      ? `"${w.word}" → Learning`
      : `"${w.word}" queued (Do Not Know: ${queued} waiting, learning ${cfg.learningCap}/${cfg.learningCap})`);
  } else if (action === 'known') {
    saveUndo('sort', w);
    bumpActivity('sorted');
    w.status = 'known';
    w.reps = cfg.gradReps;
    w.interval = 7;
    w.nextReview = addDays(today, 7);
    w.lastReviewed = today;
    w.graduatedAt = today;
    touchWord(w);
    isSortRevealed = false;
    saveLocal(true);
  }
  renderSortCard();
  renderWordList();
}

// Status changes made here are logged with via 'custom' (progress.js)
function addCustomWord() {
  return withEventVia('custom', () => addCustomWordInner());
}

function addCustomWordInner() {
  const wordVal = document.getElementById('customWord').value.trim();
  const meaningVal = document.getElementById('customMeaning').value.trim();
  const posVal = document.getElementById('customPos').value.trim();
  const notesVal = document.getElementById('customNotes').value.trim();
  const statusVal = document.getElementById('customStatus').value;
  if (!wordVal) return showToast('Enter a word first');

  const exists = liveWords().find(w =>
    w.word.toLowerCase() === wordVal.toLowerCase() &&
    (w.pos || '').toLowerCase() === posVal.toLowerCase()
  );
  if (exists) return showToast(`"${wordVal}" already exists (${exists.status})`);

  let statusFinal = statusVal;
  if (statusVal === 'learning') {
    const learningCount = activeWords().filter(x => x.status === 'learning').length;
    if (learningCount >= cfg.learningCap) statusFinal = 'dont_know';   // queue it instead of refusing
  }

  const today = todayStr();
  words.push(normalizeWord({
    id: genWordId(),
    rank: null,
    word: wordVal,
    meaning: meaningVal,
    pos: posVal,
    notes: notesVal,
    exampleSentence: '',
    status: statusVal,
    source: 'custom',
    tally: 0,
    reps: statusVal === 'known' ? cfg.gradReps : 0,
    lapses: 0,
    easeFactor: 2.5,
    interval: statusVal === 'known' ? 3 : 0,
    nextReview: statusVal === 'new' ? '' : (statusVal === 'known' ? addDays(today, 3) : today),
    lastSeen: '',
    lastReviewed: statusVal === 'known' ? today : '',
    createdAt: today,
    graduatedAt: statusVal === 'known' ? today : '',
    updatedAt: nowIso(),
    deleted: false
  }));
  const justAdded = words[words.length - 1];
  statusShadow.set(justAdded.id, justAdded.status);
  logWordEvent(justAdded, 'add', { to: statusFinal, detail: { source: 'custom' } });
  bumpActivity('added');
  if (statusFinal === 'dont_know') {
    const added = words[words.length - 1];
    added.status = 'dont_know';
    added.queuedAt = nowIso();
    added.nextReview = '';
  }
  refillLearningQueueFromDontKnow();
  saveLocal(true);

  document.getElementById('customWord').value = '';
  document.getElementById('customMeaning').value = '';
  document.getElementById('customPos').value = '';
  document.getElementById('customNotes').value = '';
  renderSortCard();
  renderWordList();
  const addedW = words[words.length - 1];
  showToast(`Added "${wordVal}" as ${addedW.status === 'dont_know' ? 'Do Not Know (queued: learning cap full)' : addedW.status}`);
}

function resetListPageAndRender() {
  listPage = 0;
  renderWordList();
}

function debouncedListSearch() {
  clearTimeout(listSearchTimer);
  listSearchTimer = setTimeout(resetListPageAndRender, 180);
}

function changeListPage(delta) {
  listPage = Math.max(0, listPage + delta);
  renderWordList();
}

function renderWordList() {
  const q = document.getElementById('listSearch').value.trim().toLowerCase();
  const filter = document.getElementById('listFilter').value;
  const box = document.getElementById('wordListContainer');

  const allFiltered = activeWords().filter(w => {
    if (filter === 'custom' && w.source !== 'custom') return false;
    if (filter === 'leeches' && (w.lapses || 0) < 3) return false;
    if (filter === 'used' && !(w.storyUses > 0)) return false;
    if (filter === 'unused' && w.storyUses > 0) return false;
    if (!['all', 'custom', 'leeches', 'used', 'unused'].includes(filter) && w.status !== filter) return false;
    if (q) {
      const hay = `${w.word} ${w.headword || ''} ${w.meaning || ''} ${w.pos || ''} ${w.notes || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (filter === 'used') allFiltered.sort((a, b) => (b.storyHits || 0) - (a.storyHits || 0) || (b.storyUses || 0) - (a.storyUses || 0));

  document.getElementById('listCountTag').textContent = `(${allFiltered.length})`;
  const pageCount = Math.max(1, Math.ceil(allFiltered.length / LIST_PAGE_SIZE));
  if (listPage >= pageCount) listPage = pageCount - 1;
  const visible = allFiltered.slice(listPage * LIST_PAGE_SIZE, (listPage + 1) * LIST_PAGE_SIZE);
  document.getElementById('listPager').classList.toggle('hidden', pageCount <= 1);
  document.getElementById('listPageInfo').textContent = `Page ${listPage + 1} / ${pageCount}`;
  document.getElementById('listPrevBtn').disabled = listPage === 0;
  document.getElementById('listNextBtn').disabled = listPage >= pageCount - 1;

  if (!visible.length) {
    box.innerHTML = '<div class="text-center c-400" style="padding: 16px 0;">No matching words</div>';
    return;
  }

  const pillMap = { known: 'pill-emerald', learning: 'pill-amber', dont_know: 'pill-orange', new: 'pill-zinc' };
  const labelMap = { known: 'known', learning: 'learning', dont_know: 'do not know', new: 'new' };

  box.innerHTML = visible.map(w => `
        <button type="button" data-wid="${escapeHtml(w.id)}" onclick="openWordEditor(this.dataset.wid)" class="word-row">
          <div class="min-w-0 truncate">
            ${w.rank ? `<span class="text-10 c-400" style="margin-right: 4px;">#${w.rank}</span>` : ''}
            <span class="font-medium c-900">${escapeHtml(w.word)}</span>
            ${w.pos ? `<span class="tag-mini" style="margin-left: 4px;">${escapeHtml(w.pos)}</span>` : ''}
            ${w.meaning ? `<span class="c-400" style="margin-left: 6px;">${escapeHtml(w.meaning)}</span>` : ''}
          </div>
          <div class="flex items-center gap-15 shrink-0">
            ${(w.lapses || 0) >= 3 ? `<span class="pill pill-rose" style="padding: 1px 6px; font-size: 10px;" title="Leech lapses">${w.lapses}!</span>` : ''}
            ${w.priorityCount ? `<span class="text-10 c-400" title="Times sent as priority known word">↻${w.priorityCount}</span>` : ''}
            <span class="text-10 ${w.storyUses ? 'c-700' : 'c-400'}" title="Used ${w.storyHits || 0} times in ${w.storyUses || 0} stories${w.storyMisses ? `; sent but not used ${w.storyMisses}×` : ''}">${w.storyHits || 0}× in ${w.storyUses || 0} st.${w.storyMisses ? ` (−${w.storyMisses})` : ''}</span>
            <span class="pill ${pillMap[w.status] || 'pill-zinc'}" style="padding: 1px 8px; font-size: 10px;">${labelMap[w.status] || w.status}</span>
          </div>
        </button>
      `).join('');
}

function openWordEditor(wordId) {
  const w = activeWords().find(x => x.id === wordId);
  if (!w) return;
  editingWordId = w.id;
  toggleDeleteWordConfirm(false);
  document.getElementById('editWordTitle').textContent = `Edit "${w.word}"`;
  document.getElementById('editWordText').value = w.word || '';
  document.getElementById('editWordMeaning').value = w.meaning || '';
  document.getElementById('editWordPos').value = w.pos || '';
  document.getElementById('editWordRank').value = w.rank || '';
  document.getElementById('editWordNotes').value = w.notes || '';
  document.getElementById('editWordExample').value = w.exampleSentence || '';
  document.getElementById('editWordStatus').value = w.status;
  document.getElementById('editWordMeta').innerHTML = [
    `${escapeHtml(w.source)} • Tally: ${w.tally || 0} • Days: ${w.reps || 0}/${cfg.gradReps} • EF: ${(w.easeFactor || 2.5).toFixed(2)} • Lapses: ${w.lapses || 0} • Reviews: ${w.reviewCount || 0} • Next SRS: ${escapeHtml(w.nextReview || 'none')}`,
    `Sent as priority known word: <strong>${w.priorityCount || 0}×</strong>${w.lastPriorityAt ? ` (last ${escapeHtml(w.lastPriorityAt)})` : ''}`,
    `Used in stories: <strong>${w.storyUses || 0}</strong> stories / ${w.storyHits || 0} occurrences${w.lastStoryAt ? ` (last ${escapeHtml(w.lastStoryAt)})` : ''}`,
    `Sent as a target but not used: <strong>${w.storyMisses || 0}×</strong>`,
    `While learning: <strong>${w.learnStoryUses || 0}</strong> stories / ${w.learnHits || 0} occurrences${w.learningStartedAt ? ` • learning since ${escapeHtml(w.learningStartedAt)}` : ''}`,
    w.graduatedAt && w.learningStartedAt ? `Learned after <strong>${w.storiesToLearn || 0}</strong> stories in ${w.daysToLearn || 0} days (graduated ${escapeHtml(w.graduatedAt)})` : '',
    wordMilestoneLine(w)
  ].filter(Boolean).join('<br/>');
  document.getElementById('wordEditorCard').classList.remove('hidden');
}

// Dates in the word's life, oldest first: added → first met in a story → queued → learning → known → mature
function wordMilestoneLine(w) {
  const parts = [];
  const add = (label, d) => { if (d) parts.push(`${label} ${escapeHtml(String(d).slice(0, 10))}`); };
  add('added', w.createdAt);
  add('first in a story', w.firstSeenAt);
  add('queued', w.queuedAt);
  add('learning', w.learningStartedAt);
  add('first known', w.firstKnownAt);
  add('mature', w.matureAt);
  add('last missed', w.lastLapseAt);
  const extra = [];
  if (w.maxInterval) extra.push(`longest interval ${w.maxInterval}d`);
  if (w.relapses) extra.push(`forgot after knowing ${w.relapses}×`);
  if (w.statusAt) extra.push(`${escapeHtml(w.status)} since ${escapeHtml(w.statusAt)}`);
  const d = wordDifficulty(w);
  if (d) extra.push(`difficulty ${d}`);
  return parts.length || extra.length ? `Milestones: ${parts.join(' → ')}${extra.length ? ` <span class="c-500">(${extra.join(' • ')})</span>` : ''}` : '';
}

function closeWordEditor() {
  editingWordId = null;
  toggleDeleteWordConfirm(false);
  document.getElementById('wordEditorCard').classList.add('hidden');
}

function toggleDeleteWordConfirm(show) {
  const bar = document.getElementById('deleteWordConfirmBar');
  if (bar) bar.classList.toggle('hidden', !show);
}

function confirmDeleteWord() {
  if (!editingWordId) return;
  const w = words.find(x => x.id === editingWordId);
  if (!w) return closeWordEditor();
  w.deleted = true;
  touchWord(w);
  saveLocal(true);
  closeWordEditor();
  renderAllViews();
  showToast(`Deleted "${w.word}" (tombstoned for cloud sync)`);
}

// Status changes made here are logged with via 'edit' (progress.js)
function saveWordEdit() {
  return withEventVia('edit', () => saveWordEditInner());
}

function saveWordEditInner() {
  if (!editingWordId) return;
  const w = words.find(x => x.id === editingWordId);
  if (!w) return closeWordEditor();

  const newWordText = document.getElementById('editWordText').value.trim();
  if (!newWordText) return showToast('Word cannot be empty');

  const newStatus = document.getElementById('editWordStatus').value;
  if (newStatus === 'learning' && w.status !== 'learning') {
    const learningCount = activeWords().filter(x => x.status === 'learning').length;
    if (learningCount >= cfg.learningCap) {
      return showToast(`Learning cap full (${learningCount}/${cfg.learningCap}): set it to "Do Not Know" to queue it`);
    }
  }

  const rawRank = document.getElementById('editWordRank').value.trim();
  w.word = newWordText;
  w.meaning = document.getElementById('editWordMeaning').value.trim();
  w.pos = document.getElementById('editWordPos').value.trim();
  w.rank = rawRank && !isNaN(Number(rawRank)) ? Number(rawRank) : null;
  w.notes = document.getElementById('editWordNotes').value.trim();
  w.exampleSentence = document.getElementById('editWordExample').value.trim();

  if (w.status !== newStatus) {
    const today = todayStr();
    w.status = newStatus;
    if (newStatus === 'new' || newStatus === 'ignored') {
      w.reps = 0; w.interval = 0; w.nextReview = ''; w.lastReviewed = ''; w.graduatedAt = ''; w.queuedAt = '';
    } else if (newStatus === 'dont_know') {
      w.status = 'new';
      queueAsDontKnow(w);
    } else if (newStatus === 'learning') {
      w.reps = 0; w.interval = 0; w.nextReview = today; w.lastReviewed = ''; w.graduatedAt = '';
      stampLearningStart(w, today);
    } else if (newStatus === 'known') {
      w.reps = Math.max(w.reps || 0, cfg.gradReps);
      w.interval = Math.max(w.interval || 0, 3);
      w.nextReview = addDays(today, w.interval);
      w.lastReviewed = today;
      w.graduatedAt = w.graduatedAt || today;
      if (w.learningStartedAt) stampGraduation(w, today);
    }
  }

  touchWord(w);
  const pulled = refillLearningQueueFromDontKnow().filter(p => p.id !== w.id);
  saveLocal(true);
  closeWordEditor();
  renderAllViews();
  if (pulled.length) showToast(`Saved "${w.word}" • pulled "${pulled[0].word}" into Learning`);
  showToast(`Saved "${w.word}"`);
}
