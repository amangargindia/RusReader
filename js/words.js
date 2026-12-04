// LexiMeter: Sort tab, custom words, word list and word editor.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function saveUndo(scope, wordObj) {
  undoSnapshot[scope] = {
    wordId: wordObj.id,
    prev: { ...wordObj },
    prevSortIndex: currentSortIndex,
    hadRequeue: sessionRequeueOrder.has(wordObj.id)
  };
  const btn = document.getElementById(`${scope}UndoBtn`);
  if (btn) btn.classList.remove('hidden');
}

function undoLastAction(scope) {
  const snap = undoSnapshot[scope];
  if (!snap) return;
  const target = words.find(w => w.id === snap.wordId);
  if (target) {
    Object.assign(target, snap.prev);
    touchWord(target);
  }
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
  if (w.pos) metaParts.push(w.pos);
  if (w.source === 'custom') metaParts.push('custom');
  document.getElementById('sortMeta').textContent = metaParts.join(' • ');
  document.getElementById('sortWord').textContent = w.word;
  document.getElementById('sortMeaning').textContent = w.meaning || 'No meaning added';
  document.getElementById('sortNotes').textContent = w.notes || '';

  const shouldShow = !cfg.sortHideMeanings || isSortRevealed;
  document.getElementById('sortRevealHint').classList.toggle('hidden', shouldShow);
  document.getElementById('sortAnswerWrap').classList.toggle('hidden', !shouldShow);
}

function sortDecision(action) {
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
    const learningCount = activeWords().filter(x => x.status === 'learning').length;
    if (learningCount >= cfg.learningCap) {
      return showToast(`Learning cap full (${learningCount}/${cfg.learningCap}) — review existing words first`);
    }
    saveUndo('sort', w);
    w.status = 'learning';
    w.reps = 0;
    w.interval = 0;
    w.nextReview = today;
    w.lastReviewed = '';
    w.graduatedAt = '';
    stampLearningStart(w, today);
    touchWord(w);
    isSortRevealed = false;
    saveLocal(true);
  } else if (action === 'known') {
    saveUndo('sort', w);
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

function addCustomWord() {
  const wordVal = document.getElementById('customWord').value.trim();
  const meaningVal = document.getElementById('customMeaning').value.trim();
  const posVal = document.getElementById('customPos').value.trim();
  const notesVal = document.getElementById('customNotes').value.trim();
  const statusVal = document.getElementById('customStatus').value;
  if (!wordVal) return showToast('Enter a word first');

  const exists = activeWords().find(w =>
    w.word.toLowerCase() === wordVal.toLowerCase() &&
    (w.pos || '').toLowerCase() === posVal.toLowerCase()
  );
  if (exists) return showToast(`"${wordVal}" already exists (${exists.status})`);

  if (statusVal === 'learning') {
    const learningCount = activeWords().filter(x => x.status === 'learning').length;
    if (learningCount >= cfg.learningCap) {
      return showToast(`Learning cap full (${learningCount}/${cfg.learningCap}) — add as New instead`);
    }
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
  saveLocal(true);

  document.getElementById('customWord').value = '';
  document.getElementById('customMeaning').value = '';
  document.getElementById('customPos').value = '';
  document.getElementById('customNotes').value = '';
  renderSortCard();
  renderWordList();
  showToast(`Added "${wordVal}" as ${statusVal}`);
}

function resetListPageAndRender() {
  listLimit = 60;
  renderWordList();
}

function debouncedListSearch() {
  clearTimeout(listSearchTimer);
  listSearchTimer = setTimeout(resetListPageAndRender, 180);
}

function showMoreWords() {
  listLimit += 80;
  renderWordList();
}

function renderWordList() {
  const q = document.getElementById('listSearch').value.trim().toLowerCase();
  const filter = document.getElementById('listFilter').value;
  const box = document.getElementById('wordListContainer');
  const moreBtn = document.getElementById('showMoreBtn');

  const allFiltered = activeWords().filter(w => {
    if (filter === 'custom' && w.source !== 'custom') return false;
    if (filter === 'leeches' && (w.lapses || 0) < 3) return false;
    if (!['all', 'custom', 'leeches'].includes(filter) && w.status !== filter) return false;
    if (q) {
      const hay = `${w.word} ${w.meaning || ''} ${w.pos || ''} ${w.notes || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  document.getElementById('listCountTag').textContent = `(${allFiltered.length})`;
  const visible = allFiltered.slice(0, listLimit);

  if (allFiltered.length > visible.length) {
    moreBtn.textContent = `Show more (${allFiltered.length - visible.length} remaining)`;
    moreBtn.classList.remove('hidden');
  } else {
    moreBtn.classList.add('hidden');
  }

  if (!visible.length) {
    box.innerHTML = '<div class="text-center c-400" style="padding: 16px 0;">No matching words</div>';
    return;
  }

  const pillMap = { known: 'pill-emerald', learning: 'pill-amber', new: 'pill-zinc' };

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
            <span class="text-10 c-400" title="Verified Reading Tally">×${w.tally || 0}</span>
            <span class="pill ${pillMap[w.status] || 'pill-zinc'}" style="padding: 1px 8px; font-size: 10px;">${w.status}</span>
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
    `While learning: <strong>${w.learnStoryUses || 0}</strong> stories / ${w.learnHits || 0} occurrences${w.learningStartedAt ? ` • learning since ${escapeHtml(w.learningStartedAt)}` : ''}`,
    w.graduatedAt && w.learningStartedAt ? `Learned after <strong>${w.storiesToLearn || 0}</strong> stories in ${w.daysToLearn || 0} days (graduated ${escapeHtml(w.graduatedAt)})` : ''
  ].filter(Boolean).join('<br/>');
  document.getElementById('wordEditorCard').classList.remove('hidden');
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
  showToast(`Deleted "${w.word}" (tombstoned for Gist sync)`);
}

function saveWordEdit() {
  if (!editingWordId) return;
  const w = words.find(x => x.id === editingWordId);
  if (!w) return closeWordEditor();

  const newWordText = document.getElementById('editWordText').value.trim();
  if (!newWordText) return showToast('Word cannot be empty');

  const newStatus = document.getElementById('editWordStatus').value;
  if (newStatus === 'learning' && w.status !== 'learning') {
    const learningCount = activeWords().filter(x => x.status === 'learning').length;
    if (learningCount >= cfg.learningCap) {
      return showToast(`Learning cap full (${learningCount}/${cfg.learningCap})`);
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
    if (newStatus === 'new') {
      w.reps = 0; w.interval = 0; w.nextReview = ''; w.lastReviewed = ''; w.graduatedAt = '';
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
  saveLocal(true);
  closeWordEditor();
  renderAllViews();
  showToast(`Saved "${w.word}"`);
}
