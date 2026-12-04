// LexiMeter: SRS review tab: adaptive SM-2 scheduling, practice-ahead, learning-cap aware lapses.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function setReviewFilter(f) {
  reviewFilter = f;
  practiceAheadMode = false;
  practiceAheadDoneIds.clear();
  document.querySelectorAll('.rfilter-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.rfilter === f);
  });
  renderReviewCard();
}

function startPracticeAhead() {
  practiceAheadMode = true;
  practiceAheadDoneIds.clear();
  renderReviewCard();
  showToast('Practicing ahead — same-day intervals are protected');
}

function exitPracticeAhead() {
  practiceAheadMode = false;
  practiceAheadDoneIds.clear();
  renderReviewCard();
}

function sortReviewQueue(list) {
  return list.sort((a, b) => {
    const aReq = sessionRequeueOrder.get(a.id) || 0;
    const bReq = sessionRequeueOrder.get(b.id) || 0;
    if (aReq !== bReq) return aReq - bReq;
    if (a.status !== b.status) return a.status === 'learning' ? -1 : 1;
    return (a.nextReview || '').localeCompare(b.nextReview || '');
  });
}

function getDueQueue() {
  const live = activeWords();
  if (practiceAheadMode) {
    return sortReviewQueue(live.filter(w => {
      if (w.status !== 'learning' && w.status !== 'known') return false;
      if (reviewFilter === 'learning' && w.status !== 'learning') return false;
      if (reviewFilter === 'known' && w.status !== 'known') return false;
      if (practiceAheadDoneIds.has(w.id)) return false;
      return true;
    }));
  }
  return sortReviewQueue(live.filter(w => {
    if (!isDueForReview(w)) return false;
    if (reviewFilter === 'learning') return w.status === 'learning';
    if (reviewFilter === 'known') return w.status === 'known';
    return true;
  }));
}

function computeNextSm2Interval(w) {
  const cur = Number(w.interval) || 0;
  const ef = Math.max(1.3, Number(w.easeFactor) || 2.5);
  if (cur < 1) return 1;
  if (cur === 1) return (w.lapses || 0) >= 3 ? 2 : 3;
  const next = Math.round(cur * ef);
  return Math.max(cur + 1, Math.min(365, next));
}

