# LexiMeter / RusReader

A Russian reading app built on comprehensible input, LingQ-style: **open it and read**. The front page shows the next story, written ahead of time from words you mostly know. Tap any word for its meaning and status (turning the page can also mark the words you didn't tap as known: a setting, off by default). Everything else (SRS flashcards, Kindle EPUB delivery, word list, prompt studio, stats) is on the settings page. It's plain HTML, CSS and JavaScript with no framework and no CDN. It runs on GitHub Pages, on phones, and in the Kindle's old browser.

- Reader: https://amangargindia.github.io/RusReader/
- Settings and every tool: https://amangargindia.github.io/RusReader/settings.html (the **Settings** link on the reader)
- **The full handbook, About Rus Reader**: [`docs/about-rus-reader.md`](docs/about-rus-reader.md): every part of the project, every feature, design decision and procedure, in numbered sections. It also ships inside the Kindle plugin (RusReader tab → About Rus Reader). Keep it current with every change.

## Kindle plugin (KOReader)

A native RusReader for jailbroken Kindles running KOReader is in `kindle/` (install and update guide: `kindle/README.md`; plan: `docs/kindle-native-feasibility.md`; everything in detail: section 18 of the handbook). Version 0.11: tap or long press a word for its meaning and status, its own tab in KOReader's menu bar with the website's settings (synced both ways), flashcards (in the tab and in every story), a story library with dates, read/unread and tags, a choosable story folder, Make a story now with live job progress, error codes and detailed logs, PIN unlock, sync through its own outbox (`kobox`), a cloud update button, the handbook About Rus Reader, and KindleStack (Kindle notes and flashcards shared with your Android app, newsletters from your mailbox as EPUB).

## Setup: GitHub secrets and Actions (do this once)

1. **Add the repository secret `VAULT_PIN`** (repo → Settings → Secrets and variables → Actions → New repository secret). Its value is the PIN you type to unlock the app. It lets the GitHub job unlock the encrypted key vault (sync key, OpenAI key, Kindle webhook). Without it, the job skips everything: no daily Kindle story and no reader stories.
2. **For "Make a story now" (reader and Kindle): the Supabase secret `GITHUB_DISPATCH_TOKEN`.** Create a fine-grained GitHub token for this repository only with **Actions: Read and write**, and add it in Supabase → Edge Functions → Secrets. The `leximeter-sync` function's `refill` endpoint uses it to start the story job (the vault's token may not start workflows: GitHub answers 403).
3. **Optional: `OPENAI_API_KEY`.** If set, story generation uses this key instead of the vault's.
4. **Actions must be enabled** (repo → Actions). `.github/workflows/daily_kindle.yml` runs every 15 minutes. It sends the daily Kindle story when due, then tops up the reader's buffer of ready stories. `.github/workflows/lemma_index.yml` rebuilds `data/lemma_index.json` when the vocab sheet changes.
5. To fill the buffer right away: Actions → Daily Kindle Story → Run workflow (tick "Refill"), or tap **Make a story now** on the reader when none is ready (or Settings → Stories → **Ask GitHub to Make Stories**). Stories appear on the reader a few minutes later.

GitHub runs scheduled workflows late (here only every 6–14 hours), so the real clock is Supabase: pg_cron calls the `leximeter-sync` function's `tick` every 20 minutes (migration `20261212000000_leximeter_tick.sql`), and `tick` starts the story job when fewer stories are ready than "Stories kept ready" (or the daily Kindle story is due) and no job is running. It uses the `GITHUB_DISPATCH_TOKEN` secret; its own password is generated inside Supabase Vault. The workflow's schedule stays as a backup. The buffer (default 4 stories) covers that. When you finish a story, the reader also asks GitHub to refill. This goes through the `refill` endpoint of the cloud function, which needs the `GITHUB_DISPATCH_TOKEN` secret (step 2); without it the next scheduled run refills.

## The reader (front page)

