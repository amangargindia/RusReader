# RusReader for KOReader (Kindle plugin)

**Version 0.11: KindleStack (notes, flashcards from your highlights, newsletter EPUBs, shared with your Android app) joins the reader, with its own tab, the website's settings, flashcards, a story library with tags, error codes, live story-job progress and the project handbook (About Rus Reader).** Everything is described in detail in section 18 of `docs/about-rus-reader.md`. Your RusReader stories open as KOReader books:
- **Tap a word**: popup with its dictionary form and meaning, and **New / Learning / Known / Ignore**. A new word
  becomes learning on the first tap; tap the same word again to cycle (learning → known → new). The popup also has
  **Not this word** (the other dictionary word for that form), **Translate the sentence** and **Dictionary**
  (KOReader's own).
- **Long press a word**: the same popup instead of KOReader's highlight menu (only in RusReader stories).
- Lines under words: **dotted = new**, **solid = learning**, none = known.
- **Turning the page** can make the new words you did not tap known (Reader settings; off by default).
- At the end: **Words in this story**, then **Finished: open the next story**.
- Everything is saved on the Kindle at once and works offline; with Wi-Fi on, changes go to the cloud.
  Your word list changes the next time the website or the story job (every 15 minutes) syncs.
- **Unlock once with your PIN** (the same as the website). Only the sync key is kept on the Kindle.

**Its own tab** in KOReader's top menu bar (the RusReader icon, just left of the ☰ menu; on the first start after
installing it shows a book icon, the Я icon from the next start):
Continue reading • Stories • Flashcards • Sync now • Make a story now • Story settings • Reader settings • More settings
(story fine-tuning, learning rules, story folder) • **KindleStack** (server and token, sync notes, review flashcards, save the deck, fetch newsletters, sync everything) • Unlock / Lock • Updates and help (Check for updates, Go back to the
previous version, Show log, Send log to the cloud, version) • **About Rus Reader** (the project handbook, opened as a
book; it ships with every update and is built from `docs/about-rus-reader.md`).
- **Settings are the website's** (story length, new words, topic, AI effort, proofreading, stories kept ready, known
  words needed, auto-known, known words sent, new-word %, which known words, prompt caching, learning cap, reviews,
  word list size). They come down with each sync; a change on the Kindle is sent at once (or when Wi-Fi is back) and
  the website takes it if it is newer than the website's own change of that setting.
- **Make a story now** asks the cloud function (`refill`), which starts the GitHub story job with the
  `GITHUB_DISPATCH_TOKEN` secret (or follows the job already running). Pressing it while a story is already being made (by the button, the 20-minute clock, or before KOReader restarted) goes back to that box and starts nothing new; the menu entry then reads "Story is being made: show progress". A progress box shows what the job is
  doing in small steps, updated every 10 s from `?doc=jobstatus`: which story and try ("Story 1 of 2 · try 2 of 3"),
  the AI writing, proofreading, looking up words, the percent you know, saving; what just finished (✓); and when the
  job last reported. The job reports itself every 8 s to the doc `jobprogress` (`jobStage` in `src/js/readergen.js`);
  if it goes quiet for 2 minutes the box says so. Tap it to hide it; when the story is ready RusReader offers to open it. Finishing a story
  with fewer than "Stories kept ready" left asks quietly too. Supabase also starts the job every 20 minutes when
  stories run low (`tick`), so stories keep coming without asking.
- **Every failure shows an error code** (e.g. `RR-GH-403`), what happened and what to do; the list is in
  `rr_errors.lua`. Everything (each request with status, bytes and milliseconds, sync steps, taps, page turns,
  redraw times, errors) goes to `koreader/rusreader/rusreader.log` (kept under 400 KB); Show log / Send log.
- **Fast**: nothing is loaded until RusReader is used (other books open as before); a sync downloads the 1.7 MB word
  list only when it changed; each change is appended to `events.jsonl` instead of rewriting files; the page is
  redrawn only when a popup closes after a change.
