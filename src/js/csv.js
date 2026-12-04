// LexiMeter: CSV import (encoding/delimiter/header detection, column mapping, full-backup restore) and CSV export.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function detectDelimiter(text) {
  // Look at up to 25 non-empty lines and pick the delimiter with the most consistent, non-zero count
  const lines = text.split(/\r\n|\n|\r/).filter(l => l.trim().length > 0).slice(0, 25);
  const cands = [',', ';', '\t', '|'];
  let best = ',';
  let bestScore = -1;
  for (const d of cands) {
    const counts = lines.map(line => {
      let n = 0, inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') inQ = !inQ;
        else if (!inQ && ch === d) n++;
      }
      return n;
    });
    const nonZero = counts.filter(c => c > 0);
    if (!nonZero.length) continue;
    const freq = {};
    nonZero.forEach(c => { freq[c] = (freq[c] || 0) + 1; });
    const modeHits = Math.max(...Object.values(freq));
    const score = modeHits * 10 + nonZero.length + (d === ',' ? 0.5 : 0);
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

function decodeCsvBuffer(buf) {
  const b = new Uint8Array(buf);
  if (typeof TextDecoder === 'undefined') return null;
  if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) return new TextDecoder('utf-16le').decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) return new TextDecoder('utf-16be').decode(b.subarray(2));
  if (b.length >= 3 && b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) return new TextDecoder('utf-8').decode(b.subarray(3));
  // UTF-16 without BOM: lots of zero bytes in one parity
  const n = Math.min(b.length, 4000);
  let zEven = 0, zOdd = 0;
  for (let i = 0; i < n; i++) if (b[i] === 0) { if (i % 2) zOdd++; else zEven++; }
  if (zOdd > n * 0.2) return new TextDecoder('utf-16le').decode(b);
  if (zEven > n * 0.2) return new TextDecoder('utf-16be').decode(b);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch (_) {
    try { return new TextDecoder('windows-1251').decode(b); } catch (__) { return new TextDecoder('utf-8').decode(b); }
  }
}

function parseCsvText(rawText) {
  const text = String(rawText || '').replace(/^﻿/, '').replace(/\u0000/g, '');
  const delim = detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const pushRow = () => {
    row.push(field.trim());
    if (row.some(c => c !== '')) rows.push(row);
    row = [];
    field = '';
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.trim() === '') {
      field = '';
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      pushRow();
    } else if (ch === '\n') {
      pushRow();
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) pushRow();
  return stripCsvBannerRows(rows);
}

// Drops title / banner lines (e.g. "10,000 Most Common Russian Words") above the real table
function stripCsvBannerRows(rows) {
  if (rows.length < 3) return rows;
  const filled = r => r.filter(c => c !== '').length;
  const sample = rows.slice(0, 60).map(filled);
  const freq = {};
  sample.forEach(n => { freq[n] = (freq[n] || 0) + 1; });
  const mode = Number(Object.keys(freq).sort((a, b) => freq[b] - freq[a])[0]);
  if (mode < 2) return rows;
  let start = 0;
  while (start < Math.min(6, rows.length - 1) && filled(rows[start]) <= 1) start++;
  // A real header row a few lines down (e.g. "Rank, Russian, English") means everything above it is a banner
  const isHeaderish = r => r.filter(c => CSV_HEADER_RE.test(String(c).trim())).length >= 2;
  for (let i = 1; i < Math.min(6, rows.length - 1); i++) {
    if (isHeaderish(rows[i]) && !isHeaderish(rows[0])) { start = Math.max(start, i); break; }
  }
  return start ? rows.slice(start) : rows;
}