- **Opens straight into the story you were reading,** or the next one. The page is split to fit the screen (no scrolling, so it suits e-ink). A small top line shows your known and learning counts and how many stories are ready. **‹** and **Next ›** turn pages. The last page lists the story's learning words and remaining new words, with translations.
- **Status is shown with underlines:** dotted = new, solid = learning (including the Do Not Know queue), plain = known. Names and ignored words are plain too. On colour screens, colour is added as well (Settings → 0. Reader → Colour; off on a Kindle by default).
- **Tapping a word** shows a small popup: dictionary form, English meaning, **New / Learning / Known / Ignore** buttons, "Translate the sentence", and, for ambiguous forms, "Not this word?" (e.g. стали: стать or сталь). Your choice is saved and synced, and applies to every story.
  - The first tap on a **new** word makes it **learning** (you looked it up, so you don't know it yet).
  - Tapping the same word again cycles learning → known → new.
  - Words you tap jump to the front of the Do Not Know queue, so your next stories teach them.
- **Turning the page marks every new word on it that you didn't tap as known** (LingQ-style). Switch it off in Settings → Stories → Reader.
- **Status is per dictionary word** (one row of your word list), so книга, книгу and книге change together. A word not yet in your list is added as a custom word when you mark it.
- **Saves and syncs on its own.** Changes go to localStorage at once and to the cloud in the background (same compare-and-set merge as the rest of the app). There is no save button. The reader never calls an AI API and never writes the prompt document.
- **First visit on a device:** enter your PIN once in the bar at the top (same vault as before).

## Stories are made ahead of time (GitHub job)

`tools/story_runner.mjs` opens the live settings page headless (like the daily runner) and calls `refillReaderBuffer()` (`src/js/readergen.js`). Each story is a normal app story: same prompt, smart rotation, priority counts, usage tallies, repair and proofread (`generateStoryDirect`). Then:

1. **Lemmatise:** `tools/lemmatise.py` (pymorphy3) maps every form in the story to a dictionary word in your list. This includes aspect partners from the sheet's headwords (слышать/у- → услышать). Ambiguous forms take the most likely reading that is in your list, and the other readings are kept for "Not this word?".
2. **Check comprehension:** every word is checked through its dictionary word against your list. Known + learning words (free grammar words and names count as known) must reach the **comprehension target** (default 95%, Settings → 0. Reader).
3. **Regenerate if it misses:** the next attempt is told which unknown words to avoid. A failed draft changes nothing (no tallies, no rotation). The third attempt is kept whatever its score (marked "below target"), so the buffer never runs dry.
4. Meanings for words not in your list come from the off-list judge or one small model call. The story is saved to the `reader` document in Supabase.

Stories made with **Make One Reader Story Here** (settings page, uses this browser's OpenAI key) use `data/lemma_index.json` instead of pymorphy3. The next GitHub run re-annotates them with pymorphy3.

**Lemma index:** `python3 tools/lemmatise.py index` (or `npm run lemma-index`) writes every form of every sheet word: 241k forms of 9,098 words, about 5 MB (not loaded by the reader).

## Layout

```
src/                     ← edit these
  reader.html            The reader (front page): markup and its short script list (core modules only)
  settings.html          Settings: tabs Stories (make stories, story & reader settings), Words (progress, word list,
                         sort, flashcards, stats) and Advanced (fine-tuning, style, rules, AI, sync, backups, manual
                         story builder). Kindle delivery is hidden there (KINDLE_UI in js/state.js) but still in the code
  css/app.css            Settings page styles (including E-Ink mode, on by default)
  css/reader.css         Reader styles (e-ink first: underlines, large type, no animation)
  js/                    Classic scripts sharing globals (each page loads the ones it lists):
    state.js             Constants, default settings, word schema (WORD_FIELDS), runtime state
    utils.js             ids, dates, escaping, toast, clipboard, safe localStorage, pure-JS UTF-8
    vault.js             Encrypted key vault (PIN unlock, auto-unlock, export)
    store.js             Word model, compact pack/unpack, Do Not Know queue, load/save, migration
    merge.js             Conflict-safe per-word merge (cloud sync, backup restore)
    csv.js               CSV import (file or pasted; UTF-8/16/1251; delimiter, banner and header detection) and export
    sync.js              Supabase cloud sync (words, rules, prompt, daily-delivery state) and the bundled vocab sheet
    ui.js                Tabs, header meter (Known / Learning / Queue / New / Due), E-Ink
    parse.js             AI story parsing, ±10% length check, story continuation merge
    matching.js          Russian inflection-aware matching and per-word story usage stats
    prompt.js            Prompt rules, batch planning (smart rotate / lowest tally / top rank / random), Build Prompt Only
    story.js             LLM call (continues short stories, patches in missing learning words), story view, pasted-story flow
    history.js           Story history: every story saved to Supabase through a local outbox
    vocabcheck.js        Off-list check: code finds suspect words, the model judges them, the code verifies; remembered per form
    progress.js          Word event log (outbox → Supabase), per-word milestones, daily activity & streaks, Stats tab
    lemma.js             Form → dictionary word lookups (story tables), reader statuses, comprehension coverage
    readerstore.js       The reader's synced story buffer (Supabase doc "reader"), corrections, refill request
    readergen.js         Makes reader stories (lemmatise, check, regenerate), refillReaderBuffer(), Settings → Stories
    readerstubs.js       Reader page only: stand-ins for settings-page UI functions the core modules call
    reader.js            Reader page only: pagination, tap/popup, status cycle, auto-Known, finishing stories
    cover.js             Kindle lock-screen cover with every word and its translation
    epub.js              Pure-JS EPUB 3 builder
    kindle.js            Webhook / Brevo email to Kindle, share & download
    words.js             Sort new words, custom words, word list (40 per page) and editor
    review.js            SM-2 review, practice-ahead, "Learned: graduate & pull next"
    settings.js          Advanced tab
    selftest.js          In-app audit (Advanced → Backups & tools → Run Self-Test)
    daily.js             Daily auto-delivery, headless entry point, GitHub workflow generator
    boot.js              Keyboard shortcuts and start-up
data/russian_10000.csv   The vocab sheet (9,197 rows, 9,106 unique words): headword, meaning, examples. Served as-is.
data/lemma_index.json    Every form of every sheet word → the word (pymorphy3; rebuilt by the lemma_index workflow)
tools/lemmatise.py       pymorphy3 lemmatiser: builds the index; JSON-lines server for the story job
tools/story_runner.mjs   GitHub story job: keeps the reader's buffer full (headless app + pymorphy3)
tools/daily_runner.mjs   GitHub daily Kindle delivery (headless app)
supabase/                Cloud backend: migrations/ (leximeter_docs table) and functions/leximeter-sync (the sync API)
index.html               GENERATED by "npm run build" from src/reader.html: the reader. Do not edit it.
settings.html            GENERATED by "npm run build" from src/settings.html: the full app. Do not edit it.
tools/build.mjs          Builds both pages: compiles src/ to ES5 for the Kindle, inlines everything, and fails if a page
                         calls an app function that none of its scripts define
tests/                   selftest.cjs (in-app audit), features.cjs (old-browser mode, queue, prompt flow),
                         e2e.cjs (bundled sheet + 10,000-word run with mocked OpenAI / Supabase / webhook),
                         stress.cjs (60 simulated days on the real sheet: event log replay, sync, two offline devices),
                         reader.cjs (the reader: taps, forms, auto-Known, pagination, sync with a conflict, old browser),
                         generator.cjs (the real story job with real pymorphy3; mocked cloud and OpenAI)
```

## Build and test

```bash
npm install          # Babel, core-js, esbuild, acorn, whatwg-fetch, Playwright (dev only)
pip install -r tools/requirements.txt   # pymorphy3 (for the lemmatiser and tests/generator.cjs)
npm run build        # src/ → index.html (reader) + settings.html (ES5 + polyfills, verified to parse as ES5)
npm test             # build + audit + features + reader + story job + 10k-word end-to-end + 60-day stress
```

**Always run `npm run build` and commit `index.html` and `settings.html` after you change `src/`.** The Kindle's experimental browser is an old WebKit that only runs ES5: no arrow functions, `let`/`const`, template strings, `async`, `Promise`, `fetch`, `Map` or `Set`. The build compiles the source with Babel and adds the polyfills it needs (core-js and whatwg-fetch). It fails if anything in the output is not ES5. During development you can open `src/settings.html` or `src/reader.html` directly in a modern browser.

## Your keys: encrypted key vault (works out of the box)

The GitHub token (also the cloud sync key), OpenAI key and Kindle webhook URL are built into the page in encrypted form: `ENCRYPTED_VAULT` in `src/js/vault.js`. The PIN is not in the repo. No export step is needed: push to `main`, wait for GitHub Pages, and the site works.

- **First visit on a device:** enter the PIN once in the yellow bar. That's all.
- **After that:** the device remembers the PIN, so a later push with new keys unlocks automatically.
- **Changing a key:**
  1. Open the site's browser console.
  2. Run `xorHexEncrypt(JSON.stringify({g: gistToken, k: openaiKey, w: webhookUrl}), PIN)`.
  3. Paste the result into the `ENCRYPTED_VAULT` string in `src/js/vault.js`.
  4. Run `npm run build` and push to `main`.
- **Lock Keys on This Device** (Advanced → Cloud sync & keys) removes the keys from that browser.
- **Keys and the cloud:** keys are never written to the cloud database.
- **Daily GitHub job:** it unlocks the vault with the `VAULT_PIN` repository secret.

## Cloud sync (Supabase)

Data lives in the Supabase project **RusReader** (ref `hwttvokywncjuohcwrcb`), table `leximeter_docs`. It holds three JSON documents: `data` (packed words, rules, daily state), `prompt`, and `reader` (the story buffer, finished stories, your "not this word" corrections). The row `backup_data_2026-12-11_pre_reader` is a copy of `data` taken before the reader was added; the app never reads it. The browser never talks to the database directly. It calls the edge function `leximeter-sync` (`supabase/functions/leximeter-sync/index.ts`):

- **Auth:** the app sends the GitHub token from the key vault in the `x-lexi-token` header. The function checks it against GitHub's `/user` and only accepts the owner's account (`amangargindia`). No new secret is needed on any device.
- **Conflicts:** every write is compare-and-set on the document's `updated_at`. If another device saved in between, the app gets a 409, re-reads, merges word by word and writes again.
- The table has RLS on with no policies, so the public API cannot read it. Only the function (service role) can.
- To change the function: edit the file, then deploy it with `verify_jwt` off (it does its own auth).

## Vocab sheet and vocab limit

- `data/russian_10000.csv` is the word list. Its columns are headword (with grammar, e.g. `слышать/у- (+a)`), meaning, examples (`Russian|English`), plus two unused columns.
- **First sync after a new sheet ships:** the first device to sync downloads the sheet and **replaces** the word list with it, keeping custom words. It then pushes the list. Every other device adopts that list instead of merging old words back in.
  - The word is the first form (`слышать`). The full headword goes in the `headword` field. The examples go in `exampleSentence`.
  - Repeated headwords (`ходить/с-`, `ходить/по-`) are merged into one word.
- **Rolling out a new sheet:** replace the file and bump `BUNDLED_VOCAB_VERSION` in `src/js/state.js`.
- **Settings sync one by one:** each synced setting (AI effort, story length, buffer size...) carries its own change time (`rulesTs`), so changing one setting on a device never pushes that device's older copy of the others.
- A CSV **Replace** import in Setup works the same way: it gives the list a new `vocabVersion`, and other devices adopt it.
- **Vocab limit** (Advanced → Learning rules, default 1,000; synced): only the top N words by rank are in play. Untouched `new` words ranked past N are parked: they are hidden from Sort, prompts, stats and the list. Words you have sorted, are learning or know always stay. Raise the limit as you progress, or pick "All".

## Data

Each word stores the columns in `WORD_FIELDS` (`src/js/state.js`), including:
- SRS state;
- story usage (`storyUses`, `storyHits`, `learnStoryUses`, `learnHits`, `storiesToLearn`, `daysToLearn`);
- priority rotation (`priorityCount`, `lastPriorityAt`);
- the Do Not Know queue time (`queuedAt`);
- the sheet's full headword (`headword`).

Words are stored:
- in localStorage;
- in Supabase (`leximeter_docs`, document `data`);
- in **Download CSV Backup**, which restores every column.

The old GitHub Gists are no longer used (the bundled sheet replaced the word list). Settings and words saved by the earlier single-file version are migrated automatically.

**Statuses:** `new` → `dont_know` (queued) → `learning` (up to the learning cap) → `known`, plus `ignored` (set in the reader for names and words that should never count). "Do Not Know" words move into Learning, oldest first, as soon as a slot frees up:
- on graduation;
- on load;
- before each story;
- after sync.

## Missing learning words (surgical repair)

After a generated story passes the length and grammar-note checks, the app counts each learning word in it, the same way the usage stats do. If any learning word was never used, it sends the model one follow-up: the numbered list of the story's sentences and the missing words. The model replies only with edits (`@@ REPLACE n` or `@@ INSERT AFTER n`, each followed by a sentence, `EN:` and `GR:`). It never sends the story back. The app applies the edits to its own copy, so every sentence the model did not name stays exactly as it was.

- Limits: at most 2 edits per missing word (8 in all) and at most 20% of the sentences replaced. A replacement must keep every learning word its sentence already had.
- The patch is kept only if fewer words are missing afterwards, no learning word disappears from the story, and the length and English-grammar-note checks still pass. Otherwise, or if the call fails or times out, the original story is used.
- It runs once per generated story, not on pasted stories. The status line shows "fixed N missing words (R replaced, I added)", and the story history keeps the model's patch after the original output.

## Off-list words (words outside your lists)

After each story the app checks which words it used that are not a learning word, a Known word or a free grammar word (`vocabcheck.js`):

1. **The code finds suspects.** Every word form in the story sentences is matched against your lists. Words capitalised in the middle of a sentence are treated as names.
2. **The model judges only the suspects.** In one small, low-effort call it gives each form's dictionary form and meaning (шёл → идти).
3. **The code verifies the answer.** A form counts as listed only if that dictionary form really is on your lists. It also needs the same first letter, or a known irregular pair (шёл/идти, людей/человек, лучше/хороший). A form counts as a name only if the story capitalised it. Anything that fails stays off-list.
4. **Judgements are remembered per form** (synced as `forms` in the data document), so each form is asked about once. They are re-checked against your lists every time, so a word becomes allowed the day you know it.

Results:
- **Status line:** shows off-list count and rate (and how many were not declared by the model).
- **Off-list words:** they appear with meanings as "+ word" chips (they're queued if already in your sheet, otherwise added as custom words). They're also listed under "Other Words in This Story" in the app and the EPUB.
- **Story history:** every story record keeps the check (`vocab_check`, `off_list_rate`).
- **Surgical repair:** undeclared off-list words are passed to it, which REPLACEs only those sentences. A patch that swaps one off-list word for another is rejected.

## Learning history and statistics

`progress.js` keeps three layers. The event log is the full record; the other two are kept for fast, offline use.

- **Event log** (Supabase `leximeter_word_events`): one row per review (grade, outcome, interval before/after, ease, lapses), per status change (from → to, and what caused it: sort, review, edit, story, queue, rules, undo, custom, offlist), per milestone (`mature`) and per added word.
  - Events wait in a local outbox (newest 3,000 kept) and are sent in batches on every sync. Retries are safe: the server ignores ids it already has.
  - **Download Full History** (Words → Progress) exports everything as JSON.
- **Milestones on each word** (synced, in the CSV backup):
  - `statusAt`: when the current status began;
  - `firstSeenAt`: first story it appeared in;
  - `firstKnownAt`: first day Known, kept if it is forgotten later;
  - `matureAt`: interval reached 21 days;
  - `lastLapseAt`, `maxInterval`, `relapses` (Known → Learning).
  - Together with the existing `createdAt`, `queuedAt`, `learningStartedAt`, `daysToLearn` and `storiesToLearn`, they give each word's timeline in the word editor.
- **Daily activity** (synced as `activity` in the data document): per device, per day: reviews, again, learned, started, sorted, stories, story words, delivered, off-list words, added.
  - Each device only raises its own counters, and devices merge by taking the maximum per device. Totals are therefore exact however devices sync.
  - Undo does not subtract from these counters.

**Words → Progress:**
- day streak and best streak (a day counts when you reviewed, sorted or made a story; daily deliveries alone don't);
- words learned (this week, 30 days, all time), known, mature;
- recall rate over 30 days and average days and stories to learn;
- off-list rate;
- the last 14 days, monthly totals, the hardest words (lapses, relapses, low ease) and recent milestones.

"Learned" means a word went through Learning to Known. Words sorted as already known are counted apart.

## Daily delivery while your devices are off

1. Kindle delivery is hidden on the settings page for now: set `KINDLE_UI = true` in `src/js/state.js` and build to show it. Then, under Advanced → Daily Auto-Delivery, switch it on and set the time (saved with your time zone and synced).
2. The committed workflow `.github/workflows/daily_kindle.yml` checks every 15 minutes and sends the story once it is due. It needs the `VAULT_PIN` secret (see Setup above).

The run skips itself if any device already delivered today's story.
