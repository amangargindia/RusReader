// LexiMeter: Delivery: webhook / Brevo email to Kindle, share & download.
// Classic script: shares globals with the other js/*.js files. Load order is set in index.html.

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const comma = dataUrl.indexOf(',');
      const raw = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
      resolve(raw.replace(/\s+/g, ''));
    };
    reader.onerror = () => reject(new Error('Failed to encode EPUB as base64'));
    reader.readAsDataURL(blob);
  });
}

function hasKindleEmailConfigured() {
  if (cfg.kindleRelayMode === 'brevo') {
    return !!(cfg.kindleEmail && cfg.brevoApiKey && cfg.brevoSenderEmail);
  }
  return !!cfg.kindleWebhookUrl;
}

function buildWebhookPayloadObject(base64Data, filename, title) {
  const cleanName = String(filename || 'leximeter-reader.epub').endsWith('.epub')
    ? filename
    : `${filename}.epub`;
  const bodyObj = {
    to: cfg.kindleEmail || DEFAULT_CFG.kindleEmail,
    sender: cfg.brevoSenderEmail || DEFAULT_CFG.brevoSenderEmail,
    subject: title || 'LexiMeter Reader',
    body: `LexiMeter ${cfg.language} reading passage attached (${cleanName}).`,
    filename: cleanName,
    contentType: 'application/epub+zip',
    language: cfg.language
  };
  const mode = cfg.webhookPayloadMode || 'both';
  if (mode === 'base64') {
    bodyObj.base64 = base64Data;
  } else if (mode === 'dataUri') {
    bodyObj.dataUri = `data:application/epub+zip;base64,${base64Data}`;
  } else {
    bodyObj.dataUri = `data:application/epub+zip;base64,${base64Data}`;
    bodyObj.base64 = base64Data;
  }
  return bodyObj;
}

async function sendEpubBlobToKindle(epubBlob, filename, title) {
  if (!epubBlob || epubBlob.size < 200) {
    throw new Error('Generated EPUB is empty — aborting send');
  }
  const base64Data = await blobToBase64(epubBlob);
  if (!base64Data || base64Data.length < 100) {
    throw new Error('Base64 EPUB encoding failed');
  }

  if (cfg.kindleRelayMode === 'brevo') {
    if (!cfg.kindleEmail || !cfg.brevoApiKey || !cfg.brevoSenderEmail) {
      throw new Error('Enter @kindle.com email and Brevo API Key in Setup Section 3');
    }
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'api-key': cfg.brevoApiKey
      },
      body: JSON.stringify({
        sender: { name: 'LexiMeter', email: cfg.brevoSenderEmail },
        to: [{ email: cfg.kindleEmail }],
        subject: title || 'LexiMeter Reader',
        textContent: `Comprehensible reading passage (${cfg.language}) attached as EPUB.`,
        attachment: [{ name: filename, content: base64Data }]
      })
    });
    if (!res.ok) {
      let errMsg = `Brevo HTTP ${res.status}`;
      try {
        const j = await res.json();
        if (j && j.message) errMsg += `: ${j.message}`;
      } catch (_) {}
      throw new Error(errMsg);
    }
    return true;
  }

  if (!cfg.kindleWebhookUrl) {
    throw new Error('Enter your Activepieces Webhook URL in Setup Section 3');
  }

  const bodyObj = buildWebhookPayloadObject(base64Data, filename, title);

  const reqHeaders = { 'Content-Type': 'application/json' };
  if (cfg.webhookSecret && cfg.webhookSecret.trim()) {
    reqHeaders['X-Lexi-Secret'] = cfg.webhookSecret.trim();
  }

  const res = await fetch(cfg.kindleWebhookUrl, {
    method: 'POST',
    headers: reqHeaders,
    body: JSON.stringify(bodyObj)
  });
  if (!res.ok) {
    throw new Error(`Activepieces Webhook HTTP ${res.status}`);
  }
  return true;
}

