// LexiMeter: Encrypted key vault. Your Gist token, OpenAI key and Kindle webhook are stored here only in
// encrypted form and unlocked with your PIN/passphrase. The PIN is never stored in this file.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.
//
// Formats:
//   legacy  hex(XOR(json, pin))                              (the vault your devices already unlock)
//   v2      "v2:" salt ":" check ":" cipher (hex)            (salted, iterated SHA-256 key + SHA-256 CTR stream)
// Plaintext (both): {"g": gistToken, "k": openAiKey, "w": webhookUrl}
//
// To change the keys: Setup → Encrypted Key Vault → enter keys + PIN → "Download Encrypted HTML"
// (or copy the vault line it shows into src/js/vault.js and run npm run build).

var ENCRYPTED_VAULT = "4216501b03165051496b475e0a727850405f606b435f7078555643496f6c604f0e4c7e680a02514e0b584e7c0f0015151b5f15031b475c144946585314660061585f52094a0c7275084461685a58410b565b01617c5c455a417854410906655869776f7c600061737b784f5d6c4e5052405d525f58474177585c475a57564409495658497b51426d0a765b5b52727d0b0e7150584b5b400e566b6677484674780c004161095b5348537143684e465a4352004052410346515f51797566424f6f5d5861750b404f0e0a7841555a7b6d694d42420a587a4f6c78161b1b4e160d1b514043494a0e18165a58584c5d1a565a4d5d415c495d525a5c47195a56591858495d184f081b405c5b5c58565247180d737204760c5a43756170030f53557b71585f05681b49";

const STORAGE_VAULT_SIG = 'leximeter_vault_sig_v4';   // same keys as the earlier app, so unlocked devices stay unlocked
const STORAGE_SAVED_PIN = 'leximeter_saved_pin_v4';
const VAULT_V2_ITERATIONS = 2500;
// Whole page source, captured before anything changes the DOM (used by "Download Encrypted HTML")
const PRISTINE_HTML_SOURCE = '<!DOCTYPE html>\n' + document.documentElement.outerHTML;

// ---- legacy XOR format ------------------------------------------------------------------------
function pad2(s) { return s.length < 2 ? '0' + s : s; }
function bytesToHex(bytes) { let out = ''; for (let i = 0; i < bytes.length; i++) out += pad2((bytes[i] & 255).toString(16)); return out; }
function hexToBytes(hex) {
  if (!hex || hex.length % 2 !== 0 || /[^0-9a-f]/i.test(hex)) return null;
  const out = [];
  for (let i = 0; i < hex.length; i += 2) out.push(parseInt(hex.substr(i, 2), 16));
  return out;
}

function xorHexEncrypt(plainText, pin) {
  const p = String(pin || '');
  if (!p) return '';
  const bytes = utf8EncodeBytes(plainText);
  const pBytes = utf8EncodeBytes(p);
  const out = [];
  for (let i = 0; i < bytes.length; i++) out.push(bytes[i] ^ pBytes[i % pBytes.length]);
  return bytesToHex(out);
}

function xorHexDecrypt(hexStr, pin) {
  const p = String(pin || '');
  const bytes = hexToBytes(hexStr);
  if (!p || !bytes) return null;
  try {
    const pBytes = utf8EncodeBytes(p);
    const out = [];
    for (let i = 0; i < bytes.length; i++) out.push(bytes[i] ^ pBytes[i % pBytes.length]);
    return utf8DecodeBytes(out);
  } catch (_) {
    return null;
  }
}

// ---- pure-JS SHA-256 (no WebCrypto on the Kindle browser) -------------------------------------
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

