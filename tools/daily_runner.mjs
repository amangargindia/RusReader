// Run by .github/workflows/daily_kindle.yml every 15 minutes: opens the live app in a headless browser,
// unlocks the key vault with the VAULT_PIN secret, and sends today's Kindle story once the scheduled
// time (set in the app, in the time zone saved with it) has passed. All scheduling lives in the app's
// synced settings, so changing the time in the app needs no change here.
import { chromium } from 'playwright';

const env = process.env;
const APP_URL = env.APP_URL || 'https://amangargindia.github.io/RusReader/settings.html';   // the full app (index.html is the reader)
const force = env.FORCE === 'true';
if (!env.VAULT_PIN) {
  console.log('VAULT_PIN secret is not set: nothing to do.');
  process.exit(0);
}

let browser;
try {
  browser = await chromium.launch({ channel: 'chrome' });   // Chrome is preinstalled on GitHub's ubuntu runners
} catch (_) {
  browser = await chromium.launch();
}

async function openApp(timezoneId) {
  const context = await browser.newContext({ timezoneId });
  await context.addInitScript(pin => {
    window.__LEXI_HEADLESS = true;
    window.__LEXI_OVERRIDES = { __vaultPin: pin };
  }, env.VAULT_PIN);
  const page = await context.newPage();
  page.on('console', m => console.log('[app]', m.text()));
  page.on('pageerror', e => console.log('[app error]', e.message));
  const url = new URL(APP_URL);
  url.searchParams.set('daily', String(Date.now()));   // bypass the Pages cache
  await page.goto(url.toString(), { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => typeof window.dailyScheduleCheck === 'function', null, { timeout: 30000 });
  return { context, page };
}

let exitCode = 0;
try {
  let { context, page } = await openApp('UTC');
  const check = await page.evaluate(() => window.dailyScheduleCheck());
  console.log('Schedule: ' + JSON.stringify(check));
  if (!check.ok) throw new Error(check.message);
  if (!check.due && !force) {
    console.log('Not due: nothing to send.');
  } else {
    // Reopen in the schedule's time zone so "today" matches the devices
    if (check.timeZone !== 'UTC') {
      await context.close();
      ({ context, page } = await openApp(check.timeZone));
    }
    const result = await page.evaluate(f => window.runDailyDelivery({ headless: true, force: f }), force);
    console.log('Result: ' + JSON.stringify(result));
    if (!result || !result.ok) exitCode = 1;
  }
} catch (err) {
  console.log('Failed: ' + ((err && err.message) || err));
  exitCode = 1;
}
await browser.close();
process.exit(exitCode);
