// LexiMeter: Learning history and progress.
//  - Word event log: every status change and review becomes one append-only event (who, what, when, from → to).
//    Events wait in a local outbox and are sent to the Supabase table leximeter_word_events; any statistic can be
//    rebuilt from them later.
//  - Milestones kept on each word (synced): statusAt, firstSeenAt, firstKnownAt, matureAt, lastLapseAt,
//    maxInterval, relapses.
//  - Daily activity: per-device counters per day (synced, merged per device with max), for streaks and charts.
//  - Stats tab.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

const STORAGE_DEVICE_ID = 'leximeter_device_id_v1';
const STORAGE_ACTIVITY = 'leximeter_activity_v1';
const STORAGE_EVENT_OUTBOX = 'leximeter_event_outbox_v1';
const EVENT_OUTBOX_MAX = 3000;       // ~600 KB; the oldest events are dropped past this (months offline)
const EVENT_BATCH_SIZE = 300;
const MATURE_INTERVAL_DAYS = 21;     // a known word whose review interval reaches 3 weeks counts as "mature"
// Daily counters, stored per device as one array per day in this order (append new keys at the end only)
const ACTIVITY_KEYS = ['reviews', 'again', 'learned', 'started', 'sorted', 'stories', 'storyWords', 'delivered', 'offList', 'added'];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

let deviceId = '';
let activityLog = {};           // { deviceId: { 'YYYY-MM-DD': [n, n, ...] } }
let eventOutbox = [];
let eventOutboxFlushing = false;
let statusShadow = new Map();   // word id → status last seen; a different status on touchWord() is a status change
let eventVia = 'app';           // what caused the change: sort | review | edit | story | queue | rules | undo | custom | app

