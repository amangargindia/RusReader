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
