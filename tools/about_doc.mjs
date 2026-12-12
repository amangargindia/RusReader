// Turns docs/about-rus-reader.md (the project handbook "About Rus Reader") into one XHTML page for the Kindle plugin:
// kindle/rusreader.koplugin/about_rus_reader.html, opened from the RusReader tab in KOReader. Called by
// tools/build_kindle.mjs; never edit the HTML by hand.
// A small Markdown subset, enough for the handbook: # headings (stable ids from their text), paragraphs, - and 1.
// lists (nested by indentation), | tables |, ``` code blocks, `code`, **bold**, *italic*, [links](url), and the
// <!-- toc --> marker, replaced by a contents list of every part (## heading) and its sections (### heading).
// KOReader's renderer (crengine) takes simple XHTML and CSS: each part starts on a new page, headings make its
// table of contents, and the contents list links to every section. Deterministic: the same text gives the same bytes.

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// "8.5 Prompt caching" -> "s-8-5-prompt-caching" (ids must start with a letter); repeats get -2, -3 ...
function makeSlugger() {
  const seen = new Map();
  return text => {
    const plain = text.replace(/`/g, '').replace(/\*\*/g, '').toLowerCase();
    const base = 's-' + (plain.replace(/[^a-z0-9а-яё]+/g, '-').replace(/^-+|-+$/g, '') || 'section');
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  };
}

// Inline markup: code spans are set aside first (their * and [ stay literal), so **`code`** still turns bold
function inline(s) {
  const codes = [];
  let out = String(s).replace(/`([^`]*)`/g, (_m, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  out = esc(out);
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, t, url) => `<a href="${url}">${t}</a>`);
  out = out.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  out = out.replace(/(^|[^\w*])\*([^*\s][^*]*?)\*(?![\w*])/g, '$1<i>$2</i>');
  return out.replace(/\u0000(\d+)\u0000/g, (_m, n) => `<code>${esc(codes[+n])}</code>`);
}

// Table cells: split on | that is not escaped as \|
function splitRow(line) {
  const t = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells = [];
  let cur = '';
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '\\' && t[i + 1] === '|') { cur += '|'; i++; continue; }
    if (t[i] === '|') { cells.push(cur.trim()); cur = ''; continue; }
    cur += t[i];
  }
  cells.push(cur.trim());
  return cells;
}

const LIST_RE = /^(\s*)([-*]|\d+\.)\s+(.*)$/;
const isTableSep = l => /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(l);

const CSS = [
  'body { margin: 0; line-height: 1.35; }',
  'h1 { text-align: center; font-size: 1.6em; margin: 0.6em 0 0.3em 0; }',
  'h2 { font-size: 1.35em; page-break-before: always; margin: 0 0 0.5em 0; }',
  'h3 { font-size: 1.12em; margin: 1em 0 0.3em 0; }',
  'h4 { font-size: 1em; margin: 0.8em 0 0.2em 0; }',
  'p { margin: 0.35em 0; text-indent: 0; }',
  'ul, ol { margin: 0.3em 0 0.3em 1.2em; padding: 0; }',
  'li { margin: 0.15em 0; }',
  'table { border-collapse: collapse; margin: 0.5em 0; width: 100%; font-size: 0.85em; }',
  'th, td { border: 1px solid black; padding: 0.15em 0.3em; vertical-align: top; text-align: left; }',
  'th { font-weight: bold; }',
  'code { font-family: monospace; font-size: 0.9em; }',
  'pre { font-family: monospace; font-size: 0.7em; white-space: pre-wrap; margin: 0.5em 0; border-left: 2px solid black; padding-left: 0.4em; }',
  '.toc { page-break-before: always; }',
  '.toc ul { list-style-type: none; margin-left: 0.6em; }',
  '.toc li.part { margin-top: 0.4em; font-weight: bold; }',
  '.toc li.part li { font-weight: normal; }',
  '.note { font-size: 0.85em; text-align: center; }',
].join('\n');

export function renderAboutHtml(markdown) {
  const lines = String(markdown).replace(/\r\n?/g, '\n').split('\n');
  const slug = makeSlugger();

  // First pass: every heading gets its id (the contents list needs them all before the body is written)
  const heads = [];
  let inFence = false;
  for (const l of lines) {
    if (/^```/.test(l)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = l.match(/^(#{1,4})\s+(.*?)\s*#*\s*$/);
    if (m) heads.push({ level: m[1].length, text: m[2], id: slug(m[2]) });
  }
  let title = 'About Rus Reader';
  const h1 = heads.find(h => h.level === 1);
  if (h1) title = h1.text.replace(/`/g, '');

  const tocHtml = () => {
    const out = ['<div class="toc"><h3>Contents</h3><ul>'];
    let open = false;
    for (const h of heads) {
      if (h.level === 2) {
        if (open) out.push('</ul></li>');
        out.push(`<li class="part"><a href="#${h.id}">${inline(h.text)}</a><ul>`);
        open = true;
      } else if (h.level === 3 && open) {
        out.push(`<li><a href="#${h.id}">${inline(h.text)}</a></li>`);
      }
    }
    if (open) out.push('</ul></li>');
    out.push('</ul></div>');
    return out.join('\n');
  };

  const body = [];
  let headIndex = 0;
  let para = [];
  const flushPara = () => {
    if (para.length) body.push(`<p>${inline(para.join(' '))}</p>`);
    para = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    if (/^```/.test(line)) {
      flushPara();
      const code = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
      i++;
      body.push(`<pre>${esc(code.join('\n'))}</pre>`);
      continue;
    }

    if (line.trim() === '<!-- toc -->') {
      flushPara();
      body.push(tocHtml());
      i++;
      continue;
    }

    const hm = line.match(/^(#{1,4})\s+(.*?)\s*#*\s*$/);
    if (hm) {
      flushPara();
      const h = heads[headIndex++];
      body.push(`<h${h.level} id="${h.id}">${inline(h.text)}</h${h.level}>`);
      i++;
      continue;
    }

    if (/^\s*\|/.test(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      flushPara();
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(splitRow(lines[i++]));
      const tr = (cells, tag) => `<tr>${cells.map(c => `<${tag}>${inline(c)}</${tag}>`).join('')}</tr>`;
      body.push(`<table>${tr(head, 'th')}${rows.map(r => tr(r, 'td')).join('')}</table>`);
      continue;
    }

    if (LIST_RE.test(line)) {
      flushPara();
      // A list (possibly nested by indentation); an indented line without a marker continues the item above
      const out = [];
      const stack = [];   // { indent, tag }
      let itemOpen = false;
      while (i < lines.length) {
        const l = lines[i];
        const m = l.match(LIST_RE);
        if (m) {
          const indent = m[1].length;
          const tag = /\d/.test(m[2]) ? 'ol' : 'ul';
          if (!stack.length || indent > stack[stack.length - 1].indent) {
            out.push(`<${tag}>`);
            stack.push({ indent, tag });
          } else {
            while (stack.length > 1 && indent < stack[stack.length - 1].indent) {
              out.push(`</li></${stack.pop().tag}>`);
            }
            if (itemOpen) out.push('</li>');
          }
          out.push(`<li>${inline(m[3])}`);
          itemOpen = true;
          i++;
          continue;
        }
        if (l.trim() !== '' && /^\s+\S/.test(l) && !/^\s*\|/.test(l)) {
          out.push(' ' + inline(l.trim()));
          i++;
          continue;
        }
        break;
      }
      while (stack.length) out.push(`</li></${stack.pop().tag}>`);
      body.push(out.join(''));
      continue;
    }

    if (line.trim() === '') { flushPara(); i++; continue; }
    para.push(line.trim());
    i++;
  }
  flushPara();

  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<html xmlns="http://www.w3.org/1999/xhtml"><head>',
    '<meta http-equiv="Content-Type" content="text/html; charset=utf-8"/>',
    `<title>${esc(title)}</title>`,
    `<style>\n${CSS}\n</style>`,
    '</head><body>',
    '<!-- Generated by tools/about_doc.mjs from docs/about-rus-reader.md. Do not edit. -->',
    body.join('\n'),
    '<p class="note">Source: docs/about-rus-reader.md in the RusReader repository.</p>',
    '</body></html>',
    ''
  ].join('\n');
}