function getDeviceId() {
  if (deviceId) return deviceId;
  let id = safeGet(STORAGE_DEVICE_ID);
  if (!id || !/^[a-z0-9]{6,24}$/.test(id)) {
    id = `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    safeSet(STORAGE_DEVICE_ID, id);
  }
  deviceId = id;
  return id;
}

// Runs fn with eventVia set (restored afterwards, also on errors)
function withEventVia(via, fn) {
  const prev = eventVia;
  eventVia = via;
  try { return fn(); } finally { eventVia = prev; }
}

// ---- Daily activity ------------------------------------------------------------------------

function cleanActivityLog(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  Object.keys(raw).forEach(dev => {
    if (!/^[a-z0-9]{1,40}$/i.test(dev)) return;
    const days = raw[dev];
    if (!days || typeof days !== 'object' || Array.isArray(days)) return;
    const clean = {};
    Object.keys(days).forEach(day => {
      if (!DAY_RE.test(day) || !Array.isArray(days[day])) return;
      const arr = days[day].slice(0, 40).map(v => { const n = Number(v); return isFinite(n) && n > 0 ? Math.round(n) : 0; });
      while (arr.length && !arr[arr.length - 1]) arr.pop();
      if (arr.length) clean[day] = arr;
    });
    if (Object.keys(clean).length) out[dev] = clean;
  });
  return out;
}

function loadProgressState() {
  getDeviceId();
  try { activityLog = cleanActivityLog(JSON.parse(safeGet(STORAGE_ACTIVITY) || '{}')); } catch (_) { activityLog = {}; }
  try {
    const list = JSON.parse(safeGet(STORAGE_EVENT_OUTBOX) || '[]');
    eventOutbox = Array.isArray(list) ? list.filter(e => e && e.id && e.wordId) : [];
  } catch (_) { eventOutbox = []; }
  rebuildStatusShadow();
}

function saveActivity() {
  safeSet(STORAGE_ACTIVITY, JSON.stringify(activityLog));
}

function bumpActivity(key, n, day) {
  const i = ACTIVITY_KEYS.indexOf(key);
  const add = n === undefined ? 1 : Math.round(Number(n) || 0);
  if (i < 0 || add <= 0) return;
  const dev = getDeviceId();
  const d = day || todayStr();
  if (!activityLog[dev]) activityLog[dev] = {};
  const arr = activityLog[dev][d] || [];
  while (arr.length <= i) arr.push(0);
  arr[i] += add;
  activityLog[dev][d] = arr;
  saveActivity();
  markDirty();
}

// Each device only ever raises its own counters, so the per-device, per-day, per-counter maximum is exact
// however often and in whatever order devices sync.
function mergeActivityLogs(local, remote) {
  const a = cleanActivityLog(local), b = cleanActivityLog(remote);
  const merged = {};
  let changedLocal = false, changedRemote = false;
  const devs = {};
  Object.keys(a).concat(Object.keys(b)).forEach(d => { devs[d] = true; });
  Object.keys(devs).forEach(dev => {
    const da = a[dev] || {}, db = b[dev] || {};
    const out = {};
    const days = {};
    Object.keys(da).concat(Object.keys(db)).forEach(d => { days[d] = true; });
    Object.keys(days).forEach(day => {
      const x = da[day] || [], y = db[day] || [];
      const len = Math.max(x.length, y.length);
      const m = [];
      for (let i = 0; i < len; i++) {
        const xv = x[i] || 0, yv = y[i] || 0;
        m.push(Math.max(xv, yv));
        if (yv > xv) changedLocal = true;
        if (xv > yv) changedRemote = true;
      }
      out[day] = m;
    });
    merged[dev] = out;
  });
  return { merged, changedLocal, changedRemote };
}

// All devices summed: { day: { reviews: n, ... } }
function activityByDay() {
  const out = {};
  Object.keys(activityLog).forEach(dev => {
    const days = activityLog[dev];
    Object.keys(days).forEach(day => {
      if (!out[day]) { out[day] = {}; ACTIVITY_KEYS.forEach(k => { out[day][k] = 0; }); }
      days[day].forEach((v, i) => { if (ACTIVITY_KEYS[i]) out[day][ACTIVITY_KEYS[i]] += v || 0; });
    });
  });
  return out;
}

// A day counts towards the streak when you reviewed, sorted or read/made a story yourself
// (a story the daily job delivered on its own does not count).
function isActiveDay(d) {
  return !!d && (d.reviews > 0 || d.sorted > 0 || d.stories > 0);
}

function computeStreaks(byDay, today) {
  const t = today || todayStr();
  let current = 0;
  let cursor = isActiveDay(byDay[t]) ? t : addDays(t, -1);   // the streak stays alive until today ends
  while (isActiveDay(byDay[cursor])) { current++; cursor = addDays(cursor, -1); }
  const days = Object.keys(byDay).filter(d => isActiveDay(byDay[d])).sort();
  let best = 0, run = 0, prev = '';
  days.forEach(d => {
    run = prev && addDays(prev, 1) === d ? run + 1 : 1;
    if (run > best) best = run;
    prev = d;
  });
  return { current, best: Math.max(best, current), activeDays: days.length, todayDone: isActiveDay(byDay[t]) };
}

// ---- Word events ---------------------------------------------------------------------------

let eventOutboxSaveTimer = null;
function saveEventOutbox(now) {
  if (eventOutboxSaveTimer) { clearTimeout(eventOutboxSaveTimer); eventOutboxSaveTimer = null; }
  // A small outbox is written at once; a big one (long offline) is written after the taps stop
  if (now || eventOutbox.length < 300) {
    safeSet(STORAGE_EVENT_OUTBOX, JSON.stringify(eventOutbox));
  } else {
    eventOutboxSaveTimer = setTimeout(() => saveEventOutbox(true), 1500);
  }
}

function logWordEvent(w, type, data) {
  if (!w || !w.id) return null;
  const ev = {
    id: `${getDeviceId()}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    at: nowIso(),
    day: todayStr(),
    device: getDeviceId(),
    wordId: String(w.id),
    word: String(w.word || ''),
    type,
    via: eventVia
  };
  Object.keys(data || {}).forEach(k => { if (data[k] !== undefined && data[k] !== null && data[k] !== '') ev[k] = data[k]; });
  eventOutbox.push(ev);
  if (eventOutbox.length > EVENT_OUTBOX_MAX) eventOutbox.splice(0, eventOutbox.length - EVENT_OUTBOX_MAX);
  saveEventOutbox(false);
  markDirty();
  return ev;
}

function rebuildStatusShadow() {
  statusShadow = new Map();
  (words || []).forEach(w => { if (w && w.id) statusShadow.set(w.id, w.status); });
}

