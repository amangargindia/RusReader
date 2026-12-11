// LexiMeter reader page: stand-ins for settings-page functions that the shared core modules call.
// The reader loads only the core (words, merge, sync, events), not the tabs, so these replace the UI updates
// with the reader's own, and refuse the few calls that must never happen on the reader page.
// The build (tools/build.mjs) fails if a page calls an app function that none of its scripts define.
// Classic script: shares globals with the other js/*.js files. Load order is set in reader.html.

window.__LEXI_READER = true;   // sync.js: the reader never syncs the prompt document

function updateHeaderAndStats() {
  readerUpdateProgress();
}

function renderAllViews() {
  readerAfterDataChange();
}

function hydrateSettingsUI() {}
function refreshFixedPromptPreview() {}
function updatePromptSyncPill() {}
function renderReaderBufferStatus() {}

function switchTab() {
  location.href = `${SETTINGS_URL}#setup`;
}

// Only reached through prompt pushes and model calls, which the reader never makes
function buildFixedRulesText() {
  throw new Error('The reader page does not build prompts');
}

async function postChatCompletion() {
  throw new Error('The reader page never calls an AI API');
}
