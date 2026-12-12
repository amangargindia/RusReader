// Story job test: runs the real tools/story_runner.mjs with the real pymorphy3 lemmatiser (tools/lemmatise.py)
// against a mocked cloud and OpenAI (tests/generator_routes.cjs). Checks that the buffer is refilled, a story that
// misses the comprehension target is regenerated (with a nudge naming the unknown words) and counted only once,
// every form links to its dictionary word, and a story made without pymorphy3 is re-annotated.
// Skipped (with a note) if pymorphy3 is not installed: pip install -r tools/requirements.txt
// Usage: node tests/generator.cjs
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
let failed = 0;
const ok = (cond, label, extra) => { console.log(`${cond ? '✓' : '✗'} ${label}${extra !== undefined ? ' — ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : ''}`); if (!cond) failed++; };

if (spawnSync('python3', ['-c', 'import pymorphy3']).status !== 0) {
  console.log('- pymorphy3 is not installed: story job test skipped (pip install -r tools/requirements.txt)');
  process.exit(0);
}

const T0 = '2026-12-01T00:00:00.000Z';
let rank = 0;
const W = (word, status, meaning, headword) => ({ id: `w${++rank}`, word, status, meaning, headword: headword || '', rank, createdAt: '2026-12-01', updatedAt: T0,
  ...(status === 'learning' ? { learningStartedAt: '2026-12-01', nextReview: '2026-12-01' } : {}) });
const words = [
  W('я', 'known', 'I'), W('мы', 'known', 'we'), W('он', 'known', 'he'), W('идти', 'known', 'to go', 'идти/пойти'), W('видеть', 'known', 'to see', 'видеть/у- (+a)'),
  W('дом', 'learning', 'house'), W('день', 'known', 'day'), W('утро', 'known', 'morning'), W('город', 'known', 'city'), W('хороший', 'known', 'good'),
  W('большой', 'known', 'big'), W('магазин', 'known', 'shop'), W('хлеб', 'known', 'bread'), W('покупать', 'known', 'to buy', 'покупать/купить'),
  W('говорить', 'known', 'to speak', 'говорить/сказать'), W('друг', 'known', 'friend'), W('в', 'known', 'in'), W('и', 'known', 'and'), W('там', 'known', 'there'),
  W('потом', 'known', 'then'), W('о', 'known', 'about', 'о (об/обо) (+pr)'), W('книга', 'new', 'book'), W('звезда', 'new', 'star')
];
const oldStory = { id: 'st-old', createdAt: '2026-12-09T00:00:00.000Z', title: 'Старая', src: 'index', s: [{ ru: 'Мы видели книги и звёзды.', en: 'x', gr: '' }],
  f: { 'мы': ['мы'], 'видели': ['видели'], 'книги': ['книги'], 'и': ['и'], 'звезды': ['звезды'] }, n: [], g: {}, learn: [], sum: [], rev: '' };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lexi-gen-'));
const statePath = path.join(dir, 'cloud.json');
fs.writeFileSync(statePath, JSON.stringify({
  data: { content: { schemaVersion: 6, vocabVersion: 'v-test', bundledVocab: 'ru10k-2026-12-04', rulesUpdatedAt: T0,
    rules: { learningCap: 10, gradReps: 3, vocabLimit: 0, storyLengthWords: 50, promptNewCount: 0, promptKnownCount: 10, proofread: true, readerBuffer: 2, readerTarget: 90, readerAutoKnown: true },
    words }, updatedAt: '2026-12-10T00:00:00.000Z' },
  prompt: { content: { editableStylePrompt: 'Simple everyday story.', updatedAt: T0 }, updatedAt: '2026-12-10T00:00:00.000Z' },
  reader: { content: { schema: 1, updatedAt: T0, stories: [oldStory], done: {}, fix: {} }, updatedAt: '2026-12-10T00:00:00.000Z' },
  history: [], calls: { story: 0, storyRetry: 0, judge: 0, proof: 0, repair: 0 }
}));