// Called from touchWord(): logs status changes and keeps the word's milestone fields up to date
function noteWordChange(w) {
  if (!w || !w.id) return;
  const today = todayStr();
  const prev = statusShadow.get(w.id);
  if (prev !== undefined && prev !== w.status) {
    const counts = eventVia !== 'undo';
    logWordEvent(w, 'status', { from: prev, to: w.status, interval: w.interval || 0, lapses: w.lapses || 0, reps: w.reps || 0 });
    w.statusAt = today;
    if (w.status === 'known' && counts) {
      if (!w.firstKnownAt) w.firstKnownAt = today;
      if (prev === 'learning') bumpActivity('learned');
    }
    if (w.status === 'learning' && counts) {
      if (prev === 'known') w.relapses = (w.relapses || 0) + 1;
      else bumpActivity('started');
    }
  }
  statusShadow.set(w.id, w.status);

  const iv = Number(w.interval) || 0;
  if (iv > (w.maxInterval || 0)) w.maxInterval = iv;
  if (w.status === 'known' && iv >= MATURE_INTERVAL_DAYS && !w.matureAt && eventVia !== 'undo') {
    w.matureAt = today;
    logWordEvent(w, 'milestone', { milestone: 'mature', interval: iv });
  }
}

// Sends queued events to the cloud in batches. Idempotent: the server ignores event ids it already has.
async function flushEventOutbox() {
  if (eventOutboxFlushing || !cloudReady() || !eventOutbox.length) return 0;
  eventOutboxFlushing = true;
  let sent = 0;
  try {
    while (eventOutbox.length) {
      const batch = eventOutbox.slice(0, EVENT_BATCH_SIZE);
      try {
        await cloudRequest('POST', 'events', { doc: 'events', content: batch });
      } catch (err) {
        // A batch the server refuses as malformed would block the queue forever: drop it (logged); retry the rest later
        if (!/HTTP 400/.test(String(err && err.message))) throw err;
        console.log('[events] dropped a malformed batch:', err.message);
      }
      const ids = {};
      batch.forEach(e => { ids[e.id] = true; });
      eventOutbox = eventOutbox.filter(e => !ids[e.id]);
      saveEventOutbox(true);
      sent += batch.length;
    }
  } catch (err) {
    console.log('[events] will retry later:', err && err.message);
  } finally {
    eventOutboxFlushing = false;
  }
  return sent;
}

// ---- Statistics ----------------------------------------------------------------------------

// Learned in the app = went through Learning before it first became Known (not just sorted as already known)
function wasLearnedInApp(w) {
  return !!(w.firstKnownAt && w.learningStartedAt && w.learningStartedAt <= w.firstKnownAt);
}

function wordDifficulty(w) {
  if (!(w.reviewCount > 0)) return 0;
  const ef = Number(w.easeFactor) || 2.5;
  return +((w.lapses || 0) * 2 + (w.relapses || 0) * 3 + Math.max(0, 2.5 - ef) * 4 + Math.min(30, w.daysToLearn || 0) / 10).toFixed(2);
}