function renderReviewCard() {
  const queue = getDueQueue();
  document.getElementById('reviewCount').textContent = `${queue.length} left`;
  const aheadBadge = document.getElementById('practiceAheadBadge');
  if (aheadBadge) aheadBadge.classList.toggle('hidden', !practiceAheadMode);

  const cardBox = document.getElementById('flashcardBox');
  const emptyBox = document.getElementById('reviewEmpty');

  if (!queue.length) {
    currentReviewCard = null;
    isCardFlipped = false;
    practiceAheadMode = false;
    practiceAheadDoneIds.clear();
    if (aheadBadge) aheadBadge.classList.add('hidden');
    cardBox.classList.add('hidden');
    emptyBox.classList.remove('hidden');

    const upcomingList = activeWords()
      .filter(w => {
        if (w.status !== 'learning' && w.status !== 'known') return false;
        if (reviewFilter === 'learning' && w.status !== 'learning') return false;
        if (reviewFilter === 'known' && w.status !== 'known') return false;
        return true;
      })
      .sort((a, b) => (a.nextReview || '').localeCompare(b.nextReview || ''));

    const nextDate = upcomingList.map(w => w.nextReview).filter(d => d && d > todayStr())[0];
    document.getElementById('reviewEmptyNote').textContent = nextDate
      ? `Next scheduled card is due on ${nextDate}. Learning words need ${cfg.gradReps} separate days of recall to graduate.`
      : 'No cards in this filter yet. Generate a reading prompt or sort new words to populate your queue.';

    const aheadWrap = document.getElementById('practiceAheadWrap');
    const aheadBtn = document.getElementById('practiceAheadBtn');
    if (upcomingList.length > 0) {
      aheadWrap.classList.remove('hidden');
      aheadBtn.textContent = `Practice Ahead (${upcomingList.length} scheduled)`;
    } else {
      aheadWrap.classList.add('hidden');
    }
    return;
  }

  cardBox.classList.remove('hidden');
  emptyBox.classList.add('hidden');
  currentReviewCard = queue[0];
  isCardFlipped = false;

  const isLearn = currentReviewCard.status === 'learning';
  const badge = document.getElementById('fcBadge');
  badge.textContent = isLearn ? `Learning (Day ${currentReviewCard.reps || 0}/${cfg.gradReps})` : 'Known SRS';
  badge.className = `pill ${isLearn ? 'pill-amber' : 'pill-emerald'}`;

  document.getElementById('fcMeta').textContent = `Tally: ${currentReviewCard.tally || 0} • Int: ${currentReviewCard.interval || 0}d • EF ${(currentReviewCard.easeFactor || 2.5).toFixed(2)}`;
  const fcSubParts = [];
  if (currentReviewCard.rank) fcSubParts.push(`#${currentReviewCard.rank}`);
  if (currentReviewCard.headword) fcSubParts.push(currentReviewCard.headword);
  if (currentReviewCard.pos) fcSubParts.push(currentReviewCard.pos);
  if ((currentReviewCard.lapses || 0) >= 3) fcSubParts.push(`leech (${currentReviewCard.lapses} lapses)`);
  document.getElementById('fcSubMeta').textContent = fcSubParts.join(' • ');
  document.getElementById('fcWord').textContent = currentReviewCard.word;
  document.getElementById('fcMeaning').textContent = currentReviewCard.meaning || '(No meaning saved — recall in context)';
  document.getElementById('fcNotes').textContent = currentReviewCard.notes || '';

  const exBox = document.getElementById('fcExample');
  if (currentReviewCard.exampleSentence) {
    exBox.textContent = formatExamples(currentReviewCard.exampleSentence);
    exBox.classList.remove('hidden');
  } else {
    exBox.classList.add('hidden');
  }

  document.getElementById('fcStats').textContent = `Days passed: ${currentReviewCard.reps || 0}/${cfg.gradReps} • Lapses: ${currentReviewCard.lapses || 0} • Due: ${currentReviewCard.nextReview || 'today'}`;

  const goodSub = document.getElementById('goodSubtext');
  if (goodSub) {
    const alreadyDoneToday = currentReviewCard.lastReviewed === todayStr();
    if (isLearn) {
      goodSub.textContent = alreadyDoneToday ? 'Counted today' : `Day ${(currentReviewCard.reps || 0) + 1}/${cfg.gradReps}`;
    } else {
      goodSub.textContent = alreadyDoneToday ? 'Practice only' : `+${computeNextSm2Interval(currentReviewCard)}d`;
    }
  }

  document.getElementById('fcAnswer').classList.add('hidden');
  document.getElementById('fcButtons').classList.add('hidden');
  document.getElementById('fcRevealWrap').classList.remove('hidden');
  document.getElementById('fcTapHint').classList.remove('hidden');
}

function revealCard() {
  if (!currentReviewCard || isCardFlipped) return;
  isCardFlipped = true;
  document.getElementById('fcAnswer').classList.remove('hidden');
  document.getElementById('fcButtons').classList.remove('hidden');
  document.getElementById('fcRevealWrap').classList.add('hidden');
  document.getElementById('fcTapHint').classList.add('hidden');
}