const CSV_HEADER_RE = /^(rank|#|№|no\.?|n|nr|id|word|words|russian|russian word|target|term|lemma|meaning|meanings|english|translation|translations|definition|gloss|status|known|level|pos|part of speech|type|notes?|example|frequency|freq|count|слово|перевод|ранг|часть речи)$/i;

function looksLikeHeaderRow(rows) {
  if (rows.length < 2) return false;
  const first = rows[0].map(c => String(c || '').trim());
  if (first.some(c => CSV_HEADER_RE.test(c))) return true;
  if (first.some(c => /\b(word|translation|english|russian|meaning|rank|part of speech)\b/i.test(c))) return true;
  if (WORD_FIELDS.filter(f => first.includes(f)).length >= 3) return true;
  const sample = rows.slice(1, 40);
  for (let c = 0; c < first.length; c++) {
    const v = first[c];
    if (!v) continue;
    const col = sample.map(r => String(r[c] || '').trim()).filter(Boolean);
    if (!col.length) continue;
    const numRatio = col.filter(x => /^\d+([.,]\d+)?$/.test(x)).length / col.length;
    if (numRatio > 0.8 && !/^\d+([.,]\d+)?$/.test(v)) return true;
    const cyrRatio = col.filter(x => /[Ѐ-ӿ]/.test(x)).length / col.length;
    if (cyrRatio > 0.8 && /^[A-Za-z _#.-]+$/.test(v)) return true;
  }
  return false;
}

function getCsvFullBackupMap(headerRow) {
  const hdr = (headerRow || []).map(c => String(c || '').trim());
  const map = {};
  WORD_FIELDS.forEach(f => {
    const i = hdr.indexOf(f);
    if (i >= 0) map[f] = i;
  });
  const isFull = map.word !== undefined && map.status !== undefined && (map.updatedAt !== undefined || map.reps !== undefined || map.nextReview !== undefined);
  return isFull ? map : null;
}

function handleCsvFileUpload(event) {
  const file = event.target.files && event.target.files[0];
  event.target.value = '';
  if (!file) return;
  pendingCsvName = file.name;
  const statusEl = document.getElementById('csvParseStatus');
  const setStatus = (msg, isErr) => {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.className = `text-11 ${isErr ? 'c-rose' : 'c-500'}`;
    statusEl.classList.toggle('hidden', !msg);
  };
  setStatus(`Reading ${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)...`);

  const finish = text => loadCsvTextIntoMapper(text, file.name, setStatus);

  const reader = new FileReader();
  reader.onerror = () => {
    setStatus('Could not read file.', true);
    showToast('Could not read CSV file');
  };
  if (typeof TextDecoder !== 'undefined' && reader.readAsArrayBuffer) {
    reader.onload = () => {
      let text = null;
      try { text = decodeCsvBuffer(reader.result); } catch (_) { text = null; }
      if (text === null) {
        const r2 = new FileReader();
        r2.onload = () => finish(String(r2.result || ''));
        r2.readAsText(file, 'UTF-8');
      } else {
        finish(text);
      }
    };
    reader.readAsArrayBuffer(file);
  } else {
    reader.onload = () => finish(String(reader.result || ''));
    reader.readAsText(file, 'UTF-8');
  }
}

// Shared by the file picker and the "Parse Pasted CSV" box
function loadCsvTextIntoMapper(text, fileName, setStatus) {
  try {
    if (!text || !text.trim()) {
      setStatus('File is empty or could not be decoded.', true);
      return showToast('CSV file appears empty');
    }
    if (/^PK\u0003\u0004/.test(text) || /\.(xlsx|xls|numbers|ods)$/i.test(fileName)) {
      setStatus('This is a spreadsheet file, not CSV. In Google Sheets/Excel use File → Download → .csv', true);
      return showToast('Please export as .csv first');
    }
    const rows = parseCsvText(text);
    if (!rows.length) {
      setStatus('No rows found in file.', true);
      return showToast('CSV file appears empty');
    }
    pendingCsvRows = rows;
    document.getElementById('chkCsvHeader').checked = looksLikeHeaderRow(rows);
    document.getElementById('csvImportMode').value = isDemoDataset(words) ? 'replace' : 'merge';
    document.getElementById('csvFileName').textContent = pendingCsvName;
    document.getElementById('csvMapperBox').classList.remove('hidden');
    refreshCsvMapper();
    setStatus(`Parsed ${rows.length.toLocaleString()} rows. Check the columns below, then tap Import.`);
  } catch (err) {
    setStatus(`Could not parse file: ${err.message || err}`, true);
    showToast('Could not parse CSV');
  }
}

function parseCsvFromTextarea() {
  const box = document.getElementById('csvPasteInput');
  const txt = box ? box.value : '';
  if (!txt.trim()) return showToast('Paste CSV content first');
  pendingCsvName = 'Pasted CSV';
  const statusEl = document.getElementById('csvParseStatus');
  loadCsvTextIntoMapper(txt, 'pasted.csv', (msg, isErr) => {
    if (!statusEl) return;
    statusEl.textContent = msg;
    statusEl.className = `text-11 ${isErr ? 'c-rose' : 'c-500'}`;
    statusEl.classList.toggle('hidden', !msg);
  });
}

// Dictionary-style headwords carry grammar after the word: "в (во)", "ладонь (f)", "слышать/у- (+a)",
// "говорить/сказать", "калоша or галоша". The first form is the word the app matches in stories;
// the full text is kept in `headword` so nothing from the sheet is lost.
function splitHeadword(raw) {
  const full = String(raw || '').trim();
  let word = full.split(/\s*\(|\s*\/|\s+or\s+/)[0].trim();
  if (!word) word = full;
  return { word, headword: word === full ? '' : full };
}

function detectCsvColumns(rows, hasHeader) {
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  const headers = hasHeader ? rows[0].map(c => c.toLowerCase().trim()) : [];
  const dataRows = (hasHeader ? rows.slice(1) : rows).slice(0, 80);

  let wordCol = -1, meaningCol = -1, posCol = -1, rankCol = -1, statusCol = -1, notesCol = -1, exampleCol = -1;

  if (hasHeader) {
    rankCol = headers.findIndex(h => /^(rank|#|no\.?|freq|frequency|order|index|num)$/i.test(h));
    wordCol = headers.findIndex((h, i) => i !== rankCol && /(^word$|^russian$|target|lemma|term|vocab|слово)/i.test(h));
    meaningCol = headers.findIndex((h, i) => i !== wordCol && i !== rankCol && /(meaning|english|translat|definition|gloss|перевод)/i.test(h));
    posCol = headers.findIndex((h, i) => ![wordCol, meaningCol, rankCol].includes(i) && /(^pos$|part[\s_-]*of[\s_-]*speech|category|grammar|word[\s_-]*type|^type$|часть)/i.test(h));
    statusCol = headers.findIndex((h, i) => ![wordCol, meaningCol, rankCol, posCol].includes(i) && /(status|state|known|stage|progress)/i.test(h));
    exampleCol = headers.findIndex((h, i) => ![wordCol, meaningCol, rankCol, posCol, statusCol].includes(i) && /(example|sentence|usage|пример)/i.test(h));
    notesCol = headers.findIndex((h, i) => ![wordCol, meaningCol, rankCol, posCol, statusCol, exampleCol].includes(i) && /(note|context|gender|aspect|hint|comment)/i.test(h));
  }

  const posPattern = /^(noun|verb|adj|adjective|adv|adverb|prep|preposition|pron|pronoun|conj|conjunction|part|particle|num|numeral|interj|intj|det|article|phrase|сущ|глаг|прил|нареч|предл|мест|союз)/i;
  const colStats = [];
  for (let c = 0; c < maxCols; c++) {
    const vals = dataRows.map(r => (r[c] || '').trim()).filter(Boolean);
    const unique = new Set(vals.map(v => v.toLowerCase())).size;
    const uniqRatio = vals.length ? unique / vals.length : 0;
    const numRatio = vals.length ? vals.filter(v => /^\d+([.,]\d+)?$/.test(v)).length / vals.length : 0;
    const boolRatio = vals.length ? vals.filter(v => /^(true|false|yes|no|known|learning|new|unknown|0|1)$/i.test(v)).length / vals.length : 0;
    const posRatio = vals.length ? vals.filter(v => posPattern.test(v)).length / vals.length : 0;
    const nonAsciiRatio = vals.length ? vals.filter(v => /[^\x00-\x7F]/.test(v)).length / vals.length : 0;
    const latinRatio = vals.length ? vals.filter(v => /[a-zA-Z]/.test(v) && !/[^\x00-\x7F]/.test(v)).length / vals.length : 0;
    const pairRatio = vals.length ? vals.filter(v => /[Ѐ-ӿ][^|]*\|[^|]*[a-zA-Z]/.test(v)).length / vals.length : 0;
    colStats.push({ c, count: vals.length, unique, uniqRatio, numRatio, boolRatio, posRatio, nonAsciiRatio, latinRatio, pairRatio });
  }

  if (rankCol === -1) {
    const rk = colStats.find(s => s.count > 0 && s.numRatio > 0.85 && s.uniqRatio > 0.7);
    if (rk) rankCol = rk.c;
  }
  if (wordCol === -1) {
    const ranked = [...colStats]
      .filter(s => s.c !== rankCol && s.count > 0 && s.numRatio < 0.7 && s.boolRatio < 0.7 && s.posRatio < 0.6)
      .sort((a, b) => (b.nonAsciiRatio * 2 + b.uniqRatio) - (a.nonAsciiRatio * 2 + a.uniqRatio));
    wordCol = ranked.length ? ranked[0].c : 0;
  }
  if (posCol === -1) {
    const ps = colStats.find(s => s.c !== wordCol && s.c !== rankCol && s.count > 0 && s.posRatio > 0.45);
    if (ps) posCol = ps.c;
  }
  if (meaningCol === -1) {
    const ranked = [...colStats]
      .filter(s => ![wordCol, rankCol, posCol].includes(s.c) && s.count > 0 && s.numRatio < 0.7 && s.boolRatio < 0.7 && s.uniqRatio > 0.25)
      .sort((a, b) => (b.latinRatio + b.uniqRatio) - (a.latinRatio + a.uniqRatio));
    if (ranked.length) meaningCol = ranked[0].c;
  }
  if (statusCol === -1) {
    const st = colStats.find(s => ![wordCol, meaningCol, rankCol, posCol].includes(s.c) && s.count > 0 && s.boolRatio > 0.6);
    if (st) statusCol = st.c;
  }
  if (exampleCol === -1) {
    // Usage examples ("Я говорю|I speak"): a sparse Cyrillic column other than the word column
    const taken = [wordCol, meaningCol, rankCol, posCol, statusCol, notesCol];
    const ex = colStats.find(s => !taken.includes(s.c) && s.count >= dataRows.length * 0.1 && s.numRatio < 0.5 &&
      (s.pairRatio > 0.2 || s.nonAsciiRatio > 0.6));
    if (ex) exampleCol = ex.c;
  }
  return { maxCols, wordCol, meaningCol, posCol, rankCol, statusCol, notesCol, exampleCol };
}

function refreshCsvMapper() {
  if (!pendingCsvRows.length) return;
  const hasHeader = document.getElementById('chkCsvHeader').checked;
  const { maxCols, wordCol, meaningCol, posCol, rankCol, statusCol, notesCol, exampleCol } = detectCsvColumns(pendingCsvRows, hasHeader);
  const dataCount = hasHeader ? Math.max(0, pendingCsvRows.length - 1) : pendingCsvRows.length;
  const fullMap = hasHeader ? getCsvFullBackupMap(pendingCsvRows[0]) : null;
  document.getElementById('csvRowSummary').textContent = `${dataCount.toLocaleString()} rows • ${maxCols} columns detected` +
    (fullMap ? ` • LexiMeter full backup: all ${Object.keys(fullMap).length} SRS & stats columns will be restored` : '');

  const labels = [];
  for (let c = 0; c < maxCols; c++) {
    const hdr = hasHeader && pendingCsvRows[0][c] ? pendingCsvRows[0][c] : `Col ${c + 1}`;
    const sample = (pendingCsvRows[hasHeader ? 1 : 0] || [])[c] || '';
    labels.push({ c, text: `${hdr}${sample ? ' (e.g. ' + sample.slice(0, 16) + ')' : ''}` });
  }

  const fillSel = (id, selected, allowNone) => {
    const sel = document.getElementById(id);
    sel.innerHTML = (allowNone ? '<option value="-1">None</option>' : '') +
      labels.map(l => `<option value="${l.c}">${escapeHtml(l.text)}</option>`).join('');
    sel.value = String(selected >= 0 ? selected : -1);
  };

  fillSel('csvColWord', wordCol, false);
  fillSel('csvColMeaning', meaningCol, true);
  fillSel('csvColPos', posCol, true);
  fillSel('csvColRank', rankCol, true);
  fillSel('csvColStatus', statusCol, true);
  fillSel('csvColNotes', notesCol, true);
  fillSel('csvColExample', exampleCol, true);
  renderCsvPreview();
}

function normalizeImportedStatus(rawVal) {
  const v = String(rawVal || '').trim().toLowerCase();
  if (!v) return 'new';
  if (['known', 'mastered', 'done', 'true', 'yes', '1', '✓', '✔', 'x', 'знаю', 'известно'].includes(v)) return 'known';
  if (['learning', 'studying', 'active', 'in progress', 'learn', 'учу'].includes(v)) return 'learning';
  if (['dont_know', 'do not know', "don't know", 'dont know', 'unknown', 'queued', 'queue', 'не знаю'].includes(v)) return 'dont_know';
  return 'new';
}

function renderCsvPreview() {
  const hasHeader = document.getElementById('chkCsvHeader').checked;
  const wIdx = parseInt(document.getElementById('csvColWord').value, 10);
  const mIdx = parseInt(document.getElementById('csvColMeaning').value, 10);
  const pIdx = parseInt(document.getElementById('csvColPos').value, 10);
  const rIdx = parseInt(document.getElementById('csvColRank').value, 10);
  const sIdx = parseInt(document.getElementById('csvColStatus').value, 10);

  const dataRows = hasHeader ? pendingCsvRows.slice(1) : pendingCsvRows;
  const seen = new Set();
  let uniqueCount = 0;
  const preview = [];

  for (const r of dataRows) {
    const hw = splitHeadword(r[wIdx]);
    const wordVal = hw.word;
    if (!wordVal) continue;
    const posVal = pIdx >= 0 ? (r[pIdx] || '').trim() : '';
    const key = `${wordVal.toLowerCase()}||${posVal.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueCount++;

    if (preview.length < 5) {
      const rawRank = rIdx >= 0 ? parseInt(r[rIdx], 10) : NaN;
      preview.push({
        rank: !isNaN(rawRank) ? rawRank : uniqueCount,
        word: wordVal,
        headword: hw.headword,
        meaning: mIdx >= 0 ? (r[mIdx] || '').trim() : '',
        pos: posVal,
        status: sIdx >= 0 ? normalizeImportedStatus(r[sIdx]) : 'new'
      });
    }
  }

  const box = document.getElementById('csvPreviewRows');
  box.innerHTML = preview.length
    ? preview.map(p => `
            <div class="flex items-center justify-between gap-2">
              <div class="truncate">
                <span class="c-400" style="margin-right: 4px;">#${p.rank}</span>
                <strong class="c-900">${escapeHtml(p.word)}</strong>
                ${p.headword ? `<span class="c-400" style="margin-left: 4px;">${escapeHtml(p.headword)}</span>` : ''}
                ${p.pos ? `<span class="tag-mini" style="margin-left: 4px;">${escapeHtml(p.pos)}</span>` : ''}
                ${p.meaning ? ` <span class="c-500">— ${escapeHtml(p.meaning)}</span>` : ''}
              </div>
              <span class="tag-mini shrink-0">${p.status}</span>
            </div>
          `).join('')
    : '<div class="c-rose">No valid words found in selected column</div>';

  document.getElementById('csvConfirmBtn').textContent = `Import ${uniqueCount} Words`;
}

function cancelCsvImport() {
  pendingCsvRows = [];
  pendingCsvName = '';
  document.getElementById('csvMapperBox').classList.add('hidden');
}

function applyCsvImportRows(existingWords, dataRows, opts) {
  const { wIdx, mIdx, pIdx, rIdx, sIdx, nIdx, mode, gradReps, fullMap } = opts;
  const eIdx = opts.eIdx === undefined ? -1 : opts.eIdx;
  const learningCap = opts.learningCap || Infinity;
  let cappedCount = 0;
  const today = todayStr();
  const ts = nowIso();
  const freshTs = `${today}T00:00:00.000Z`;
  let working = mode === 'replace' ? [] : existingWords.map(w => ({ ...w }));

  const byKey = new Map();
  const byWordOnly = new Map();
  const byId = new Map();
  working.forEach(w => {
    if (w.deleted) return;
    byId.set(w.id, w);
    byKey.set(`${w.word.toLowerCase()}||${(w.pos || '').toLowerCase()}`, w);
    if (!byWordOnly.has(w.word.toLowerCase())) byWordOnly.set(w.word.toLowerCase(), w);
  });

  let autoRank = mode === 'replace' ? 0 : working.reduce((m, w) => Math.max(m, w.rank || 0), 0);
  let learningNow = working.filter(w => !w.deleted && w.status === 'learning').length;
  let addedCount = 0;
  let updatedCount = 0;
  const seenCsv = new Map();   // key -> word created by this import (repeat rows are folded into it)
  const joinUnique = (a, b, sep) => (!b || a.indexOf(b) >= 0) ? a : (a ? a + sep + b : b);

  for (const r of dataRows) {
    const hw = fullMap ? { word: (r[wIdx] || '').trim(), headword: '' } : splitHeadword(r[wIdx]);
    const wordVal = hw.word;
    if (!wordVal) continue;
    const posVal = pIdx >= 0 ? (r[pIdx] || '').trim() : '';
    const key = `${wordVal.toLowerCase()}||${posVal.toLowerCase()}`;
    const exampleVal = eIdx >= 0 ? (r[eIdx] || '').trim() : '';
    if (seenCsv.has(key)) {
      // Same word again (e.g. "ходить/с-" and "ходить/по-"): merge its meaning and forms into the first entry
      const first = seenCsv.get(key);
      if (first && !fullMap) {
        first.meaning = joinUnique(first.meaning || '', mIdx >= 0 ? (r[mIdx] || '').trim() : '', '; ');
        first.headword = joinUnique(first.headword || '', hw.headword, ' · ');
        first.exampleSentence = joinUnique(first.exampleSentence || '', exampleVal, '; ');
      }
      continue;
    }
    seenCsv.set(key, null);

    autoRank++;
    const rawRank = rIdx >= 0 ? parseInt(String(r[rIdx] || '').replace(/[^\d-]/g, ''), 10) : NaN;
    const rankVal = !isNaN(rawRank) ? rawRank : autoRank;
    const meaningVal = mIdx >= 0 ? (r[mIdx] || '').trim() : '';
    let statusVal = sIdx >= 0 ? normalizeImportedStatus(r[sIdx]) : 'new';
    const notesVal = nIdx >= 0 ? (r[nIdx] || '').trim() : '';

    // Full LexiMeter backup row: restore every column, then merge per word (newest updatedAt wins)
    if (fullMap) {
      const rowObj = {};
      Object.entries(fullMap).forEach(([f, i]) => { if (r[i] !== undefined && r[i] !== '') rowObj[f] = r[i]; });
      rowObj.word = wordVal;
      rowObj.pos = posVal;
      rowObj.meaning = meaningVal || rowObj.meaning || '';
      rowObj.status = WORD_STATUSES.includes(String(rowObj.status || '').toLowerCase())
        ? String(rowObj.status).toLowerCase() : statusVal;
      if (rowObj.rank === undefined) rowObj.rank = rankVal;
      const restored = normalizeWord(rowObj);
      if (restored.deleted) continue;
      const existing = (rowObj.id && byId.get(rowObj.id)) || byKey.get(key) || (!posVal ? byWordOnly.get(wordVal.toLowerCase()) : null);
      if (existing) {
        if (mode === 'append') continue;
        const merged = mergeSingleWord(existing, { ...restored, id: existing.id });
        Object.assign(existing, merged);
        updatedCount++;
      } else {
        if (byId.has(restored.id)) restored.id = genWordId();
        working.push(restored);
        byId.set(restored.id, restored);
        byKey.set(key, restored);
        addedCount++;
      }
      continue;
    }

    const existing = byKey.get(key) || (!posVal ? byWordOnly.get(wordVal.toLowerCase()) : null);
    if (existing) {
      if (mode === 'merge') {
        let changed = false;
        if (meaningVal && meaningVal !== existing.meaning) { existing.meaning = meaningVal; changed = true; }
        if (posVal && posVal !== existing.pos) { existing.pos = posVal; changed = true; }
        if (rIdx >= 0 && !isNaN(rawRank) && rawRank !== existing.rank) { existing.rank = rawRank; changed = true; }
        if (notesVal && notesVal !== existing.notes) { existing.notes = notesVal; changed = true; }
        if (hw.headword && hw.headword !== existing.headword) { existing.headword = hw.headword; changed = true; }
        if (exampleVal && exampleVal !== existing.exampleSentence) { existing.exampleSentence = exampleVal; changed = true; }
        if (changed) {
          existing.updatedAt = ts;
          updatedCount++;
        }
      }
      continue;
    }

    if (statusVal === 'learning') {
      if (learningNow >= learningCap) { statusVal = 'dont_know'; cappedCount++; } else learningNow++;
    }
    const newW = normalizeWord({
      id: genWordId(),
      rank: rankVal,
      word: wordVal,
      meaning: meaningVal,
      pos: posVal,
      notes: notesVal,
      headword: hw.headword,
      exampleSentence: exampleVal,
      status: statusVal,
      source: 'core',
      reps: statusVal === 'known' ? gradReps : 0,
      interval: statusVal === 'known' ? 7 : 0,
      nextReview: statusVal === 'known' ? addDays(today, 7) : (statusVal === 'learning' ? today : ''),
      learningStartedAt: statusVal === 'learning' ? today : '',
      createdAt: today,
      graduatedAt: statusVal === 'known' ? today : '',
      queuedAt: statusVal === 'dont_know' ? new Date(Date.now() + addedCount).toISOString() : '',
      updatedAt: statusVal === 'new' ? freshTs : ts
    });
    working.push(newW);
    byKey.set(key, newW);
    seenCsv.set(key, newW);
    addedCount++;
  }

  return { words: working, addedCount, updatedCount, cappedCount };
}

async function confirmCsvImport() {
  if (!pendingCsvRows.length) return;
  const hasHeader = document.getElementById('chkCsvHeader').checked;
  const mode = document.getElementById('csvImportMode').value;
  const dataRows = hasHeader ? pendingCsvRows.slice(1) : pendingCsvRows;
  const fullMap = hasHeader ? getCsvFullBackupMap(pendingCsvRows[0]) : null;
  const btn = document.getElementById('csvConfirmBtn');
  if (btn) { btn.disabled = true; btn.textContent = `Importing ${dataRows.length.toLocaleString()} rows...`; }
  await new Promise(r => setTimeout(r, 30));

  const res = applyCsvImportRows(words, dataRows, {
    fullMap,
    wIdx: parseInt(document.getElementById('csvColWord').value, 10),
    mIdx: parseInt(document.getElementById('csvColMeaning').value, 10),
    pIdx: parseInt(document.getElementById('csvColPos').value, 10),
    rIdx: parseInt(document.getElementById('csvColRank').value, 10),
    sIdx: parseInt(document.getElementById('csvColStatus').value, 10),
    nIdx: parseInt(document.getElementById('csvColNotes').value, 10),
    eIdx: parseInt(document.getElementById('csvColExample').value, 10),
    mode,
    gradReps: cfg.gradReps,
    learningCap: cfg.learningCap
  });

  if (btn) btn.disabled = false;
  if (!res.addedCount && !res.updatedCount) {
    renderCsvPreview();
    return showToast('Nothing changed: all words already exist (or check the Word column)');
  }

  words = res.words;
  // A replaced list gets a new version: other devices adopt it on their next sync instead of merging old words back
  if (mode === 'replace') cfg.vocabVersion = `v${Date.now().toString(36)}`;
  currentSortIndex = 0;
  isSortRevealed = false;
  lastPromptBatch = null;
  cancelCsvImport();
  saveLocal(true);
  renderAllViews();

  const summary = mode === 'merge'
    ? `Smart Merge: +${res.addedCount.toLocaleString()} new, ${res.updatedCount.toLocaleString()} updated (SRS preserved)`
    : `Imported ${res.addedCount.toLocaleString()} words!`;
  const capNote = res.cappedCount ? ` ${res.cappedCount} "learning" rows queued as Do Not Know (learning cap ${cfg.learningCap}): they move into Learning as slots free up.` : '';
  const stEl = document.getElementById('csvParseStatus');
  if (stEl) { stEl.textContent = summary + capNote; stEl.className = 'text-11 c-emerald'; }
  showToast(summary);

  if (cloudReady()) {
    await syncWithCloud(true, mode === 'replace');
  }
}

function exportCsvBackup() {
  const live = liveWords();
  if (!live.length) return showToast('No words to export');
  const cols = WORD_FIELDS.filter(c => c !== 'deleted');
  const esc = v => {
    const s = String(v == null ? '' : v);
    return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const sorted = [...live].sort((a, b) => (a.rank || 999999) - (b.rank || 999999));
  const lines = [cols.join(','), ...sorted.map(w => cols.map(c => esc(w[c])).join(','))];
  const blob = new Blob(['﻿' + lines.join('\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `leximeter_${(cfg.language || 'vocab').toLowerCase()}_${todayStr()}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  showToast(`Full CSV backup downloaded (${live.length.toLocaleString()} words × ${cols.length} columns)`);
}
