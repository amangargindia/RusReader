# About Rus Reader

The complete handbook of the RusReader project: what it is, how every part works, why it was built the way it was, and how to keep it running. It covers the website (the reader and the settings app), the story job, the cloud, the Kindle plugin, the build, the tests, and the ideas behind all of them.

<!-- toc -->

## 0. About this document

### 0.1 What this document is

This is the project's single long-form reference. It is written for three readers at once:

- **The owner**, reading on the Kindle or on GitHub, who wants to know what every button does and why it exists.
- **A future developer** (a person or an AI assistant) who has to change something and needs to know how the parts fit together before touching them.
- **The future owner of today's decisions**: many choices in RusReader look odd until you know the reason (ES5 output, links for every word, an outbox instead of direct writes, known words in "first known" order). Each reason is written down here so it is not lost.

It is deliberately long and deliberately structured. Every part of the application has its own numbered section, and every feature has its own subsection, so a change to one feature means updating one subsection.

### 0.2 Where it lives

| Copy | Path | Who reads it |
|---|---|---|
| Source (edit this one) | `docs/about-rus-reader.md` | GitHub, editors, AI assistants |
| Kindle copy (generated) | `kindle/rusreader.koplugin/about_rus_reader.html` | The KOReader plugin: RusReader tab → **About Rus Reader** |
| Web copy (same file) | `https://amangargindia.github.io/RusReader/kindle/rusreader.koplugin/about_rus_reader.html` | Any browser |

The HTML copy is produced by `npm run build` (`tools/build_kindle.mjs` calls `tools/about_doc.mjs`). Never edit the HTML by hand: the build overwrites it, and the test suite fails if it is out of date.

### 0.3 How the Kindle gets it

The HTML file is part of the plugin folder, so it travels with every plugin update: the plugin's **Check for updates** downloads it with the other files, checks its SHA-256 and MD5 like every other file, and installs it. When you tap **About Rus Reader** in the RusReader tab, the plugin copies the file to `koreader/rusreader/about_rus_reader.html` (outside the plugin folder, so KOReader's reading position and bookmarks for it survive the next update, which replaces the whole plugin folder) and opens it as a normal KOReader book. Headings become KOReader's table of contents; the contents list at the top links to every section.

### 0.4 How to keep it current

- Every change to a feature, a setting, a default, a file, a workflow, an endpoint or a design decision updates the matching subsection **in the same commit**.
- New features get a new subsection in the right part; never a loose note at the end.
- Section 26 (Changelog of this document) gets one line per update.
- Because the HTML copy is a plugin file, a changed document changes the plugin: bump `version` in `kindle/rusreader.koplugin/_meta.lua`, write `kindle/release_notes.txt`, run `npm run build`, commit the regenerated files.
- Facts that can drift (numbers, defaults, file names) are written exactly as the code has them, with the file that holds them, so they can be checked with a search.

### 0.5 Conventions used here

- `code` marks file names, functions, settings keys, storage keys and literal values.
- "The website" means the GitHub Pages site (`index.html` = the reader, `settings.html` = the full app). "The plugin" means the KOReader plugin on the Kindle. "The job" means the story job on GitHub Actions. "The cloud" means the Supabase project.
- Word statuses are written in lower case as the code stores them: `new`, `dont_know`, `learning`, `known`, `ignored`.
- Times are UTC unless stated. Dates are `YYYY-MM-DD`.

## 1. What RusReader is

### 1.1 In one paragraph

