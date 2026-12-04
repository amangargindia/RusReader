// LexiMeter: Off-list word check. Which words in a story are outside the lists the model was given?
//  1. The code finds suspects: every word form in the story sentences that is not a form of a learning word,
//     a known word or a grammar word. Exhaustive, but the stem matcher can't link irregular forms (шёл → идти).
//  2. The model judges only the suspects: it names each form's dictionary form (lemma) and meaning. The code then
//     decides: a form counts as listed only if that lemma really is on your lists right now, and as a name only if
//     the story wrote it with a capital. So the model can't make an off-list word disappear by inventing an answer.
//  3. Judgements are remembered per form (synced), so each form is asked about once; they are re-checked against
//     your lists every time (кот becomes allowed the day you learn it).
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

const STORAGE_FORMS = 'leximeter_forms_v1';
const ADJUDICATE_MAX_FORMS = 60;
let formJudgements = {};   // form → { k: 'word' | 'name', l: lemma, m: meaning, d: day }

// Declined forms of the free grammar words that the stem matcher can't derive from the dictionary form
const RU_GRAMMAR_FORMS = (
  'меня мне мной мною тебя тебе тобой тобою его него ему нему им ним нём её неё ей ней ею нею ' +
  'нас нам нами вас вам вами их них ими ними себе собой собою ' +
  'кого кому кем ком чего чему чем чём никого никому никем ничему ничем нечего некого ' +
  'моя моё мое мои моего моей моему моим моими моих моём моем мою ' +
  'твоя твоё твое твои твоего твоей твоему твоим твоими твоих твоём твоем твою ' +
  'своя своё свое свои своего своей своему своим своими своих своём своем свою ' +
  'чья чьё чье чьи чьего чьей чьему чьим чьими чьих чью ' +
  'этого этому этим этом эта эту этой эти этих этими ' +
  'того тому тем том та ту той то те тех теми ' +
  'всего всему всем всём вся всю всей все всех всеми весь ' +
  'самого самому самим самом сама саму самой само сами самих самими ' +
  'одного одному одним одном одна одну одной одно одни одних одними ' +
  'двух двум двумя две трёх трех трём трем тремя четырёх четырех четырём четырем четырьмя ' +
  'пяти шести семи восьми девяти десяти пятью шестью семью восемью девятью десятью ' +
  'был была было были буду будешь будет будем будете будут будь будьте будучи ' +
  'никакого никакой никакие никаких никому кто-нибудь что-нибудь какой-нибудь чего-то кого-то кому-то чем-то ' +
  'со ко во изо обо подо передо надо ото безо'
).split(' ');

// Irregular forms that don't start like their dictionary form: lemma → how its forms can start
const RU_SUPPLETIVE = {
  'идти': ['шел', 'шл', 'ид'], 'человек': ['люд'], 'ребенок': ['дет'], 'хороший': ['лучш'], 'хорошо': ['лучш'],
  'плохой': ['хуж'], 'плохо': ['хуж'], 'большой': ['больш'], 'много': ['больш'], 'маленький': ['меньш'], 'мало': ['меньш'],
  'брать': ['бер'], 'взять': ['возьм'], 'класть': ['клад'], 'ложиться': ['ляг', 'лег'], 'лечь': ['ляг'], 'есть': ['ем', 'ед', 'ел', 'ест'],
  'я': ['мен', 'мне', 'мно'], 'мы': ['нас', 'нам'], 'он': ['ег', 'ем', 'им', 'не', 'ни'], 'она': ['ее', 'ей', 'не'], 'они': ['их', 'им', 'ни']
};

// Could this form plausibly be a form of that lemma? Same first letter (also with a verb prefix: пошел → пойти),
// or a known irregular pair. Stops the judge from clearing an off-list word by naming an unrelated listed word.
function plausibleLemmaFor(form, lemma) {
  const f = normLemma(form), l = normLemma(lemma);
  if (!f || !l) return false;
  if (f.charAt(0) === l.charAt(0)) return true;
  const starts = RU_SUPPLETIVE[l];
  if (starts && starts.some(p => f.indexOf(p) === 0)) return true;
  // A prefixed form of an irregular verb: пришел → прийти, ушел → уйти, нашел → найти
  return /^(при|у|на|по|за|вы|до|от|об|под|пере|про|вз|в|с)?(шел|шл)/.test(f) && /(йти|идти)$/.test(l);
}

