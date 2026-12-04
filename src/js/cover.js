// LexiMeter: Kindle lock-screen cover (canvas JPEG) with every learning word and its translation.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function wrapCanvasLines(ctx, text, maxWidth, maxLines) {
  const wordsArr = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!wordsArr.length) return [];
  const lines = [];
  let line = wordsArr[0];

  for (let i = 1; i < wordsArr.length; i++) {
    const testLine = line + ' ' + wordsArr[i];
    if (ctx.measureText(testLine).width <= maxWidth) {
      line = testLine;
    } else {
      lines.push(line);
      line = wordsArr[i];
      if (lines.length === maxLines - 1) {
        const rest = wordsArr.slice(i).join(' ');
        let trimmed = rest;
        while (trimmed.length > 3 && ctx.measureText(trimmed + '…').width > maxWidth) {
          trimmed = trimmed.slice(0, -1);
        }
        lines.push(trimmed === rest ? trimmed : trimmed + '…');
        return lines;
      }
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, maxLines);
}

function generateKindleCoverJpeg(title, learningWords, isoDate) {
  try {
    const W = 800, H = 1200;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);

    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 6;
    ctx.strokeRect(36, 36, W - 72, H - 72);

    ctx.strokeStyle = '#d4d4d8';
    ctx.lineWidth = 2;
    ctx.strokeRect(48, 48, W - 96, H - 96);

    const padX = 82;
    const contentW = W - padX * 2;
    const displayDate = prettyDateStr(isoDate || todayStr());

    ctx.fillStyle = '#111111';
    ctx.font = '700 24px Georgia, "Times New Roman", serif';
    ctx.textAlign = 'left';
    ctx.fillText(`LEXIMETER • ${String(cfg.language || 'READER').toUpperCase()}`, padX, 114);

    ctx.font = '700 24px -apple-system, BlinkMacSystemFont, sans-serif';
    const dateW = ctx.measureText(displayDate).width + 34;
    const dateX = W - padX - dateW;
    ctx.fillStyle = '#111111';
    ctx.fillRect(dateX, 82, dateW, 44);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.fillText(displayDate, dateX + dateW / 2, 112);

    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(padX, 148);
    ctx.lineTo(W - padX, 148);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = '#52525b';
    ctx.font = '600 20px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText('ARTICLE', padX, 206);

    const cleanTitle = String(title || `${cfg.language} Reader`).trim();
    const titleFontSize = cleanTitle.length > 34 ? 46 : 56;
    ctx.fillStyle = '#09090b';
    ctx.font = `700 ${titleFontSize}px Georgia, "Times New Roman", serif`;
    const titleLines = wrapCanvasLines(ctx, cleanTitle, contentW, 4);
    let y = 268;
    const titleLineH = titleFontSize + 14;
    for (const tLine of titleLines) {
      ctx.fillText(tLine, padX, y);
      y += titleLineH;
    }

    y = Math.max(y + 28, 430);
    ctx.strokeStyle = '#111111';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(padX, y);
    ctx.lineTo(W - padX, y);
    ctx.stroke();

    y += 50;
    const wordList = Array.isArray(learningWords) ? learningWords : [];
    ctx.fillStyle = '#111111';
    ctx.font = '700 24px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(`WORDS TO LEARN IN THIS STORY (${wordList.length})`, padX, y);
    y += 30;

    if (!wordList.length) {
      ctx.fillStyle = '#52525b';
      ctx.font = 'italic 28px Georgia, serif';
      ctx.fillText('Known vocabulary review story', padX, y + 40);
    } else {
      const maxBottom = H - 132;
      const availH = maxBottom - y;
      const gap = 24;
      const sans = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      const measureLayout = (cols, size) => {
        const colW = cols === 1 ? contentW : (contentW - gap) / 2;
        const meanSize = Math.max(13, Math.round(size * 0.74));
        const wordFont = `700 ${size}px Georgia, "Times New Roman", serif`;
        const meanFont = `400 ${meanSize}px ${sans}`;
        const items = wordList.map(item => {
          ctx.font = wordFont;
          const wLine = wrapCanvasLines(ctx, String(item.word || ''), colW - 16, 1)[0] || '';
          ctx.font = meanFont;
          const mLines = item.meaning ? wrapCanvasLines(ctx, String(item.meaning), colW - 16, 2) : [];
          const h = Math.round(size * 1.18 + mLines.length * meanSize * 1.22 + size * 0.5);
          return { wLine, mLines, h, isNew: !!item.isNew };
        });
        const rowHs = [];
        for (let i = 0; i < items.length; i += cols) rowHs.push(Math.max(...items.slice(i, i + cols).map(it => it.h)));
        return { cols, size, meanSize, wordFont, meanFont, colW, items, rowHs, total: rowHs.reduce((a, b) => a + b, 0) };
      };
      let best = null;
      for (const cols of [1, 2]) {
        for (let size = 40; size >= 14; size -= 2) {
          const L = measureLayout(cols, size);
          if (L.total <= availH) {
            if (!best || L.size > best.size) best = L;
            break;
          }
        }
      }
      const L = best || measureLayout(2, 14);
      let rowY = y;
      let drawn = 0;
      for (let r = 0; r < L.rowHs.length; r++) {
        if (rowY + L.rowHs[r] > maxBottom + 2) break;
        for (let c = 0; c < L.cols; c++) {
          const idx = r * L.cols + c;
          const it = L.items[idx];
          if (!it) break;
          const x = padX + c * (L.colW + gap);
          let ty = rowY + L.size;
          ctx.textAlign = 'left';
          ctx.fillStyle = '#09090b';
          ctx.font = L.wordFont;
          ctx.fillText(it.wLine, x + 8, ty);
          if (it.isNew) {
            const ww = ctx.measureText(it.wLine).width;
            ctx.font = `700 ${Math.max(12, Math.round(L.size * 0.42))}px ${sans}`;
            if (x + 8 + ww + 60 < x + L.colW) ctx.fillText('NEW', x + 16 + ww, ty);
          }
          ctx.fillStyle = '#3f3f46';
          ctx.font = L.meanFont;
          for (const ml of it.mLines) {
            ty += L.meanSize * 1.22;
            ctx.fillText(ml, x + 8, ty);
          }
          drawn++;
        }
        rowY += L.rowHs[r];
        ctx.strokeStyle = '#d4d4d8';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(padX, rowY - L.size * 0.22);
        ctx.lineTo(W - padX, rowY - L.size * 0.22);
        ctx.stroke();
      }
      if (drawn < wordList.length) {
        ctx.fillStyle = '#52525b';
        ctx.font = `600 20px ${sans}`;
        ctx.fillText(`+ ${wordList.length - drawn} more words inside`, padX, maxBottom + 18);
      }
    }

    ctx.strokeStyle = '#d4d4d8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(padX, H - 112);
    ctx.lineTo(W - padX, H - 112);
    ctx.stroke();

    ctx.fillStyle = '#3f3f46';
    ctx.font = '600 20px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('COMPREHENSIBLE INPUT • UNDERLINED VOCABULARY', W / 2, H - 82);
    ctx.font = '700 20px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillStyle = '#111111';
    ctx.fillText(APP_URL.replace(/^https:\/\//, '').replace(/\/$/, ''), W / 2, H - 56);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    const commaIdx = dataUrl.indexOf(',');
    const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { bytes, dataUrl };
  } catch (_) {
    return null;
  }
}