const t0 = Date.now();
const run = spawn('node', [path.join(ROOT, 'tools', 'story_runner.mjs')], {
  env: { ...process.env, VAULT_PIN: '0000', GITHUB_RUN_ID: '4242', OPENAI_API_KEY: 'sk-test', APP_URL: 'http://gen.test/settings.html', GEN_STATE: statePath,
    LEXI_TEST_ROUTES: path.join(__dirname, 'generator_routes.cjs'), CHROMIUM_PATH: process.env.CHROMIUM_PATH || '' },
  stdio: ['ignore', 'pipe', 'pipe']
});
let out = '';
run.stdout.on('data', d => { out += d; });
run.stderr.on('data', d => { out += d; });
run.on('exit', code => {
  const st = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const lines = out.split('\n');
  const show = lines.filter(l => /\[reader\]|Result:|Buffer:|pymorphy3 ready|Failed|error/i.test(l)).slice(0, 20).join('\n');
  console.log(show);
  ok(code === 0, 'Story job exits cleanly', { code, seconds: Math.round((Date.now() - t0) / 1000) });
  const rd = st.reader.content;
  const unread = rd.stories.filter(s => !rd.done[s.id]);
  const fresh = rd.stories.find(s => s.id !== 'st-old');
  ok(unread.length === 2, 'Buffer refilled to the configured size (2)', unread.map(s => `${s.title}:${s.src}`));
  ok(st.calls.story === 1 && st.calls.storyRetry === 1 && /too many words/.test(st.nudge || '') && /космонавт|лететь|ракета/.test(st.nudge || ''),
    'A story that missed the comprehension target was regenerated, the retry naming the unknown words', { calls: st.calls, nudge: (st.nudge || '').slice(0, 160) });
  ok(fresh && fresh.cov && fresh.cov.pct >= 90 && fresh.cov.attempts === 2 && !fresh.cov.below, 'Kept story meets the target (checked per dictionary word)', fresh && fresh.cov);
  const f = fresh ? fresh.f : {};
  const pick = k => (f[k] || [])[0];
  ok(fresh && fresh.src === 'pymorphy3' && pick('идем') === 'идти' && pick('доме') === 'дом' && pick('другу') === 'друг' && pick('покупает') === 'покупать' && pick('вижу') === 'видеть',
    'pymorphy3 links every form to its dictionary word in your list', { идём: pick('идем'), доме: pick('доме'), другу: pick('другу'), покупает: pick('покупает'), вижу: pick('вижу'), утром: f['утром'] });
  ok(fresh && fresh.s.every(x => !/\[\[|\]\]/.test(x.ru)) && fresh.s.every(x => x.en) && fresh.sum.length >= 1, 'Reader story: clean sentences with translations and grammar summary', fresh && fresh.s[0]);
  ok(st.history.length === 1 && st.history[0] === 'reader', 'The rejected draft left no trace: one story recorded in the history', st.history);
  const wd = st.data.content.packed || { k: [], rows: [] };
  const col = k => wd.k.indexOf(k);
  const prio = wd.rows.map(r => r[col('priorityCount')] || 0);
  ok(Math.max.apply(null, prio) === 1, 'Smart rotation and usage counted once (not for the rejected draft)', { maxPriority: Math.max.apply(null, prio), withPriority: prio.filter(Boolean).length });
  const old = rd.stories.find(s => s.id === 'st-old');
  ok(old && old.src === 'pymorphy3' && (old.f['видели'] || [])[0] === 'видеть' && (old.f['звезды'] || [])[0] === 'звезда', 'A story made without pymorphy3 was re-annotated', old && old.f);
  const prog = st.progress || [];
  const stages = prog.map(p => p.stage).concat([].concat.apply([], prog.map(p => (p.log || []).map(l => l.text))));
  const has = re => stages.some(s => re.test(s));
  ok(prog.length >= 8 && prog.every(p => p.runId === '4242'), 'The job reports its progress, tagged with the GitHub run', { reports: prog.length });
  ok(has(/Unlocking your keys/) && has(/Loading your \d+ words/) && has(/The AI is writing the story/) && has(/Proofreading/) && has(/Checking every word/) && has(/Saving the story/),
    'Progress names the small steps: unlock, load words, AI writing, proofread, word check, save', [...new Set(stages)].slice(0, 14));
  ok(has(/only [\d.]+% of the words .*again with simpler words/) && prog.some(p => p.attempt === 2 && p.attempts === 3), 'A rejected draft shows its percent and "try 2 of 3"');
  ok(prog.some(p => p.story === 2 && p.of === 2) || prog.some(p => p.story === 1 && p.of >= 1), 'Progress carries which story of how many');
  const lastP = prog[prog.length - 1];
  ok(lastP && lastP.ended === true && /Finished: 1 new story/.test(lastP.stage), 'The last report says the job finished', lastP && lastP.stage);
  ok(!/\[app error\]/.test(out), 'No page errors in the headless app', lines.filter(l => /\[app error\]/.test(l)).slice(0, 3));
  fs.rmSync(dir, { recursive: true, force: true });
  console.log(failed ? `${failed} story job check(s) FAILED` : 'All story job checks passed');
  process.exit(failed ? 1 : 0);
});
