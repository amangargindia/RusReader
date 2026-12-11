// Runs the in-app audit (Setup → Run Full Audit) headlessly. All network requests are blocked.
// Usage: node tests/selftest.cjs [path/to/page.html]
const { chromium } = require('playwright');
const path = require('path');
const page = 'file://' + path.resolve(process.argv[2] || path.join(__dirname, '..', 'settings.html'));
(async () => {
  const browser = await require('./launch.cjs')();
  const ctx = await browser.newContext();
  await ctx.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.fulfill({ status: 404, body: '' }));
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(page);
  await p.waitForTimeout(500);
  await p.evaluate(() => runSelfTest());
  const out = await p.evaluate(() => [...document.querySelectorAll('#selfTestOutput > div')].map(d => d.textContent));
  out.forEach(l => console.log(l));
  await browser.close();
  const failed = errors.length || !/0 failed/.test(out[0] || '');
  if (errors.length) console.log('Page errors:', errors);
  process.exit(failed ? 1 : 0);
})();
