// LexiMeter: AI story parsing: title/off-list extraction, interlinear (RU / EN: / GR:) blocks, quality checks.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

// "## Grammar Summary" section the model writes after the story blocks (case / declension / aspect overview)
const GRAMMAR_SUMMARY_RE = /(?:^|\n)[ \t]*(?:#{1,3}[ \t]*)?(?:\*\*|__)?Grammar[ \t]+Summary(?:\*\*|__)?[ \t]*:?[ \t]*(?=\r?\n|$)/i;

// Splits a story body into the interlinear story and the Grammar Summary bullet lines
function splitGrammarSummary(mdText) {
  const text = String(mdText || '');
  const idx = text.search(GRAMMAR_SUMMARY_RE);
  if (idx < 0) return { story: text, summary: [] };
  const after = text.slice(idx).replace(GRAMMAR_SUMMARY_RE, '');
  const summary = after.split(/\r?\n/)
    .map(l => l.trim().replace(/^[-*•]\s*/, '').replace(/\[\[|\]\]/g, '').trim())
    .filter(Boolean);
  return { story: text.slice(0, idx).trim(), summary };
}

function joinGrammarSummary(story, summary) {
  const lines = Array.isArray(summary) ? summary.filter(Boolean) : [];
  return lines.length ? `${String(story || '').trim()}\n\n## Grammar Summary\n${lines.map(l => `- ${l}`).join('\n')}` : String(story || '').trim();
}

// GR notes separate items with " • ": one item per line on screen and on the Kindle
function splitGrammarItems(gr) {
  return String(gr || '').split(/\s+•\s+/).map(x => x.trim()).filter(Boolean);
}

function extractTitleBodyAndOffList(rawStory, fallbackTitle) {
  let text = String(rawStory || '').trim();
  text = text.replace(/^`{3}[a-zA-Z]*\r?\n/, '').replace(/\r?\n`{3}$/, '').trim();
  const offListFound = [];

  const offIdx = text.search(/(?:^|\n)\s*(?:\*\*|__)?off[\s-]*list\s+words(?:\*\*|__)?\s*:/i);
  if (offIdx >= 0) {
    let offBlock = text.slice(offIdx);
    text = text.slice(0, offIdx).trim();
    const sumInOff = offBlock.search(GRAMMAR_SUMMARY_RE);
    if (sumInOff > 0) {
      text = `${text}\n\n${offBlock.slice(sumInOff).trim()}`;
      offBlock = offBlock.slice(0, sumInOff);
    }
    const afterColon = offBlock.replace(/^[\s\S]*?off[\s-]*list\s+words(?:\*\*|__)?\s*:/i, '').trim();
    const rawItems = afterColon.split(/[\n,;•]+/);
    for (const item of rawItems) {
      const cleaned = item
        .replace(/^\s*[-*–—\d.)]+\s*/, '')
        .replace(/\([^)]*\)/g, '')
        .replace(/\s+[—–-]\s+.*$/, '')
        .replace(/[*_`[\].]/g, '')
        .trim();
      if (cleaned && !/^(none|n\/a|нет)$/i.test(cleaned)) {
        offListFound.push(cleaned);
      }
    }
  }

  const lines = text.split(/\r?\n/);
  let extractedTitle = '';
  let bodyStart = 0;

  if (lines.length > 0) {
    const first = lines[0].trim();
    const headingMatch = first.match(/^#{1,3}\s+(.+)$/);
    const labelMatch = first.match(/^title\s*:\s*(.+)$/i);
    if (headingMatch) {
      extractedTitle = headingMatch[1].replace(/\[\[|\]\]|\*\*/g, '').trim();
      bodyStart = 1;
    } else if (labelMatch) {
      extractedTitle = labelMatch[1].replace(/\[\[|\]\]|\*\*/g, '').trim();
      bodyStart = 1;
    }
  }

  while (bodyStart < lines.length && lines[bodyStart].trim() === '') bodyStart++;
  const cleanBody = (bodyStart > 0 ? lines.slice(bodyStart).join('\n').trim() : text)
    .replace(/\*{1,2}\[\[([^\[\]\n]+?)\]\]\*{1,2}/g, '[[$1]]')
    .replace(/\[\[\*{1,2}([^\[\]*\n]+?)\*{1,2}\]\]/g, '[[$1]]');

  return {
    title: extractedTitle || fallbackTitle || `${cfg.language} Reader (${todayStr()})`,
    body: cleanBody || text,
    offListWords: Array.from(new Set(offListFound))
  };
}

function parseInterlinearBlocks(mdText) {
  const split = splitGrammarSummary(mdText);
  const normalized = split.story
    .trim()
    .replace(/\*{1,2}\[\[([^\[\]\n]+?)\]\]\*{1,2}/g, '[[$1]]')
    .replace(/\[\[\*{1,2}([^\[\]*\n]+?)\*{1,2}\]\]/g, '[[$1]]');

  const lines = normalized.split(/\r?\n/);
  const blocks = [];
  let current = null;
  let foundAnnotated = false;

  const enRe = /^(?:\*\*|__)?(?:EN|English|Translation)(?:\*\*|__)?\s*[:—-]\s*(.+)$/i;
  const grRe = /^(?:\*\*|__)?(?:GR|Grammar|Grammar\s+note|Russian\s+grammar)(?:\*\*|__)?\s*[:—-]\s*(.+)$/i;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      if (current && (current.en || current.gr)) {
        blocks.push(current);
        current = null;
      }
      continue;
    }
    const enMatch = line.match(enRe);
    const grMatch = line.match(grRe);

    if (enMatch) {
      foundAnnotated = true;
      if (!current) current = { target: '', en: '', gr: '' };
      current.en = current.en ? `${current.en} ${enMatch[1].trim()}` : enMatch[1].trim();
    } else if (grMatch) {
      foundAnnotated = true;
      if (!current) current = { target: '', en: '', gr: '' };
      current.gr = current.gr ? `${current.gr} ${grMatch[1].trim()}` : grMatch[1].trim();
    } else {
      if (current) blocks.push(current);
      current = { target: line, en: '', gr: '' };
    }
  }
  if (current) blocks.push(current);

  return { isInterlinear: foundAnnotated, blocks, summary: split.summary };
}

function extractTargetOnlyText(mdText) {
  const parsed = parseInterlinearBlocks(mdText);
  if (!parsed.isInterlinear) return splitGrammarSummary(mdText).story;
  return parsed.blocks.map(b => b.target).filter(Boolean).join('\n');
}

function countTargetWords(text) {
  const cleaned = String(text || '').replace(/\[\[|\]\]|<\/?u>|\*/g, ' ');
  return (cleaned.match(/[a-zа-яё\u00C0-\u024F\u0400-\u04FF\u0370-\u03FF\u0600-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF0-9]+/gi) || []).length;
}

// Joins a story and its continuation (same title, all blocks, merged off-list words)
function mergeStoryWithContinuation(baseRaw, continuationRaw, fallbackTitle) {
  const a = extractTitleBodyAndOffList(baseRaw, fallbackTitle);
  const b = extractTitleBodyAndOffList(continuationRaw, a.title);
  const off = [];
  a.offListWords.concat(b.offListWords).forEach(w => { if (off.indexOf(w) === -1) off.push(w); });
  const sa = splitGrammarSummary(a.body), sb = splitGrammarSummary(b.body);
  const body = joinGrammarSummary(`${sa.story}\n\n${sb.story}`, sb.summary.length ? sb.summary : sa.summary);
  return `# ${a.title}\n\n${body}\n\nOff-list words: ${off.length ? off.join(', ') : 'none'}`;
}

function checkInterlinearQuality(mdText, targetLen) {
  const parsed = parseInterlinearBlocks(mdText);
  const targetOnly = extractTargetOnlyText(mdText);
  const targetWordCount = countTargetWords(targetOnly);
  // Requested length ±10%: anything from 90% of the target is accepted
  const minExpectedWords = Math.max(1, Math.floor((parseInt(targetLen, 10) || 250) * LENGTH_TOLERANCE_MIN));
  const tooShort = targetWordCount < minExpectedWords;
  const shortBy = Math.max(0, minExpectedWords - targetWordCount);

  const grAll = parsed.blocks.map(b => b.gr || '').join(' ');
  const nonLatinCount = (grAll.match(/[\u0400-\u04FF\u0370-\u03FF\u0600-\u06FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/g) || []).length;
  const latinCount = (grAll.match(/[a-zA-Z]/g) || []).length;
  const grNotEnglish = grAll.length > 15 && nonLatinCount > latinCount;

  return { targetWordCount, minExpectedWords, tooShort, shortBy, grNotEnglish };
}

// ---- Surgical repair: learning words the story never used are worked in by small numbered patches.
// The model never resends the story: it returns "@@ REPLACE n" / "@@ INSERT AFTER n" edits, and the app applies
// them to its own copy, so every block the model did not name stays exactly as it was.

const REPAIR_HEADER_RE = /^[ \t]*(?:\*\*)?@@[ \t]*(REPLACE|INSERT(?:[ \t]+AFTER)?)[ \t]*#?(\d+)[ \t]*(?:@@)?(?:\*\*)?[ \t]*$/i;

function serializeInterlinearBlocks(blocks, summary) {
  const story = blocks.map(b => [b.target, b.en ? `EN: ${b.en}` : '', b.gr ? `GR: ${b.gr}` : ''].filter(Boolean).join('\n')).join('\n\n');
  return joinGrammarSummary(story, summary);
}

// "1. sentence" per story block: what the repair request shows the model
function numberedStoryOutline(mdText) {
  return parseInterlinearBlocks(mdText).blocks.map((b, i) => `${i + 1}. ${b.target || '(no sentence)'}`).join('\n');
}

function isUsableRepairBlock(b) {
  if (!b || !b.target || !b.en || !b.gr) return false;
  const nonLatin = (b.gr.match(/[Ѐ-ӿ]/g) || []).length;
  const latin = (b.gr.match(/[a-zA-Z]/g) || []).length;
  return !(b.gr.length > 15 && nonLatin > latin);
}

// Model reply → { edits: [{ op: 'replace'|'insert', at, blocks }], offListWords }
function parseRepairPatch(rawReply) {
  const cleaned = extractTitleBodyAndOffList(rawReply, '');
  const lines = String(cleaned.body || '').split(/\r?\n/);
  const edits = [];
  let cur = null;
  const flush = () => {
    if (!cur) return;
    const blocks = parseInterlinearBlocks(cur.text.join('\n')).blocks.filter(isUsableRepairBlock);
    if (blocks.length) edits.push({ op: cur.op, at: cur.at, blocks: blocks.slice(0, 2) });
    cur = null;
  };
  lines.forEach(line => {
    const m = line.match(REPAIR_HEADER_RE);
    if (m) {
      flush();
      cur = { op: /^REPLACE/i.test(m[1]) ? 'replace' : 'insert', at: parseInt(m[2], 10), text: [] };
    } else if (cur) {
      cur.text.push(line);
    }
  });
  flush();
  return { edits, offListWords: cleaned.offListWords };
}

// The full story as numbered blocks (sentence, EN, GR) plus its Grammar Summary: what the proofreader reads
function numberedStoryBlocks(mdText) {
  const parsed = parseInterlinearBlocks(mdText);
  const blocks = parsed.blocks.map((b, i) => [`${i + 1}. ${b.target || '(no sentence)'}`, b.en ? `EN: ${b.en}` : '', b.gr ? `GR: ${b.gr}` : '']
    .filter(Boolean).join('\n')).join('\n\n');
  return parsed.summary.length ? `${blocks}\n\n## Grammar Summary\n${parsed.summary.map(l => `- ${l}`).join('\n')}` : blocks;
}

// Proofreader reply → { edits: one-block REPLACE edits, summary: new Grammar Summary lines or null }.
// "@@ SUMMARY" starts a replacement Grammar Summary; INSERT edits and declared off-list words are ignored.
function parseProofreadReply(rawReply) {
  const text = String(rawReply || '').replace(/^`{3}[a-zA-Z]*\r?\n/, '').replace(/\r?\n`{3}\s*$/, '');
  const lines = text.split(/\r?\n/);
  const rest = [];
  let summary = null, inSummary = false;
  lines.forEach(line => {
    if (/^[ \t]*(?:\*\*)?@@[ \t]*SUMMARY\b/i.test(line)) { inSummary = true; summary = []; return; }
    if (/^[ \t]*(?:\*\*)?@@/.test(line)) inSummary = false;
    if (inSummary) {
      if (/^\s*(?:\*\*|__)?off[\s-]*list\s+words/i.test(line) || /^\s*#+\s*grammar summary/i.test(line)) return;
      const l = line.trim().replace(/^[-*•]\s*/, '').replace(/\[\[|\]\]/g, '').trim();
      if (l) summary.push(l);
    } else {
      rest.push(line);
    }
  });
  const patch = parseRepairPatch(rest.join('\n'));
  const seen = {};
  const edits = patch.edits.filter(e => e.op === 'replace' && !seen[e.at] && (seen[e.at] = true)).map(e => ({ op: 'replace', at: e.at, blocks: e.blocks.slice(0, 1) }));
  return { edits, summary: summary && summary.length ? summary : null };
}

// Applies edits to the story's blocks (numbered from 1; INSERT AFTER 0 = before the first block).
// At most maxEdits edits and maxReplace replaced blocks; edits naming a missing block or a block already
// replaced are skipped. The Grammar Summary is kept as it was.
function applyRepairPatch(mdText, edits, maxEdits, maxReplace) {
  const parsed = parseInterlinearBlocks(mdText);
  const n = parsed.blocks.length;
  const replaced = {};
  const inserts = {};
  let applied = 0, nReplaced = 0, nInserted = 0;
  (edits || []).forEach(e => {
    if (applied >= maxEdits) return;
    if (e.op === 'replace') {
      if (!(e.at >= 1 && e.at <= n) || replaced[e.at] || nReplaced >= maxReplace) return;
      replaced[e.at] = e.blocks;
      nReplaced++;
    } else {
      if (!(e.at >= 0 && e.at <= n)) return;
      inserts[e.at] = (inserts[e.at] || []).concat(e.blocks);
      nInserted += e.blocks.length;
    }
    applied++;
  });
  const out = (inserts[0] || []).slice();
  parsed.blocks.forEach((b, i) => {
    const num = i + 1;
    out.push.apply(out, replaced[num] || [b]);
    if (inserts[num]) out.push.apply(out, inserts[num]);
  });
  return { body: serializeInterlinearBlocks(out, parsed.summary), applied, replaced: nReplaced, inserted: nInserted };
}
