// LexiMeter: Pure-JS EPUB 3 builder (zip, XHTML, glossary, app link).
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function transliterateToAsciiFilename(title) {
  const cyrMap = {
    а:'a', б:'b', в:'v', г:'g', д:'d', е:'e', ё:'yo', ж:'zh', з:'z', и:'i', й:'y',
    к:'k', л:'l', м:'m', н:'n', о:'o', п:'p', р:'r', с:'s', т:'t', у:'u', ф:'f',
    х:'kh', ц:'ts', ч:'ch', ш:'sh', щ:'shch', ъ:'', ы:'y', ь:'', э:'e', ю:'yu', я:'ya'
  };
  const ascii = String(title || '')
    .toLowerCase()
    .split('')
    .map(ch => (ch in cyrMap ? cyrMap[ch] : ch))
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${ascii || 'leximeter-reader'}-${todayStr()}.epub`;
}

function getLangIsoCode(langName) {
  const key = String(langName || '').trim().toLowerCase();
  const map = {
    russian: 'ru', spanish: 'es', french: 'fr', german: 'de', italian: 'it',
    portuguese: 'pt', japanese: 'ja', chinese: 'zh', mandarin: 'zh', korean: 'ko',
    arabic: 'ar', hindi: 'hi', turkish: 'tr', polish: 'pl', ukrainian: 'uk',
    dutch: 'nl', swedish: 'sv', greek: 'el', czech: 'cs', english: 'en'
  };
  return map[key] || (key.length === 2 ? key : 'en');
}

const CRC32_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32Bytes(bytes) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function buildZipStore(entries) {
  const enc = { encode: utf8EncodeBytes };   // pure-JS UTF-8 (no TextEncoder on old Kindle WebKit)
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  const now = new Date();
  const dosTime = ((now.getHours() & 0x1F) << 11) | ((now.getMinutes() & 0x3F) << 5) | ((now.getSeconds() >> 1) & 0x1F);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 0x7F) << 9) | (((now.getMonth() + 1) & 0x0F) << 5) | (now.getDate() & 0x1F);

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const dataBytes = typeof entry.data === 'string' ? enc.encode(entry.data) : entry.data;
    const crc = crc32Bytes(dataBytes);
    const size = dataBytes.length;
    const gpFlag = entry.name === 'mimetype' ? 0 : 0x0800;

    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, gpFlag, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, dataBytes);

    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, gpFlag, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);

    centralParts.push(cdh);
    offset += lfh.length + dataBytes.length;
  }

  const centralStart = offset;
  let centralSize = 0;
  for (const p of centralParts) centralSize += p.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, centralStart, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, eocd], { type: 'application/epub+zip' });
}

function formatInlineToSafeXhtml(line, gloss) {
  const glossOf = typeof gloss === 'function' ? gloss : null;
  const tokenRe = /<u>([^<\n]+?)<\/u>|\[\[([^\[\]\n]+?)\]\]|\*\*([^*\n]+?)\*\*|\*([^*\n]+?)\*/gi;
  let out = '';
  let lastIdx = 0;
  let m;
  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > lastIdx) out += escapeXml(line.slice(lastIdx, m.index));
    if (m[1] !== undefined) out += `<u>${escapeXml(m[1])}</u>`;
    else if (m[2] !== undefined) {
      const g = glossOf ? glossOf(m[2]) : '';
      out += `<u>${escapeXml(m[2])}</u>${g ? `<span class="gloss"> (${escapeXml(g)})</span>` : ''}`;
    }
    else if (m[3] !== undefined) out += `<strong>${escapeXml(m[3])}</strong>`;
    else if (m[4] !== undefined) out += `<em>${escapeXml(m[4])}</em>`;
    lastIdx = tokenRe.lastIndex;
  }
  if (lastIdx < line.length) out += escapeXml(line.slice(lastIdx));
  return out;
}

function formatStoryToSafeXhtmlParagraphs(mdText, learningWords) {
  const parsed = parseInterlinearBlocks(mdText);
  const gloss = makeLearningGlosser(learningWords);
  const stripBrackets = s => String(s || '').replace(/\[\[|\]\]/g, '');
  if (parsed.isInterlinear) {
    return parsed.blocks.map(b => {
      const parts = [];
      if (b.target) parts.push(`<p class="line-target">${formatInlineToSafeXhtml(b.target, gloss)}</p>`);
      if (b.en) parts.push(`<p class="line-en">${formatInlineToSafeXhtml(stripBrackets(b.en))}</p>`);
      if (b.gr) parts.push(`<p class="line-gr"><strong>Grammar:</strong> ${splitGrammarItems(stripBrackets(b.gr)).map(formatInlineToSafeXhtml).join('<br/>• ')}</p>`);
      return `<div class="line-block">\n      ${parts.join('\n      ')}\n    </div>`;
    }).join('\n    ') + renderGrammarSummaryHtml(parsed.summary, formatInlineToSafeXhtml);
  }

  const normalized = splitGrammarSummary(mdText).story
    .trim()
    .replace(/\*{1,2}\[\[([^\[\]\n]+?)\]\]\*{1,2}/g, '[[$1]]')
    .replace(/\[\[\*{1,2}([^\[\]*\n]+?)\*{1,2}\]\]/g, '[[$1]]');

  const blocks = normalized.split(/\r?\n{2,}/);
  return blocks.map(block => {
    const lines = block.split(/\r?\n/).map(l => formatInlineToSafeXhtml(l, gloss));
    return `<p>${lines.join('<br/>')}</p>`;
  }).join('\n    ') + renderGrammarSummaryHtml(parsed.summary, formatInlineToSafeXhtml);
}

function renderGlossaryItemsXhtml(list, withUsage = false) {
  return (Array.isArray(list) ? list : []).map(w => {
    const newTag = withUsage && w.isNew ? ' <span class="new-tag">NEW</span>' : '';
    const posTag = w.pos ? ` <span class="pos">(${escapeXml(w.pos)})</span>` : '';
    const meaningTag = w.meaning ? ` — ${escapeXml(w.meaning)}` : '';
    const use = withUsage ? usageLabel(w) : '';
    const useTag = use ? ` <span class="note">• ${escapeXml(use)}</span>` : '';
    const noteTag = w.notes ? `<br/><span class="note">${escapeXml(w.notes)}</span>` : '';
    return `<li><strong>${escapeXml(w.word)}</strong>${newTag}${posTag}${meaningTag}${useTag}${noteTag}</li>`;
  }).join('\n        ');
}

function buildEpubPackage(title, mdText, learningWords, includeGlossary = true, knownWordsUsed = [], offListItems = []) {
  const langCode = getLangIsoCode(cfg.language);
  const uid = `urn:uuid:leximeter-${Date.now()}`;
  const modified = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const safeTitle = escapeXml(title || `${cfg.language} Reader`);
  const issueDate = todayStr();

  const coverData = generateKindleCoverJpeg(title, learningWords, issueDate);
  const hasCover = !!(coverData && coverData.bytes && coverData.bytes.length > 0);
  const paragraphs = formatStoryToSafeXhtmlParagraphs(mdText, learningWords);

  const learnArr = Array.isArray(learningWords) ? learningWords : [];
  const knownArr = Array.isArray(knownWordsUsed) ? knownWordsUsed : [];
  // Always appended right after the story: the new / learning words this story was built for
  const intendedHtml = learnArr.length
    ? `\n    <div class="intended-section">\n      <hr/>\n      <h2>Intended New &amp; Learning Words (${learnArr.length})</h2>\n      <ul class="glossary">\n        ${renderGlossaryItemsXhtml(learnArr, true)}\n      </ul>\n    </div>`
    : '';
  const appLinkXhtml = `\n    <p class="app-link"><a href="${escapeXml(APP_URL)}">Open LexiMeter / RusReader ↗</a><br/><span class="note">${escapeXml(APP_URL.replace(/^https:\/\//, ''))}</span></p>`;
  let glossaryHtml = '';
  if (includeGlossary && knownArr.length) {
    glossaryHtml = `\n    <div class="glossary-section">\n      <h2>Known Words Used (${knownArr.length})</h2>\n      <ul class="glossary">\n        ${renderGlossaryItemsXhtml(knownArr)}\n      </ul>${appLinkXhtml}\n    </div>`;
  }
  // Words outside your lists that the story used, with meanings, so they don't stop you while reading
  const offArr = (Array.isArray(offListItems) ? offListItems : []).filter(w => w && w.word);
  const offHtml = offArr.length
    ? `\n    <div class="intended-section">\n      <h2>Other Words in This Story (${offArr.length})</h2>\n      <ul class="glossary">\n        ${renderGlossaryItemsXhtml(offArr)}\n      </ul>\n    </div>`
    : '';
  const tailHtml = `${intendedHtml}${offHtml}${appLinkXhtml}${glossaryHtml}`;

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const coverMetaTag = hasCover ? `\n    <meta name="cover" content="cover-image"/>` : '';
  const coverManifestTags = hasCover
    ? `\n    <item id="cover-image" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>\n    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>`
    : '';
  const coverSpineTag = hasCover ? `\n    <itemref idref="cover" linear="yes"/>` : '';
  const coverGuideSection = hasCover
    ? `\n  <guide>\n    <reference type="cover" title="Cover" href="cover.xhtml"/>\n    <reference type="text" title="${safeTitle}" href="chapter1.xhtml"/>\n  </guide>`
    : '';

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid" xml:lang="${langCode}">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${uid}</dc:identifier>
    <dc:title>${safeTitle}</dc:title>
    <dc:language>${langCode}</dc:language>
    <dc:creator>LexiMeter</dc:creator>
    <dc:date>${issueDate}</dc:date>
    <meta property="dcterms:modified">${modified}</meta>${coverMetaTag}
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="css" href="styles.css" media-type="text/css"/>${coverManifestTags}
    <item id="chap1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx">${coverSpineTag}
    <itemref idref="chap1"/>
  </spine>${coverGuideSection}
</package>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${langCode}">
<head><meta charset="UTF-8"/><title>Contents</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Contents</h1>
    <ol><li><a href="chapter1.xhtml">${safeTitle}</a></li></ol>
  </nav>
</body>
</html>`;

  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${uid}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${safeTitle}</text></docTitle>
  <navMap>
    <navPoint id="navPoint-1" playOrder="1">
      <navLabel><text>${safeTitle}</text></navLabel>
      <content src="chapter1.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`;

  const stylesCss = `body { font-family: Georgia, serif; line-height: 1.65; margin: 5%; color: #111; }
h1 { font-size: 1.4em; margin-bottom: 0.3em; }
.date-sub { font-size: 0.85em; color: #555; margin-bottom: 1.2em; }
h2 { font-size: 1.15em; margin-top: 1.2em; margin-bottom: 0.5em; }
p { margin: 0 0 0.95em 0; text-indent: 0; }
.line-block { margin: 0 0 1.15em 0; padding-bottom: 0.75em; border-bottom: 1px solid #dddddd; }
.line-target { margin: 0 0 0.28em 0; font-size: 1.08em; line-height: 1.55; color: #000; }
.line-en { margin: 0 0 0.28em 0; font-size: 0.92em; color: #333; font-style: italic; line-height: 1.45; }
.line-gr { margin: 0; font-size: 0.82em; color: #444; line-height: 1.4; padding-left: 0.65em; border-left: 2px solid #888; }
u { text-decoration: underline; text-decoration-thickness: 1.5px; text-underline-offset: 3px; }
hr { border: 0; border-top: 1px solid #ccc; margin: 1.5em 0; }
.glossary-section { page-break-before: always; break-before: page; }
.glossary { padding-left: 1.2em; }
.glossary li { margin-bottom: 0.5em; }
.pos { font-style: italic; color: #444; }
.note { font-size: 0.9em; color: #555; }
.intended-section { margin-top: 1.2em; }
.gloss { font-size: 0.72em; color: #555; font-style: italic; }
.grammar-summary { margin-top: 1.2em; padding-top: 0.4em; border-top: 1px solid #888; }
.grammar-summary h2 { font-size: 1.05em; margin: 0.3em 0; }
.grammar-summary ul { padding-left: 1.1em; margin: 0; }
.grammar-summary li { margin-bottom: 0.45em; font-size: 0.9em; line-height: 1.4; }
.new-tag { font-size: 0.7em; font-weight: bold; border: 1px solid #111; padding: 0 0.25em; margin-left: 0.2em; }
.app-link { margin-top: 1.6em; text-align: center; font-size: 0.95em; }
.app-link a { color: #000; text-decoration: underline; font-weight: bold; }
.cover-page { text-align: center; margin: 0; padding: 0; }
.cover-page img { max-width: 100%; max-height: 100%; }`;

  const coverXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${langCode}">
<head>
  <meta charset="UTF-8"/>
  <title>Cover</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body class="cover-page">
  <div><img src="cover.jpg" alt="${safeTitle}"/></div>
</body>
</html>`;

  let chapterXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${langCode}">
<head>
  <meta charset="UTF-8"/>
  <title>${safeTitle}</title>
  <link rel="stylesheet" type="text/css" href="styles.css"/>
</head>
<body>
  <h1>${safeTitle}</h1>
  <p class="date-sub">${escapeXml(prettyDateStr(issueDate))} • ${escapeXml(cfg.language)}</p>
  <div class="story">
    ${paragraphs}
  </div>${tailHtml}
</body>
</html>`;

  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(chapterXhtml, 'application/xhtml+xml');
      if (doc.getElementsByTagName('parsererror').length > 0) {
        const safeFallback = `<p>${escapeXml(mdText).replace(/\r?\n/g, '<br/>')}</p>`;
        chapterXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="${langCode}">
<head><meta charset="UTF-8"/><title>${safeTitle}</title><link rel="stylesheet" type="text/css" href="styles.css"/></head>
<body><h1>${safeTitle}</h1><div class="story">${safeFallback}</div>${tailHtml}</body>
</html>`;
      }
    } catch (_) {}
  }

  const entries = [
    { name: 'mimetype', data: 'application/epub+zip' },
    { name: 'META-INF/container.xml', data: containerXml },
    { name: 'OEBPS/content.opf', data: contentOpf },
    { name: 'OEBPS/nav.xhtml', data: navXhtml },
    { name: 'OEBPS/toc.ncx', data: tocNcx },
    { name: 'OEBPS/styles.css', data: stylesCss }
  ];
  if (hasCover) {
    entries.push({ name: 'OEBPS/cover.jpg', data: coverData.bytes });
    entries.push({ name: 'OEBPS/cover.xhtml', data: coverXhtml });
  }
  entries.push({ name: 'OEBPS/chapter1.xhtml', data: chapterXhtml });

  return { blob: buildZipStore(entries), contentOpf, chapterXhtml };
}

function buildEpubBlob(title, mdText, learningWords, includeGlossary = true, knownWordsUsed = [], offListItems = []) {
  return buildEpubPackage(title, mdText, learningWords, includeGlossary, knownWordsUsed, offListItems).blob;
}
