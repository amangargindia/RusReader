// LexiMeter: Keyboard shortcuts and app start-up.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

document.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.metaKey || e.ctrlKey || e.altKey) return;

  if (activeTab === 'review' && currentReviewCard) {
    if (e.code === 'Space') {
      e.preventDefault();
      revealCard();
    } else if (isCardFlipped && e.key === '1') {
      rateCard('again');
    } else if (isCardFlipped && e.key === '2') {
      rateCard('good');
    } else if (isCardFlipped && e.key === '3') {
      rateCard('graduate');
    } else if (e.key.toLowerCase() === 'z' && undoSnapshot.review) {
      undoLastAction('review');
    }
  } else if (activeTab === 'sort') {
    if (e.code === 'Space') {
      e.preventDefault();
      revealSortMeaning();
    } else if (e.key === '1') {
      sortDecision('skip');
    } else if (e.key === '2') {
      sortDecision('learning');
    } else if (e.key === '3') {
      sortDecision('known');
    } else if (e.key.toLowerCase() === 'z' && undoSnapshot.sort) {
      undoLastAction('sort');
    }
  }
});

window.addEventListener('DOMContentLoaded', () => {
  loadLocal();
  loadReaderDoc();
  applyEink();
  hydrateSettingsUI();
  updateVaultBanner();
  setReviewFilter('all');
  if (KINDLE_UI) document.querySelectorAll('.kindle-only').forEach(el => el.classList.remove('hidden'));
  // settings.html#words etc. opens that tab; plain settings.html opens Stories
  const hashTab = (location.hash || '').slice(1);
  switchTab(/^(stories|words|setup|prompt|sort|review|stats)$/.test(hashTab) ? hashTab : 'stories');
  updateHeaderAndStats();
  renderDailyStatus();
  Promise.resolve(startupAutoSync()).catch(() => {}).finally(() => checkDailyDelivery());
  setInterval(checkDailyDelivery, 30000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkDailyDelivery();
    else if (wordsSaveTimer) flushLocalSave();
  });
  window.addEventListener('pagehide', () => { if (wordsSaveTimer) flushLocalSave(); });
  window.addEventListener('beforeunload', () => { if (wordsSaveTimer) flushLocalSave(); });
});
