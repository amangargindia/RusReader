// LexiMeter: Small helpers: ids, dates, escaping, toasts, clipboard, safe localStorage.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

// Pure-JS UTF-8 codec: works on every Kindle WebKit without TextEncoder/TextDecoder
function utf8EncodeBytes(str) {
  const s = unescape(encodeURIComponent(String(str === null || str === undefined ? '' : str)));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

function utf8DecodeBytes(bytes) {
  try {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return decodeURIComponent(escape(bin));
  } catch (e) {
    return null;
  }
}

function nowIso() {
  return new Date().toISOString();
}

function genWordId() {
  idCounter = (idCounter + 1) % 46656;
  return `w${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 4)}`;
}

function daysBetween(fromIso, toIso) {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  if (isNaN(a) || isNaN(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86400000));
}

function shuffleArray(arr) {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function safeGet(key) {
  try { return localStorage.getItem(key); } catch (_) { return null; }
}

function safeSet(key, val) {
  try { localStorage.setItem(key, val); return true; } catch (_) { return false; }
}

function safeRemove(key) {
  try { localStorage.removeItem(key); } catch (_) {}
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function prettyDateStr(isoDate) {
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const parts = String(isoDate || todayStr()).split('-').map(Number);
  if (parts.length === 3 && !isNaN(parts[0]) && !isNaN(parts[1]) && !isNaN(parts[2])) {
    return `${String(parts[2]).padStart(2, '0')} ${months[(parts[1] - 1) % 12]} ${parts[0]}`;
  }
  return todayStr();
}

function addDays(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + days);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  if (typeof window !== 'undefined' && window.__LEXI_HEADLESS) console.log('[toast]', msg);
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3600);
}

function copyText(text, successMsg) {
  if (!text) return showToast('Nothing to copy');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => showToast(successMsg)).catch(() => fallbackCopy(text, successMsg));
  } else {
    fallbackCopy(text, successMsg);
  }
}

function fallbackCopy(text, successMsg) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try {
    document.execCommand('copy');
    showToast(successMsg);
  } catch (_) {
    showToast('Could not copy automatically');
  }
  document.body.removeChild(ta);
}

function toggleSecretVis(inputId, btn) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  if (inp.type === 'password') {
    inp.type = 'text';
    btn.textContent = 'Hide';
  } else {
    inp.type = 'password';
    btn.textContent = 'Show';
  }
}

// Vocab-sheet examples are "Russian|English" pairs separated by "; ": show them as "Russian — English"
function formatExamples(s) {
  return String(s || '').replace(/\s*\|\s*/g, ' — ');
}

function extractGistId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  const clean = s.split('?')[0].split('#')[0].replace(/\/+$/, '');
  const parts = clean.split('/');
  return parts[parts.length - 1] || '';
}

function handleZoneKey(event, fn) {
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    fn();
  }
}

function escapeXml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}