function applyCardRating(w, rating, today, isPracticeAhead) {
  w.lastSeen = today;
  w.reviewCount = (w.reviewCount || 0) + 1;
  if (rating === 'again') {
    w.lapses = (w.lapses || 0) + 1;
    w.lastLapseAt = today;
    w.easeFactor = Math.max(1.3, +((Number(w.easeFactor) || 2.5) - 0.2).toFixed(2));
    w.interval = 0;
    w.lastReviewed = '';
    w.nextReview = today;
    if (w.status === 'known') {
      const learningCount = activeWords().filter(x => x.status === 'learning' && x.id !== w.id).length;
      if (learningCount >= cfg.learningCap) {
        // Learning queue is full: keep it Known (no extra slot) but restart its interval from 1 day
        touchWord(w);
        return 'again_kept_known';
      }
    }
    stampLearningStart(w, today);
    w.reps = 0;
    w.status = 'learning';
    w.graduatedAt = '';
    touchWord(w);
    return 'again';
  }

  if (rating === 'graduate') {
    w.status = 'known';
    w.reps = Math.max(w.reps || 0, cfg.gradReps);
    w.interval = Math.max(w.interval || 0, (w.lapses || 0) >= 3 ? 4 : 7);
    w.nextReview = addDays(today, w.interval);
    w.lastReviewed = today;
    w.graduatedAt = w.graduatedAt || today;
    stampGraduation(w, today);
    touchWord(w);
    return 'graduated';
  }

  if (w.status === 'learning') {
    if (w.lastReviewed !== today) {
      w.reps = (w.reps || 0) + 1;
      w.lastReviewed = today;
    }
    if (w.reps >= cfg.gradReps) {
      w.status = 'known';
      w.interval = (w.lapses || 0) >= 3 ? 2 : 3;
      w.nextReview = addDays(today, w.interval);
      w.graduatedAt = today;
      stampGraduation(w, today);
      touchWord(w);
      return 'graduated';
    }
    w.interval = 1;
    w.nextReview = addDays(today, 1);
    touchWord(w);
    return 'learning_step';
  }

  if (w.lastReviewed !== today) {
    w.reps = (w.reps || 0) + 1;
    w.easeFactor = Math.min(3.0, +((Number(w.easeFactor) || 2.5) + 0.05).toFixed(2));
    w.interval = computeNextSm2Interval(w);
    w.nextReview = addDays(today, w.interval);
    w.lastReviewed = today;
    touchWord(w);
    return 'known_advanced';
  }
  touchWord(w);
  return isPracticeAhead ? 'known_practiced_same_day' : 'known_same_day';
}

function rateCard(rating) {
  if (!currentReviewCard || !isCardFlipped) return;
  withEventVia('review', () => rateCardInner(rating));
}

function rateCardInner(rating) {
  const w = currentReviewCard;
  const today = todayStr();

  saveUndo('review', [w, getSortedDontKnowQueue()[0]]);
  const before = { status: w.status, interval: w.interval || 0 };
  const outcome = applyCardRating(w, rating, today, practiceAheadMode);
  // One event per review (any statistic about reviews can be rebuilt from these), plus the day's counters
  logWordEvent(w, 'review', {
    grade: rating, outcome, from: before.status, to: w.status, intervalBefore: before.interval, interval: w.interval || 0,
    ease: Number(w.easeFactor) || 2.5, lapses: w.lapses || 0, reps: w.reps || 0, practice: practiceAheadMode ? 1 : 0
  });
  bumpActivity('reviews');
  if (rating === 'again') bumpActivity('again');
  const pulled = outcome === 'graduated' ? refillLearningQueueFromDontKnow() : [];

  if (outcome === 'again' || outcome === 'again_kept_known') {
    practiceAheadDoneIds.delete(w.id);
    sessionRequeueOrder.set(w.id, Date.now());
    if (outcome === 'again_kept_known') {
      showToast(`Learning queue full (${cfg.learningCap}): "${w.word}" stays Known, interval reset to 1 day`);
    }
  } else {
    sessionRequeueOrder.delete(w.id);
    if (practiceAheadMode) practiceAheadDoneIds.add(w.id);
    if (outcome === 'graduated') {
      showToast(pulled.length
        ? `"${w.word}" learned! Pulled ${pulled.map(p => `"${p.word}"`).join(', ')} from Do Not Know into Learning`
        : `"${w.word}" graduated to Known!`);
    }
    else if (outcome === 'known_practiced_same_day') showToast('Practiced — interval already updated today');
  }

  saveLocal(true);
  renderReviewCard();
}