function normLemma(s) {
  return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/́/g, '')
    .replace(/^[^a-zа-я]+|[^a-zа-я]+$/g, '').replace(/\s+/g, ' ').trim();
}

function cleanFormJudgements(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  Object.keys(raw).forEach(form => {
    const j = raw[form];
    const f = normLemma(form);
    if (!f || f.length > 40 || !j || typeof j !== 'object') return;
    const k = j.k === 'name' ? 'name' : 'word';
    const l = normLemma(j.l);
    if (k === 'word' && !l) return;
    out[f] = { k, l: l.slice(0, 40), m: String(j.m || '').slice(0, 80), d: /^\d{4}-\d{2}-\d{2}$/.test(j.d) ? j.d : '' };
  });
  return out;
}

function loadFormJudgements() {
  try { formJudgements = cleanFormJudgements(JSON.parse(safeGet(STORAGE_FORMS) || '{}')); } catch (_) { formJudgements = {}; }
}

function saveFormJudgements() {
  safeSet(STORAGE_FORMS, JSON.stringify(formJudgements));
}

// Union of both devices' judgements; when both judged a form, the newer judgement wins (local on a tie)
function mergeFormJudgements(local, remote) {
  const a = cleanFormJudgements(local), b = cleanFormJudgements(remote);
  const merged = Object.assign({}, a);
  let changedLocal = false, changedRemote = false;
  Object.keys(b).forEach(f => {
    if (!merged[f] || (b[f].d && b[f].d > (merged[f].d || ''))) {
      if (JSON.stringify(merged[f]) !== JSON.stringify(b[f])) changedLocal = true;
      merged[f] = b[f];
    }
  });
  Object.keys(merged).forEach(f => { if (JSON.stringify(merged[f]) !== JSON.stringify(b[f])) changedRemote = true; });
  return { merged, changedLocal, changedRemote };
}

// What the story may use: the learning words it was written for, every Known word, the free grammar words
function buildAllowedIndex(learnWords) {
  const lemmas = [];
  (learnWords || []).forEach(w => { if (w && w.word) lemmas.push(w.word); });
  liveWords().forEach(w => { if (w.status === 'known' && w.word) lemmas.push(w.word); });
  RU_GRAMMAR_WORDS.forEach(w => lemmas.push(w));
  const lemmaSet = new Set();
  const byPrefix = new Map();
  lemmas.forEach(l => {
    const n = normLemma(l);
    if (!n) return;
    lemmaSet.add(n);
    // A multi-part entry ("потому что", "кто-то") also allows each part
    n.split(/[\s/]+/).forEach(p => { if (p) lemmaSet.add(p); });
    const info = lemmaStems(n);
    if (!info.exact) return;
    const k = info.exact.slice(0, 2);
    if (!byPrefix.has(k)) byPrefix.set(k, []);
    byPrefix.get(k).push(info);
  });
  const formSet = new Set(RU_GRAMMAR_FORMS.map(normLemma));
  return { lemmaSet, byPrefix, formSet };
}

function isAllowedForm(tok, idx) {
  if (idx.formSet.has(tok) || idx.lemmaSet.has(tok)) return true;
  if (tok.indexOf('-') > 0 && tok.split('-').every(p => isAllowedForm(p, idx))) return true;
  const cands = idx.byPrefix.get(tok.slice(0, 2));
  return !!(cands && cands.some(info => tokenMatchesLemma(tok, info)));
}

