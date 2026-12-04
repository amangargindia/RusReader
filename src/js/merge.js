// LexiMeter: Conflict-safe per-word merge used by cloud sync and CSV backup restore.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function isDemoDataset(list) {
  const live = (list || []).filter(w => !w.deleted);
  return live.length > 0 && live.every(w => w.source === 'demo');
}

function earliestDate(a, b) {
  if (!a) return b || '';
  if (!b) return a;
  return a < b ? a : b;
}

function mergeSingleWord(localW, remoteW) {
  const lTs = Date.parse(localW.updatedAt || '') || 0;
  const rTs = Date.parse(remoteW.updatedAt || '') || 0;

  let primary, secondary;
  if (lTs > rTs) {
    primary = localW;
    secondary = remoteW;
  } else if (rTs > lTs) {
    primary = remoteW;
    secondary = localW;
  } else {
    const statusScore = s => (s === 'known' ? 100 : s === 'learning' ? 50 : s === 'dont_know' ? 25 : 0);
    const lScore = (localW.reps || 0) * 10 + (localW.tally || 0) + statusScore(localW.status);
    const rScore = (remoteW.reps || 0) * 10 + (remoteW.tally || 0) + statusScore(remoteW.status);
    primary = lScore >= rScore ? localW : remoteW;
    secondary = primary === localW ? remoteW : localW;
  }

  return normalizeWord({
    ...primary,
    meaning: primary.meaning || secondary.meaning,
    pos: primary.pos || secondary.pos,
    notes: primary.notes || secondary.notes,
    exampleSentence: primary.exampleSentence || secondary.exampleSentence,
    headword: primary.headword || secondary.headword,
    rank: primary.rank != null ? primary.rank : secondary.rank,
    tally: Math.max(primary.tally || 0, secondary.tally || 0),
    priorityCount: Math.max(primary.priorityCount || 0, secondary.priorityCount || 0),
    lastPriorityAt: [primary.lastPriorityAt || '', secondary.lastPriorityAt || ''].sort().pop(),
    storyUses: Math.max(primary.storyUses || 0, secondary.storyUses || 0),
    storyHits: Math.max(primary.storyHits || 0, secondary.storyHits || 0),
    storyMisses: Math.max(primary.storyMisses || 0, secondary.storyMisses || 0),
    learnStoryUses: Math.max(primary.learnStoryUses || 0, secondary.learnStoryUses || 0),
    learnHits: Math.max(primary.learnHits || 0, secondary.learnHits || 0),
    lastStoryAt: [primary.lastStoryAt || '', secondary.lastStoryAt || ''].sort().pop(),
    learningStartedAt: primary.learningStartedAt || secondary.learningStartedAt,
    reviewCount: Math.max(primary.reviewCount || 0, secondary.reviewCount || 0),
    queuedAt: primary.queuedAt || secondary.queuedAt || '',
    // Milestones: earliest "first" dates, latest "last" dates, largest counters (statusAt follows the status)
    firstSeenAt: earliestDate(primary.firstSeenAt, secondary.firstSeenAt),
    firstKnownAt: earliestDate(primary.firstKnownAt, secondary.firstKnownAt),
    matureAt: earliestDate(primary.matureAt, secondary.matureAt),
    lastLapseAt: [primary.lastLapseAt || '', secondary.lastLapseAt || ''].sort().pop(),
    maxInterval: Math.max(primary.maxInterval || 0, secondary.maxInterval || 0),
    relapses: Math.max(primary.relapses || 0, secondary.relapses || 0)
  });
}

function mergeWordLists(localList, remoteList) {
  if (isDemoDataset(localList) && !isDemoDataset(remoteList) && remoteList.length > 0) {
    return { merged: normalizeWordList(remoteList), changedFromRemote: false, changedFromLocal: true };
  }
  if (isDemoDataset(remoteList) && !isDemoDataset(localList) && localList.length > 0) {
    return { merged: normalizeWordList(localList), changedFromRemote: true, changedFromLocal: false };
  }

  const byId = new Map();
  const keyToId = new Map();
  const makeKey = w => `${(w.word || '').toLowerCase()}||${(w.pos || '').toLowerCase()}`;

  for (const rw of normalizeWordList(remoteList)) {
    byId.set(rw.id, rw);
    keyToId.set(makeKey(rw), rw.id);
  }

  let changedFromRemote = false;
  let changedFromLocal = false;

  for (const lw of normalizeWordList(localList)) {
    let matchId = byId.has(lw.id) ? lw.id : keyToId.get(makeKey(lw));
    if (matchId && byId.has(matchId)) {
      const rw = byId.get(matchId);
      const mergedW = mergeSingleWord(lw, rw);
      byId.set(matchId, mergedW);
      if (JSON.stringify(mergedW) !== JSON.stringify(rw)) changedFromRemote = true;
      if (JSON.stringify(mergedW) !== JSON.stringify(lw)) changedFromLocal = true;
    } else {
      byId.set(lw.id, lw);
      keyToId.set(makeKey(lw), lw.id);
      changedFromRemote = true;
    }
  }

  if (byId.size !== localList.length) changedFromLocal = true;
  return {
    merged: Array.from(byId.values()),
    changedFromRemote,
    changedFromLocal
  };
}