RusReader is a personal system for learning Russian by reading. An AI writes short graded stories that use the words you are learning, surrounded almost entirely by words you already know. You read them on a Kindle (in KOReader or in the Kindle's browser) or on any other device. Every Russian word can be tapped to see its meaning and to change its status. Your word list, statuses, flashcards, settings and stories sync between all your devices through a small cloud database. New stories are written ahead of time by a scheduled job, so reading never waits for the AI.

### 1.2 The learning idea

- **Comprehensible input.** You learn a language fastest from text you understand almost completely. RusReader aims for stories where about 95% of the words (the `readerTarget` setting, default 95) are words you know or are actively learning.
- **A few new words, many times.** Each story carries a small batch of *learning words* (default 5 new ones per story, at most `learningCap` = 10 learning at once) and uses each of them 5 to 13 times, in different forms, spread across the story. Every sentence is meant to contain at least one learning word, because you learn only from sentences that contain something new.
- **Known words keep coming back.** Each story also lists *priority known words* (default 35), rotated so that every known word is met again regularly.
- **Grammar comes with the text.** Every sentence has an English translation (`EN:`) and grammar notes (`GR:`) explaining the cases and verb forms in it, and every story ends with a Grammar Summary.
- **Status per dictionary word.** Russian is heavily inflected: *книга, книгу, книги, книгой* are one word to a learner. RusReader keeps one status per dictionary word (lemma) and uses the pymorphy3 morphological analyser to map every form in a story to its dictionary word.
- **Flashcards as a safety net.** Learning words also live in an SM-2 spaced-repetition deck. A learning word becomes known after `gradReps` (default 3) successful reviews on separate days, or immediately when you say you know it.
- **The order of a frequency list.** The word list is a 10,000-word Russian frequency list. Only the top `vocabLimit` words (default 1,000) are in play, so new words arrive in a sensible order.

### 1.3 Who it is for

RusReader is a single-user system built for one owner and their devices: a Kindle Paperwhite (12th generation, 2024) running KOReader, a phone, and a computer. There are no accounts and no sign-up. The cloud trusts exactly one GitHub account (the owner's), proven by the GitHub token inside the encrypted key vault. Several design choices (keys built into the page, one shared word list, one story buffer) only make sense because of this.

### 1.4 The pieces at a glance

| Piece | Where | What it does |
|---|---|---|
| Reader page | `index.html` (built from `src/reader.html`) | Opens the next story and lets you read it page by page, tapping words. Never calls the AI. |
| Settings app | `settings.html` (built from `src/settings.html`) | Stories, word list, sorting new words, flashcards, progress, every setting, keys, backups, the manual story builder. Can write a story directly with your OpenAI key. |
| Story job | `.github/workflows/daily_kindle.yml` + `tools/story_runner.mjs` | Runs the settings app headless in Chromium on GitHub Actions and keeps the reader's story buffer full. |
| Lemmatiser | `tools/lemmatise.py` (pymorphy3) | Maps every word form in a story to its dictionary word(s). Used by the job and to build `data/lemma_index.json`. |
| Cloud | Supabase project "RusReader" (ref `hwttvokywncjuohcwrcb`) | A few JSON documents (words, prompt, reader stories, Kindle outbox, logs, job progress) plus story-history and event tables. One edge function, `leximeter-sync`, is the only door. |
| 20-minute clock | pg_cron in Supabase → `tick` | Starts the story job when the buffer is low or the Kindle has unapplied changes. |
| Kindle plugin | `kindle/rusreader.koplugin/` (Lua) | The full reader inside KOReader: stories as books, tap and long-press popups, flashcards, library and tags, the website's settings, sync, "Make a story now" with live progress, self-update. |
| Vocab sheet | `data/russian_10000.csv` | The frequency list every word comes from. |

### 1.5 A day with RusReader

1. Morning: you open KOReader on the Kindle, tap **Continue reading** in the RusReader tab. The plugin syncs if Wi-Fi is on and opens the next unread story.
2. You read. A word you do not know: tap it. The popup shows its dictionary form and meaning; the word becomes *learning*. A word that was learning and that you now know: tap it again and choose Known.
3. At the end of the story: a list of the story's words, flashcard links (this story's words, all cards due today) and "Finished: open the next story".
4. A minute after your last change (if Wi-Fi is on) the plugin sends your changes to the cloud outbox. Within 20 minutes the cloud clock notices them and starts the story job, which applies them to the word list and writes new stories if fewer than `readerBuffer` (default 4) are ready.
5. On the phone at lunch: open the website. It syncs, shows the same word statuses, and the same unread stories.
6. In the evening on the computer: the settings app shows your progress, streak, flashcards due, and lets you tune anything. A change there reaches the Kindle at its next sync.

### 1.6 Names

- **RusReader** is the project and the product name (repository `amangargindia/RusReader`, the plugin's `fullname`).
- **LexiMeter** is the name of the earlier single-file app RusReader grew out of. It survives in identifiers that must not change because stored data depends on them: localStorage keys (`leximeter_*`), table names (`leximeter_docs`, `leximeter_stories`, ...), the edge function (`leximeter-sync`), the request header `x-lexi-token`, the EPUB file name `leximeter.epub`, the prompt cache key `leximeter-story-<lang>`.
- **About Rus Reader** is this document's title (with a space, as the owner named it). Its file name has no spaces (`about_rus_reader.html`) because the plugin updater only accepts file names made of letters, digits, `_`, `-`, `.` and `/`.

## 2. History and timeline

### 2.1 Origins: a single HTML file (late November 2026)

RusReader started as one self-contained HTML page ("Comprehensible Reader & SRS", later LexiMeter) uploaded to GitHub by hand, several versions on 2026-11-28. Everything lived in that page: the word list, a flashcard deck, the prompt builder, the API keys (hard-coded at first), Kindle email delivery via EPUB.

### 2.2 Modules, 10k words and the encrypted vault (2026-12-04)

In one day the page was split into modules under `src/`, the 10,000-word frequency list was added, the hard-coded secrets were removed and replaced by the encrypted key vault (unlocked by a PIN once per device), and the ES5 build for the Kindle browser was introduced. The same day:

- Cloud sync moved from GitHub Gists to **Supabase** (one JSON document per kind of data, compare-and-set writes).
- The daily Kindle delivery moved to a committed **GitHub workflow**, so it runs with the phone and Kindle off.
- A stale sync key started healing itself (reload from the vault on HTTP 401).
- The story prompt was rewritten with detailed case notes; a **story history database** was added.
- Every known word is sent with the prompt (the chosen count as a priority list, the rest as fallback).
- The **AI effort** slider (reasoning effort `none`..`max` for GPT-6 Luna), in-story glosses, 4+ repeats per learning word.
- **Surgical repair**: a story that forgot learning words gets only the broken sentences rewritten.
- **Off-list check**, learning history, milestones, streaks and the Stats page.
- **Prompt caching**: first with a stable prefix and 24-hour retention, then measured on the real API and redone with explicit breakpoints and a caching checkbox (see 8.5).
- **Proofread pass**: the model rereads each finished story and fixes only wrong blocks, at its own reasoning effort.

### 2.3 Learning-word density (2026-12-05)

Every sentence must now use a learning word; the repair pass reworks bare sentences when too many are bare; untagged forms of learning words get underlined anyway.

### 2.4 The reader front page (2026-12-11)

The site's front page became a reader: open the site and the next story is there, paginated for e-ink, every word tappable. Word forms map to dictionary words with **pymorphy3**. Stories are pre-generated into a buffer by the story job. The settings page was simplified into three tabs, and "Make a story now" was added to the reader. The Kindle feasibility study (KOReader plugin vs a standalone app) was written the same day.

### 2.5 The Kindle plugin (2026-12-11 → 2026-12-12)

| Version | Main change |
|---|---|
| 0.1 | Device test menu and the cloud update button: proves a plugin can update itself over Wi-Fi. |
| (starter) | Safe starter `main.lua`: a broken version can always be repaired over Wi-Fi. |
| 0.2 | The real reader in KOReader: stories as HTML books, every word a link, popups, sync. |
| 0.3 | Own top-menu tab, the website's settings, error codes, logs, speed work. |
| 0.4 | The cloud's own 20-minute clock (`tick`) and live job progress on the Kindle. |
| 0.5 | The story job reports small steps; the Kindle shows them. |
| 0.6.0 | "Make a story" re-attaches to a job already running instead of starting another. |
| 0.7.0 | Flashcards in the plugin and in every story; changes sent by themselves. |
| (cloud) | Read-only stats CSV endpoint for a Google Sheet. |
| 0.8.0 | Stories work when opened from the bookshelf; story library with dates, read/unread and tags; choosable story folder; flashcard modes. |
| 0.8.1 | Turning the page no longer marks words known (setting, off by default). |
| 0.9.0 | This document, opened from the RusReader tab (**About Rus Reader**). |

### 2.6 What stayed constant

Through all of this, three things never changed: the data lives in the browser first (and on the Kindle first) and syncs second; the keys never appear in plain text in the repository; and every push to `main` goes live at once through GitHub Pages.

## 3. Guiding principles and design decisions

Each decision below is stated, then its reason, then what it costs.

### 3.1 E-ink first

- **Decision:** every screen is designed for a Kindle Paperwhite first: black on white, no animation, big tap targets, pages instead of scrolling, underlines instead of colour (colour is off on a Kindle by default), few redraws.
- **Why:** reading happens on the Kindle. E-ink redraws are slow and ghost; scrolling is painful; colour does not exist.
- **Cost:** the website looks plain on a phone. An "E-Ink" toggle on the settings page switches the high-contrast style.

### 3.2 No framework, no CDN, plain scripts

- **Decision:** plain HTML, CSS and JavaScript. Every module is a classic script sharing globals; no bundler at runtime, no framework, no web fonts, no CDN.
- **Why:** the Kindle's experimental browser is old (Safari 5-era WebKit). A framework would not run there, a CDN can be blocked, and globals make the headless runners (which call app functions from Playwright) trivial.
- **Cost:** load order matters, and a page can call a function that is not loaded. The build guards against that (`checkGlobals`, see 20.3).

### 3.3 Write modern JavaScript, ship ES5

- **Decision:** the source is modern JavaScript; `npm run build` compiles it to ES5 with Babel and core-js polyfills, bundles a `fetch` polyfill, and verifies the output parses as ES5 with acorn.
- **Why:** the Kindle browser needs ES5; developers do not want to write it.
- **Cost:** a build step; the served `index.html` and `settings.html` are generated files and must never be edited by hand.

### 3.4 Works out of the box after a push

- **Decision:** the API keys ship inside the page, encrypted (`ENCRYPTED_VAULT` in `src/js/vault.js`). A device unlocks them once with the owner's PIN; devices that unlocked before unlock new vaults by themselves.
- **Why:** no export step, no manual key copying to every device, no server that holds the keys.
- **Cost:** the security of the keys rests on the PIN and the vault's key derivation (see 17). Never write the PIN or plain keys into the repository.

### 3.5 The reader never calls the AI

- **Decision:** the reader page (and the Kindle plugin) only read stories that already exist. "Make a story" asks the cloud to start the story job; it does not call OpenAI itself. The reader must never write the `prompt` document either.
- **Why:** reading must be instant and must work on a Kindle that cannot run a minutes-long AI call; the key and the expensive calls stay in one place (the job, or the settings page when you choose "Make a Story Now").
- **Cost:** a story you ask for on the Kindle takes a few minutes (GitHub job start + AI time).

### 3.6 Stories are made ahead of time

- **Decision:** a buffer of `readerBuffer` stories (default 4) is kept ready; the story job tops it up.
- **Why:** reading never waits.
- **Cost:** stories are written for the word statuses at the time they were made. A story made before you learned more words can be "too easy"; one made before a change in your settings uses the old settings. Stories also need the job's clocks to be healthy (see 16).

### 3.7 Status per dictionary word

- **Decision:** one status per dictionary word; every form in a story is mapped to its dictionary word by pymorphy3 ahead of time and stored in the story (`story.f`).
- **Why:** marking *книгу* known should make *книги* known; tapping a form should show the dictionary word and its meaning.
- **Cost:** ambiguous forms (*стали* = "became" or "steel" plural) need a choice. The story keeps the alternatives; "Not this word" lets you switch, and the fix is remembered for that form everywhere.

### 3.8 Offline first, outbox pattern

- **Decision:** every change is saved locally first (localStorage on the website, files on the Kindle) and sent later. The Kindle never edits the word list document directly: it appends events to its own outbox document (`kobox`), and the website or the job applies them.
- **Why:** the Kindle is offline most of the time and has a slow, unreliable connection; two devices writing one big document would conflict constantly. An append-only outbox with ids can be applied exactly once.
- **Cost:** a Kindle change reaches the word list only when some website instance or the job applies it (the 20-minute clock makes that automatic).

### 3.9 Merge, never overwrite

- **Decision:** the word list merges word by word (newer `updatedAt` wins, counters take the maximum, earliest first-dates win); settings merge one by one with their own timestamps (`rulesTs`); daily activity merges per device by maximum.
- **Why:** two devices edited offline should both keep their changes.
- **Cost:** merging code is the most delicate part of the project and is heavily tested (3-way merge self-test, 60-day stress test).

### 3.10 Cheap AI on purpose

- **Decision:** the default model is the cheapest good one (`gpt-6-luna`); prompts are ordered for caching; reasoning effort is a setting; output (≈80% of the cost) is kept short by the format.
- **Why:** a story costs about $0.004. Hundreds of stories a month should cost cents, not dollars.
- **Cost:** a cheap model makes more mistakes, which is why the pipeline has checks, repair and proofreading.

### 3.11 Code verifies, the model judges

- **Decision:** wherever possible, code checks the model's work (length, tags, learning-word use, lemmas, comprehension). Where judgment is needed (is this word really off-list? which sentences are wrong?), the model is asked, and code verifies its answer.
- **Why:** models are good at language and bad at counting.

### 3.12 Never lose a good story

- **Decision:** every repair or proofread pass is optional: if it fails, breaks something or makes the story worse, the story is kept as it was.
- **Why:** a slightly imperfect story is better than none, and every AI call costs money.

### 3.13 Every failure explains itself (Kindle)

- **Decision:** every error the plugin can show has a code (`RR-…`), a sentence saying what happened, and a sentence saying what to do; every failure is written to a log with timings that can be sent to the cloud.
- **Why:** debugging a Kindle remotely is otherwise impossible.

### 3.14 Plain language

- **Decision:** the interface speaks in plain words ("Make a story now", "Words I should know (%)", "Turning the page marks new words I didn't tap as Known"), not in internal terms.

### 3.15 Deterministic builds

- **Decision:** the build is deterministic: the same source always gives the same bytes (`index.html`, `settings.html`, the plugin manifest and zip, this document's HTML).
- **Why:** git shows a change only when something really changed; the plugin's update check compares versions and checksums.

### 3.16 Tests as the gate

- **Decision:** `npm test` (build, audit, features, reader, Kindle, story job with real pymorphy3, a 10k end-to-end run, a 60-day stress test) must pass before every push to `main`.
- **Why:** every push to `main` goes live immediately, for the website and for the next Kindle update check.

## 4. Architecture

### 4.1 Repository layout

```
RusReader/
|-- index.html, settings.html     GENERATED by npm run build (ES5, served by GitHub Pages). Never edit.
|-- .nojekyll                     Keeps Pages from dropping files that start with "_" (the plugin's _meta.lua).
|-- CLAUDE.md                     Standing instructions for AI assistants working on the repo.
|-- README.md                     Short overview and setup notes.
|-- package.json                  npm scripts (build, tests) and dev dependencies.
|-- src/
|   |-- reader.html               Source of the reader page (index.html).
|   |-- settings.html             Source of the full app (settings.html).
|   |-- css/app.css, reader.css   Styles (no web fonts, no CDN).
|   `-- js/*.js                   30 classic-script modules sharing globals (see 4.3).
|-- data/
|   |-- russian_10000.csv         The vocab sheet (frequency list).
|   `-- lemma_index.json          Every form of every sheet word → dictionary word (built by pymorphy3).
|-- kindle/
|   |-- rusreader.koplugin/       The KOReader plugin (Lua) + this document's HTML copy.
|   |-- manifest.json             GENERATED: version, files, sizes, SHA-256, MD5, release notes.
|   |-- rusreader.koplugin.zip    GENERATED: for the very first install.
|   |-- release_notes.txt         Shown by "Check for updates" (first 600 characters).
|   `-- README.md                 Install and use notes for the plugin.
|-- supabase/
|   |-- functions/leximeter-sync/ The one edge function (Deno, TypeScript).
|   `-- migrations/               Database schema, in order.
|-- tools/
|   |-- build.mjs                 Website build (ES5, polyfills, checks).
|   |-- build_kindle.mjs          Plugin build (vault, manifest, zip, this document).
|   |-- about_doc.mjs             Markdown → HTML for this document.
|   |-- story_runner.mjs          The story job (headless Chromium + the app).
|   |-- daily_runner.mjs          The old daily Kindle email delivery (headless).
|   |-- lemmatise.py              pymorphy3 lemmatiser (index mode and serve mode).
|   `-- requirements.txt          pymorphy3 pins.
|-- tests/                        Node test suites + Lua tests for the plugin (see 21).
|-- docs/
|   |-- about-rus-reader.md       This document.
|   |-- kindle-native-feasibility.md   KOReader plugin vs standalone app study.
|   `-- koreader-plugin-report.md      Earlier plugin report.
`-- .github/workflows/
    |-- daily_kindle.yml          The story job (and the old daily delivery).
    `-- lemma_index.yml           Rebuilds data/lemma_index.json when the sheet changes.
```

### 4.2 Two pages

- **The reader** (`index.html`, the site's front page). Opening the site shows the next story. It loads only the core modules (word model, merge, sync, events, lemma lookups, the reader store) and `readerstubs.js`. It is small and fast on a Kindle.
- **The settings app** (`settings.html`). Everything else: three tabs (Stories, Words, Advanced) and sub-pages (Sort, Flashcards, Progress, the manual story builder). It contains the whole generation pipeline and is also what the story job runs headless.

Both pages share one localStorage (same origin), so a change on one is seen by the other at once; both sync with the same cloud documents.

### 4.3 Modules

All modules are classic scripts (no `import`/`export`) that share globals. Load order is fixed in the page's HTML. Each starts with a header comment saying what it holds.

| Module | Lines (approx.) | What it holds |
|---|---|---|
| `state.js` | 270 | Constants, default settings (`DEFAULT_CFG`), the word schema (`WORD_FIELDS`), style-prompt history, the free grammar word list, shared runtime state. |
| `utils.js` | 165 | Ids, dates, escaping, toasts, clipboard, safe localStorage, a pure-JS UTF-8 codec (old Kindle WebKit has no TextEncoder). |
| `vault.js` | 300 | The encrypted key vault: decrypt with PIN, auto-unlock, lock, recover a rejected token. |
| `store.js` | 445 | Word model: normalising, compact pack/unpack, learning/graduation stamps, the Do Not Know queue, local load/save with migrations, `applyCardRating` (SM-2). |
| `merge.js` | 105 | Conflict-safe per-word merge for cloud sync and backup restore. |
| `csv.js` | 355 | CSV parsing (delimiter, header and column detection) for the vocab sheet; CSV backup export. |
| `sync.js` | 625 | Supabase sync: data, prompt, rules (per setting), bundled vocab, the Kindle outbox (`applyKindleBox`). |
| `ui.js` | 226 | Tabs (`switchTab`), header meter, E-Ink mode, `renderAllViews`. |
| `parse.js` | 280 | Parsing AI output: title, off-list line, RU / EN: / GR: blocks, Grammar Summary, repair blocks, quality checks. |
| `matching.js` | 307 | Russian inflection-aware matching (endings table) and verified per-word story usage. |
| `prompt.js` | 420 | The prompt: fixed rules, grammar-note rules, story settings, known-word ordering, batch planning (smart rotation), committing a plan. |
| `story.js` | 840 | Calling the model, prompt caching, quality checks, continuation, repair, proofread, the story view, the pasted-story flow. |
| `history.js` | 123 | Story history records and their outbox (Supabase tables). |
| `vocabcheck.js` | 291 | The off-list word check (code suspects → model judges → code verifies). |
| `progress.js` | 434 | Event log, milestones, daily activity, streaks, the Progress page. |
| `lemma.js` | 199 | Form → dictionary word lookups, per-word reader statuses, comprehension coverage. |
| `readerstore.js` | 279 | The reader's story buffer document: merge, mark done, tags, refill request. |
| `readergen.js` | 364 | Making reader stories (annotation, glossary, comprehension check), job progress, the Reader section of settings. |
| `readerstubs.js` | 33 | Reader-page stand-ins for settings-page UI functions. |
| `reader.js` | 596 | The reader page: pagination, taps, popup, words page, "Make a story". |
| `cover.js` | 213 | Kindle lock-screen cover (canvas JPEG) with the learning words (email delivery). |
| `epub.js` | 373 | Pure-JS EPUB 3 builder (zip, XHTML, glossary). |
| `kindle.js` | 197 | Email delivery to Kindle (webhook / Brevo), share and download. |
| `words.js` | 414 | Sort page, custom words, the word list and word editor. |
| `review.js` | 195 | Flashcards page (SM-2 scheduling, practice ahead, undo). |
| `settings.js` | 214 | Advanced tab: rules, AI provider, Kindle relay, cloud sync, vocab limit, reset. |
| `selftest.js` | 210 | The in-app self-test (Advanced → Backups & tools → Run Self-Test). |
| `daily.js` | 172 | The daily auto-delivery scheduler and the entry points the headless jobs call. |
| `boot.js` | 58 | Keyboard shortcuts and start-up. |

### 4.4 What each page loads

- **Reader:** `state, utils, vault, store, merge, csv, parse, matching, sync, history, vocabcheck, progress, lemma, readerstore, readerstubs, reader`.
- **Settings:** `state, utils, vault, store, merge, csv, sync, ui, parse, matching, prompt, story, history, vocabcheck, progress, lemma, readerstore, readergen, cover, epub, kindle, words, review, settings, selftest, daily, boot`.

The reader deliberately does not load `prompt.js`, `story.js` or `readergen.js`: it cannot call the AI even by mistake.

### 4.5 Reader stubs

Core modules call UI functions that exist only on the settings page (for example "re-render the word list"). `readerstubs.js` defines reader versions of them: some update the reader's own view, some do nothing, and a few throw, because they must never run on the reader (anything that would call the AI or write the `prompt` document). The build fails if a page calls an app function that none of its scripts define, so a new call from a core module forces a decision: load the module on the reader, or add a stub.

### 4.6 Runtime environments

The same JavaScript runs in four places:

1. **Modern browsers** (phone, computer).
2. **The Kindle's experimental browser** (old WebKit): ES5 output, polyfills, no TextEncoder, no flexbox assumptions, tap-friendly.
3. **Headless Chromium** on GitHub Actions (Playwright), driven by `tools/story_runner.mjs` and `tools/daily_runner.mjs`. The page detects this through globals the runner sets before load: `__LEXI_HEADLESS`, `__LEXI_OVERRIDES` (`__vaultPin`, `__runId`, `llmKey`), `__LEXI_NO_AUTOSYNC`, and a bridge function `__lexiLemmatise` that sends story text to the Python lemmatiser.
4. **Node tests** with Playwright and mocked networks.

The plugin is separate code (Lua) that mirrors the parts of the logic it needs (statuses, flashcards, settings, vault decryption) and is tested against the same expectations.

### 4.7 Hosting

GitHub Pages serves the repository root from `main`. Every push to `main` is live within a minute or two: the website for everyone, and the plugin files for the next "Check for updates". The `.nojekyll` file must stay; without it Pages runs Jekyll, which drops files beginning with `_` (the plugin's `_meta.lua`).

## 5. Data model

### 5.1 The word record

Every word in your list is one record with these fields (`WORD_FIELDS` in `src/js/state.js`):

| Field | Meaning |
|---|---|
| `id` | Stable id (from the sheet rank or generated for custom words). |
| `word` | The dictionary form used for matching (e.g. `слышать`). |
| `headword` | The dictionary form as written in the sheet (e.g. `слышать/у- (+a)`). |
| `meaning` | English meaning. |
| `pos` | Part of speech, when known. |
| `rank` | Frequency rank in the sheet (1 = most frequent). |
| `status` | `new`, `dont_know`, `learning`, `known` or `ignored` (5.2). |
| `source` | Where the word came from (sheet, custom, Kindle, ...). |
| `notes`, `exampleSentence` | Free notes; an example sentence (from the sheet or harvested from a story). |
| `tally` | Times the word appeared in a story you read (verified). |
| `reps`, `lapses`, `easeFactor`, `interval`, `nextReview`, `lastReviewed`, `reviewCount` | SM-2 flashcard state (11). |
| `lastSeen` | Last day the word was seen anywhere. |
| `createdAt`, `updatedAt` | Record times; `updatedAt` decides merges. |
| `graduatedAt` | Day it last became known. |
| `deleted` | Tombstone time (kept 30 days so deletions sync). |
| `priorityCount`, `lastPriorityAt` | Times sent as a priority known word, and when (smart rotation). |
| `storyUses`, `storyHits` | Times it was in a story's word lists / actually used. |
| `learnStoryUses`, `learnHits` | The same while it was a learning word. |
| `storyMisses` | Times it was a target but the story did not use it. |
| `lastStoryAt` | Last story it appeared in. |
| `learningStartedAt` | When it last became learning. |
| `storiesToLearn`, `daysToLearn` | How many stories and days it took to become known. |
| `queuedAt` | When it entered the Do Not Know queue (FIFO order). |
| `statusAt` | When the current status began. |
| `firstSeenAt` | First story it appeared in. |
| `firstKnownAt` | First day known (kept if forgotten again). Also orders the known-word list for prompt caching. |
| `matureAt` | First day its interval reached 21 days. |
| `lastLapseAt` | Last "Again". |
| `maxInterval` | Longest interval reached. |
| `relapses` | Times it fell from known back to learning. |

### 5.2 Statuses and how words move

```
new --(Sort: Do Not Know)--> dont_know --(a learning slot is free)--> learning
new --(tap in the reader)--> learning (front of the queue; at once if the cap has room)
new --(Sort: Known, or Known in a popup)--> known
learning --(gradReps Good answers on separate days, or "I know it now")--> known
known --("Again" on its card, if the cap has room)--> learning
any status --(Ignore)--> ignored
any status --(New in a popup)--> new
```

- **new**: in the sheet, within the vocab limit, not yet sorted.
- **dont_know**: sorted as unknown; waits in a first-in-first-out queue until a learning slot frees up.
- **learning**: in the current learning batch; used as a learning word in stories; on flashcards daily until graduated. At most `learningCap` (default 10).
- **known**: you know it; it is used freely in stories and reviewed with growing intervals.
- **ignored**: names, foreign words, things you never want to learn; counts as understood in comprehension.

### 5.3 Reader statuses

The reader shows four statuses, mapped from the five above:

| Reader shows | App statuses | Look |
|---|---|---|
| New | `new` (and words not in the list at all) | Dotted underline |
| Learning | `learning` and `dont_know` | Solid underline |
| Known | `known` | Plain text |
| Ignored | `ignored` | Plain text |

Tapping in the reader cycles **New → Learning → Known → New** (`READER_TAP_CYCLE`; an ignored word goes to New). Marking a word learning from the reader puts it at the *front* of the Do Not Know queue (`frontOfQueueIso` gives it a queue time just before the oldest queued word) and then refills the learning batch from the queue: if the learning cap has room it becomes `learning` at once, otherwise it is the next word to get a slot. Words you tap while reading are the ones your next stories should teach. A word that is not in your list at all is added as a custom word with the story's meaning (`setLemmaStatus` in `lemma.js`).

### 5.4 Settings (cfg)

Settings live in `cfg`, saved in localStorage (`leximeter_cfg_v12`) and, for synced keys, in the cloud with a timestamp per key. Main keys and defaults (`DEFAULT_CFG`):

| Key | Default | Synced | Meaning |
|---|---|---|---|
| `language` | `Russian` | yes | Target language (the prompt adapts; Russian has the richest support). |
| `learningCap` | 10 | yes | Words learning at once. |
| `gradReps` | 3 | yes | Reviews on separate days before a learning word is known. |
| `storyLengthWords` | 250 | yes | Russian words per story (titles, EN, GR do not count). |
| `promptNewCount` | 5 | yes | New (learning) words per story. |
| `promptKnownCount` | 35 | yes | Priority known words per story. |
| `promptTargetPct` | 7 | yes | Target share of learning-word tokens in the text (%). |
| `promptKnownMode` | `rotate` | yes | Which known words: rotate / lowest (fewest uses) / top (most frequent) / random. |
| `promptTopic` | empty | yes | Optional topic or style for the next stories. |
| `llmEffort` | `low` | yes | Reasoning effort for writing (`none`, `low`, `medium`, `high`, `xhigh`, `max`). |
| `proofread` | true | yes | Run the proofread pass. |
| `proofreadEffort` | `high` | yes | Reasoning effort of the proofread call. |
| `promptCaching` | true | yes | Explicit prompt caching (off = no cache writes or reads). |
| `vocabLimit` | 1000 | yes | Only the top N sheet words are in play (0 = all). |
| `readerBuffer` | 4 | yes | Stories kept ready. |
| `readerTarget` | 95 | yes | Comprehension a story needs (%). |
| `readerAutoKnown` | false | yes | Turning the page marks untapped new words known. |
| `customStylePrompt` | default style | yes (prompt doc) | Story style instructions. |
| `llmUrl`, `llmModel` | OpenAI Chat Completions, `gpt-6-luna` | no | AI endpoint and model. |
| `llmKey`, `gistToken`, `kindleWebhookUrl` | from the vault | never | Keys: filled in by the vault, never synced. |
| `eink` | true | no | High-contrast e-ink style on the settings page. |
| `sortHideMeanings` | true | no | Sort page hides meanings until revealed ("Anki Hide"). |
| `readerColor` | auto | no | Reader colour: auto (off on a Kindle), on, off. |
| `readerFont` | 0 (auto) | no | Reader text size in px. |
| `vocabVersion`, `bundledVocab` | empty | yes | Which word list version is in use (10.2). |
| `daily*`, `kindle*`, `brevo*`, `webhook*` | various | partly | The hidden Kindle email delivery (19). |

The Kindle plugin shows the same synced settings (its own table `Core.SETTINGS`), grouped as Story, Reader, Story fine-tuning and Learning rules. Its *display* defaults for `llmEffort` and `proofreadEffort` are both `medium`; they matter only before the first sync, after which the website's values are used.

### 5.5 Browser storage keys

| Key | Holds |
|---|---|
| `leximeter_cfg_v12` | Settings. |
| `leximeter_words_v5` | The word list (packed). |
| `leximeter_dirty_v5` | Words changed since the last sync. |
| `leximeter_prompt_dirty_v5` | Style prompt changed since the last sync. |
| `leximeter_reader_v1` | The reader document (stories, done, fixes, tags). |
| `leximeter_reader_dirty_v1` | Reader document changed since the last sync. |
| `leximeter_reader_pos_v1` | The open story and page. |
| `leximeter_refill_asked_v1` | When the reader last asked for a refill (throttle). |
| `leximeter_story_outbox_v1` | Story history records waiting for the cloud (max 40). |
| `leximeter_event_outbox_v1` | Word events waiting for the cloud (max 3,000). |
| `leximeter_activity_v1` | Daily activity counters. |
| `leximeter_device_id_v1` | This device's id (for per-device activity). |
| `leximeter_forms_v1` | Off-list judgments remembered per form. |
| `leximeter_kobox_applied_v1` | Kindle outbox event ids already applied (kept 120 days). |
| `leximeter_vault_sig_v4`, `leximeter_saved_pin_v4` | Vault signature and saved PIN for auto-unlock. |
| `lexi_llm_cache_params` | Which prompt-caching request shape the API accepted. |

Old keys from earlier versions (`_v4` … `_v11` settings) are migrated on load by `loadLocal` in `store.js`, renaming old setting names to new ones.

### 5.6 Packed word format and document schemas

- Words are stored packed: `{ v: 5, k: WORD_FIELDS, rows: [[...], ...] }`: one array of field names and one array of values per word. This keeps 10,000 words small enough for localStorage and the cloud.
- The cloud data document carries `schemaVersion: 6` (words, settings with per-key stamps, activity, deleted words for 30 days, vocab version).
- The prompt document carries `schemaVersion: 4`.
- The reader document carries its own `schema`.

### 5.7 The reader story

A reader story (in the `reader` document) is:

| Field | Meaning |
|---|---|
| `id` | `st-<time base36>-<random>`. |
| `createdAt` | When it was made. |
| `title` | Russian title. |
| `src` | How forms were mapped: `pymorphy3` (the job) or `index` (the browser, from `lemma_index.json`). |
| `s` | Sentences: `[{ ru, en, gr }]`. |
| `f` | Forms: `{ form: [lemma, ...alternatives] }`. |
| `n` | Name forms (people, places): count as known. |
| `g` | Glossary: `{ lemma: meaning }` for dictionary words not in your list. |
| `learn` | Ids of the learning words it was written for. |
| `sum` | Grammar Summary lines. |
| `cov` | Comprehension when it was made. |
| `rev` | Last re-annotation time. |

The document also holds `done` (story id → time finished), `fix` (form → chosen dictionary word, from "Not this word"), and `tags` (story id → tags, set on the Kindle).

### 5.8 Story history and events

- **Story history** (Supabase `leximeter_stories` + `leximeter_story_words`): every story ever made, with its prompt, settings, usage, cost, off-list rate, and links to the words it used (roles learning / known / other).
- **Word events** (Supabase `leximeter_word_events`): one row per status change or review: who (device), what (word), when, from → to. Any statistic can be rebuilt from them.

## 6. The reader (website front page)

### 6.1 Purpose

Open the site and read. The reader (`index.html`, source `src/reader.html` + `src/js/reader.js` + `src/css/reader.css`) shows the story you were reading (at the page you left) or the oldest unread story. It works the same on a Kindle browser, a phone and a computer, and it never calls the AI.

### 6.2 Screen layout

- **Top bar**: a progress line ("1,234 known · 10 learning · 3 more stories ready") and a **Settings** link.
- **PIN card** (only when this device has not unlocked the vault yet): type the PIN once; stories load after that.
- **Story area**: the title (first page only) and the current page of sentences.
- **Popup**: the word popup, placed under the tapped word, or above it if there is no room below.
- **Navigation bar**: ‹ (previous page), the page number, **Next ›**.
- **Error banner**: a JavaScript error is shown at the top (tap to hide) instead of failing silently, which matters on a Kindle with no console.

### 6.3 Pagination (no scrolling)

E-ink screens are bad at scrolling, so the reader shows pages. Sentences are grouped into paragraphs of three (`READER_PARA_SENTENCES`). To find where a page ends, the reader renders text into an invisible measuring box (`rdMeasure`) with the same width and style as the real page and adds sentences until the next one would not fit the available height (`paginateStory`, `availableHeight`; the first page has less room because of the title). The page layout is cached by a key made of the screen size and font (`layoutKey`), and rebuilt when the window is resized (after a 400 ms pause) or the text size changes. If a page still overflows after rendering (fonts loaded late, rounding), `trimOverflow` moves the last sentences to the next page.

### 6.4 Tapping words

Every Russian word is a `<span>` with its form (`data-f`) and its sentence number (`data-s`).

- **First tap on a word**: the popup opens. If the word was **New**, it becomes **Learning** (looking a word up means you do not know it yet).
- **Tapping the same word again** (while its popup is open) cycles: Learning → Known → New (`READER_TAP_CYCLE`).
- **Tapping anywhere else** closes the popup.
- The underline of every form of that dictionary word on the page updates at once (`refreshPageStatuses`).

### 6.5 The popup

- The dictionary word in bold, the tapped form in brackets if different, and a close button (×).
- The meaning: from your word list, else from the story's own glossary (`story.g`), else "no translation yet".
- Four buttons: **New**, **Learning**, **Known**, **Ignore** (the current status is highlighted).
- **Not this word?** followed by the other possible dictionary words for an ambiguous form. Choosing one records a fix (`setReaderFix`) that applies to that form in every story, on every device (synced in the reader document's `fix` map).
- **Translate the sentence**: shows the sentence's English translation and grammar notes.

### 6.6 Turning the page

- **Next ›**, a right-arrow or Page Down key moves forward; **‹**, left-arrow or Page Up moves back; Escape closes the popup.
- If **Turning the page marks new words I didn't tap as Known** is on (`readerAutoKnown`, off by default since 2026-12-12), every word on the page you are leaving that is still New and that you did not touch becomes Known (LingQ-style). It was turned off by default because it marked words known that the reader had simply not noticed; now a word is Known only when you say so (popup or flashcards).

### 6.7 The end of a story

The last page is the **Words in this story** page: the story's learning words with meanings, the words still new to you, and up to six Grammar Summary lines. **Next ›** on it finishes the story: it is marked done (`markReaderStoryDone`), the next unread story opens, the reader syncs, and if fewer than `readerBuffer` stories are left it asks for more (`requestStoryRefill`).

### 6.8 No story ready

When the buffer is empty the reader says so and offers:

- **Make a story now**: asks the cloud to start the story job (6.9).
- A link to write one on this device in Settings (shown if asking failed).
- The finished stories still kept (the last three) to read again.

### 6.9 Make a story now (reader)

1. The reader calls `requestStoryRefill(true)`: first through the edge function's `refill` endpoint (which can use a server-side token allowed to start GitHub Actions), then, if the function is unreachable or old, straight to GitHub's workflow-dispatch API with the vault token.
2. If GitHub accepted, the reader shows "Your story is being written" and checks every 30 seconds (`RD_WAIT_EVERY_MS`) for up to 15 minutes (`RD_WAIT_MS`), syncing the reader document each time; the new story opens as soon as it arrives.
3. If GitHub refused, the message says why in words (for example a 403: the token may not start Actions; add a `GITHUB_DISPATCH_TOKEN` secret to the Supabase function).
4. Automatic refill requests (not forced) are throttled to one every 10 minutes per device (`leximeter_refill_asked_v1`).

### 6.10 Look and size

- **Colour**: auto (off on a Kindle, where underlines carry the status), on, or off; set in Settings → Stories → Reader; this device only.
- **Text size**: auto, small, medium, large, extra large; this device only.
- The Kindle is detected from the user agent (`readerIsKindle`).

### 6.11 Sync on the reader

On load the reader reads local data first (instant), opens the story, then syncs (`readerStartupSync` → `startupAutoSync`) and refreshes. Changes are saved locally at once (the word list after a 1.2-second pause, flushed when the page is hidden or closed) and synced automatically about 20 seconds after the last change. If a sync re-annotated the open story, the reader swaps in the new copy without losing the page.

### 6.12 What the reader never does

It never calls an AI API, never writes the `prompt` document, never builds prompts, never deletes stories. These are enforced by not loading the modules that could (4.4) and by stubs that throw (4.5).

## 7. The settings app

### 7.1 Header

- **Settings** title and the sync status.
- **E-Ink** toggle: high-contrast black-and-white style (on by default).
- **Sync**: sync everything now.
- **Encrypted Key Vault Locked** banner (until unlocked): "Enter PIN once on this device to unlock Cloud Sync, OpenAI & Webhook" and **Unlock**.
- Three tabs: **Stories**, **Words**, **Advanced**. Sub-pages open in place of a tab with a "‹ back" link (`switchTab`). The address can open a tab directly: `settings.html#words`, `#setup`, `#prompt`, `#sort`, `#review`, `#stats`; plain `settings.html` opens Stories.
- A progress overlay ("Writing a story with translations and grammar notes (a few minutes)...") with **Cancel** while a story is being written on this device.

### 7.2 Stories tab

**Stories ready to read**

- **Open the reader**.
- **Make a Story Now**: writes one story on this device with your OpenAI key (a few minutes; keep the page open). It goes through the full pipeline (8) and is added to the reader buffer if it reaches the comprehension target.
- **Ask GitHub to Make Stories**: starts the story job (like the reader's button).
- A note explaining that GitHub also tops up the stories by itself and when you finish one.

**Each story**

- **New words per story** (`promptNewCount`).
- **Russian words (excl. EN/GR)** (`storyLengthWords`).
- **Topic or style (optional)** (`promptTopic`).
- **AI effort** (`llmEffort`): None (cheapest), Low, Medium, High, Extra high, Max (most expensive).
- **Proofread effort** (`proofreadEffort`) and **Proofread each story** (`proofread`).
- Choices are saved and used on every device, including the GitHub job.

**Reader**

- **Stories kept ready** (`readerBuffer`: 1–6, 8 or 10). Below the reader settings, a status box lists the ready stories with their word counts and how much of each you know, and the size of the word-form list.
- **Words I should know (%)** (`readerTarget`).
- **Text size** and **Colour** (this device only).
- **Turning the page marks new words I didn't tap as Known** (`readerAutoKnown`).

### 7.3 Words tab

**Core Comprehension Meter**: the share of the sheet's words in play (custom words excluded) that you know, with a bar split into known, learning and queued, and counters: Known, Learning (with the cap, e.g. 7/10), Queue (Do Not Know), New, SRS Due (`updateHeaderAndStats` in `ui.js`).

**Buttons to sub-pages**: **Sort New Words**, **Flashcards**, **Progress**.

**Word List**: every word, 40 per page, tap any word to edit or delete it. Filters: All, Learning, Do Not Know, Known, New, Ignored, Custom, Leeches (3+ lapses), Used in stories (most first), Never used in a story. The word editor changes the word, meaning, status (New, Do Not Know, Learning, Known, Ignored (names)), notes, and shows the word's milestones; **Delete** removes it from the list and the cloud (a tombstone syncs the deletion).

**Add a word of your own**: word, meaning, and a status: Learning (queued if full), New, Known.

### 7.4 Sort page

One new word at a time, in frequency order, meaning hidden until revealed ("Anki Hide: On"; tap or press Space). Three choices:

- **Unknown (1)**: keep it New (skip for now).
- **Do Not Know (2)**: queue it; it moves to Learning when a slot frees.
- **Known (3)**: mark known (skips straight to spaced review).

**Undo** (or `z`) reverses the last decision. A counter shows how many are left.

### 7.5 Flashcards page

Filters: **All Due**, **Learning**, **Known**; **Ahead Mode** (practice ahead) toggle; **Undo**. The card shows the word; **Show Answer** (Space) shows the meaning and example; then **Again (1)** (end of queue), **Good (2)** (tomorrow or the next interval), **Learned (3)** (graduate and pull the next queued word). When everything is done: "All caught up", with **Practice Ahead**. Rules in section 11.

### 7.6 Progress page

Tiles: day streak, best streak, learned (this week, 30 days), known (mature, already known), learning (queued), recall over 30 days, average days and stories to learn a word, off-list words share. Tables and lists: last 14 days (reviews, again, learned, stories), hardest words (lapses and relapses), recent milestones, by month. **Download Full History (JSON)** exports the statistics, every word's milestones and, when online, the full event history. Details in section 12.

### 7.7 Advanced tab

"Settings you rarely need. Tap a section to open it."

**Story fine-tuning**

- Known words to repeat per story (`promptKnownCount`).
- New-word share of the story (%) (`promptTargetPct`).
- Which known words to repeat: Smart rotate (least recently used first), Fewest times read first, Most frequent words first, Random (`promptKnownMode`).
- Prompt caching checkbox (`promptCaching`).

**Story style instructions**: the editable style and storytelling instructions (part of the cached system prompt), stored in the cloud's `prompt` document and synced to every device; **Reset default**, **Save & Sync Prompt**. Below it, **View Fixed Uneditable Rules**: a read-only preview of the fixed rules the app needs to parse the output (8.3).

**Learning rules & word list size**: Language (Russian, Spanish, French, German, Italian, Portuguese, Ukrainian, Polish, Japanese, Korean, Chinese, Arabic: the prompt adapts, Russian has the full grammar-note and lemma support); Learning Cap; Days to Known (`gradReps`); Vocab Limit with presets 500, 1,000, 2,000, 3,000, 5,000, All, and **Apply**; **Save & Sync Rules**; **Reset Local** (reset this device's cache to starter demo words, with confirmation).

**AI connection**: used by "Make a Story Now" (the reader never calls the AI). Provider presets: OpenAI (GPT-6 Luna), Groq (Llama 3.3), OpenRouter, Together AI; Model; Chat Completions API URL; API key (filled in by the PIN vault; **Show**); **Save AI Settings**.

**Cloud sync & keys**: status; sync key (the GitHub token, filled in by the vault); **Save & Sync**; **Sync Stories** (sync the reader's story document now); the vault status and **Lock Keys on This Device**.

**Backups & tools**:

- **Download Word List Backup (CSV)**.
- **Story History (JSON)**: every story from the cloud history.
- **Progress History (JSON)**.
- **Manual Story Builder** (7.8).
- **Check Word-Form List**: loads `data/lemma_index.json` and reports how many words and forms it holds (or that it is missing).
- **Run Self-Test**: the in-app audit (21.9).

**Email to Kindle** and **Daily Auto-Delivery to Kindle**: hidden (section 19).

### 7.8 Manual story builder

A sub-page for making a story by hand or with any chatbot. It uses the Stories tab's settings and shows the free learning slots.

- **Use 3 New Words**: sets new words per story to 3 (a safe batch size).
- **Write a Story Here**: run the pipeline on this device and show the result below (not added to the reader).
- **Build Prompt Only (copy into ChatGPT / Claude)**: produce the full prompt to paste elsewhere; **Copy Prompt**, **Copy Words**, **Mark Plan Read** (commit the plan's rotation as if the story was read).
- **Rebuild Prompt** (a different story with the same word batch) and **Retry AI Story**.
- **Attach DB vocab (Learning + Known)** with a preview.
- **Generated Story** view: Copy, Share, .epub, Email Kindle; the flagged off-list words (tap to add as custom words); the Active Learning Batch.
- **Paste the AI story here → count the words as used**, then **Use Pasted Story**: parses a story written elsewhere and counts its words as used, so the rotation and tallies stay right.

### 7.9 Keyboard shortcuts

- Sort page: Space reveals the meaning; `1` Unknown, `2` Do Not Know, `3` Known; `z` undo.
- Flashcards: Space shows the answer; then `1` Again, `2` Good, `3` Learned; `z` undo.
- Shortcuts are ignored while typing in an input, and with Ctrl/Alt/Cmd held.

### 7.10 Start-up

On load the page reads local data, applies E-Ink mode, fills the settings form, checks the vault, opens the tab from the address, updates the header, syncs (`startupAutoSync`), and checks the daily delivery every 30 seconds and when the page becomes visible again. If `KINDLE_UI` is true, elements with class `kindle-only` are shown.

## 8. Story generation pipeline

### 8.1 Overview

One function writes every story, wherever it runs: `generateStoryDirect` in `src/js/story.js`. The settings page's "Make a Story Now", the manual builder's "Write a Story Here", the old daily delivery and the GitHub story job all call it; reader stories add a verification hook (`opts.verifyStory`). The steps:

1. **Plan** the session: choose learning words and priority known words (`planPromptSession`, 8.2).
2. **Build the prompt** in three cacheable parts (8.3).
3. **Call the model** (8.4) with prompt caching (8.5).
4. **Check quality**: length and English grammar notes (8.6); **continue** a short but good story (8.7) or **retry** with specific fixes (8.8), up to 2 times.
5. **Off-list check**: find words outside your lists (8.9).
6. **Surgical repair**: fix missing learning words, undeclared off-list words and sentences without a learning word (8.10).
7. **Proofread**: the model rereads the story as an editor and fixes only wrong blocks (8.11).
8. **Underline untagged forms** of learning words (8.12).
9. **Verify** (reader stories): lemmatise and check comprehension (8.13, 9).
10. **Commit**: update rotation, tallies, usage counts and history (8.14).
11. Show the story, record its cost (8.15), sync.

If anything before step 10 fails, nothing is counted: no tally, rotation or status changes ("tallies unchanged"). Each step reports a human-readable stage (`jobStage`) that the Kindle shows while the job runs.

### 8.2 Planning the session

`planPromptSession` (`prompt.js`) decides what goes into the story:

- **Learning words.** First, queued Do Not Know words fill free learning slots (`refillLearningQueueFromDontKnow`). Then brand-new words, in frequency order, are promoted to fill up to `promptNewCount` new words, but never past `learningCap`. All current learning words go into the story. If the cap is full the story reuses the current learning words ("Learning cap reached ... Graduate words in Review to unlock new ones").
- **Priority known words** (`promptKnownCount`, default 35), by `promptKnownMode`:
  - `rotate` (Smart rotate, default): fewest times sent as priority first, then least recently, random tie-break. Every known word gets its turn before any repeats.
  - `lowest`: fewest times read (`tally`) first.
  - `top`: most frequent (lowest rank) first.
  - `random`.
- **Every known word** also goes along (in a cached part), so the model never has to reach for a word you do not know.
- **Beginner scaffold.** With fewer than 25 known words the rules switch: build the story from the learning and known words connected with the simplest A1 words, and no free grammar word list.
- **Reuse.** "Rebuild Prompt" / "Retry AI Story" reuse the last batch (`reuseLastBatch`).

### 8.3 The prompt

The request has three messages, ordered from "never changes" to "changes every story", each ending in an explicit cache breakpoint:

**System part 1 (fixed):** the role ("an experienced Russian teacher who writes graded readers ..."), the task, the **FIXED RULES**, the **FREE GRAMMAR WORDS** list (`RU_GRAMMAR_WORDS` in `state.js`: pronouns, prepositions, conjunctions, particles, common auxiliaries, which may be used freely in all forms, untagged), and the **story style** instructions (your editable style prompt). Nothing in it may contain per-story numbers or text.

**System part 2 (known words):** every known word, in the order each first became known (`knownWordsInCacheOrder`: `firstKnownAt`, then rank, then spelling). A newly known word lands at the end, so the cached prefix before it survives; the order is the same on every device.

**User message (this story):** the topic, **STORY SETTINGS** (length and the accepted range, how many times to use each learning word, coverage), the **LEARNING WORDS** with part of speech and meaning, and the **PRIORITY KNOWN WORDS**.

The FIXED RULES (`buildStaticRulesText`), in short:

1. **Length**: the number of Russian words given under STORY SETTINGS, counting only the Russian sentence lines; models undercount, so aim for the range given (112–128% of the length); fewer than 90% is rejected.
2. **Learning words**: use every learning word as often as STORY SETTINGS says, in the meaning given, spread across the story, in different forms; every sentence must contain at least one learning word, many two.
3. **Vocabulary**: every noun, verb, adjective and adverb must be a learning word or a known word (mainly the priority ones); besides those only the free grammar words. (Beginner version: connect with the simplest A1 words.)
4. **Inflection**: any listed word may be inflected freely, including its aspect partner.
5. **Tagging**: wrap every occurrence of a learning word in `[[double brackets]]`, only inside Russian lines; never tag known words; no bold.
6. **Format**: `# Title`, then one block per sentence: the Russian line, `EN: translation`, `GR: grammar notes`, blocks separated by one blank line; each dialogue line its own block.
7. **Grammar notes**, strictly in English: for Russian, every noun, pronoun and adjective not in the nominative (case, number, why this case, declension type and ending), notable nominatives, every verb (tense, person, aspect and why, aspect pair, conjugation, motion verbs), spelling rules and mobile vowels; with a worked example; "if unsure, describe more simply rather than guess". (Other languages get a generic version.)
8. **Grammar Summary**: after the last block, `## Grammar Summary` with 4–8 lines, one per case used plus verb aspect, each with why it appeared, 2–3 quoted examples and the endings seen.
9. **Nothing else**: no glossary (the app attaches one); only if an off-list word was used, a final line `Off-list words: word1, word2`.

**How often each learning word** (`learningRepeatRange`): the larger of "density" (about 1.5 learning-word tags per 8-word sentence, shared among the learning words) and "percentage" (`promptTargetPct` of the story length, shared), clamped to at least 5 and at most 10, with 3 more allowed (so 5–8 up to 10–13).

**Style prompt history.** The default style prompt has changed over time; older saved versions (`LEGACY`, `PREVIOUS`, `PREVIOUS_CUSTOM`) are recognised and upgraded automatically (`upgradeLegacyStylePrompt`), so a device with an old default does not keep sending it.

### 8.4 Calling the model

- **API**: OpenAI-compatible Chat Completions (`cfg.llmUrl`, default `https://api.openai.com/v1/chat/completions`), model `cfg.llmModel` (default `gpt-6-luna`). Provider presets exist for Groq, OpenRouter and Together AI.
- **Reasoning effort**: `reasoning_effort` = `llmEffort` (writing) or `proofreadEffort` (proofreading): `none`, `low`, `medium`, `high`, `xhigh`, `max`. The old value `minimal` is read as `none`.
- **Timeouts** per effort (`LLM_EFFORT_TIMEOUT_S`): none 120 s, low 180 s, medium 300 s, high 480 s, xhigh 720 s, max 900 s; the proofread effort's time is added on top when proofreading is on. A timeout aborts the request: "Request cancelled or timed out ... Try a lower AI effort."
- **Cancel**: the overlay's Cancel aborts the current request; nothing is counted.
- **Nudges**: a retry adds a short instruction at the very end of the request (after all cached parts), for example the reader's "use only known words" nudge after a story missed its comprehension target.
- **Follow-ups** (continuation, repair, proofread) are sent after the cached messages, so they read the cache and are never written to it.

### 8.5 Prompt caching

Measured on the real API (gpt-6-luna, Chat Completions, 2026-12-04, `npm run test:real`):

- A cached prefix is found again **only at a breakpoint**, never part-way. Implicit mode puts the only breakpoint at the end of the request, so it cached almost nothing across stories.
- `prompt_cache_options: { mode: "explicit" }` with `prompt_cache_breakpoint` on text blocks **works** on Chat Completions.
- The cache lives **30 minutes**; ttl `"12h"` is refused on Chat Completions; `prompt_cache_retention: "24h"` is accepted but does nothing extra.
- Explicit mode **without** breakpoints writes and reads nothing (that is how "caching off" is implemented).
- Prices per 1M tokens (gpt-6-luna): input $0.10, cached input $0.01, cache write $0.125, output $0.50. Output is about 80% of a story's cost.

How the app uses it (`shapeLlmRequest`, `postChatCompletion`):

| Mode | When | Request |
|---|---|---|
| `explicit` | Caching on (default) | Each cached message becomes text blocks with `prompt_cache_breakpoint: { mode: "explicit" }`; `prompt_cache_options.mode = "explicit"`; `prompt_cache_key = "leximeter-story-<language>"`. |
| `off` | Setup checkbox unticked | Explicit mode, no breakpoints: no cache writes or reads. |
| `plain` | Other providers, or a model that refused the parameters once | A plain request (remembered per model in `lexi_llm_cache_params`). |

What it buys: a graduation (a new known word) misses only part 2; a new story misses only the user message; retries, continuations, repairs and the proofread read all three parts. The token tally shows "80% of input cached" style figures per story.

### 8.6 Quality checks

`checkInterlinearQuality` (`parse.js`):

- **Length**: counts Russian words in the Russian sentence lines only. Below 90% of the requested length (`LENGTH_TOLERANCE_MIN = 0.9`) is "too short".
- **GR not English**: if the GR lines contain more Cyrillic (or other non-Latin) letters than Latin letters, the notes were written in Russian.

### 8.7 Continuation

A story that is too short but otherwise good (English notes, at least 45% of the length) is **continued** rather than thrown away: the model gets its own story back and is asked to continue the same story with a new scene of at least the missing words plus 12% (minimum 80). The continuation is merged (`mergeStoryWithContinuation`) and kept only if it is longer and still has English notes.

### 8.8 Retries with fixes

Otherwise the story is rewritten with specific fixes appended ("Every GR: note MUST be written strictly in English ...", "Your previous draft only had N words — short by M ..."). A retry replaces the draft if it passes everything, fixes the language, or is longer with the same language. After 2 attempts a story still too short or with Russian notes is rejected ("tallies unchanged. Try again.").

### 8.9 Off-list check

`checkStoryVocabulary` (`vocabcheck.js`) answers: which words in the story are outside the lists the model was given?

1. **Code finds suspects**: every word form in the Russian lines that is not a form of a learning word, a known word or a free grammar word (stem matching with Russian endings, 8.17). Exhaustive, but a stem matcher cannot link irregular forms (*шёл → идти*).
2. **The model judges the suspects only** (up to 60 forms, `ADJUDICATE_MAX_FORMS`): for each, its dictionary form and meaning.
3. **Code verifies the judgment**: the claimed dictionary form must be plausible for the form (`plausibleLemmaFor`, with a table of irregular stems `RU_SUPPLETIVE` such as *шёл → идти, людей → человек, лучше → хороший, возьму → взять, мне → я*; otherwise the form and the dictionary word must start with the same letter, also after a verb prefix: *пошёл → пойти*). This stops the judge from clearing an off-list word by naming an unrelated listed word. A form whose dictionary word is in your lists is cleared; the rest are off-list.
4. **Remembered**: every judgment is stored per form (`leximeter_forms_v1`, synced in the data document as `forms`), so the same form is never judged twice.

The result: off-list words (declared by the model in its `Off-list words:` line, or undeclared), and an off-list rate (% of story words), stored with the story history and shown on the Progress page.

### 8.10 Surgical repair

`repairStory` (`story.js`) fixes three problems in one pass:

- learning words the story **never used**;
- sentences with **undeclared off-list words** (most off-list words first);
- sentences with **no learning word** ("bare"), when more than 10% of the story is bare (`REPAIR_BARE_SHARE`).

The model gets the numbered list of sentences and replies only with `@@ REPLACE n` and `@@ INSERT AFTER n` blocks (each a full 3-line block). The app applies them to its own copy, so every block the model did not name stays exactly as it was. Caps: at most 20% of the blocks replaced for off-list fixes (minimum 1), plus up to 30% for bare sentences; at most 20 edits in total (two per missing word plus one per sentence to fix). A REPLACE must keep every learning word its block already had.

The patched story is **kept only if** it fixes something, loses no learning word the story used, still passes the length and GR checks, and adds at most one new off-list word per missing word fixed (one per four for density fixes). Otherwise the original stays. The result line says what was fixed ("fixed 2 missing words + 1 off-list word (3 replaced, 1 added)").

### 8.11 Proofread

`proofreadStory` (`story.js`), when `proofread` is on, at `proofreadEffort` (default high on the website):

- The model rereads the finished story as an editor and fixes only what is wrong (wrong translations, wrong grammar notes, unnatural Russian, errors in the summary). The ask is deliberately general: a list of specific mistakes only covers mistakes someone has already seen.
- It replies with `@@ REPLACE n` blocks and optionally `@@ SUMMARY` for the Grammar Summary.
- The app applies them one block for one block, and **undoes** any fix that brings in a word outside the lists that the original block did not have, or that would leave a learning word with fewer than 3 uses (`PROOFREAD_MIN_USES`), or fewer than before if it had fewer.
- Measured when it was added (2026-12-04): proofreading costs about a quarter more per story.

### 8.12 Untagged learning-word forms

Models sometimes forget to tag a form (*по* in *по улице*). `autoTagLearningWords` adds the missing `[[...]]` tags for forms of the story's learning words, so they are underlined anyway.

### 8.13 Verification hook (reader stories)

Reader stories pass `opts.verifyStory`. It lemmatises the story (pymorphy3 in the job, the lemma index in a browser), computes comprehension (9.5) and returns not-OK if it is below `readerTarget`. A not-OK story throws before committing, so nothing is counted, and the caller regenerates (9.6).

### 8.14 Committing

`commitPromptPlan` (`prompt.js`) and `recordStoryUsage` (`matching.js`):

- Marks every known word that was **sent** as priority (`priorityCount`, `lastPriorityAt`: drives smart rotate).
- Counts verified usage per word: `storyUses`, `storyHits`, `learnStoryUses`, `learnHits`, `storyMisses`, `tally`, `lastStoryAt`, `firstSeenAt`.
- Harvests example sentences for the learning words from the story (`harvestContextSentences`).
- Records the story history (`recordStoryHistory` → outbox → Supabase), with prompt, model, topic, requested length, word lists, off-list words, usage, vocab check, word count.
- Bumps today's activity counters (`stories`, `storyWords`, `offList`).
- Schedules a sync 1.5 s later.

### 8.15 Usage and cost

Every call in a run (draft, continuation, retries, judge, repair, proofread) adds to one usage tally: calls, prompt tokens, cached tokens, cache-write tokens, completion tokens, reasoning tokens. The result line shows total tokens and the share of input served from cache. With gpt-6-luna a typical story costs about $0.004 (measured with `npm run test:real`).

### 8.16 The pasted-story flow

The manual builder can build the prompt only (to paste into any chatbot) and later accept the chatbot's story ("Paste the AI story here → count the words as used" → **Use Pasted Story**). The pasted story goes through parsing and usage counting, so rotation and tallies stay right even for stories written elsewhere.

### 8.17 Parsing the model's output

`parse.js`:

- `extractTitleBodyAndOffList`: the `# Title` line and the final `Off-list words:` line.
- `parseInterlinearBlocks`: the 3-line blocks (Russian / `EN:` / `GR:`), tolerant of extra blank lines and minor formatting slips.
- The Grammar Summary section (`GRAMMAR_SUMMARY_RE`, also accepting bold or `###` variants).
- Repair and proofread blocks (`REPAIR_HEADER_RE`: `@@ REPLACE n`, `@@ INSERT AFTER n`, with or without bold and `#`).
- `serializeInterlinearBlocks`: back to text after patches.

### 8.18 Matching words in Russian text

`matching.js` decides whether a form in a story is a form of a word in your list, without a full morphological analyser (the browser has none):

- A table of Russian endings (`RU_ENDINGS`, `RU_LEMMA_ENDINGS`, `RU_VERB_ENDINGS`, `RU_VERB_FORM_ENDINGS`): a form matches a word if both reduce to the same stem with known endings.
- Consonant alternations (`consonantClass`) for verbs like *писать/пишу*.
- No prefix false positives: *писать* does not match *написать*, and short words need exact matches.
- **Bracket credit**: a form the model tagged `[[...]]` counts as a learning-word use only if it really is a form of that learning word (a wrongly tagged known word such as `[[тот]]` is not counted as a learning word).

The reader does not use this matcher: reader stories carry pymorphy3's form table (9).

## 9. Reader stories: word forms and comprehension

### 9.1 Why a real lemmatiser

The browser's stem matcher (8.18) is good enough to count usage, but the reader needs to know, for every single form in a story, which dictionary word it belongs to, so a tap shows the right word and marks every form of it. That needs a morphological analyser. RusReader uses **pymorphy3** (pinned in `tools/requirements.txt`: `pymorphy3==2.0.6`, `pymorphy3-dicts-ru==2.4.417150.4580142`), which runs only in Python, so it runs in the GitHub job, never in the browser.

### 9.2 The lemmatiser (`tools/lemmatise.py`)

Two modes:

- **`index`**: `python3 tools/lemmatise.py index [csv] [out.json]` builds `data/lemma_index.json` from the vocab sheet: every form of every word (and of aspect partners named in the headword: `слышать/у-` → *услышать*) → the word. Used by the settings page when it makes a story in a browser, and by the self-test.
- **`serve`**: JSON lines on stdin/stdout, one long-lived process used by `tools/story_runner.mjs`:
  - `{"cmd": "words", "words": [{"w": "слышать", "h": "слышать/у- (+a)"}, ...]}` teaches it your current word list (custom words included) → `{"ok": true, "lemmas": n}`.
  - `{"cmd": "annotate", "forms": ["книгу", ...], "caps": ["анна", ...]}` → `{"ok": true, "f": {"книгу": ["книга"], "стали": ["стать", "сталь"]}, "n": ["анна"]}`.

Rules it follows:

- `f[form][0]` is the chosen dictionary word; the rest are other readings, offered in the reader as "Not this word".
- A reading that is a word of your list is preferred over one that is not, unless it is far less likely (under a tenth of the top reading's score). At most 3 other readings are kept.
- Dictionary forms map to your list's words through aliases: a word's own lemma wins over an aspect partner listed under another word.
- Headwords are split into their forms: `'слышать/у- (+a)'` → `['слышать', 'услышать']`; `'идти/пойти'` → both; `'о (об/обо)'` → `['о', 'об', 'обо']`.
- `caps` are forms written with a capital letter in the middle of a sentence. Such a form is a name (`n`, counts as understood) if pymorphy3 tags it as one (`Name`, `Surn`, `Patr`, `Geox`, `Orgn`, `Trad`) or its dictionary word is not in your list (Анна, Москва).

The `lemma_index` workflow rebuilds `data/lemma_index.json` and commits it whenever `data/russian_10000.csv` or `tools/lemmatise.py` changes on `main` (or by hand: `npm run lemma-index`).

### 9.3 Annotating a story

`buildReaderStory` (`readergen.js`) turns a generated story into the reader format:

1. Strip the `[[tags]]` from the sentences (the reader shows statuses itself).
2. Collect every form and the capitalised mid-sentence ones (`collectStoryForms`).
3. `annotateStoryForms`: in the job, `window.__lexiLemmatise` (pymorphy3) gives `f` and `n` and the story is marked `src: 'pymorphy3'`; in a browser, the lemma index gives `f` (forms of your list's words only), a capitalised mid-sentence word not in your list is taken as a name, and the story is marked `src: 'index'`.
4. `glossMissingLemmas`: dictionary words that are not in your list get short English meanings (up to 80 per story, 80 characters each), first from remembered off-list judgments, then from one model call; stored in `story.g` and shown in the popup.
5. Compute comprehension and store it as `cov`.

### 9.4 Comprehension

`storyCoverage` (`lemma.js`) goes through every Russian word token in the story:

- a name → understood;
- a dictionary word you know or ignore → understood;
- a dictionary word you are learning → learning;
- a free grammar word → understood;
- anything else → unknown (and listed, most frequent first).

**Comprehension % = (understood + learning) / all tokens**, to one decimal. Learning words count as understood because the story exists to teach them and the popup is one tap away.

### 9.5 Regenerating stories that miss the target

`generateReaderStory`: up to 3 attempts (`READER_MAX_ATTEMPTS`). After an attempt below `readerTarget`, the next attempt carries a nudge: "Your previous draft used too many words the reader does not know (N of M words: the worst ones ...)". The **last attempt is kept whatever its comprehension**, marked "below target", so the buffer never runs dry because of a strict target. The attempt number shows on the Kindle's progress screen ("Story 1 of 2 · try 2 of 3").

### 9.6 The reader document and the buffer

The `reader` document (`readerstore.js`) holds the stories, finished ids, form fixes and tags. Rules:

- **Unread stories** are read oldest first. At most 12 are kept (`READER_MAX_UNREAD`); if somehow more exist, the newest are dropped.
- **Finished stories**: the newest 3 are kept to reread (`READER_KEEP_DONE`); older ones live on in the story history (and on the Kindle, in its own archive).
- **Finished ids** are remembered (up to 400, `READER_DONE_IDS_MAX`), so a stale device cannot bring a finished story back.
- **Merging two copies** of the document (two devices, or a device and the job): stories are united by id; where both have the same story, the better copy wins (`betterStory`: a pymorphy3 copy beats an index-only copy, then the most recent re-annotation); `done`, `fix` and `tags` merge by time. Writes are compare-and-set, with re-read and merge on conflict.
- **Fixes** (`fix`: form → dictionary word, with a time) come from "Not this word" on any device and apply to every story.
- **Tags** (`tags`: story id → `{ t: [tags], at }`) come from the Kindle and outlive the story's place in the buffer.

### 9.7 Re-annotation

Stories made in a browser (`src: 'index'`) have only the lemma index's forms. The next job run re-annotates them with pymorphy3 (`reannotateReaderStories`), which also refreshes their glossary and coverage, and bumps `rev`. The reader swaps in the new copy seamlessly.

### 9.8 Refilling the buffer (the job's entry point)

`refillReaderBuffer` (called by `tools/story_runner.mjs`): sync; teach the lemmatiser your current word list; re-annotate browser-made stories; then make stories until `readerBuffer` are unread, at most `MAX_NEW` per run (2 in the workflow, so a run stays well inside its 40-minute timeout; the next run continues). Each story reports its stages ("Choosing words for the next story", "The AI is writing the story", "Checking vocabulary", "Proofreading", "Checking comprehension", ...) for the Kindle's progress screen.

## 10. The word list

### 10.1 The vocab sheet

`data/russian_10000.csv`: a Russian frequency list (about 9,200 rows covering the 10,000 most frequent words; some rows hold several), one word per row, no header, most frequent first:

| Column | Example | Becomes |
|---|---|---|
| 1. Headword | `в (во)`, `слышать/у- (+a)`, `говорить/сказать` | `headword` (as written) and `word` (the first form, used for matching) |
| 2. Meaning | `(+pr) in; (+a) into, to` | `meaning` |
| 3. Example | `в Москве; в Москву\|in Moscow; to Moscow` | `exampleSentence` (Russian\|English) |
| 4–5. Optional | (usually empty) | part of speech, notes |

The row number is the `rank`. The CSV parser (`csv.js`) is generic: it detects the delimiter, an optional header (many header names in English and Russian are recognised) and which column is which, so other sheets can be imported too.

### 10.2 Shipping a new sheet

- The sheet is bundled with the site. `BUNDLED_VOCAB_VERSION` in `state.js` (currently `ru10k-2026-12-04`) names its version.
- To ship a changed sheet: edit the CSV, bump `BUNDLED_VOCAB_VERSION`, run `npm run lemma-index` (or let the workflow do it), build, push.
- The **first device that syncs** after the bump sees that neither it nor the cloud has the new version (`needsBundledVocab`), replaces the word list with the new sheet (`applyBundledVocab`; custom words are kept), and writes it to the cloud with a new `vocabVersion`. Every other device sees the new `vocabVersion` and adopts the cloud's list instead of merging old words back in.

### 10.3 The vocab limit

Only the top `vocabLimit` words (default 1,000; presets 500, 1,000, 2,000, 3,000, 5,000, All) are in play. Untouched sheet words ranked past the limit are **parked**: hidden everywhere (sorting, stories, counts) until the limit is raised (`isBeyondVocabLimit`). Words you already sorted, learn or know always stay, whatever their rank. The settings page shows "Using the top 1,000 of 10,000 sheet words. N untouched words past #1,000 are parked until you raise the limit."

### 10.4 Sorting new words

The Sort page (7.4, `words.js`) offers new words one at a time in rank order. Each decision is logged as an event and bumps the `sorted` counter. **Do Not Know** puts the word in the queue (`queuedAt` = now). **Known** marks it known with a first interval, so it still comes back for review. Undo restores the word exactly as it was (a snapshot of the record).

### 10.5 The Do Not Know queue

Queued words wait in first-in-first-out order (`queuedAt`). Whenever learning slots are free (after a graduation, a change of `learningCap`, a sort, a reader tap), `refillLearningQueueFromDontKnow` moves the oldest queued words into learning. Reader taps jump the queue (5.3). The queue always gets free slots before brand-new words do (8.2).

### 10.6 The learning cap

`learningCap` (default 10) limits how many words are learning at once, so stories stay readable and flashcards stay few. It is respected everywhere: sorting, story planning, the reader, "Again" on a known card (the card stays known if the cap is full, 11.3), Kindle events.

### 10.7 The word list page

40 words per page with filters (7.3). "Leeches" are words with 3 or more lapses. "Used in stories" sorts by `storyUses`. The editor shows the word's milestones (first seen, started learning, first known, mature, last lapse, relapses, longest interval) and lets you change the word, meaning, status and notes or delete it.

### 10.8 Custom words

Words you add yourself (`source: 'custom'`): from "Add a word of your own", from flagged off-list words (tap to add), or automatically when you mark a word in a story that is not in your list. They are never parked by the vocab limit, they are kept when a new sheet is shipped, and they are excluded from the comprehension meter's percentage.

### 10.9 Ignored words

For names, foreign words and anything you never want to learn. Ignored words count as understood, are never used as learning words, and never appear on flashcards.

### 10.10 Backups

- **Download Word List Backup (CSV)**: every word with its status and SRS fields: a safety copy. The per-word merge that a restore would use (`merge.js`) is kept, but there is no restore button since the import screen was removed.
- **Story History (JSON)** and **Progress History (JSON)**: see 12.
- The CSV import screen was removed from the interface on 2026-12-04 (the bundled sheet replaced it); the parser remains for the sheet and backups.

## 11. Flashcards (spaced repetition)

### 11.1 What is on the deck

Every `learning` and `known` word is a flashcard. A card is **due** when it has no `nextReview` date or the date is today or earlier (`isDueForReview`). `new`, `dont_know` and `ignored` words are never on the deck.

### 11.2 Session order

Learning cards come before known cards; then the earliest due date first. A card answered "Again" goes to the end of the current session (`sessionRequeueOrder`) and comes back before the session ends.

### 11.3 The rules (adaptive SM-2, `applyCardRating` in `store.js`)

Every answer sets `lastSeen` and adds one to `reviewCount`.

**Again**

- `lapses` + 1, `lastLapseAt` = today, ease − 0.2 (never below 1.3), interval 0, due today.
- A **known** word goes back to **learning** (`relapses` + 1), with its reps reset, **unless the learning cap is full**: then it stays known with its interval restarted (outcome `again_kept_known`), so a bad day cannot flood the learning batch.

**Good, on a learning word**

- At most one step per day: `reps` + 1 only if it was not already reviewed today.
- When `reps` reaches `gradReps` (default 3) the word **graduates**: known, first interval 3 days (2 days if it has 3+ lapses).
- Otherwise: interval 1, due tomorrow.

**Good, on a known word**

- Once per day: `reps` + 1, ease + 0.05 (at most 3.0), new interval:
  - from interval < 1 → 1 day;
  - from 1 day → 3 days (2 if 3+ lapses);
  - otherwise interval × ease, rounded, at least one day more than before, at most 365 days.
- A second Good on the same day changes nothing (`known_same_day`, or `known_practiced_same_day` in practice-ahead mode).

**Learned / I know it now / Easy (graduate)**

- Straight to known, `reps` at least `gradReps`, interval at least 7 days (4 if 3+ lapses), and the next queued word is pulled into learning.

Typical known-word gaps therefore grow 3 → ~8 → ~20 → ~50 days ... up to a year.

### 11.4 Practice ahead

When nothing is due, **Practice Ahead** lets you review cards that are not due yet (filtered by All / Learning / Known). Each card is shown once per session; answers count as reviews but cannot advance a word twice in one day.

### 11.5 Undo

The last answer can be undone (`z` or the Undo button): the word's record is restored from a snapshot taken before the answer.

### 11.6 Events and counters

Every answer is logged as a `review` event (grade, outcome, status before and after, interval before and after, ease, lapses, reps, practice flag) and bumps the day's `reviews` (and `again`) counters. Graduations stamp `graduatedAt`, `daysToLearn`, `storiesToLearn`, `firstKnownAt`.

### 11.7 Flashcards on the Kindle

The plugin has its own flashcards (18.12), mirroring these rules in Lua (`Core.review` / `Core.apply_rating` in `rr_core.lua`) so the Kindle shows the right next state at once. The answer itself is sent as a `k:'v'` event and graded again on the website by the same `applyCardRating` (which lives in `store.js` so `sync.js` can use it on both pages), so the website stays the single source of truth.

### 11.8 Mature words

A known word whose interval reaches 21 days (`MATURE_INTERVAL_DAYS`) is "mature"; the day it first happens is stamped as `matureAt`.

## 12. Progress, statistics and history

### 12.1 Three layers of history

1. **Milestones on each word** (synced with the word): `statusAt`, `firstSeenAt`, `firstKnownAt`, `matureAt`, `lastLapseAt`, `maxInterval`, `relapses`, `daysToLearn`, `storiesToLearn`.
2. **Daily activity counters** (synced): per device, per day, one array in a fixed order (`ACTIVITY_KEYS`): `reviews`, `again`, `learned`, `started`, `sorted`, `stories`, `storyWords`, `delivered`, `offList`, `added`. New keys may only be appended at the end. Devices' counters merge by taking the maximum per device and day, then sum across devices.
3. **The event log** (append-only): every status change, review, milestone and added word becomes one event (`status`, `review`, `milestone`, `add`) with device, word, time, from → to and details. Events wait in a local outbox (max 3,000, about 600 KB; the oldest are dropped only after months offline) and go to the cloud in batches of 300. Each has a client id, so retries never duplicate.

### 12.2 Event origin

Each event records where it came from (`via`): the settings page, the reader, the Kindle, the story job. `withEventVia` sets this for a block of changes.

### 12.3 Streaks

A day counts for the streak if you reviewed, sorted or made a story. The Progress page shows the current streak (and whether today is done), the best streak and the number of active days.

### 12.4 The Progress page

See 7.6. Its numbers: words learned in total / in 7 days / in 30 days; known (mature; "already known" = known without having gone through learning in the app); learning (queued); recall over 30 days (share of reviews not answered Again); average days and stories to learn a word; off-list share of story words over 30 days; the last 14 days; hardest words (most lapses, with relapses); recent milestones; totals by month.

### 12.5 Word difficulty

Each reviewed word gets a difficulty score (`wordDifficulty`): lapses × 2 + relapses × 3 + max(0, 2.5 − ease) × 4 + min(30, days to learn) / 10 (0 for a word never reviewed). It ranks "hardest words" and is exported with the history.

### 12.6 Story history

Every story the app creates (generated, reader, daily, pasted) is saved with `recordStoryHistory` (`history.js`): source, title, body, raw model output (including repair and proofread replies), prompt, model, topic, requested length, word count, learning and known word lists, off-list words, token usage, vocabulary check. Records wait in a local outbox (max 40) until the cloud accepts them (`leximeter_save_story` saves the story and its word links in one transaction; saving the same client id twice returns the existing id). **Story History (JSON)** downloads them all.

### 12.7 Downloads

- **Progress History (JSON)** / **Download Full History (JSON)**: statistics, activity by day, every word's milestones and counters with its difficulty, and (when online) the complete event history.

### 12.8 Stats CSV for a Google Sheet

A read-only endpoint serves CSV for Google Sheets' `IMPORTDATA` (which cannot send headers, so the key is in the URL): `?stats=summary|daily|words|stories|events&key=<stats key>`. The key is made by a migration, kept in Supabase Vault, read with `leximeter_stats_key()`, compared in constant time, and opens nothing else. Cells that start with `=`, `+`, `-` or `@` are escaped so a word cannot become a spreadsheet formula.

## 13. Cloud sync

### 13.1 Why Supabase, and why documents

Sync moved from GitHub Gists to Supabase on 2026-12-04: Gists had rate limits, no atomic writes and slow propagation. The cloud stores a few JSON **documents** rather than normalised tables, because the app's natural unit is "the word list" or "the reader buffer", and a document with compare-and-set gives atomic, conflict-detecting writes with almost no server code. Tables are used only for append-only history (stories, events), where queries matter.

### 13.2 The documents

| Doc | Written by | Holds |
|---|---|---|
| `data` | website, job | Words (packed), settings with per-key stamps, activity, deleted words (30 days), vocab version, form judgments (`forms`), Kindle events applied (`kindleApplied`). |
| `prompt` | settings page | The style prompt (`schemaVersion: 4`). |
| `reader` | website, job | Reader stories, finished ids, form fixes, tags. |
| `kobox` | Kindle only | The Kindle's outbox of events. |
| `klog` | Kindle only | The last log the Kindle sent. |
| `jobprogress` | the job | The story job's current stage (heartbeat every 8 s). |

### 13.3 Compare-and-set

Every write sends the `updatedAt` it last read (`baseUpdatedAt`). The database function `leximeter_put(id, content, base)` writes only if the row is still at that time (or does not exist when `base` is null) and returns the new time; otherwise the function answers **409** and the device re-reads, merges and tries again. A GET can send `since=<updatedAt>` and gets `{ unchanged: true }` without a download when nothing changed: the Kindle uses this to keep syncs small.

### 13.4 Authentication

There is no user table. The app sends the GitHub token from the vault in the `x-lexi-token` header. The edge function checks it with GitHub's `/user` endpoint; the login must be the allowed one (`ALLOWED_GITHUB_LOGIN`, the owner). Verified tokens are remembered by hash for 30 minutes so GitHub is not called on every request. The database has row-level security on with **no policies**, so nothing but the function (service role) can read or write it.

### 13.5 When devices sync

- At start-up (`startupAutoSync`): data, prompt (settings page only), reader doc, Kindle outbox.
- About 20 seconds after the last change (`AUTO_SYNC_DELAY_MS`), or 1.5 s after a story or a finished story.
- With the **Sync** button.
- The reader syncs silently.

### 13.6 Merging the word list

`mergeRemoteData` folds the cloud copy into the local one:

- Per word (`mergeSingleWord` in `merge.js`): the copy with the newer `updatedAt` wins its fields; counters (tallies, uses, reviews) take the maximum; first-dates (`createdAt`, `firstSeenAt`, `firstKnownAt`, ...) take the earliest.
- Deleted words are tombstones for 30 days, so a deletion wins over an old copy.
- If another device replaced the whole word list (new `vocabVersion`), the cloud's list is adopted instead of merging old words back in.
- Status changes that came from other devices were logged there, so they are not logged again here.
- Activity counters merge per device; form judgments and applied Kindle ids are united.
- The result says whether the cloud needs this device's changes; if so, it is written back (with compare-and-set).

### 13.7 Per-setting merge

Each synced setting carries its own change time (`cfg.rulesTs`). `cfg.rulesSeen` holds the last value of each setting this device saw or saved; a setting that differs from it was changed here and gets the time now (`stampRuleFields`). `mergeRemoteRules` takes each remote setting that is newer than the local copy. This replaced whole-rules timestamps after a real bug: an AI effort chosen on one device came back as the old value from another device that had changed an unrelated setting.

### 13.8 Applying the Kindle's outbox

The plugin never rewrites the word list; it appends events to `kobox`: `{ v: 1, ev: [{ id, at, k, ... }] }`. Every website sync (and every job run) applies the events no device has applied yet (`applyKindleBox`), oldest first, and records their ids in the data document's `kindleApplied` (kept 120 days locally), so each event is applied exactly once, by whichever device syncs first. An event counts on the day it was made, even when it is applied days later: the word's status date, Known date and first interval start from that day. (Before 0.14.2 they started from the day of applying, so a second change of the same word, or an answer given after marking it Known, looked older than the first and was skipped.)

| `k` | Meaning | Applied as |
|---|---|---|
| `s` | Status change (`l` lemma, `to`, `m` meaning) | `setLemmaStatus(..., 'kindle')`, unless the word was changed on another device on a later day, after the event. |
| `f` | "Not this word" (`f` form, `l` lemma) | A reader-doc fix, if newer than the current one. |
| `d` | Story finished (`sid`) | Marked done in the reader doc. |
| `r` | A setting changed on the Kindle (`key`, `v`) | `applyKindleRule`, if newer than this device's copy of that setting. Only `KINDLE_RULE_KEYS`. |
| `v` | Flashcard answer (`l`, `g` again/good/graduate, `day`, `p` practice) | `applyCardRating` with the Kindle's day, unless the word was reviewed here on a later day; logged as a review event via `kindle`. |
| `t` | Tags for a story (`sid`, `tags`) | `setReaderTags` in the reader doc. |

### 13.9 Prompt document

The style prompt syncs as its own document, so a long prompt edit does not conflict with word changes. The reader never reads or writes it.

### 13.10 Stale key recovery

If the cloud answers 401 because this device holds an old token, `vaultRecoverRejectedToken` reloads the token from the current vault (with the saved PIN) and retries once. If that fails, the message asks for the PIN again.

## 14. The edge function (`leximeter-sync`)

### 14.1 Overview

One Deno/TypeScript function (`supabase/functions/leximeter-sync/index.ts`) is the only door to the database. Deployed with JWT verification **off** (it does its own auth). CORS allows the site. Environment: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (set by Supabase), `ALLOWED_GITHUB_LOGIN` and `GITHUB_REPO` (defaults to the owner and `amangargindia/RusReader`), and the secret `GITHUB_DISPATCH_TOKEN` (a token allowed to start Actions on the repository).

### 14.2 Endpoints

| Request | Auth | Answer |
|---|---|---|
| `GET ?doc=data\|prompt\|reader\|kobox\|klog` | token | `{ content, updatedAt }` (content null if not written yet). |
| `… &since=<updatedAt>` | token | `{ unchanged: true, updatedAt }` if unchanged. |
| `POST { doc, content, baseUpdatedAt }` | token | `{ updatedAt }` or **409** `{ conflict: true }`. |
| `POST { doc: "refill" }` | token | Asks GitHub to run the story job now (with `refill: true`). Uses `GITHUB_DISPATCH_TOKEN` if set, else the caller's token. Always HTTP 200: `{ ok, status, message, using }`. If a job is already queued or running, starts nothing: `{ ok: true, running: true }`. |
| `GET ?doc=jobstatus&after=<ISO>` | token | The running job (or the newest started after `after`): `{ found, status, conclusion, step, done, total, story, createdAt, startedAt, progress }` where `progress` is the job's own reported stage (`stage, story, of, attempt, attempts, log, ageSeconds, ended`), matched to the run by `GITHUB_RUN_ID`. |
| `POST { doc: "jobprogress", content }` | token | Saves the job's stage (the job posts every 8 s). |
| `POST { doc: "story", content }` | token | Saves one story and its word links; `{ id }`. |
| `GET ?doc=stories` | token | All stories, newest first (paged reads past PostgREST's 1,000-row limit). |
| `POST { doc: "events", content: [...] }` | token | Saves up to 1,000 events per request; malformed rows skipped, known ids ignored: `{ saved, skipped }`. |
| `GET ?doc=events` | token | All events, oldest first. |
| `POST { doc: "tick" }` + `x-cron-secret` | cron secret | The 20-minute clock (14.3). |
| `GET ?stats=summary\|daily\|words\|stories\|events&key=` | stats key | Read-only CSV (12.8). |

### 14.3 The tick

pg_cron calls `tick` every 20 minutes with a secret from Supabase Vault (`leximeter_cron_secret()`). It starts the story job when **no job is running** and any of these is true:

- fewer unread stories are ready than `readerBuffer`;
- the daily Kindle story is due (hidden feature, 19);
- the Kindle's outbox has events the word list has not taken yet, or stories finished on the Kindle are not yet marked done (the job applies them first, so Kindle changes reach the word list without opening the website).

## 15. The database

### 15.1 Migrations (in order)

| Migration | What it adds |
|---|---|
| `20261204000000_leximeter_docs` | `leximeter_docs` (id, content jsonb, updated_at); RLS on; `leximeter_put` compare-and-set. |
| `20261204120000_leximeter_story_history` | `leximeter_stories`, `leximeter_story_words` (roles learning / known), indexes; `leximeter_save_story` (one transaction, idempotent by client id). |
| `20261204130000_leximeter_story_other_words` | `other_words` column; role `other` for other listed words a story used. |
| `20261205000000_leximeter_progress` | `leximeter_word_events` (append-only, `client_id` unique, indexes by word and day); `vocab_check` and `off_list_rate` on stories. |
| `20261212000000_leximeter_tick` | `pg_cron`, `pg_net`; the tick secret in Vault and `leximeter_cron_secret()`; `cron.schedule('leximeter-tick', '*/20 * * * *', ...)`. |
| `20261212100000_leximeter_stats_key` | The stats key in Vault and `leximeter_stats_key()`. |

### 15.2 Security model

Row-level security is enabled on every table with no policies: the anon and authenticated roles can do nothing. Only the edge function, with the service role, touches the data. Secrets (cron secret, stats key) are generated inside the database and stored in Supabase Vault, so they never appear in the repository.

### 15.3 Project

Supabase project "RusReader", ref `hwttvokywncjuohcwrcb`. The function URL is `https://hwttvokywncjuohcwrcb.supabase.co/functions/v1/leximeter-sync` (`CLOUD_SYNC_URL` in `state.js`, `CLOUD_URL` in the plugin).

## 16. The story job and its clocks

### 16.1 What the job is

`.github/workflows/daily_kindle.yml` ("Daily Kindle Story") runs on GitHub's Ubuntu runners. It:

1. Checks the `VAULT_PIN` secret (without it, it warns and does nothing).
2. Checks out only the four files it needs (sparse checkout: `tools/daily_runner.mjs`, `tools/story_runner.mjs`, `tools/lemmatise.py`, `tools/requirements.txt`).
3. Installs Node 20 and Playwright (Chromium).
4. **Daily delivery** step (`daily_runner.mjs`), skipped when started with `refill: true`: sends today's Kindle email story if due (hidden feature, 19).
5. Installs Python 3.12 and pymorphy3 (pip cache keyed on `requirements.txt`).
6. **Refill** step (`story_runner.mjs`, `MAX_NEW: '2'`): keeps the reader buffer full. Runs even if the daily step failed.

Settings: `permissions: contents: read`; `concurrency: leximeter-daily` (never two at once, never cancelled); `timeout-minutes: 40`. Inputs for manual or API starts: `force` (send a Kindle story even if one was delivered today) and `refill` (only make reader stories).

### 16.2 The story runner (`tools/story_runner.mjs`)

1. Opens the **live** settings page (`APP_URL`, default the GitHub Pages site) in headless Chromium, so the job always runs exactly the code that is live, with globals set before load: `__LEXI_HEADLESS`, `__LEXI_OVERRIDES` (the PIN from `VAULT_PIN`, the GitHub run id, and `OPENAI_API_KEY` if that secret is set) and `__LEXI_NO_AUTOSYNC`.
2. The page unlocks the vault with the PIN and syncs (which also applies the Kindle outbox), then the runner checks the buffer ("Buffer: 2/4 ready, 0 to re-annotate, 1,234 words in your list"). A full buffer with nothing to re-annotate ends the run at once ("nothing to do"), which keeps idle runs short.
3. Otherwise it starts one long-lived Python process (`lemmatise.py serve`, JSON lines), teaches it your current word list, wires it into the page as `__lexiLemmatise`, and calls the app's own `refillReaderBuffer()` (9.8).
4. The page's console and errors are copied into the job log (`[app]`, `[app error]`); the run fails if the refill did not succeed.

Environment: `VAULT_PIN` (required), `OPENAI_API_KEY` (optional: overrides the vault's OpenAI key), `APP_URL`, `MAX_NEW`, `LEXI_TEST_ROUTES` (tests only: a module that mocks every network request).

### 16.3 Why three clocks

| Clock | Interval | Reality |
|---|---|---|
| GitHub's own `schedule` (`*/15 * * * *`) | every 15 minutes, nominally | GitHub runs it only every 6–14 hours for this repository: useless as a real clock, kept as a fallback. |
| Supabase pg_cron → `tick` | every 20 minutes | The real clock (14.3). Starts the job only when needed. |
| "Make a story now" / finishing a story | on demand | Reader, settings page and Kindle call `refill`. |

### 16.4 Starting the job (refill)

GitHub's `workflow_dispatch` API needs a token with Actions: write on the repository. The vault's token is the sync key and gets 403 there, so the edge function uses the Supabase secret `GITHUB_DISPATCH_TOKEN`. The function first lists the newest runs: if one is queued or running, it starts nothing (`running: true`), which is why "Make a story now" re-attaches to the running job instead of starting a second one (plugin 0.6.0). The reader falls back to calling GitHub directly with the vault token if the function is unreachable.

### 16.5 Watching the job (jobstatus and jobprogress)

- While the job works, the page calls `jobStage(text, ctx)` at every stage change, and a heartbeat posts the current stage to the `jobprogress` document every 8 seconds (`jobProgressSend`), tagged with `GITHUB_RUN_ID`.
- `GET ?doc=jobstatus&after=<ISO>` combines GitHub's view (status, conclusion, the current step and how many steps are done) with the job's own stage, when the run ids match.
- The Kindle polls it (first after 5 s, then every 10 s, for up to 30 minutes) and shows: "Waiting for GitHub", "Installing the tools · Step 4 of 10 · 0:40", "Story 1 of 2 · Proofreading · ✓ The AI is writing the story · last news 4 s ago", "No news for a while" (a job silent for 2 minutes is flagged, not hidden), and finally "Read it now".

### 16.6 Secrets the job needs

| Secret | Where | Purpose |
|---|---|---|
| `VAULT_PIN` | GitHub repository secret | Unlocks the vault in the headless page (sync key, OpenAI key). Required. Missing → the Kindle shows `RR-GH-PIN` with the fix. |
| `OPENAI_API_KEY` | GitHub repository secret | Optional: overrides the vault's OpenAI key. |
| `GITHUB_DISPATCH_TOKEN` | Supabase function secret | Lets `refill` and `tick` start the workflow. Missing → `RR-GH-403`; the schedule still makes stories. |

### 16.7 The lemma index workflow

`.github/workflows/lemma_index.yml` ("Lemma index"): on a push to `main` that changes `data/russian_10000.csv` or `tools/lemmatise.py` (or by hand), rebuilds `data/lemma_index.json` with pymorphy3 and commits it as `github-actions[bot]` if it changed. `contents: write`; its own concurrency group; 10-minute timeout.

## 17. Keys, the vault and security

### 17.1 The keys

| Key | Vault field | Used for |
|---|---|---|
| GitHub token | `g` | The **sync key**: the edge function checks it with GitHub. Also the fallback for starting the job. |
| OpenAI API key | `k` | Writing stories (settings page, job). |
| Webhook URL | `w` | The hidden Kindle email delivery. |

### 17.2 The vault

`ENCRYPTED_VAULT` in `src/js/vault.js` holds `{"g": ..., "k": ..., "w": ...}` encrypted with the owner's PIN. Two formats are supported:

- **legacy**: `hex(XOR(json, pin))`, the format the devices already unlock;
- **v2**: `"v2:" salt ":" check ":" cipher` (hex): a key derived from the PIN and a salt with 2,500 rounds of SHA-256 (`VAULT_V2_ITERATIONS`), an 8-byte check value to recognise a wrong PIN, and a SHA-256 counter-mode stream. SHA-256 is implemented in pure JavaScript because the Kindle browser has no WebCrypto.

### 17.3 Unlocking

- **Once per device**: type the PIN (website header, reader PIN card, or the Kindle's "Unlock with your PIN"). The keys are filled into `cfg` (never synced) and the PIN is saved in this browser (`leximeter_saved_pin_v4`) with the vault's signature (`leximeter_vault_sig_v4`).
- **Auto-unlock**: when a new vault is pushed, a device that unlocked before decrypts it with its saved PIN at load, so a key change needs no action on any device.
- **The job**: unlocks with the `VAULT_PIN` secret.
- **The Kindle**: decrypts `rr_vault.lua` (generated from `vault.js` by the build) with the PIN and keeps **only the sync key** (`g`) in its local file; it never holds the OpenAI key.
- **Lock Keys on This Device** (settings) / **Lock (forget the sync key)** (Kindle) forget them.

### 17.4 Changing a key

Re-encrypt the JSON `{"g": gist_token, "k": openai_key, "w": webhook_url}` with the PIN (`xorHexEncrypt(json, pin)` for the legacy format or `vaultEncryptV2(json, pin)` for v2, in the browser console), replace the `ENCRYPTED_VAULT` string, run `npm run build` (which also regenerates `rr_vault.lua`), bump the plugin version, push. Never write the PIN or plain keys into the repository, and never remove or replace the owner's vault unless asked.

### 17.5 Where keys never go

- Never into the cloud database (the data document has no key fields).
- Never into the repository in plain text (the self-test and the audit scan the built pages for key patterns: "No Secrets in Source", "Encrypted Key Vault (no plaintext keys in page)").
- Never to a third party: requests go only to OpenAI (the AI key), GitHub (the token), Supabase (the token, as the sync key).

### 17.6 Honest limits

- The vault is only as strong as the PIN. The legacy format is a repeating-key XOR: with the encrypted string public in the repository, a short PIN can be brute-forced offline. The v2 format (salted, iterated) is stronger but a short numeric PIN is still guessable with enough computing. The defence in depth: the GitHub token should have the narrowest scopes possible, the OpenAI key should have a spending limit, and both can be rotated by re-encrypting (17.4). Moving the vault to v2 with a longer passphrase is a sensible future step (24).
- The edge function trusts one GitHub login; anyone holding that token can read and write the owner's learning data (not more).
- The stats key opens read-only CSVs; the cron secret only starts the tick.

## 18. The Kindle plugin (KOReader)

### 18.1 Why a KOReader plugin

The feasibility study (`docs/kindle-native-feasibility.md`, 2026-12-11) compared two routes for a native Kindle reader on the owner's Paperwhite (12th generation, 2024, jailbroken with WinterBreak, running KOReader):

- **Route 1, a KOReader plugin** (chosen): KOReader already renders books well, handles e-ink refresh, dictionaries, Wi-Fi, gestures and the file browser; a plugin adds only what RusReader needs. Lua, small, updatable over Wi-Fi.
- **Route 2, a standalone app**: full control, but everything (text layout, refresh, input) built from scratch.

The key idea that made Route 1 work: **render each story as an HTML book in which every Russian word is a link** (`rr:N`). KOReader already knows how to detect a tap on a link; the plugin intercepts those links. Long press was replaced too (KOReader's highlight menu is not useful on a story). The Kindle's own browser remains a fallback (the website reader works there).

### 18.2 Install

1. First install only: copy `kindle/rusreader.koplugin.zip`'s folder `rusreader.koplugin` into `koreader/plugins/` on the Kindle (USB), restart KOReader.
2. Open the RusReader tab (a new icon in KOReader's top menu) → **Unlock with your PIN**.
3. Every later update: RusReader tab → **Updates and help** → **Check for updates**.

### 18.3 Files

| File | Role |
|---|---|
| `_meta.lua` | Name, full name, description, **version** (bump on every plugin change). |
| `main.lua` | The safe starter (18.4). |
| `rr_main.lua` | The plugin: UI, menus, stories, taps, popups, flashcards, library, sync, jobs, updates, logs. |
| `rr_core.lua` | Pure logic with no KOReader modules (tested on a computer with LuaJIT): tokenizer, statuses, overlay of unsent changes, story HTML, taps, auto-known, tags and library, SRS mirror, settings table, vault decryption, sync. |
| `rr_stack.lua`, `rr_mail.lua`, `rr_epub.lua` | KindleStack (18.21): clippings and flashcards, IMAP and email parsing, HTML cleaning and the EPUB/zip writer. No KOReader code (tested on a computer). |
| `rr_updater.lua` | Pure updater (network, files and hashes injected through `deps`). |
| `rr_deps.lua` | The real dependencies on the Kindle: files, HTTP(S) with timeouts, JSON, SHA-256/MD5. |
| `rr_errors.lua` | Every error code with what happened and what to do. |
| `rr_vault.lua` | **Generated** from `src/js/vault.js` by the build: the same encrypted vault. Never edit. |
| `rr_icon.svg` | The tab icon. |
| `about_rus_reader.html` | **Generated** from `docs/about-rus-reader.md`: this document. |

### 18.4 The safe starter

`main.lua` loads `rr_main.lua` inside `pcall`. If that fails for any reason (a KOReader module renamed in a new KOReader, a typo in a new plugin version), the starter still shows a menu entry **RusReader (needs repair)** with the error ("What went wrong") and a working repair button that always installs the latest version. So a broken version can always be replaced over Wi-Fi, without a cable. This was added right after plugin 0.1, before any real feature.

### 18.5 Updating itself

- **Check**: downloads `https://amangargindia.github.io/RusReader/kindle/manifest.json`; if its version is newer than the installed `_meta.lua` version, shows the release notes and asks "Update now?".
- **Apply** (`Updater.apply`): downloads every file in the manifest into a staging folder (`koreader/rusreader/staging`), checks each file's size, SHA-256 and MD5, syntax-checks every `.lua` file (`loadfile`), then swaps folders: the current plugin is moved to `koreader/rusreader/previous` and the new one into place. Any failure leaves the current version untouched ("The update did not install. Nothing was changed.", `RR-UPD-02`). Then KOReader asks to restart.
- **Go back to the previous version** puts the kept folder back (`RR-UPD-03` if there is none).
- **Safety**: only plain relative file names made of letters, digits, `_ - . /` (no `..`, no leading or trailing `/`); the build refuses other names. The staging and backup folders are outside KOReader's plugins folder, so KOReader never loads a half-installed copy.
- `.nojekyll` must stay at the repository root, or Pages drops `_meta.lua` and every update fails.

### 18.6 The RusReader tab

The plugin inserts its own tab (a Я icon, `rr_icon.svg`) before KOReader's main tab in both the reader and file-manager menus. KOReader shows icons from `koreader/icons/` only if that folder existed when it started, so the icon is copied there and the built-in book icon is used until the next start. If the menu order tables are missing (another KOReader), everything appears as one **RusReader** entry in the Tools tab instead.

Items, top to bottom (KindleStack first since 0.13.0, as it is used most; the story items follow):

| Item | Does |
|---|---|
| **Notes (read, edit, write)** | The KindleStack notes, by task (18.21.3). |
| **Kindle flashcards (N due)** | Reviews the due KindleStack cards full screen (18.21). |
| **Newsletters** | The saved newsletters, newest first; tap to read, hold to delete (18.21.2). |
| **KindleStack: sync and settings** | Sync notes and flashcards · Review flashcards · Save the deck as a book · Fetch newsletters · Sync everything · Mail account · Fetch when Wi-Fi connects · Remove the mail account · Folders (18.21). |
| **Continue reading** | Opens the story you were reading, else the oldest unread one; syncs first if Wi-Fi is on and the last sync is more than 10 minutes old; asks for the PIN if locked; offers "Make a story" if none is ready. |
| **Stories** | The story library (18.11). |
| **Flashcards (N due)** | All cards due today · Test my learning words · Review known words · How flashcards work (18.12). |
| **Sync now** | Full sync (18.14). |
| **Make a story now** / **Story is being made: show progress** | Starts the story job or shows its progress (18.15). |
| **Story settings** | New words per story, story length, topic, AI effort, proofread, proofread effort. |
| **Reader settings** | Stories kept ready, known words a story needs (%), turning the page makes untapped new words known. |
| **More settings** | Story fine-tuning (known words sent, new-word share, which known words, prompt caching) · Learning rules (words learning at once, reviews before known, word list size) · Story folder · Story folder: back to the standard one. |
| **Unlock with your PIN** / **Lock (forget the sync key)** | The vault (17.3). |
| **Updates and help** | Check for updates · Go back to the previous version · Show log · Send log to the cloud · Version X. |
| **About Rus Reader** | Opens this document (18.19). |

Seven KOReader dispatcher actions (assignable to gestures in Settings → Taps and gestures): `rusreader_continue`, `rusreader_review`, `rusreader_sync`, `rusreader_stack_sync` (KindleStack: sync everything), `rusreader_stack_notes` (notes browser), `rusreader_stack_review` (KindleStack flashcards), `rusreader_stack_news` (newsletters).

### 18.7 Stories as HTML books

`Core.story_html` writes one XHTML page per story (`<story folder>/<story id>.html`):

- Title (`<h1>`) and an info line: "3 new words · 7 learning · made for you at 96% known · 3 more stories ready".
- **Warm-up flashcards** link (`rr:cards:start`): the story's learning and new words before reading.
- Paragraphs: a new paragraph for each line of dialogue and every 3 sentences otherwise (the same as the website).
- Every Russian word is `<a href="rr:N">`, numbered in story order; new words are wrapped in `<span class="n">` (dotted underline), learning words in `<span class="l">` (solid underline); known and ignored words are plain.
- The **Words in this story** page (`<h2>`, starts on a new page): learning words with meanings, still-new words, up to 6 grammar lines.
- **Flashcards: the words of this story** (`rr:cards:end`), **Review all due flashcards (N)** (`rr:cards:due`) and **Finished: open the next story** (`rr:next`).

After a status change the page is rewritten and KOReader reloads it at the same position (`redraw`). A story file opened from the bookshelf or history that is older than your latest changes is brought up to date when it opens (`onReaderReady`).

### 18.8 Taps and long presses

In RusReader stories only (recognised by folder, 18.11), the plugin registers touch zones that run before KOReader's own (`tap_link`, highlight taps, corner taps, footer and menu taps, page-turn taps):

- A tap on a word link → `onWord(n)`: the word's popup. If the word was **New** it becomes **Learning**. Tapping the same word again (right after) cycles Learning → Known → New.
- A tap on `rr:next`, `rr:cards:*` → the matching action.
- A tap elsewhere → KOReader's normal behaviour (turn the page, open the menu).
- **Long press** on a Russian word (replacing KOReader's highlight menu, `readerhighlight_hold`) → the same popup for the first occurrence of that form.

Story files are recognised by their folder using absolute paths (`abs_path`): KOReader's data folder is `.` on a Kindle (relative to where KOReader runs), but the bookshelf and history give full paths, and `/mnt/us` can also appear as `/mnt/base-us`. Before 0.8.0 a story opened from the bookshelf was not recognised and its words showed "external link rr:12".

### 18.9 The popup

- Title: the dictionary word, the tapped form in brackets if different, and the meaning (or "(no translation yet)").
- **New**, **Learning**, **Known**, **Ignore** (✓ on the current one).
- **Not this word: X** (up to three other readings): records a fix (a `k:'f'` event) and reopens the popup for the other word.
- **Translate the sentence**: the sentence in Russian, its English translation and the grammar notes.
- **Dictionary**: KOReader's own dictionary lookup for the form.
- **Close**. Closing redraws the page if anything changed.

### 18.10 Turning pages

KOReader reports page changes (`onPageUpdate`); the plugin records the links on the page. If **Turning the page makes untapped new words known** is on (`readerAutoKnown`, a synced setting, off by default since 0.8.1), every New word on the page you leave that you did not tap becomes Known (`Core.auto_known`).

### 18.11 Library, tags and story folder

- **Library**: the Kindle keeps every story it has ever had (`archive/` + `library.json`), while the cloud keeps only the last 3 finished ones. **Stories** lists them with date ("12 Dec"), read/unread and tags. Options: Unread / Read / All, Newest first / Oldest first, any tag or one tag. Tap a story to read it; hold it for its actions (Read, tags).
- **Tags**: tap a tag to add or remove it, **New tag...** to type one (at most 12 tags per story, 40 characters each). Tags sync as `k:'t'` events into the reader doc's `tags`, so they survive on every device.
- **Story folder**: where story files are written (default `koreader/rusreader/stories`). It can be changed with KOReader's folder chooser; the files and their `.sdr` folders (KOReader's notes and positions) move with it. "Story folder: back to the standard one" resets it.

### 18.12 Flashcards on the Kindle

Card sessions are dialogs: the front (the word, and in a story the sentence it is in, the word between « »), **Show the answer**, then:

- For learning or known words: **Again** / **Good** / **I know it now** (learning) or **Easy** (known). Again brings the card back at the end of the session.
- For new words (in story cards): **Learn it** / **I know it** / **Skip**.
- **Stop** at any time. At the end: "N flashcards done. M to look at again later."

Modes: **All cards due today** (learning first, then oldest due), **Test my learning words** (every learning word not answered today, due or not: a learning word needs a day of recall each day until it graduates), **Review known words** (known words due today). Story cards: **Warm-up** (start of a story) and **This story's words** (end).

Answers count once a day per word. Each is an outbox event `{ k: 'v', l, g: 'again'|'good'|'graduate', day, p }` (`p` = 1 when the card was not due yet); the Kindle applies the same rules to its own copy at once (`Core.apply_rating`), and the website grades it again with `applyCardRating` (13.8). The learning cap is left to the website.

### 18.13 Settings on the Kindle

The plugin shows the website's synced settings (`Core.SETTINGS` in `rr_core.lua`: key, label, type, range, default, group). A change is clamped like the website would (`Core.clean_setting`), shown at once, and sent as a `k:'r'` event; the website applies it if it is newer than its own copy of that setting (`applyKindleRule`). Every key in `Core.SETTINGS` must also be in `KINDLE_RULE_KEYS` in `sync.js`.

### 18.14 Sync and the outbox

- **What it downloads**: the `data` doc (about 1.7 MB with the full sheet) (turned into a compact word index: dictionary word → status and meaning, chosen like the website's `lexIndex`) and the `reader` doc, each only if changed since the last sync (`since` stamps).
- **What it uploads**: its outbox. It reads `kobox`, merges its events in, prunes events the website has applied (kept 3 days after being applied; nothing older than 90 days; at most 6,000), and writes it back with compare-and-set (up to 4 attempts on conflicts).
- **Overlay**: until the website applies them, the Kindle shows your own changes on top of the cloud copy (`Core.rebuild_overlay`), so a status you set never flips back.
- **When**: Sync now; Continue reading, when the last sync is more than 10 minutes old (`AUTO_SYNC_SECONDS`); a quiet send of the outbox a minute after the last change (`SEND_AFTER_SECONDS`) and when a story closes, only if Wi-Fi is already on (it never turns Wi-Fi on and never asks). After sending, the cloud's 20-minute tick has the job apply the events, so they reach the word list without opening the website.
- A 401 forgets the token and asks for the PIN.

### 18.15 Make a story now (Kindle)

1. Calls the edge function's `refill` (16.4). If a job is already running (started by the button, by the 20-minute clock, or before KOReader restarted), it attaches to that job and shows its progress with its real running time, starting nothing new.
2. Shows a progress box that polls `jobstatus` (first after 5 s, then every 10 s, while Wi-Fi is on; gives up watching after 30 minutes): GitHub's step ("Installing the tools · Step 4 of 10"), the job's own stage ("Story 1 of 2 · Proofreading"), finished stages with ✓, the elapsed time and "last news N s ago". A job silent for 2 minutes is flagged ("No news for a while"). Closing the box keeps watching; the menu entry becomes "Story is being made: show progress".
3. When the story is ready: sync and offer **Read it now**.
4. Failures have codes: `RR-GH-403` (add `GITHUB_DISPATCH_TOKEN`), `RR-GH-PIN` (add `VAULT_PIN`), `RR-GH-JOB` (the job failed; names the run number), `RR-GH-SLOW` (much longer than usual).

### 18.16 Local files (`koreader/rusreader/`)

| File | Holds |
|---|---|
| `local.json` | The plugin's own state (v2): sync key, current story, last sync time, device id, story folder, the story list's view options. |
| `words.json` | The word index from the `data` doc with its stamp (v3; older files without flashcard fields are downloaded again). |
| `reader.json` | The reader doc copy (v2). |
| `events.jsonl` | The outbox, one event per line, appended (rewritten only after a sync). |
| `library.json` | Every story this Kindle has had (id, title, created, done). |
| `archive/` | Copies of every story. |
| `stories/` | The story HTML files (or the chosen folder). |
| `stack.json` | KindleStack settings: mail account (password in plain text), sender filter, last mail position, automatic fetching, when each feature last ran (18.21). |
| `stack_data.json` | KindleStack notes and flashcards (the copy shared through the cloud document `stack`). |
| `rusreader.log` (+ `.old`) | The log, rotated at 400 KB. |
| `staging/`, `previous/` | The updater's folders. |
| `about_rus_reader.html` (+ `.sdr`) | The copy of this document that KOReader opens. |

A file that cannot be read is set aside (`RR-LOAD-01`) and rebuilt from the cloud on the next sync.

### 18.17 Logs and error codes

Every action and failure is logged with timings ("sync done in 840 ms: words unchanged, stories updated, 3 ready, 2 sent, 0 waiting for the website"). The last 600 lines are kept in memory for **Show log**; **Send log to the cloud** writes it to the `klog` document for debugging.

| Code | Meaning | What to do |
|---|---|---|
| `RR-PIN-01` | Wrong PIN. | Type the website PIN. |
| `RR-PIN-02` | The vault has no sync key. | Update the plugin. |
| `RR-NET-01` / `RR-NET-02` | No internet / timed out. | Check Wi-Fi, try again. |
| `RR-SYNC-401` | The cloud refused the sync key. | Unlock again; renew the token if it expired. |
| `RR-SYNC-409` | Another device saved at the same moment. | Sync again. |
| `RR-SYNC-5XX` / `-HTTP` / `-BAD` | Cloud problem / unexpected status / unreadable answer. | Try again; send the log. |
| `RR-SYNC-ENC` | Changes could not be packed. | Send the log (changes stay on the Kindle). |
| `RR-GH-401` / `-403` / `-404` / `-422` / `-ERR` | GitHub refused, could not find the job, rejected the inputs, or did not start it. | See 16.6. |
| `RR-GH-JOB` / `-PIN` / `-SLOW` | Job failed / `VAULT_PIN` missing / job very slow. | See 18.15. |
| `RR-STORY-01` | No stories ready. | Make a story now, wait, Sync now. |
| `RR-STORY-02` | Story page could not be written. | Free space. |
| `RR-STORY-03` | KOReader could not open the story. | Try again; send the log. |
| `RR-STORY-04` | Page could not be redrawn. | Turn the page or reopen. |
| `RR-DOC-01` | This document could not be opened. | Update the plugin; send the log. |
| `RR-SAVE-01` / `RR-LOAD-01` | Could not save / read local data. | Free space / sync again. |
| `RR-SET-01` | A setting could not be changed. | Send the log. |
| `RR-UPD-01` / `-02` / `-03` | Update check / install / rollback failed. | Wi-Fi; try again. |
| `RR-LOG-01` | Log not sent. | Wi-Fi. |
| `RR-BUG-01` | An unexpected Lua error (caught; KOReader never crashes). | Send the log. |

Every code the plugin uses must be listed in `rr_errors.lua` (a test checks this).

### 18.18 Performance choices

- Nothing is loaded until RusReader is used (`ensure`).
- A sync downloads only documents that changed (`since`).
- Each change is appended to `events.jsonl` instead of rewriting everything.
- The word index is compact (dictionary word → status, meaning, flashcard fields).
- Paths are resolved once and cached.
- Redraws happen once per popup, not once per change.

### 18.19 The About Rus Reader document

**About Rus Reader** in the tab copies `about_rus_reader.html` from the plugin folder to `koreader/rusreader/about_rus_reader.html` (only when its content changed) and opens it like any book, through KOReader's reader. It is outside the story folder, so RusReader's word taps are not active in it; headings form the table of contents and the contents list at the top links to every section. Because the copy lives outside the plugin folder, KOReader keeps your position and bookmarks in it across plugin updates.

### 18.20 Testing the plugin

`npm run test:kindle` (part of `npm test`) needs LuaJIT (`apt install luajit`): it checks that the published manifest and zip are current (`build_kindle.mjs --check`), compiles every Lua file, and runs `tests/kindle/core_test.lua` (pure logic), `updater_test.lua` (updates with a fake network, including bad checksums and rollback), `stack_test.lua` (KindleStack: clippings, flashcards, the shared cloud document, a fake IMAP mailbox, EPUB/zip validity) and `main_smoke.lua` (the whole plugin against fake KOReader modules: menus, PIN, sync, taps, popups, flashcards, library, story folder, Make a story with job progress and its failure codes, bookshelf files, and this document's menu entry).

### 18.21 KindleStack: notes, flashcards and newsletters

KindleStack is the Kindle's notes, flashcards and newsletters feature. It runs **entirely on the Kindle** (no server of your own) and shares its notes and flashcards with the owner's other apps (the Android app "Singular Goals") through RusReader's own Supabase. Nothing about it is loaded until a KindleStack item is used. Code: `rr_stack.lua` (logic), `rr_mail.lua` (IMAP and email parsing), `rr_epub.lua` (HTML → XHTML, zip, EPUB); none has KOReader code, all are tested on a computer by `tests/kindle/stack_test.lua`. The dialogs are in `rr_main.lua` (`stack*` methods). Error codes `RR-STACK-01` to `RR-STACK-07`.

Notes, Kindle flashcards and Newsletters are also entries of their own at the top of the RusReader tab, and gesture actions (18.6), so none of them is more than one tap away.

| Item (RusReader tab → KindleStack: sync and settings) | Does |
|---|---|
| **Sync notes and flashcards** | Reads `/mnt/us/documents/My Clippings.txt` (every clipping is kept once), makes flashcards, then, if you are unlocked with your PIN and Wi-Fi is on, merges with the shared cloud document (18.21.1). Works offline too: it then only reads the file. |
| **Review flashcards (N due)** | Full screen in large type (KOReader's text viewer; a pop-up on a KOReader without it): front, **Show the answer**, then **Again / Hard / Good / Easy** (spaced repetition, SuperMemo-2). Grades are saved at once and shared with the cloud when you finish. |
| **Save the flashcard deck as a book** | `Flashcards.epub` in the deck folder (standard `documents/KindleStack/`), one chapter per source book. |
| **Fetch newsletters** | Signs in to your mailbox from the Kindle and saves each new newsletter as an EPUB in `documents/Newsletters/` (18.21.2). |
| **Sync everything** | Notes and cards, the deck, newsletters: one tap (also the gesture action `rusreader_stack_sync`). |
| **Mail account** | Email address, app password, mail server (guessed from the address; just tap Next), optional sender filter. |
| **Fetch newsletters when Wi-Fi connects: on/off** | When KOReader reports a network connection and the last check is over 3 hours old, the Kindle checks the mailbox and shares notes/cards by itself (quiet unless there is something new). On by default once a mail account is set. |
| **Remove the mail account** | Forgets the address and password. |
| **Folders** | Where newsletters and the deck book are saved (a folder chooser; hold an entry to go back to the standard folder). Stored in `stack.json` as `news_dir`, `deck_dir`. Notes are not a book since 0.13.0 (18.21.3). |

**Flashcards.** A **highlight** becomes a fill-in-the-blank card: the longest content word (at least 4 letters, not an English stop word; works for any language) is replaced by `_____`; the back shows the word and the sentence, plus a note written at the same location. A **note** written `question :: answer` becomes a question/answer card. Card ids are `c:` plus the note id, so the Kindle and the app make the same card for the same note. SM-2: ease starts at 2.5; a failed answer (Again) resets the interval to 1 day and lowers the ease by 0.2 (minimum 1.3); good answers give 1 day, then 6 days, then interval × ease.

#### 18.21.1 Sharing with the Android app

Notes and cards live in one document, `stack`, in the same `leximeter_docs` table and the same edge function as the rest of RusReader (the function's `DOCS` list has `stack`; deployed as version 14 on 2026-12-17). The format and the merge rules are in `docs/kindlestack-sync.md`; that file is also what the Android app is built against. In short: `notes` and `cards` are maps by id; every item has a `ts` (UTC ISO time of its last change); a side downloads the document, keeps the newer `ts` of each id, uploads with `baseUpdatedAt` and, on HTTP 409, merges again. Nothing is deleted without a tombstone (`x: true`). Since 0.14.0 each card also carries its answer log `h` (the newest 40 answers given on the Kindle, merged from both copies), so the Android app replays the Kindle's answers through its own FSRS scheduler and sends the resulting schedule back. The same PIN sign-in as the rest of RusReader is used; without it KindleStack still works on the Kindle alone.

#### 18.21.2 Newsletters

`rr_mail.lua` speaks IMAP over TLS (port 993, LuaSocket + LuaSec): `LOGIN`, `SELECT`, `UID SEARCH`, `UID FETCH ... BODY.PEEK[]` (so mail is **not** marked as read and nothing is changed or deleted). The first check looks at the last 14 days, later ones only at messages newer than the last one seen (`last_uid`); at most the 15 newest per check. A message counts as a newsletter if it has a `List-Unsubscribe` or `List-Id` header, or, when you gave senders, if its `From` contains one of them. The message is decoded (multipart, base64, quoted-printable, encoded subjects, Latin-1/Windows-1252 → UTF-8), its HTML is cleaned (scripts, styles, forms and images removed; links kept) and written as `Subject-<uid>.epub`. Message ids already seen are remembered (the newest 500).

Known limits and risks: TLS is used **without certificate checking** (like KOReader's own https; a Kindle has no certificate store), so the mail password could in theory be read by someone who can intercept your Wi-Fi traffic and impersonate the mail server; use an **app password** for the account, never the main one. The password is stored in plain text in `koreader/rusreader/stack.json` on the Kindle. Gmail, Outlook and iCloud require an app password and IMAP switched on. Images in newsletters are dropped. Highlights made inside KOReader are not in `My Clippings.txt`, so they are not synced. A big first mailbox check blocks the screen for a few seconds.

#### 18.21.3 Notes on the Kindle

**Notes (read, edit, write)** opens a full-screen list, **by task** (the app's Project > Phase > Habit > Task):

| Entry | What it is |
|---|---|
| **+ Write a new note** | Asks for a title, then the text (a full-screen text box). Id `k:a:<hash>`, kind `a`; it reaches the app as an ordinary note. |
| **Search notes** | Notes whose title or text holds every word typed; title matches first. |
| **<Task>  ·  <Phase> · <Habit>** | One entry per task that has notes in the app, with the number of notes. The app sends each note's task (`tid`, `tk`, `hb`, `ph`, see `docs/kindlestack-sync.md`). Sorted by phase and habit, then task. |
| **Notes not on a task** | Your notes (kind `a`) with no task: written on the Kindle, or not attached to a task in the app. |
| **Highlights: <book>** | One per book: its highlights and notes from `My Clippings.txt`, in reading order (bookmarks are left out). |
| **Sync notes now** | Syncs, then shows the list again. |

A task's entry lists its notes, newest first, with **+ Write a note here**: a note written there carries the task's `tid`, so the app files it under that task.

A note opens full screen as **formatted Markdown** in KOReader's HTML viewer (`ScrollHtmlWidget`): headings, **bold**, *italic*, ~~strike~~, ==highlight==, `code` and code blocks, quotes, bulleted and numbered lists, tables (`| a | b |` with a `|---|:-:|` rule line; columns can be aligned left, centre or right), to-dos (`[ ]` / `[x]`, done ones struck through), rules, links (shown, not followed) and #tags. **`[[Note title]]` links** (also `[[Title|shown text]]`) point to your note with that title (ignoring case); tapping one opens it, and **Back** returns to the note you came from. A link to a note that does not exist is shown underlined in grey. Pictures from the app are shown as "[picture]" (they are not synced). If the HTML viewer is missing (another KOReader), the note is shown as plain text instead.

Buttons: **Edit** (the Markdown text, full screen), **Rename** (your own notes), **Delete** (asks first; leaves a tombstone, also for the card made from it) and **Back**. Every change sets the item's `ts` and is shared at once when unlocked and online (otherwise on the next sync).

Notes are no longer written into a `Notes.epub` book (0.13.0): a book cannot be edited and showed old text until KOReader reloaded it. `Stack:notes_epub` / `save_notes_book` remain in `rr_stack.lua` but nothing calls them.

Code: `Stack:note_groups`, `notes_in_group`, `note`, `find_note`, `search_notes`, `Stack.md_to_html`, `Stack.NOTE_CSS`, `edit_note`, `new_note(title, text, task)`, `delete_note` in `rr_stack.lua`; `stackNotesBrowser`, `stackNoteGroup`, `stackSearchNotes`, `stackOpenNote` and `html_screen` in `rr_main.lua`. Tests: `tests/kindle/stack_test.lua` (groups, search, links, Markdown) and `tests/kindle/main_smoke.lua` (the screens, link tapping with stand-in widgets).

## 19. Kindle email delivery (hidden)

### 19.1 Status

Before the plugin existed, stories reached the Kindle as EPUB files by email. The code still works and is tested, but its interface is hidden: `KINDLE_UI = false` in `src/js/state.js`, and every element of it has the class `kindle-only`. Setting `KINDLE_UI` to true shows it again. Keep its code working when changing shared code.

### 19.2 The EPUB

`epub.js` builds an EPUB 3 in pure JavaScript (its own zip writer and CRC-32): the story as interlinear XHTML (Russian with learning words underlined, then the English and grammar lines), then the words the story was built for (learning + known, from your database, not from the model), then the words outside your lists that it used, with meanings, and a link back to the app. The file name is a transliterated ASCII version of the title.

### 19.3 The cover

`cover.js` draws a Kindle lock-screen cover on a canvas (JPEG): the title and every learning word with its translation, so the lock screen itself becomes a review.

### 19.4 Sending

`kindle.js` sends the EPUB to the Kindle's Send-to-Kindle email address either through a webhook (an Activepieces flow; the vault's `w`; payload as data URI, base64 or both; optional `X-Lexi-Secret` header) or through the Brevo email API. Share and download buttons exist for manual sending.

### 19.5 Daily auto-delivery

`daily.js`: every day at a chosen time (in the time zone saved with the schedule) a new story is written with the current settings and emailed. Only one per day across all devices: a device **claims today first** (writes the day into the synced daily state) before sending, so no other device or the job sends a second one. "Catch up when the app is opened later that day" sends a missed story later. The GitHub job runs `tools/daily_runner.mjs`, which opens the live app headless and calls the same entry points, so it works with every device off. The tick (14.3) also starts the job when the daily story is due.

## 20. Build and tooling

### 20.1 npm scripts

| Script | Does |
|---|---|
| `npm run build` | `node tools/build.mjs && node tools/build_kindle.mjs`: the website pages, then the plugin files (vault, this document, manifest, zip). |
| `npm test` | Build, then: self-test, features, reader, Kindle, story job (generator), 10k end-to-end, 60-day stress. |
| `npm run test:src` | The same tests against the source pages (no build). |
| `npm run test:reader` | Reader tests only. |
| `npm run test:kindle` | Kindle plugin checks only (needs LuaJIT). |
| `npm run test:real [stories] [outDir]` | Real stories against OpenAI (costs real tokens; only when asked). |
| `npm run lemma-index` | Rebuild `data/lemma_index.json` with pymorphy3. |

Dev dependencies: `@babel/core`, `@babel/preset-env`, `acorn`, `core-js`, `esbuild`, `playwright`, `whatwg-fetch`. `npm install` once; `pip install -r tools/requirements.txt` for the story job test; `apt install luajit` for the Kindle tests.

### 20.2 The website build (`tools/build.mjs`)

For each page (`src/reader.html` → `index.html`, `src/settings.html` → `settings.html`):

1. **Check globals**: every app function or variable the page uses (in scripts and inline `onclick` handlers) must be defined by a script the page loads; otherwise the build fails. This catches a page calling a module it does not include, which would otherwise fail only at run time, maybe only on the Kindle.
2. **Inline** the stylesheets.
3. **Concatenate** the classic scripts in load order (they share globals, so they stay one script scope).
4. **Compile to ES5** with Babel (`preset-env`, targets `safari >= 5.1, ios_saf >= 6`, `sourceType: "script"` so top-level functions stay global for inline handlers).
5. **Polyfills**: the core-js requires Babel inserted (usage-based) plus always Symbol, Map, Set, WeakMap, Promise, iterators and `Object.assign` (very old WebKit has none, and helper code relies on them even where Babel's scan cannot see it), plus `whatwg-fetch`, bundled with esbuild and run through Babel again.
6. **Reader minify**: the reader page drops comments and whitespace (names kept, so globals and handlers still work), because the Kindle parses it on every open.
7. **Verify ES5**: the output must parse as ES5 with acorn; otherwise the build fails.

The output is deterministic. `index.html` and `settings.html` are generated: never hand-edit them; commit them with the source.

### 20.3 The plugin build (`tools/build_kindle.mjs`)

1. Writes `rr_vault.lua` from `ENCRYPTED_VAULT` in `src/js/vault.js`.
2. Renders this document: `docs/about-rus-reader.md` → `about_rus_reader.html` (`tools/about_doc.mjs`, 20.4).
3. Lists every file of `kindle/rusreader.koplugin/` (sorted, dot files skipped), with size, SHA-256 and MD5; refuses unsafe names; requires `version = "x.y.z"` in `_meta.lua` and both `main.lua` and `_meta.lua`.
4. Writes `kindle/manifest.json` (name, version, dir, release notes = the first 600 characters of `kindle/release_notes.txt`, files).
5. Writes a deterministic `kindle/rusreader.koplugin.zip` (fixed timestamps, sorted names, deflate).
6. `--check` mode writes nothing and fails if any output is out of date (used by the tests).

### 20.4 This document's converter (`tools/about_doc.mjs`)

A small Markdown-to-XHTML converter with no dependencies, written for this document and for KOReader's renderer (crengine): headings (with stable ids from their text), paragraphs, bullet and numbered lists (nested by indentation), tables, fenced code blocks, inline code, bold, italic and links. It inserts the contents list at the `<!-- toc -->` marker (every part and its sections, as links), adds page breaks before each part, escapes everything, and is deterministic.

### 20.5 Other tools

- `tools/story_runner.mjs`: the story job (16.2).
- `tools/daily_runner.mjs`: the daily email delivery (19.5).
- `tools/lemmatise.py`: the lemmatiser (9.2).

## 21. Tests

### 21.1 The gate

`npm test` must pass before every push to `main`. It builds first, so it tests exactly what will be served.

### 21.2 Self-test (`tests/selftest.cjs`)

Runs the in-app audit headlessly with all network blocked. Its checks (`selftest.js`): No Secrets in Source & Zero-CDN CSS; Encrypted Key Vault (no plaintext keys in page); Beginner Scaffold Prompt Mode & Strict Word/English-GR Guard; 3-Way Cloud Conflict Merge & Tombstones; Adaptive SM-2 & Practice-Ahead Guard; Verified Passive-SRS Stem Scanner & Interlinear Filter; Russian Inflection Matcher (no prefix false positives); Do Not Know Queue (FIFO refill within learning cap); Learning Cap Respected on "Again"; EPUB 3 Interlinear, DB Vocab (Learning+Known) & Webhook Payload; Reader: word forms → dictionary word, comprehension & story-buffer merge.

### 21.3 Feature tests (`tests/features.cjs`)

Old-browser mode (modern APIs removed), story continuation, Build Prompt Only / Mark Plan Read, the Do Not Know queue UI, word-list pages, and more. Network mocked.

### 21.4 Reader tests (`tests/reader.cjs`)

The story shows at once; underline statuses; tap → popup and status cycle; every form of a word changes together; "not this word"; auto-Known on page turn and its switch; pagination that fits the screen; the words page; finishing a story; cloud sync of words and the reader doc (with a write conflict); the prompt document never touched; old-browser mode (fetch, Promise, Map, Set removed).

### 21.5 Kindle tests (`tests/kindle.cjs`)

See 18.20. Skipped with a message when LuaJIT is not installed.

### 21.6 Story job test (`tests/generator.cjs`)

Runs the real `tools/story_runner.mjs` with the real pymorphy3 lemmatiser against a mocked cloud and OpenAI (`tests/generator_routes.cjs`, loaded inside the runner through `LEXI_TEST_ROUTES`). Checks: the buffer is refilled; a story that misses the comprehension target is regenerated with a nudge naming the unknown words and counted only once; every form links to its dictionary word; a story made without pymorphy3 is re-annotated. Skipped with a note if pymorphy3 is not installed.

### 21.7 End-to-end test (`tests/e2e.cjs`)

A synthetic 10,000-word sheet; OpenAI, the sync function and the Kindle webhook mocked; nothing leaves the machine. Exercises the whole app path from sorting to stories to sync.

### 21.8 Stress test (`tests/stress.cjs`)

Simulates 60 days of use on the real vocab sheet (sorting, reviews with mixed grades, stories, periodic syncs) against an in-memory stand-in for the edge function, then checks invariants: every word's status events replay exactly to its current status; no event lost or duplicated; daily counters match the events; milestones consistent; a second device gets identical statistics; two devices working offline on the same day merge exactly.

### 21.9 Real-API test (`tests/real.cjs`, not in `npm test`)

`npm run test:real [stories] [outDir]` writes real stories with the real OpenAI API, using the real vocab sheet and a snapshot of the owner's real word statuses and settings. Only `api.openai.com` is let through (via the session's proxy); Supabase and the webhook stay blocked, so cloud data is never touched. The key comes from the network proxy or `OPENAI_API_KEY`, never the repository. About $0.004 per story; run it only when asked. It produced the caching measurements in 8.5 and saves the proofreader's replies for inspection.

### 21.10 Launch helper (`tests/launch.cjs`)

Starts Chromium for the tests, falling back to a system Chromium (`CHROMIUM_PATH` or `/opt/pw-browsers/chromium`) when Playwright's own download is missing.

## 22. Operations runbook

Step-by-step recipes for the changes that come up again and again. Each ends with "update this document".

### 22.1 Any change to the website

1. Edit `src/reader.html`, `src/settings.html`, `src/css/` or `src/js/`.
2. `npm install` (first time), `npm run build`.
3. `npm test`.
4. Commit the source **and** the regenerated `index.html` / `settings.html`; push to `main` (standing permission; Pages serves it within a minute or two).
5. Update the matching section of this document (and, because its HTML is a plugin file, see 22.3).

### 22.2 Adding a module

1. Create `src/js/<name>.js` with the standard header comment.
2. Add a `<script>` tag in the right place of the load order in each page that needs it.
3. If the reader does not load it but a core module calls into it, add a stub to `readerstubs.js` (or load it on the reader). The build's global check fails until this is decided.
4. Add it to the module table in 4.3 and 4.4.

### 22.3 Any change to the Kindle plugin (including this document)

1. Edit files in `kindle/rusreader.koplugin/` (or `docs/about-rus-reader.md`).
2. Bump `version` in `_meta.lua` (patch for fixes, minor for features).
3. Rewrite `kindle/release_notes.txt` (what changed, in plain words; the first 600 characters are shown on the Kindle).
4. If the plugin shows a new error code, add it to `rr_errors.lua`.
5. `npm run build` (writes `rr_vault.lua`, `about_rus_reader.html`, `manifest.json`, the zip) and `npm test` (needs `luajit`).
6. Commit everything, push to `main`. On the Kindle: Updates and help → Check for updates.
7. Add a row to 2.5 and update section 18.

### 22.4 Adding a synced setting

1. Add the key and default to `DEFAULT_CFG` (`state.js`).
2. Add it to `buildRulesPayload` / `applyRemoteRules` (`sync.js`) so it syncs with its own timestamp.
3. Add the control to `src/settings.html` and its load/save code (and set `rulesUpdatedAt` / let `stampRuleFields` stamp it).
4. If the Kindle should show it: add it to `Core.SETTINGS` (`rr_core.lua`) and to `KINDLE_RULE_KEYS` (`sync.js`); then 22.3.
5. If the story job needs it, it gets it automatically (the job runs the synced settings).
6. Add it to the table in 5.4 and the UI sections (7, 18.6).

### 22.5 Changing a key

See 17.4. Re-encrypt, replace `ENCRYPTED_VAULT`, build (this regenerates `rr_vault.lua`), bump the plugin version, test, push. Devices that unlocked before pick it up by themselves; the Kindle picks it up after the plugin update (and a new unlock if the sync key changed).

### 22.6 Shipping a new vocab sheet

See 10.2. Edit `data/russian_10000.csv`, bump `BUNDLED_VOCAB_VERSION`, `npm run lemma-index` (or let the workflow do it after the push), build, test, push. The first device to sync replaces everyone's word list (custom words kept).

### 22.7 Deploying the edge function or the database

- Function source: `supabase/functions/leximeter-sync/index.ts`. Deploy to project `hwttvokywncjuohcwrcb` with JWT verification **off** (Supabase CLI `supabase functions deploy leximeter-sync --no-verify-jwt`, or the Supabase tools).
- Secrets: `GITHUB_DISPATCH_TOKEN` (and optionally `ALLOWED_GITHUB_LOGIN`, `GITHUB_REPO`).
- Schema changes: a new file in `supabase/migrations/` (timestamped name), applied to the project; never edit an applied migration. Keep RLS on with no policies.
- Update sections 14 and 15.

### 22.8 Stories stopped coming

Check in this order:

1. The Kindle's progress box or the job log: an error code names the cause (`RR-GH-PIN`, `RR-GH-403`, `RR-GH-JOB`).
2. GitHub → Actions → "Daily Kindle Story": are runs happening? Failing? (Actions disabled, workflow renamed → `RR-GH-404`.)
3. Repository secret `VAULT_PIN` set? OpenAI key valid (vault or `OPENAI_API_KEY`) and with credit?
4. Supabase secret `GITHUB_DISPATCH_TOKEN` set and still valid?
5. The pg_cron job `leximeter-tick` exists and runs every 20 minutes (Supabase → Database → Cron), and the function's logs show `tick` calls.
6. Is the comprehension target so strict that every attempt fails? (The last attempt is kept anyway, so this slows but never stops the buffer.)

### 22.9 A Kindle problem

1. On the Kindle: Updates and help → **Send log to the cloud**.
2. Read the `klog` document (GET `?doc=klog` with the sync key, or from the Supabase table `leximeter_docs`, id `klog`).
3. Every line has a time, a level and timings; errors have their `RR-` code and detail.
4. If the plugin itself is broken: the starter's **RusReader (needs repair)** entry installs the latest version; or **Go back to the previous version**.

### 22.10 A sync conflict that will not settle

409s are normal under concurrent writes and retried automatically. If one device keeps losing, sync it again; if data looks wrong, compare its local copy (Backups) with the cloud's, and remember: per-word newest `updatedAt` wins, per-setting newest stamp wins.

### 22.11 Updating this document

1. Edit `docs/about-rus-reader.md`: change the subsection that describes what changed; add new subsections in the right part.
2. Add a line to section 26.
3. Then 22.3 (bump the plugin version, release notes, build, test, commit, push).

## 23. Known limits, quirks and discrepancies

Written down so nobody mistakes them for new bugs, and so they can be fixed deliberately.

### 23.1 Behaviour

- **Learning words count as understood** in comprehension (9.4). A story at 95% may still have more unfamiliar words than it seems if many learning words are new to you.
- **Stories reflect the past**: a story is written for the statuses at the time it was made (3.6).
- **GitHub's schedule is unreliable** (every 6–14 hours instead of 15 minutes); the Supabase tick is the real clock. If the tick stops, stories arrive only on demand or on GitHub's slow schedule.
- **A Kindle change reaches the word list only when applied** by a website sync or the job; until then the Kindle shows it from its own overlay.
- **The learning cap is not enforced on the Kindle** for flashcard answers; the website enforces it when it grades them.
- **Words outside the vocab limit** are parked even if they appear in stories; a story can use them only if they are known, learning or free grammar words.

### 23.2 Differences between the website and the Kindle

- **Defaults shown before the first sync**: the Kindle's `Core.SETTINGS` lists `llmEffort` and `proofreadEffort` as `medium`, while the website's defaults are `low` and `high`. After a sync the Kindle shows the real values.
- **Which known words**: the website has four choices (rotate, lowest, top, random); the Kindle offers three (no "Most frequent words first"). If the website is set to `top`, the Kindle cannot show that value and shows its default instead (it does not change the setting unless you pick one).
- **Stories kept ready**: the website offers 1–6, 8, 10; the Kindle 1–10.
- **Flashcard button names**: the website says Learned (3); the Kindle says I know it now (learning) or Easy (known). All are the same grade (`graduate`).

### 23.3 Leftover names and comments

- Many identifiers still say LexiMeter (1.6). They are kept on purpose: renaming storage keys or tables would orphan data.
- Most module headers say "Load order is set in index.html"; the load order is now in `src/reader.html` and `src/settings.html`.
- The self-test's header calls it "Setup → Run Full Audit"; the button is now Advanced → Backups & tools → **Run Self-Test**.
- The settings page's `activeTab` default is `'prompt'` from the old tab layout; start-up switches to Stories.

### 23.4 Security

See 17.6: the vault's strength rests on the PIN; the legacy XOR format is weak against offline guessing.

## 24. Ideas and possible future work

Not commitments: a parking place for ideas, with the thinking behind them, so they are not lost.

- **Stronger vault**: re-encrypt with the v2 format and a longer passphrase; narrower token scopes; an OpenAI spending limit.
- **Adaptive comprehension target**: raise or lower `readerTarget` from how often you tap words per page.
- **Story series**: continue the previous story's characters and setting for a few stories, for more natural repetition.
- **Audio**: text-to-speech of each sentence (generated in the job, cached as files) for listening practice.
- **Review inside the reader**: show due flashcards between stories on the website as the Kindle does.
- **Show this document on the website**: link the HTML copy from the Advanced tab.
- **More languages**: the prompt supports many languages, but lemmatising and grammar notes are Russian-first; other languages would need their own analyser in the job.
- **Fix the 23.2 differences**: add "Most frequent words first" to the Kindle, align display defaults.
- **Tidy 23.3 leftovers** in one cleanup commit.
- **Smaller syncs**: send only changed words instead of the whole packed list.
- **Offline story making on the Kindle** is out of reach (no AI on the device, by design: 3.5).

## 25. Glossary

| Term | Meaning |
|---|---|
| Buffer | The unread stories kept ready (`readerBuffer`). |
| Bare sentence | A story sentence with no learning word. |
| Beginner scaffold | The prompt mode for fewer than 25 known words. |
| CAS (compare-and-set) | A write that succeeds only if nobody wrote since you read (409 otherwise). |
| Comprehension | Share of a story's word tokens you know, ignore, are learning, or that are names or grammar words. |
| Dictionary word / lemma | The base form a status belongs to (*книга* for *книгу*). |
| Do Not Know queue | `dont_know` words waiting for a learning slot, first in first out. |
| Form | A word as written in a story (*книгу*). |
| Free grammar words | Pronouns, prepositions, conjunctions and particles any story may use (`RU_GRAMMAR_WORDS`). |
| Graduate | A learning word becoming known. |
| `kobox` | The Kindle's outbox document. |
| `klog` | The last log the Kindle sent. |
| Lapse | An "Again" answer. |
| Learning cap | Most words learning at once (`learningCap`). |
| Leech | A word with 3 or more lapses. |
| Mature | A known word whose interval reached 21 days. |
| Milestone | A dated event on a word (first seen, first known, mature, ...). |
| Off-list word | A word in a story outside your lists and the free grammar words. |
| Overlay | The Kindle's unsent changes shown on top of the cloud copy. |
| Parked word | A sheet word past the vocab limit, hidden until the limit is raised. |
| Priority known words | Known words a story should use first (`promptKnownCount`). |
| Proofread | The second AI pass that fixes wrong blocks only. |
| Refill | Asking GitHub to run the story job now. |
| Relapse | A known word falling back to learning. |
| Repair | The surgical AI pass for missing learning words, off-list words and bare sentences. |
| Smart rotate | Choosing priority known words by fewest and least recent uses. |
| Stamp | A document's `updatedAt`, used for `since` downloads and CAS. |
| Sync key | The GitHub token from the vault, checked by the edge function. |
| Tick | The 20-minute call from pg_cron that starts the job when needed. |
| Tombstone | A deleted word kept for 30 days so the deletion syncs. |
| Vault | The encrypted keys in `vault.js`, unlocked by the PIN. |

## 26. Changelog of this document

| Date | Plugin | Change |
|---|---|---|
| 2026-12-12 | 0.9.0 | First version: the whole project in 26 parts, shipped in the plugin as About Rus Reader. |
| 2026-12-22 | 0.14.2 | Outbox events count on the day they were made, so changes applied days later are no longer skipped (`applyKindleBox`, `setLemmaStatus` with a day; a new check in `tests/features.cjs`). |
| 2026-12-18 | 0.14.1 | 18.21.3: notes show Markdown tables (header row, borders, column alignment), the same syntax as the Android app. |
| 2026-12-18 | 0.14.0 | 18.21.1: cards keep an answer log `h` (newest 40, merged on sync); the Android app replays Kindle answers through FSRS and sends its schedule back. `docs/kindlestack-sync.md` updated. |
| 2026-12-18 | 0.13.0 | 18.21.3 rewritten: notes by task (the app now sends each note's task, habit and phase: `tid`, `tk`, `hb`, `ph`), formatted Markdown with tappable `[[note links]]`, search, write a note inside a task; no more `Notes.epub`. 18.6: Notes, Kindle flashcards, Newsletters and KindleStack moved to the top of the tab. `docs/kindlestack-sync.md` updated. |
| 2026-12-18 | 0.12.0 | 18.21: notes browser and editor on the Kindle (18.21.3; notes written there sync to the app as ordinary notes, kind `a`, ids `k:a:`), newsletter browser, full-screen flashcards, folders for newsletters / deck / notes, a notes book (`Notes.epub`), Notes / Kindle flashcards / Newsletters at the top of the tab and as gesture actions (18.6). `docs/kindlestack-sync.md` updated. |
| 2026-12-17 | 0.11.0 | New 18.21 KindleStack, all on the Kindle: My Clippings notes, flashcards with spaced repetition, newsletters fetched from your own mailbox (IMAP) as EPUB files, automatic when Wi-Fi connects, and notes/cards shared with the Android app through the new cloud document `stack` (edge function version 14; `docs/kindlestack-sync.md`). `rr_stack.lua`, `rr_mail.lua`, `rr_epub.lua`, error codes RR-STACK-01..07, `tests/kindle/stack_test.lua`. |
