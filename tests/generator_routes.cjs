// Network mock for tests/generator.cjs, loaded INSIDE tools/story_runner.mjs (env LEXI_TEST_ROUTES).
// Serves the built pages, fakes the Supabase sync function and OpenAI, and writes the cloud state to GEN_STATE
// after every change so the test can check it.
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const STATE = process.env.GEN_STATE;
const cloud = JSON.parse(fs.readFileSync(STATE, 'utf8'));
const save = () => fs.writeFileSync(STATE, JSON.stringify(cloud));

const GOOD = [
  'Утром мы идём в магазин.', 'Там мы видим хлеб и друга.', 'Я говорю другу: «Хороший хлеб!»', 'Друг покупает большой хлеб.',
  'Потом мы идём в [[дом]].', 'Мы видим [[дом]] и город.', 'День хороший, и город большой.', 'В [[доме]] мы говорим о хлебе.',
  'Друг говорит: «Я вижу [[дом]]».', 'Мы идём в город утром.'
];
const BAD = [
  'Космонавт летит к далёкой звезде.', 'Ракета блестит над пустыней.', 'Инженеры проверяют двигатели.',
  'Капитан включает радиостанцию.', 'Экипаж наблюдает туманность.', 'Мы видим [[дом]] на экране.',
  'Компьютер рассчитывает траекторию.', 'Астронавты улыбаются, но молчат.', 'Ракета летит дальше в [[дом]].', 'Звёзды мерцают.'
];
const block = (ru, i) => `${ru}\nEN: sentence ${i + 1}.\nGR: "${ru.split(' ')[0]}" is the first word; the verb is in the present tense.`;
const storyText = (title, list) => `# ${title}\n\n${list.concat(list).map(block).join('\n\n')}\n\n## Grammar Summary\n- Prepositional: "в доме"\n\nOff-list words: none`;

function reply(route, status, body) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

exports.handle = async route => {
  const req = route.request();
  const url = req.url();
  if (url.startsWith('http://gen.test/')) {
    const rel = decodeURIComponent(new URL(url).pathname.slice(1)) || 'index.html';
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
    let body = fs.readFileSync(file);
    if (rel.endsWith('.html')) {   // the test's sync key (the real run gets it from the vault with VAULT_PIN)
      body = body.toString('utf8').replace('<head>', '<head><script>window.__LEXI_OVERRIDES.gistToken = "test-token-0123456789abcdef";</script>');
    }
    return route.fulfill({ status: 200, contentType: rel.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8', body });
  }
  if (url.includes('leximeter-sync')) {
    if (req.method() === 'GET') {
      const doc = new URL(url).searchParams.get('doc');
      return reply(route, 200, { content: cloud[doc] ? cloud[doc].content : null, updatedAt: cloud[doc] ? cloud[doc].updatedAt : null });
    }
    const body = JSON.parse(req.postData());
    if (body.doc === 'jobprogress') { (cloud.progress = cloud.progress || []).push(body.content); save(); return reply(route, 200, { ok: true }); }
    if (body.doc === 'events') return reply(route, 200, { saved: body.content.length });
    if (body.doc === 'story') { cloud.history.push(body.content.source); save(); return reply(route, 200, { id: cloud.history.length }); }
    const d = cloud[body.doc] || (cloud[body.doc] = { content: null, updatedAt: null });
    if ((body.baseUpdatedAt || null) !== (d.updatedAt || null)) return reply(route, 409, { conflict: true });
    d.content = body.content;
    d.updatedAt = new Date(Date.parse(d.updatedAt || '2026-12-10T00:00:00Z') + 1000).toISOString();
    save();
    return reply(route, 200, { updatedAt: d.updatedAt });
  }
  if (url.includes('openai.com')) {
    const body = JSON.parse(req.postData());
    const txt = c => (typeof c === 'string' ? c : (c || []).map(b => b.text).join(''));
    const sys = txt(body.messages[0].content);
    const last = txt(body.messages[body.messages.length - 1].content);
    let content;
    if (/morphology/.test(sys)) {   // off-list judge and glossary: "meaning of <word>"
      const results = [];
      last.split('\n').forEach(l => {
        const m = l.match(/^(\d+)\. (\S+)/);
        if (m) results.push({ n: Number(m[1]), form: m[2], lemma: m[2], kind: 'word', meaning: `meaning of ${m[2]}` });
      });
      content = JSON.stringify({ results });
      cloud.calls.judge++;
    } else if (/^PROOFREAD\./.test(last)) {
      content = 'NO CHANGES';
      cloud.calls.proof++;
    } else if (body.messages.length > 2) {
      content = '';   // repair: no edits
      cloud.calls.repair++;
    } else {
      const retry = /too many words the reader does not know/.test(last);
      content = retry ? storyText('Хлеб и дом', GOOD) : storyText('Космос', BAD);
      cloud.calls[retry ? 'storyRetry' : 'story']++;
      if (retry) cloud.nudge = last.slice(last.indexOf('IMPORTANT:'), last.indexOf('IMPORTANT:') + 220);
    }
    save();
    return reply(route, 200, { choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 } });
  }
  if (url.includes('api.github.com')) return route.fulfill({ status: 204, body: '' });
  return route.fulfill({ status: 404, body: '' });
};
