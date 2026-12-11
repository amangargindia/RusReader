// Builds the deployable, Kindle-compatible pages from src/ (repo root, served by GitHub Pages):
//   src/reader.html   + its css/js  ->  index.html     the reader (front page): light, only the core modules
//   src/settings.html + its css/js  ->  settings.html  the full app: every tool and setting
//
// The Kindle's experimental browser is an old WebKit that only understands ES5, so the modern
// source is compiled with Babel (preset-env, core-js "usage" polyfills), the needed polyfills plus
// fetch() are bundled with esbuild, and the final output is verified to parse as strict ES5.
//
// Usage: npm run build
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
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


// Every app function or variable a page uses must be defined in a script that page loads. Catches a page that
// calls a function from a module it does not include (it would only fail at run time, maybe only on the Kindle).
function topLevelNames(code) {
  const names = new Set();
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
  for (const n of ast.body) {
    if (n.type === 'FunctionDeclaration' && n.id) names.add(n.id.name);
    if (n.type === 'ClassDeclaration' && n.id) names.add(n.id.name);
    if (n.type === 'VariableDeclaration') n.declarations.forEach(d => { if (d.id.type === 'Identifier') names.add(d.id.name); });
  }
  return { names, ast };
}

function referencedNames(node, out) {
  if (!node || typeof node.type !== 'string') return out;
  if (node.type === 'Identifier') { out.add(node.name); return out; }
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'start' || key === 'end') continue;
    const v = node[key];
    if ((node.type === 'MemberExpression' && key === 'property' && !node.computed) ||
        ((node.type === 'Property' || node.type === 'MethodDefinition') && key === 'key' && !node.computed)) continue;
    if (Array.isArray(v)) v.forEach(c => referencedNames(c, out));
    else if (v && typeof v === 'object') referencedNames(v, out);
  }
  return out;
}

function checkGlobals(page, files, html) {
  const all = new Set();
  for (const f of readdirSync(join(src, 'js'))) {
    if (f.endsWith('.js')) topLevelNames(readFileSync(join(src, 'js', f), 'utf8')).names.forEach(n => all.add(n));
  }
  const declared = new Set();
  const used = new Set();
  for (const f of files) {
    const { names, ast } = topLevelNames(readFileSync(join(src, f), 'utf8'));
    names.forEach(n => declared.add(n));
    referencedNames(ast, used);
  }
  // Inline handlers in the markup: onclick="foo()"
  for (const m of html.matchAll(/\son[a-z]+="([^"]*)"/g)) {
    try { referencedNames(acorn.parse(m[1], { ecmaVersion: 'latest' }), used); } catch (_) { /* not JS */ }
  }
  const missing = [...used].filter(n => all.has(n) && !declared.has(n)).sort();
  if (missing.length) throw new Error(`${page.src} uses app names that none of its scripts define: ${missing.join(', ')}`);
}

const PAGES = [
  { src: 'settings.html', out: 'settings.html' },
  { src: 'reader.html', out: 'index.html', minify: true }
];

for (const page of PAGES) {
  let html = readFileSync(join(src, page.src), 'utf8');

  // 1. Inline the stylesheet(s)
  html = html.replace(/<link rel="stylesheet" href="([^"]+)" \/>/g, (_, href) =>
    `<style>\n${readFileSync(join(src, href), 'utf8')}</style>`);

  // 2. Concatenate the classic scripts in load order (they share globals, so they must stay one script scope)
  const files = [];
  html = html.replace(/\n?  <script src="([^"]+)"><\/script>/g, (_, file) => {
    files.push(file);
    return files.length === 1 ? '\n  <!--SCRIPTS-->' : '';
  });
  checkGlobals(page, files, html);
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

  // The reader page is parsed on every open on the Kindle: drop comments and whitespace (names are kept, so the
  // shared globals and inline onclick handlers still work)
  // (after the polyfill requires were pulled out above)
  if (page.minify) {
    app = (await esbuild.transform(app, { minifyWhitespace: true, minifySyntax: false, minifyIdentifiers: false, target: 'es5', legalComments: 'none' })).code;
  }

  // 5. Verify that everything parses as ES5 (fails the build otherwise)
  for (const [name, code] of [['polyfills', poly], ['app', app]]) {
    try {
      acorn.parse(code, { ecmaVersion: 5, sourceType: 'script' });
    } catch (e) {
      const line = code.split('\n')[(e.loc && e.loc.line) - 1] || '';
      throw new Error(`${page.out}: build output (${name}) is not ES5: ${e.message}\n  ${line.trim().slice(0, 160)}`);
    }
  }

  const banner = '// GENERATED FILE: do not edit. Edit src/ and run "npm run build".';
  html = html.replace('<!--SCRIPTS-->', () =>
    `<script>\n/* polyfills: core-js (${polyfills.size} modules) + whatwg-fetch */\n${poly}\n</script>\n  <script>\n${banner}\n${app}\n</script>`);
  html = html.replace(/<!DOCTYPE html>\n?/i, m => `${m}<!-- ${banner.slice(3)} -->\n`);

  writeFileSync(join(root, page.out), html);
  console.log(`${page.out} written: ${files.length} scripts, ${polyfills.size} polyfills, ${Math.round(html.length / 1024)} KB, verified ES5`);
}
