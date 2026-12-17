// Kindle plugin checks: the published update files are current, every Lua file compiles, and the Lua tests pass.
// Needs LuaJIT (the engine KOReader uses); skipped with a message when it is not installed.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
let failed = 0;
const ok = (cond, label, extra) => { console.log(`${cond ? '✓' : '✗'} ${label}${extra ? ' — ' + extra : ''}`); if (!cond) failed++; };
const run = (cmd, args) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8' });

// manifest.json and the zip must match kindle/rusreader.koplugin (the build writes them)
const chk = run('node', ['tools/build_kindle.mjs', '--check']);
ok(chk.status === 0, 'kindle/manifest.json and the zip are up to date with the plugin', (chk.stderr || '').trim());
ok(fs.existsSync(path.join(ROOT, '.nojekyll')), '.nojekyll exists (GitHub Pages must serve _meta.lua)');

const lj = run('luajit', ['-v']);
if (lj.error || lj.status !== 0) {
  console.log('- Lua tests skipped: luajit is not installed (apt install luajit)');
} else {
  const dir = path.join(ROOT, 'kindle', 'rusreader.koplugin');
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.lua'))) {
    const r = run('luajit', ['-bl', path.join('kindle', 'rusreader.koplugin', f)]);
    ok(r.status === 0, `${f} compiles`, (r.stderr || '').trim());
  }
  for (const t of ['core_test.lua', 'updater_test.lua', 'stack_test.lua', 'main_smoke.lua']) {
    const r = run('luajit', [path.join('tests', 'kindle', t)]);
    process.stdout.write(r.stdout);
    ok(r.status === 0, `tests/kindle/${t} passes`, r.status === 0 ? '' : (r.stderr || '').trim());
  }
}
console.log(failed ? `${failed} kindle check(s) FAILED` : 'All kindle checks passed');
process.exit(failed ? 1 : 0);
