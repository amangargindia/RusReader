// Builds the deployable, Kindle-compatible index.html from src/.
//   src/index.html + src/css/*.css + src/js/*.js  ->  index.html (repo root, served by GitHub Pages)
//
// The Kindle's experimental browser is an old WebKit that only understands ES5, so the modern
// source is compiled with Babel (preset-env, core-js "usage" polyfills), the needed polyfills plus
// fetch() are bundled with esbuild, and the final output is verified to parse as strict ES5.
//
// Usage: npm run build
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as babel from '@babel/core';
import * as esbuild from 'esbuild';
import * as acorn from 'acorn';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const require = createRequire(import.meta.url);
const TARGETS = 'safari >= 5.1, ios_saf >= 6';   // Kindle Paperwhite / Oasis "Experimental Browser" class WebKit

let html = readFileSync(join(src, 'index.html'), 'utf8');

// 1. Inline the stylesheet(s)
html = html.replace(/<link rel="stylesheet" href="([^"]+)" \/>/g, (_, href) =>
  `<style>\n${readFileSync(join(src, href), 'utf8')}</style>`);

// 2. Concatenate the classic scripts in load order (they share globals, so they must stay one script scope)
const files = [];
html = html.replace(/\n?  <script src="([^"]+)"><\/script>/g, (_, file) => {
  files.push(file);
  return files.length === 1 ? '\n  <!--SCRIPTS-->' : '';
});
const appSource = files.map(f => `// ---- ${f} ----\n${readFileSync(join(src, f), 'utf8')}`).join('\n');

// 3. Compile to ES5. sourceType "script" keeps top-level functions global for the inline onclick handlers.
const result = await babel.transformAsync(appSource, {
  babelrc: false,
  configFile: false,
  sourceType: 'script',
  compact: false,
  comments: true,
  presets: [[require.resolve('@babel/preset-env'), {
    targets: TARGETS,
    useBuiltIns: 'usage',
    corejs: '3.39',
    modules: false,
    bugfixes: true
  }]]
});
let app = result.code;

// 4. Pull out the polyfill requires/imports Babel inserted and bundle them separately with esbuild
const polyfills = new Set();
app = app.replace(/^(?:require\("([^"]+)"\);|import "([^"]+)";)\s*$/gm, (_, a, b) => { polyfills.add(a || b); return ''; });
// Always include the core ES2015 built-ins: very old WebKit has no Symbol/Map/Set/Promise at all,
// and helper code relies on them even where Babel's usage scan cannot see it.
const ALWAYS = ['core-js/es/symbol', 'core-js/es/map', 'core-js/es/set', 'core-js/es/weak-map',
  'core-js/es/promise', 'core-js/es/array/iterator', 'core-js/es/string/iterator', 'core-js/es/object/assign'];
const entry = [...ALWAYS, ...polyfills].map(p => `import ${JSON.stringify(p)};`).join('\n') +
  `\nimport 'whatwg-fetch';\n`;
const bundle = await esbuild.build({
  stdin: { contents: entry, resolveDir: root, loader: 'js' },
  bundle: true,
  write: false,
  format: 'iife',
  minify: true,
  target: 'es5',
  logLevel: 'silent'
});
let poly = bundle.outputFiles[0].text;
// esbuild leaves some ES2015 syntax from the polyfill sources; run them through Babel as well
poly = (await babel.transformAsync(poly, {
  babelrc: false, configFile: false, sourceType: 'script', compact: true, comments: false,
  presets: [[require.resolve('@babel/preset-env'), { targets: TARGETS, modules: false }]]
})).code;

// 5. Verify that everything parses as ES5 (fails the build otherwise)
for (const [name, code] of [['polyfills', poly], ['app', app]]) {
  try {
    acorn.parse(code, { ecmaVersion: 5, sourceType: 'script' });
  } catch (e) {
    const line = code.split('\n')[(e.loc && e.loc.line) - 1] || '';
    throw new Error(`Build output (${name}) is not ES5: ${e.message}\n  ${line.trim().slice(0, 160)}`);
  }
}

const banner = '// GENERATED FILE: do not edit. Edit src/ and run "npm run build".';
html = html.replace('<!--SCRIPTS-->', () =>
  `<script>\n/* polyfills: core-js (${polyfills.size} modules) + whatwg-fetch */\n${poly}\n</script>\n  <script>\n${banner}\n${app}\n</script>`);
html = html.replace(/<!DOCTYPE html>\n?/i, m => `${m}<!-- ${banner.slice(3)} -->\n`);

writeFileSync(join(root, 'index.html'), html);
console.log(`index.html written: ${files.length} scripts, ${polyfills.size} polyfills, ${Math.round(html.length / 1024)} KB, verified ES5`);