**KindleStack** (RusReader tab → KindleStack), everything on the Kindle, no server:
- **Sync notes and flashcards** reads `My Clippings.txt`; highlights become fill-in-the-blank cards, a note written
  `question :: answer` becomes a question/answer card. With your PIN unlocked and Wi-Fi on, notes and cards are shared
  with your Android app through RusReader's cloud (format: `docs/kindlestack-sync.md`).
- **Review flashcards** (Again / Hard / Good / Easy, spaced repetition) and **Save the deck as a book**.
- **Mail account**: your email and an **app password** once (Gmail, Outlook, iCloud need one). **Fetch newsletters**
  saves each new newsletter as an EPUB in `documents/Newsletters/`; it also happens by itself when the Kindle
  connects to Wi-Fi (switch it off in the same menu). Your mail is read without marking it as read.
- **Sync everything** does all of it in one tap. Errors are `RR-STACK-xx`. Details: handbook section 18.21.
Tip: KOReader → Settings → Taps and gestures → Gesture manager → pick a gesture → General →
**RusReader: continue reading** opens your story with one swipe.

## Install (once, by USB)
1. Download `https://amangargindia.github.io/RusReader/kindle/rusreader.koplugin.zip` on a computer and unzip it.
   You get a folder `rusreader.koplugin`.
2. Plug in the Kindle. Copy the folder into **`koreader/plugins/`** on the Kindle drive.
3. Eject the Kindle, open KOReader. The menu is at the top: look for the RusReader tab (left of ☰).
   (If it is not there: restart KOReader, and check the folder is `koreader/plugins/rusreader.koplugin/main.lua`.)

## Update (every time after that, no cable)
Connect the Kindle to Wi-Fi, then **RusReader → Check for updates → Update → Restart**.
It downloads the new files from `amangargindia.github.io/RusReader/kindle/`, checks every file's checksum and that
the code compiles, keeps the old version, and only then switches. If anything fails nothing changes.
**RusReader → Go back to the previous version** undoes an update.

## For the project (developers)
- Source: `kindle/rusreader.koplugin/`. `main.lua` is a tiny **safe starter**: it loads `rr_main.lua` (the real plugin) and, if that fails for any reason, shows a menu entry "RusReader (needs repair)" with the error and a working repair button, so a broken version can always be replaced over Wi-Fi. Keep `main.lua` minimal. `rr_core.lua` (reader logic: word statuses, story page HTML, sync, vault) and `rr_updater.lua` have no KOReader code (testable on a computer); `rr_deps.lua` holds the real network/file/checksum functions; `rr_vault.lua` is generated by the build from `src/js/vault.js` (never edit it).
- Make a story: one-time setup — create a fine-grained GitHub token (only the RusReader repository, permission **Actions: Read and write**) and add it in Supabase → Edge Functions → Secrets as `GITHUB_DISPATCH_TOKEN`. Without it GitHub answers 403 (`RR-GH-403`) and only the schedule makes stories.
- Sync: the plugin reads the `data` and `reader` docs and writes only its own outbox doc `kobox` (events: status, not-this-word, story finished, setting changed `k:'r'`). `src/js/sync.js` `applyKindleBox` applies them on the next sync of any device (the GitHub story job too) and records their ids in the data doc (`kindleApplied`). The edge function also accepts `klog` (Send log).
- **Every change to the plugin needs a new `version = "x.y.z"` in `_meta.lua`**, then `npm run build`. That rewrites
  `kindle/manifest.json` (file list + checksums) and `kindle/rusreader.koplugin.zip` (first install). Commit
  them; pushing to `main` publishes the update (GitHub Pages).
- `.nojekyll` at the repo root is required: without it Pages would not serve `_meta.lua`.
- `npm run test:kindle` rebuilds, compiles every Lua file with LuaJIT and runs `tests/kindle/*.lua` (updater against a
  fake cloud; the whole plugin against stand-ins for KOReader). Needs `apt install luajit`.
- The tests cannot prove KOReader's real behaviour on the Kindle. The 0.1 test build checked it: links in an HTML book get taps, `border-bottom: dotted` draws (text-decoration dotted does not), KOReader's bottom bar cannot take plugin text, reloading a rewritten book works.
