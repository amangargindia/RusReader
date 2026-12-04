// Bundles index.html + css/app.css + js/*.js into one self-contained file: dist/leximeter.html
// Usage: node tools/build-single.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let html = readFileSync(join(root, 'index.html'), 'utf8');

html = html.replace(/<link rel="stylesheet" href="([^"]+)" \/>/g, (_, href) =>
  `<style>\n${readFileSync(join(root, href), 'utf8')}</style>`);

const scripts = [];
html = html.replace(/\n?  <script src="([^"]+)"><\/script>/g, (_, src) => {
  scripts.push(`// ---- ${src} ----\n${readFileSync(join(root, src), 'utf8')}`);
  return scripts.length === 1 ? '\n  <!--SCRIPTS-->' : '';
});
// Function replacement so "$" sequences in the code are not treated as replacement patterns
html = html.replace('<!--SCRIPTS-->', () => `<script>\n${scripts.join('\n')}</script>`);

mkdirSync(join(root, 'dist'), { recursive: true });
writeFileSync(join(root, 'dist', 'leximeter.html'), html);
console.log(`dist/leximeter.html written (${scripts.length} scripts, ${Math.round(html.length / 1024)} KB)`);
