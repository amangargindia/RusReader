// Launches Chromium. If Playwright's own browser download is missing, falls back to a system Chromium
// (set CHROMIUM_PATH, or the /opt/pw-browsers/chromium used in CI containers).
const fs = require('fs');
const { chromium } = require('playwright');
module.exports = async function launch() {
  try { return await chromium.launch(); } catch (e) {
    const exe = process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium';
    if (!fs.existsSync(exe)) throw e;
    return chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
  }
};
