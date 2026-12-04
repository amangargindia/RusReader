# LexiMeter / RusReader

A Russian reading app built on comprehensible input. It writes short AI stories from words you mostly know plus a few learning words, emails them to your Kindle as EPUBs, and runs spaced-repetition (SRS) flashcards. It's plain HTML, CSS and JavaScript: no frameworks, no build step and no CDN. It runs on GitHub Pages, phones and the Kindle browser.

Live: https://amangargindia.github.io/RusReader/

## Project layout

```
index.html          Markup for the 4 tabs (Prompt, Sort, Review, Setup) and the script load order
css/app.css         All styles (including E-Ink mode)
js/                 Classic scripts that share globals, loaded in this order:
  state.js          Constants, default settings, word schema (WORD_FIELDS), runtime state
  utils.js          ids, dates, escaping, toast, clipboard, safe localStorage
  store.js          Word model, compact pack/unpack, learning/graduation stamps, load/save
  merge.js          Conflict-safe per-word merge (Gist sync, backup restore)
  csv.js            CSV import (UTF-8/16/1251, delimiter, banner and header detection) and full export
  sync.js           GitHub Gist sync (words, rules, prompt, daily-delivery state)
  ui.js             Tabs, header meter, prompt-builder preferences, E-Ink, renderAllViews
  parse.js          AI story parsing (title, RU / EN: / GR: blocks, quality checks)
  matching.js       Russian inflection-aware matching and per-word story usage stats
  prompt.js         Prompt rules, style prompt studio, batch planning (smart rotation)
  story.js          LLM call, story view (intended words + app link), pasted-story flow
  cover.js          Kindle lock-screen cover with every word and its translation
  epub.js           Pure-JS EPUB 3 builder
  kindle.js         Webhook / Brevo email to Kindle, share & download
  words.js          Sort tab, custom words, word list and editor
  review.js         SM-2 review, practice-ahead, learning-cap aware lapses
  settings.js       Setup tab
  selftest.js       In-app audit (Setup → Run Full Audit)
  daily.js          Daily auto-delivery, headless entry point, GitHub workflow generator
  boot.js           Keyboard shortcuts and start-up
tools/build-single.mjs   Bundles everything into dist/leximeter.html (one offline file)
tests/selftest.cjs       Runs the in-app audit headlessly
tests/e2e.cjs            10,000-word end-to-end test (OpenAI, Gist and webhook are mocked)
```

Every `js/` file is a classic `<script>` (not an ES module), so it also works in older browsers such as the Kindle's. Top-level functions and `const`s are shared between files. The inline `onclick="..."` handlers in `index.html` call these global functions. To add a new file, add its `<script>` tag to `index.html` in the right place.

## Data

Each word stores the columns listed in `WORD_FIELDS` (`js/state.js`). Words live in localStorage and in the Gist file `leximeter_data.json` (schema 5, compact "packed" rows), and are exported by **Download CSV Backup**.

| Column | Meaning |
|---|---|
| `tally` | Stories the word verifiably appeared in |
| `priorityCount`, `lastPriorityAt` | Times the word was sent as a priority known word, and when last (drives smart rotation) |
| `storyUses`, `storyHits` | Stories it appeared in, and total occurrences |
| `learnStoryUses`, `learnHits` | The same, counted only while it was in Learning |
| `learningStartedAt`, `storiesToLearn`, `daysToLearn` | When learning began, and how many stories and days it took to graduate |
| `reviewCount`, `reps`, `lapses`, `easeFactor`, `interval`, `nextReview` | SRS state |

Importing a backup CSV restores every column. Story counts come only from words actually found in the Russian lines of a story (`js/matching.js`). They are never counted just because a prompt was built.

## Develop and test

```bash
npm install            # installs Playwright (tests only)
npx playwright install chromium
npm test               # in-app audit + 10k-word end-to-end test
npm run build          # writes dist/leximeter.html (single self-contained file)
```

Open `index.html` straight from disk, or serve the folder with any static server.

## Deploy

Push to the `RusReader` repo. GitHub Pages serves `index.html`, `css/` and `js/` as they are.

## Daily delivery while your devices are off

In Setup → Daily Auto-Delivery, set the time and tap **Download 24/7 GitHub Cron (.yml)**. Commit the file as `.github/workflows/daily_kindle.yml`. On schedule, it opens the live site in headless Chromium and calls `runDailyDelivery({ headless: true })`. The run skips itself if any device already delivered today's story.

## Security note

The site is public, so **no keys are stored in this repo**. `DEFAULT_CFG` leaves `llmKey`, `gistToken`, `kindleWebhookUrl` and `brevoApiKey` empty.

- **Each device:** enter them once in Setup. They are saved only in that browser's localStorage.
- **Daily GitHub job:** add them as repository secrets `OPENAI_API_KEY`, `GIST_TOKEN` and `KINDLE_WEBHOOK_URL`.
- The in-app audit fails if a secret is ever hardcoded again.

Use a fine-grained GitHub token limited to Gists, and an OpenAI key with a spending limit.