function sha256Bytes(bytes) {
  const msg = bytes.slice ? bytes.slice(0) : Array.prototype.slice.call(bytes);
  const bitLen = msg.length * 8;
  msg.push(0x80);
  while (msg.length % 64 !== 56) msg.push(0);
  for (let i = 7; i >= 0; i--) msg.push(i >= 4 ? 0 : (bitLen >>> (i * 8)) & 255);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Array(64);
  for (let off = 0; off < msg.length; off += 64) {
    for (let t = 0; t < 16; t++) {
      const j = off + t * 4;
      w[t] = ((msg[j] << 24) | (msg[j + 1] << 16) | (msg[j + 2] << 8) | msg[j + 3]) | 0;
    }
    for (let t = 16; t < 64; t++) {
      const a = w[t - 15], b = w[t - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
    }
    let A = h[0], B = h[1], C = h[2], D = h[3], E = h[4], F = h[5], G = h[6], H = h[7];
    for (let t = 0; t < 64; t++) {
      const S1 = ((E >>> 6) | (E << 26)) ^ ((E >>> 11) | (E << 21)) ^ ((E >>> 25) | (E << 7));
      const ch = (E & F) ^ (~E & G);
      const t1 = (H + S1 + ch + SHA256_K[t] + w[t]) | 0;
      const S0 = ((A >>> 2) | (A << 30)) ^ ((A >>> 13) | (A << 19)) ^ ((A >>> 22) | (A << 10));
      const maj = (A & B) ^ (A & C) ^ (B & C);
      const t2 = (S0 + maj) | 0;
      H = G; G = F; F = E; E = (D + t1) | 0; D = C; C = B; B = A; A = (t1 + t2) | 0;
    }
    h[0] = (h[0] + A) | 0; h[1] = (h[1] + B) | 0; h[2] = (h[2] + C) | 0; h[3] = (h[3] + D) | 0;
    h[4] = (h[4] + E) | 0; h[5] = (h[5] + F) | 0; h[6] = (h[6] + G) | 0; h[7] = (h[7] + H) | 0;
  }
  const out = [];
  for (let i = 0; i < 8; i++) out.push((h[i] >>> 24) & 255, (h[i] >>> 16) & 255, (h[i] >>> 8) & 255, h[i] & 255);
  return out;
}

function toByteArray(x) { return Array.prototype.slice.call(typeof x === 'string' ? utf8EncodeBytes(x) : x); }
function sha256Of() {   // sha256 over the concatenation of all arguments (strings or byte arrays)
  let all = [];
  for (let i = 0; i < arguments.length; i++) all = all.concat(toByteArray(arguments[i]));
  return sha256Bytes(all);
}

function deriveVaultKey(pass, salt, iterations) {
  let key = sha256Of(salt, pass);
  for (let i = 0; i < iterations; i++) key = sha256Of(key, salt, pass);
  return key;
}

function randomBytes(n) {
  const out = [];
  const c = (typeof window !== 'undefined') && (window.crypto || window.msCrypto);
  if (c && c.getRandomValues) {
    const arr = new Uint8Array(n);
    c.getRandomValues(arr);
    for (let i = 0; i < n; i++) out.push(arr[i]);
  } else {
    for (let i = 0; i < n; i++) out.push(Math.floor(Math.random() * 256));
  }
  return out;
}

function sha256Stream(key, data) {   // XOR data with SHA-256(key || "s" || blockIndex) blocks
  const out = [];
  for (let i = 0; i < data.length; i++) {
    if (i % 32 === 0) out.block = sha256Of(key, 's' + (i / 32));
    out.push(data[i] ^ out.block[i % 32]);
  }
  return out.slice(0);
}

function vaultEncryptV2(plainText, pass) {
  const salt = randomBytes(16);
  const key = deriveVaultKey(String(pass), salt, VAULT_V2_ITERATIONS);
  const check = sha256Of(key, 'check').slice(0, 8);
  return 'v2:' + bytesToHex(salt) + ':' + bytesToHex(check) + ':' + bytesToHex(sha256Stream(key, utf8EncodeBytes(plainText)));
}

function vaultDecryptV2(vault, pass) {
  const parts = String(vault).split(':');
  if (parts.length !== 4 || parts[0] !== 'v2') return null;
  const salt = hexToBytes(parts[1]), check = parts[2], cipher = hexToBytes(parts[3]);
  if (!salt || !cipher) return null;
  const key = deriveVaultKey(String(pass), salt, VAULT_V2_ITERATIONS);
  if (bytesToHex(sha256Of(key, 'check').slice(0, 8)) !== check) return null;   // wrong PIN
  try { return utf8DecodeBytes(sha256Stream(key, cipher)); } catch (_) { return null; }
}

function vaultDecrypt(vault, pin) {
  if (!vault || !pin) return null;
  return String(vault).indexOf('v2:') === 0 ? vaultDecryptV2(vault, pin) : xorHexDecrypt(vault, pin);
}

// ---- unlock / lock --------------------------------------------------------------------------
function maskSecret(val) {
  const s = String(val || '').trim();
  if (!s) return 'empty';
  if (s.length <= 10) return s.slice(0, 3) + '...';
  return s.slice(0, 6) + '...' + s.slice(-4);
}

// Returns the list of unlocked items, or null if the PIN is wrong
function applyVaultDecryption(pin, silent) {
  const plain = vaultDecrypt(ENCRYPTED_VAULT, pin);
  if (!plain) return null;
  let parsed;
  try { parsed = JSON.parse(plain); } catch (_) { return null; }
  if (!parsed || typeof parsed !== 'object' || (!parsed.g && !parsed.k && !parsed.w)) return null;
  const unlocked = [];
  if (parsed.g) { cfg.gistToken = parsed.g; unlocked.push('Gist'); }
  if (parsed.k) { cfg.llmKey = parsed.k; unlocked.push('OpenAI Key'); }
  if (parsed.w) { cfg.kindleWebhookUrl = parsed.w; cfg.kindleRelayMode = cfg.kindleRelayMode || 'webhook'; unlocked.push('Webhook'); }
  safeSet(STORAGE_VAULT_SIG, ENCRYPTED_VAULT);
  safeSet(STORAGE_SAVED_PIN, String(pin));
  if (!silent) {
    saveLocal(false);
    hydrateSettingsUI();
    updateVaultBanner();
  }
  return unlocked;
}

// Called from loadLocal: a device that unlocked once picks up new vault contents automatically
function vaultAutoUnlock() {
  // Daily GitHub job: the VAULT_PIN repository secret unlocks the vault in the headless browser
  const ov = typeof window !== 'undefined' && window.__LEXI_OVERRIDES;
  if (ov && ov.__vaultPin && ENCRYPTED_VAULT) return !!applyVaultDecryption(String(ov.__vaultPin), true);
  const savedPin = safeGet(STORAGE_SAVED_PIN);
  if (!savedPin || !ENCRYPTED_VAULT) return false;
  const changed = safeGet(STORAGE_VAULT_SIG) !== ENCRYPTED_VAULT;
  if (changed || !cfg.gistToken || !cfg.llmKey || !cfg.kindleWebhookUrl) return !!applyVaultDecryption(savedPin, true);
  return false;
}

function vaultNeedsUnlock() {
  if (!ENCRYPTED_VAULT) return false;
  const changed = safeGet(STORAGE_VAULT_SIG) !== ENCRYPTED_VAULT;
  return changed || !String(cfg.gistToken || '').trim() || !String(cfg.llmKey || '').trim();
}

function updateVaultStatusSummary() {
  const el = document.getElementById('vaultKeysStatus');
  if (!el) return;
  el.textContent = [
    'Gist: ' + (cfg.gistToken ? 'OK' : 'Missing'),
    'OpenAI: ' + (cfg.llmKey ? 'OK' : 'Missing'),
    'Webhook: ' + (cfg.kindleWebhookUrl ? 'OK' : 'Missing')
  ].join(' • ');
  el.className = (cfg.gistToken && cfg.llmKey) ? 'text-11 c-emerald font-semibold' : 'text-11 c-amber font-semibold';
}

function updateVaultBanner() {
  const card = document.getElementById('pinUnlockCard');
  if (card) {
    const changed = !!(ENCRYPTED_VAULT && safeGet(STORAGE_VAULT_SIG) !== ENCRYPTED_VAULT);
    card.classList.toggle('hidden', !vaultNeedsUnlock());
    const titleEl = document.getElementById('pinUnlockTitle');
    const subEl = document.getElementById('pinUnlockSubtitle');
    if (changed && cfg.gistToken) {
      if (titleEl) titleEl.textContent = 'Updated Key Vault Detected';
      if (subEl) subEl.textContent = 'Enter PIN to load new OpenAI Key / Gist / Webhook';
    } else {
      if (titleEl) titleEl.textContent = 'Encrypted Key Vault Locked';
      if (subEl) subEl.textContent = 'Enter PIN to unlock Gist, OpenAI & Webhook';
    }
  }
  updateVaultStatusSummary();
}

function unlockVaultWithPin(overridePin) {
  const inp = document.getElementById('pinUnlockInput');
  const pin = String(overridePin !== undefined ? overridePin : (inp && inp.value ? inp.value : '')).trim();
  if (!pin) return showToast('Enter your PIN first');
  const unlocked = applyVaultDecryption(pin, false);
  if (!unlocked) return showToast('Incorrect PIN');
  if (inp) inp.value = '';
  showToast('Unlocked ' + unlocked.join(' + ') + (unlocked.indexOf('OpenAI Key') === -1 ? ' (this vault has no OpenAI key)' : ''));
  if (cfg.gistToken && cfg.gistId && typeof syncWithGist === 'function') {
    Promise.resolve(syncWithGist(true)).catch(() => {});
  }
}

function reunlockVaultFromSetup() {
  const el = document.getElementById('cfgExportPin');
  const pin = (el && el.value.trim()) || safeGet(STORAGE_SAVED_PIN) || '';
  if (!pin) return showToast('Enter your PIN in the vault PIN box first');
  unlockVaultWithPin(pin);
}

function lockVaultKeys() {
  cfg.gistToken = '';
  cfg.llmKey = '';
  cfg.kindleWebhookUrl = '';
  safeRemove(STORAGE_VAULT_SIG);
  safeRemove(STORAGE_SAVED_PIN);
  saveLocal(false);
  hydrateSettingsUI();
  updateVaultBanner();
  showToast('Keys locked on this device: enter PIN to unlock again');
}

// Encrypts the keys currently in Setup and downloads a copy of this page with the new vault baked in.
function exportEncryptedHtmlWithPin() {
  if (typeof readKeyInputsIntoCfg === 'function') readKeyInputsIntoCfg();
  const pinEl = document.getElementById('cfgExportPin');
  const pin = pinEl ? pinEl.value.trim() : '';
  if (!pin) return showToast('Enter a PIN or passphrase for the vault first');
  const strong = document.getElementById('cfgVaultStrong');
  const useV2 = !strong || strong.checked;
  const payloadObj = { g: cfg.gistToken || '', k: cfg.llmKey || '', w: cfg.kindleWebhookUrl || '' };
  if (!payloadObj.g && !payloadObj.k && !payloadObj.w) return showToast('No keys to encrypt: enter them in Setup first');
  const payload = JSON.stringify(payloadObj);
  const vault = useV2 ? vaultEncryptV2(payload, pin) : xorHexEncrypt(payload, pin);
  if (vaultDecrypt(vault, pin) !== payload) return showToast('Vault verification failed: please try again');

  const vaultLine = 'var ENCRYPTED_VAULT = "' + vault + '";';
  let matched = false;
  const html = PRISTINE_HTML_SOURCE.replace(/(?:var|const|let) ENCRYPTED_VAULT = "[^"]*";/, () => { matched = true; return vaultLine; });
  if (!matched) return showToast('Export error: could not locate ENCRYPTED_VAULT marker');
  const builtFile = PRISTINE_HTML_SOURCE.indexOf('GENERATED FILE') !== -1;

  // This device now uses the new vault with the same PIN
  safeSet(STORAGE_SAVED_PIN, pin);
  if (builtFile) {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'index.html';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { try { document.body.removeChild(a); URL.revokeObjectURL(a.href); } catch (_) {} }, 1000);
  }
  const lineBox = document.getElementById('vaultLineOutput');
  if (lineBox) { lineBox.value = vaultLine; lineBox.classList.remove('hidden'); }
  const banner = document.getElementById('exportStatusBanner');
  if (banner) {
    banner.className = payloadObj.k ? 'alert-emerald text-11' : 'alert-rose text-11';
    banner.textContent = (builtFile ? 'Downloaded index.html with the new vault. ' : 'Copy the vault line below into src/js/vault.js. ') +
      'Gist ' + (payloadObj.g ? 'OK (' + maskSecret(payloadObj.g) + ')' : 'EMPTY') + ' • ' +
      'OpenAI ' + (payloadObj.k ? 'OK (' + maskSecret(payloadObj.k) + ')' : 'EMPTY') + ' • ' +
      'Webhook ' + (payloadObj.w ? 'OK' : 'EMPTY') + (useV2 ? ' • strong v2 format' : ' • legacy format');
  }
  showToast(payloadObj.k ? 'Encrypted vault created and verified' : 'Vault created, but the OpenAI key was EMPTY');
}
