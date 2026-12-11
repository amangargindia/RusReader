// Builds the update files for the Kindle plugin from kindle/rusreader.koplugin/:
//   kindle/manifest.json            what the plugin's "Check for updates" reads (version, files, checksums)
//   kindle/rusreader.koplugin.zip   for the very first install (copy into koreader/plugins/ once)
// Both are deterministic: running the build twice gives identical bytes, so git only changes when the plugin does.
// GitHub Pages serves the kindle/ folder as it is (the .nojekyll file at the repo root keeps files that start
// with "_" such as _meta.lua). Usage: node tools/build_kindle.mjs [--check]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KINDLE = path.join(ROOT, 'kindle');
const DIR_NAME = 'rusreader.koplugin';
const PLUGIN = path.join(KINDLE, DIR_NAME);
const check = process.argv.includes('--check');

function listFiles(dir, rel = '') {
  const out = [];
  for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
    const r = rel ? `${rel}/${name}` : name;
    const st = fs.statSync(path.join(dir, r));
    if (st.isDirectory()) out.push(...listFiles(dir, r));
    else if (!name.startsWith('.')) out.push(r);
  }
  return out;
}

const files = listFiles(PLUGIN).map(p => {
  const data = fs.readFileSync(path.join(PLUGIN, p));
  return {
    path: p,
    size: data.length,
    sha256: crypto.createHash('sha256').update(data).digest('hex'),
    md5: crypto.createHash('md5').update(data).digest('hex'),
    data
  };
});

const meta = fs.readFileSync(path.join(PLUGIN, '_meta.lua'), 'utf8');
const version = (meta.match(/version\s*=\s*"([^"]+)"/) || [])[1];
if (!/^\d+\.\d+\.\d+$/.test(version || '')) throw new Error('kindle/rusreader.koplugin/_meta.lua needs version = "x.y.z"');
for (const need of ['main.lua', '_meta.lua']) if (!files.find(f => f.path === need)) throw new Error(`${need} is missing`);
for (const f of files) if (!/^[A-Za-z0-9_\-./]+$/.test(f.path) || f.path.includes('..')) throw new Error(`unsafe file name: ${f.path}`);

const notesFile = path.join(KINDLE, 'release_notes.txt');
const notes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8').trim().slice(0, 600) : '';

const manifest = {
  name: 'rusreader',
  version,
  dir: DIR_NAME,
  notes,
  files: files.map(({ path: p, size, sha256, md5 }) => ({ path: p, size, sha256, md5 }))
};
const manifestText = JSON.stringify(manifest, null, 2) + '\n';

// ---- deterministic zip (fixed time stamps, sorted names, deflate) ----
const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const DOS_TIME = 0, DOS_DATE = (0 << 9) | (1 << 5) | 1;   // 1980-01-01 00:00
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const comp = zlib.deflateRawSync(e.data, { level: 9 });
    const crc = crc32(e.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(DOS_TIME, 10); lh.writeUInt16LE(DOS_DATE, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(e.data.length, 22); lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(0x031e, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(DOS_TIME, 12); ch.writeUInt16LE(DOS_DATE, 14); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(e.data.length, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE((0o100644 << 16) >>> 0, 38); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += lh.length + name.length + comp.length;
  }
  const cdSize = centrals.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, end]);
}
const zip = buildZip(files.map(f => ({ name: `${DIR_NAME}/${f.path}`, data: f.data })));

const outputs = [
  [path.join(KINDLE, 'manifest.json'), Buffer.from(manifestText)],
  [path.join(KINDLE, `${DIR_NAME}.zip`), zip]
];
let stale = 0;
for (const [file, buf] of outputs) {
  const same = fs.existsSync(file) && fs.readFileSync(file).equals(buf);
  if (check) { if (!same) { console.error(`out of date: ${path.relative(ROOT, file)} (run npm run build)`); stale++; } }
  else if (!same) fs.writeFileSync(file, buf);
}
if (check) process.exit(stale ? 1 : 0);
console.log(`kindle plugin ${version}: ${files.length} files, manifest.json + ${DIR_NAME}.zip (${Math.round(zip.length / 1024)} KB)`);