// Every Cyrillic word in the story sentences, with its sentence and whether it was capitalised mid-sentence
function storyTokens(body) {
  const out = [];
  const parsed = parseInterlinearBlocks(body || '');
  const lines = parsed.isInterlinear ? parsed.blocks.map(b => b.target || '') : splitGrammarSummary(body || '').story.split(/\r?\n/);
  lines.forEach((rawLine, blockIndex) => {
    const line = String(rawLine).replace(/\[\[|\]\]|<\/?u>|\*/g, '');
    const re = /[А-Яа-яЁё]+(?:-[А-Яа-яЁё]+)*/g;
    let m;
    while ((m = re.exec(line)) !== null) {
      const before = line.slice(0, m.index).replace(/[\s«»"„“”'‘’()—–-]+$/, '');
      const sentenceStart = !before || /[.!?…:;]$/.test(before);
      const cap = m[0].charAt(0) !== m[0].charAt(0).toLowerCase();
      out.push({ form: normLemma(m[0]), cap, sentenceStart, block: blockIndex + 1, sentence: line.trim().slice(0, 160) });
    }
  });
  return out;
}

// Step 1 (+ remembered judgements). declared = the words the model listed itself in its "Off-list words:" line.
function detectOffList(body, learnWords, declared) {
  const idx = buildAllowedIndex(learnWords);
  const declaredInfos = (declared || []).map(d => normLemma(d)).filter(Boolean).map(d => ({ lemma: d, info: lemmaStems(d) }));
  const declaredSet = new Set(declaredInfos.map(d => d.lemma));
  const forms = new Map();
  let tokens = 0, names = 0;
  storyTokens(body).forEach(t => {
    tokens++;
    if (!t.form || isAllowedForm(t.form, idx)) return;
    // Capitalised in the middle of a sentence: a name (Анна, Москва), not vocabulary
    if (t.cap && !t.sentenceStart) { names++; return; }
    const j = formJudgements[t.form];
    if (j && j.k === 'name' && t.cap) { names++; return; }
    if (j && j.k === 'word' && idx.lemmaSet.has(j.l)) return;   // a listed word in a form the matcher missed
    let rec = forms.get(t.form);
    if (!rec) {
      const dec = declaredInfos.find(d => d.lemma === t.form || tokenMatchesLemma(t.form, d.info));
      rec = { form: t.form, count: 0, blocks: [], sentence: t.sentence, cap: t.cap,
        lemma: j && j.k === 'word' ? j.l : (dec ? dec.lemma : ''), meaning: j ? j.m : '',
        judged: !!(j && j.k === 'word'), declared: !!dec || !!(j && declaredSet.has(j.l)) };
      forms.set(t.form, rec);
    }
    rec.count++;
    if (rec.blocks.indexOf(t.block) === -1) rec.blocks.push(t.block);
    rec.cap = rec.cap && t.cap;
  });
  const all = Array.from(forms.values());
  // Confirmed: judged off-list, or declared by the model itself. Unresolved: not judged yet.
  const offList = all.filter(r => r.judged || r.declared);
  const unresolved = all.filter(r => !r.judged && !r.declared);
  const offTokens = offList.reduce((s, r) => s + r.count, 0);
  return {
    tokens, names, offList, unresolved,
    undeclared: offList.filter(r => !r.declared),
    offListTokens: offTokens,
    unresolvedTokens: unresolved.reduce((s, r) => s + r.count, 0),
    rate: tokens ? +(offTokens / tokens * 100).toFixed(1) : 0
  };
}

function extractJsonObject(text) {
  const s = String(text || '');
  const start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch (_) { return null; }
}

// A small, separate model call (low effort): "what is the dictionary form and meaning of each of these forms?"
async function callLlmJudge(userText, signal) {
  const modelName = cfg.llmModel || 'gpt-6-luna';
  const reqBody = {
    model: modelName,
    messages: [
      { role: 'system', content: 'You are a precise Russian morphology tool. You reply with one JSON object and nothing else.' },
      { role: 'user', content: userText }
    ]
  };
  if (/^(gpt-6|gpt-5|o1|o3|o4)/i.test(modelName)) reqBody.reasoning_effort = llmEffort() === 'none' ? 'none' : 'low';
  else reqBody.temperature = 0;
  const res = await fetch(cfg.llmUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.llmKey}` },
    body: JSON.stringify(reqBody),
    signal
  });
  const data = await res.json();
  if (!res.ok) throw new Error((data && data.error && data.error.message) || `LLM API error (${res.status})`);
  return (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
}

// Step 2. Asks about forms not judged yet; stores only answers that pass the checks. Returns how many were stored.
async function adjudicateForms(items, signal) {
  const askable = r => r && r.form && (!formJudgements[r.form] || (formJudgements[r.form].k === 'name' && !r.cap));
  const list = (items || []).filter(askable).slice(0, ADJUDICATE_MAX_FORMS);
  if (!list.length || !cfg.llmKey) return 0;
  const ask = `For each numbered Russian word form below, as it is used in its sentence, give:
- "lemma": its dictionary form (infinitive for verbs, nominative singular for nouns, masculine nominative singular for adjectives). Keep the aspect and the -ся of verbs as written.
- "kind": "name" only for a proper name (person, place, brand); otherwise "word".
- "meaning": a short English meaning of the lemma (1–4 words).
Reply with JSON only: {"results":[{"n":1,"form":"шёл","lemma":"идти","kind":"word","meaning":"to go (on foot)"}]}

${list.map((r, i) => `${i + 1}. ${r.form} — «${r.sentence}»`).join('\n')}`;
  const reply = await callLlmJudge(ask, signal);
  const parsed = extractJsonObject(reply);
  const results = parsed && Array.isArray(parsed.results) ? parsed.results : [];
  const day = todayStr();
  let stored = 0;
  results.forEach(r => {
    if (!r || typeof r !== 'object') return;
    const n = parseInt(r.n, 10);
    const item = (n >= 1 && n <= list.length && list[n - 1]) || list.find(x => x.form === normLemma(r.form));
    if (!item || (r.form && normLemma(r.form) !== item.form)) return;
    const lemma = normLemma(r.lemma);
    const meaning = String(r.meaning || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (String(r.kind) === 'name') {
      // Only believed if the story itself capitalised the word
      if (item.cap) { formJudgements[item.form] = { k: 'name', l: lemma, m: meaning, d: day }; stored++; }
      return;
    }
    if (!lemma || lemma.length > 40 || !/^[а-я]+(?:[- ][а-я]+)?$/.test(lemma)) return;
    // An implausible lemma is not believed: the form is remembered as its own (unlisted) word, so it stays off-list
    formJudgements[item.form] = { k: 'word', l: plausibleLemmaFor(item.form, lemma) ? lemma : item.form, m: meaning, d: day };
    stored++;
  });
  if (stored) { saveFormJudgements(); markDirty(); }
  return stored;
}

// Steps 1 + 2 for one story. Never throws for a failed model call (the code-only result is returned instead).
async function checkStoryVocabulary(learnWords, body, declared, signal, useModel) {
  let det = detectOffList(body, learnWords, declared);
  if (useModel && cfg.llmKey && (det.unresolved.length || det.offList.some(r => !r.meaning))) {
    try {
      const ask = det.unresolved.concat(det.offList.filter(r => !r.meaning && !r.judged));
      if (await adjudicateForms(ask, signal)) det = detectOffList(body, learnWords, declared);
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      console.log('[vocab] judge call failed, code-only result kept:', err && err.message);
    }
  }
  return det;
}

// Compact summary for the story history record
function summarizeVocabCheck(det) {
  if (!det) return null;
  const row = r => ({ form: r.form, lemma: r.lemma || '', meaning: r.meaning || '', count: r.count, declared: !!r.declared });
  return {
    tokens: det.tokens, offListTokens: det.offListTokens, rate: det.rate, names: det.names,
    offList: det.offList.map(row), unresolved: det.unresolved.map(r => ({ form: r.form, count: r.count }))
  };
}

// Off-list words to offer as "+ add" chips: dictionary form + meaning, one per lemma
function offListChipItems(det, declaredFallback) {
  const out = [];
  const seen = {};
  (det ? det.offList : []).forEach(r => {
    const word = r.lemma || r.form;
    if (!word || seen[word]) return;
    seen[word] = true;
    out.push({ word, meaning: r.meaning || '', declared: !!r.declared });
  });
  (declaredFallback || []).forEach(w => {
    const n = normLemma(w);
    if (n && !seen[n]) { seen[n] = true; out.push({ word: w, meaning: '', declared: true }); }
  });
  return out;
}