function computeProgressStats(today) {
  const t = today || todayStr();
  const list = liveWords();
  const byDay = activityByDay();
  const streak = computeStreaks(byDay, t);
  const since = n => addDays(t, -n + 1);
  const sumDays = (from, key) => Object.keys(byDay).filter(d => d >= from && d <= t).reduce((s, d) => s + (byDay[d][key] || 0), 0);

  const learned = list.filter(wasLearnedInApp);
  const learnedSince = from => learned.filter(w => w.firstKnownAt >= from).length;
  const avg = arr => arr.length ? +(arr.reduce((s, x) => s + x, 0) / arr.length).toFixed(1) : 0;
  const learnedTimed = learned.filter(w => w.daysToLearn > 0 || w.storiesToLearn > 0);

  const rev30 = sumDays(since(30), 'reviews'), again30 = sumDays(since(30), 'again');
  const words30 = sumDays(since(30), 'storyWords'), off30 = sumDays(since(30), 'offList');

  const last14 = [];
  for (let i = 13; i >= 0; i--) {
    const d = addDays(t, -i);
    const x = byDay[d] || {};
    last14.push({ day: d, reviews: x.reviews || 0, again: x.again || 0, learned: x.learned || 0, started: x.started || 0,
      sorted: x.sorted || 0, stories: (x.stories || 0) + (x.delivered || 0), active: isActiveDay(x) });
  }

  // Per month: words learned (from the words' own dates) and reviews (from the activity log)
  const months = {};
  const monthOf = d => d.slice(0, 7);
  learned.forEach(w => { const m = monthOf(w.firstKnownAt); months[m] = months[m] || { learned: 0, reviews: 0, stories: 0 }; months[m].learned++; });
  Object.keys(byDay).forEach(d => {
    const m = monthOf(d);
    months[m] = months[m] || { learned: 0, reviews: 0, stories: 0 };
    months[m].reviews += byDay[d].reviews || 0;
    months[m].stories += (byDay[d].stories || 0) + (byDay[d].delivered || 0);
  });
  const monthRows = Object.keys(months).sort().reverse().slice(0, 12).map(m => Object.assign({ month: m }, months[m]));

  const hardest = list.filter(w => wordDifficulty(w) > 0)
    .sort((a, b) => wordDifficulty(b) - wordDifficulty(a) || (b.lapses || 0) - (a.lapses || 0))
    .slice(0, 10)
    .map(w => ({ id: w.id, word: w.word, meaning: w.meaning, score: wordDifficulty(w), lapses: w.lapses || 0, relapses: w.relapses || 0,
      ease: +(Number(w.easeFactor) || 2.5).toFixed(2), reviews: w.reviewCount || 0, status: w.status }));

  const milestones = [];
  list.forEach(w => {
    if (w.firstKnownAt) milestones.push({ day: w.firstKnownAt, word: w.word, kind: wasLearnedInApp(w) ? 'learned' : 'already known',
      note: wasLearnedInApp(w) ? `${w.daysToLearn || 0} days, ${w.storiesToLearn || 0} stories` : '' });
    if (w.matureAt) milestones.push({ day: w.matureAt, word: w.word, kind: 'mature', note: `${MATURE_INTERVAL_DAYS}+ day interval` });
    if (w.learningStartedAt) milestones.push({ day: w.learningStartedAt, word: w.word, kind: 'started learning', note: '' });
  });
  milestones.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));

  return {
    today: t,
    streak,
    counts: {
      known: list.filter(w => w.status === 'known').length,
      learning: list.filter(w => w.status === 'learning').length,
      queued: list.filter(w => w.status === 'dont_know').length,
      mature: list.filter(w => w.status === 'known' && w.matureAt).length,
      learnedAll: learned.length,
      learned7: learnedSince(since(7)),
      learned30: learnedSince(since(30)),
      alreadyKnown: list.filter(w => w.firstKnownAt && !wasLearnedInApp(w)).length,
      reviewsAll: Object.keys(byDay).reduce((s, d) => s + (byDay[d].reviews || 0), 0),
      seenInStories: list.filter(w => w.storyUses > 0).length
    },
    retention30: rev30 ? Math.round((1 - again30 / rev30) * 100) : null,
    reviews30: rev30,
    offListRate30: words30 ? +(off30 / words30 * 100).toFixed(1) : null,
    avgDaysToLearn: avg(learnedTimed.map(w => w.daysToLearn || 0)),
    avgStoriesToLearn: avg(learnedTimed.map(w => w.storiesToLearn || 0)),
    last14,
    months: monthRows,
    hardest,
    milestones: milestones.slice(0, 25),
    pendingEvents: eventOutbox.length
  };
}