async function emailCurrentStoryToKindle() {
  if (!lastGeneratedStory) { showToast('Generate or paste a story first'); return false; }
  const btn = document.getElementById('emailKindleNowBtn');
  const statusEl = document.getElementById('storyDeliveryStatus');
  if (btn) { btn.disabled = true; btn.textContent = 'Sending...'; }
  try {
    const includeGlossary = document.getElementById('chkIncludeGlossary').checked;
    const epubBlob = buildEpubBlob(lastGeneratedTitle, lastGeneratedStory, lastGeneratedLearningObjs, includeGlossary, lastGeneratedKnownObjs, lastOffListItems);
    const safeName = transliterateToAsciiFilename(lastGeneratedTitle);

    await sendEpubBlobToKindle(epubBlob, safeName, lastGeneratedTitle);
    const dest = cfg.kindleEmail || DEFAULT_CFG.kindleEmail;
    if (statusEl) statusEl.textContent = `Emailed ${safeName} (${Math.round(epubBlob.size / 1024)} KB) to ${dest} — arrives in ~1–2 mins!`;
    showToast(`Sent EPUB to ${dest}!`);
    return true;
  } catch (err) {
    if (statusEl) statusEl.textContent = err.message || 'Could not email Kindle';
    showToast(err.message || 'Kindle email failed');
    return false;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Email Kindle'; }
  }
}

async function sendTestKindleEmail() {
  await saveLlmSettings();
  if (!hasKindleEmailConfigured()) {
    return showToast('Check your Activepieces Webhook URL in Setup Section 3');
  }
  try {
    const testWords = [
      { word: 'утро', pos: 'noun', meaning: 'morning', notes: '' },
      { word: 'дорога', pos: 'noun', meaning: 'road / way', notes: '' },
      { word: 'думать', pos: 'verb', meaning: 'to think', notes: '' }
    ];
    const testKnown = [
      { word: 'дом', pos: 'noun', meaning: 'house / home', notes: '' },
      { word: 'город', pos: 'noun', meaning: 'city', notes: '' }
    ];
    const testStory = [
      'Это [[утро]] тихое и светлое.',
      'EN: This morning is quiet and bright.',
      'GR: "утро" is neuter nominative singular, so both adjectives take neuter "-ое" endings.',
      '',
      'Я иду из дома по новой [[дороге]] в город и [[думаю]] о дне.',
      'EN: I walk from home along the new road into the city and think about the day.',
      'GR: "по новой дороге" uses dative singular after "по"; "о дне" uses prepositional case after "о".'
    ].join('\n');
    const blob = buildEpubBlob('Утренняя дорога (Test)', testStory, testWords, true, testKnown);
    await sendEpubBlobToKindle(blob, 'leximeter-test.epub', 'LexiMeter Test Delivery');
    const dest = cfg.kindleEmail || DEFAULT_CFG.kindleEmail;
    showToast(`Test EPUB (${Math.round(blob.size / 1024)} KB) sent to ${dest}!`);
  } catch (err) {
    showToast(err.message || 'Test email failed');
  }
}

async function shareOrDownloadKindle(mode = 'share') {
  if (!lastGeneratedStory) return showToast('Generate or paste a story first');
  const includeGlossary = document.getElementById('chkIncludeGlossary').checked;
  const epubBlob = buildEpubBlob(lastGeneratedTitle, lastGeneratedStory, lastGeneratedLearningObjs, includeGlossary, lastGeneratedKnownObjs, lastOffListItems);
  const safeName = transliterateToAsciiFilename(lastGeneratedTitle);

  if (mode === 'share' && typeof File !== 'undefined' && navigator.canShare) {
    try {
      const file = new File([epubBlob], safeName, { type: 'application/epub+zip' });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ title: lastGeneratedTitle, text: 'Send to Kindle', files: [file] });
        document.getElementById('storyDeliveryStatus').textContent = 'EPUB shared — pick Kindle in your Share Sheet!';
        return;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }

  const url = URL.createObjectURL(epubBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  document.getElementById('storyDeliveryStatus').textContent = `Downloaded ${safeName} — upload at amazon.com/sendtokindle`;
  showToast('EPUB with lock screen cover downloaded');
}