function renderStatsTab() {
  const box = document.getElementById('statsBody');
  if (!box) return;
  const s = computeProgressStats();
  const e = escapeHtml;
  const c = s.counts;
  const tile = (label, value, sub) => `<div class="stat-tile"><div class="stat-val">${e(String(value))}</div><div class="stat-label">${e(label)}</div>${sub ? `<div class="stat-sub">${e(sub)}</div>` : ''}</div>`;
  const maxRev = Math.max(1, ...s.last14.map(d => d.reviews));
  const dayRows = s.last14.slice().reverse().map(d => `<tr${d.active ? '' : ' class="c-400"'}><td>${e(d.day.slice(5))}</td>` +
    `<td><span class="stat-bar" style="width:${Math.round(d.reviews / maxRev * 60)}px"></span> ${d.reviews}</td>` +
    `<td>${d.again}</td><td>${d.learned}</td><td>${d.stories}</td></tr>`).join('');
  const monthRows = s.months.length
    ? s.months.map(m => `<tr><td>${e(m.month)}</td><td>${m.learned}</td><td>${m.reviews}</td><td>${m.stories}</td></tr>`).join('')
    : '<tr><td colspan="4" class="c-400">No history yet</td></tr>';
  const hardRows = s.hardest.length
    ? s.hardest.map(h => `<li><strong>${e(h.word)}</strong>${h.meaning ? ` — ${e(shortGloss(h.meaning))}` : ''} <span class="text-11 c-500">• ${h.lapses} lapses${h.relapses ? `, forgot ${h.relapses}× after knowing` : ''} • EF ${h.ease.toFixed(2)} • ${h.reviews} reviews</span></li>`).join('')
    : '<li class="c-400">Nothing yet: words show up here once they have been reviewed and missed.</li>';
  const msRows = s.milestones.length
    ? s.milestones.map(m => `<li><span class="c-500">${e(m.day)}</span> <strong>${e(m.word)}</strong> ${e(m.kind)}${m.note ? ` <span class="text-11 c-500">(${e(m.note)})</span>` : ''}</li>`).join('')
    : '<li class="c-400">No milestones yet.</li>';

  box.innerHTML = `
    <div class="stat-grid">
      ${tile('day streak', s.streak.current, s.streak.todayDone ? 'today done' : (s.streak.current ? 'review today to keep it' : 'start today'))}
      ${tile('best streak', s.streak.best, `${s.streak.activeDays} active days`)}
      ${tile('learned', c.learnedAll, `${c.learned7} this week • ${c.learned30} in 30 days`)}
      ${tile('known', c.known, `${c.mature} mature • ${c.alreadyKnown} already known`)}
      ${tile('learning', c.learning, `${c.queued} queued`)}
      ${tile('recall (30 days)', s.retention30 === null ? '–' : `${s.retention30}%`, `${s.reviews30} reviews`)}
      ${tile('avg to learn', s.avgDaysToLearn ? `${s.avgDaysToLearn} d` : '–', s.avgStoriesToLearn ? `${s.avgStoriesToLearn} stories` : '')}
      ${tile('off-list words', s.offListRate30 === null ? '–' : `${s.offListRate30}%`, 'of story words, 30 days')}
    </div>
    <div class="divider-t">
      <div class="section-label">Last 14 days</div>
      <table class="stat-table"><thead><tr><th>Day</th><th>Reviews</th><th>Again</th><th>Learned</th><th>Stories</th></tr></thead><tbody>${dayRows}</tbody></table>
    </div>
    <div class="divider-t">
      <div class="section-label">Hardest words</div>
      <ol class="stat-list">${hardRows}</ol>
    </div>
    <div class="divider-t">
      <div class="section-label">Recent milestones</div>
      <ul class="stat-list">${msRows}</ul>
    </div>
    <div class="divider-t">
      <div class="section-label">By month</div>
      <table class="stat-table"><thead><tr><th>Month</th><th>Learned</th><th>Reviews</th><th>Stories</th></tr></thead><tbody>${monthRows}</tbody></table>
    </div>
    <p class="text-11 c-500">Streak: days you reviewed, sorted or made a story. Learned: words that went through Learning to Known.
      ${c.reviewsAll} reviews in all • ${c.seenInStories} words met in stories${s.pendingEvents ? ` • ${s.pendingEvents} history events waiting to sync` : ''}.</p>`;
}

function downloadJsonFile(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

// Everything at once: the stats, every word's milestones, and (when online) the full event history
async function downloadProgressHistory() {
  let events = null, note = '';
  if (cloudReady()) {
    try {
      await flushEventOutbox();
      const r = await cloudRequest('GET', 'events');
      events = Array.isArray(r.content) ? r.content : [];
    } catch (err) {
      note = `event history not included: ${err.message || err}`;
    }
  } else {
    note = 'event history not included: unlock your keys (PIN) for the cloud history';
  }
  const wordRows = liveWords().filter(w => w.status !== 'new' || w.storyUses > 0).map(w => ({
    id: w.id, word: w.word, meaning: w.meaning, rank: w.rank, status: w.status, statusAt: w.statusAt,
    createdAt: w.createdAt, firstSeenAt: w.firstSeenAt, queuedAt: w.queuedAt, learningStartedAt: w.learningStartedAt,
    firstKnownAt: w.firstKnownAt, graduatedAt: w.graduatedAt, matureAt: w.matureAt, lastLapseAt: w.lastLapseAt,
    reviews: w.reviewCount, lapses: w.lapses, relapses: w.relapses, easeFactor: w.easeFactor, interval: w.interval,
    maxInterval: w.maxInterval, daysToLearn: w.daysToLearn, storiesToLearn: w.storiesToLearn,
    storyUses: w.storyUses, storyHits: w.storyHits, storyMisses: w.storyMisses, difficulty: wordDifficulty(w)
  }));
  downloadJsonFile({ exportedAt: nowIso(), stats: computeProgressStats(), activityByDay: activityByDay(), words: wordRows,
    events, note }, `leximeter-progress-${todayStr()}.json`);
  showToast(note ? `Downloaded (${note})` : `Downloaded progress + ${events.length} history events`);
}
