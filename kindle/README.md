# RusReader for KOReader (Kindle plugin)

**Version 0.1 is a test build.** It finds out what KOReader lets a plugin do on your Paperwhite (catch a long
press or a tap on a word, draw dotted/solid underlines, read the words of a page), so the real reader can be built
on facts. It also contains the real **update button**.

## Install (once, by USB)
1. Download `https://amangargindia.github.io/RusReader/kindle/rusreader.koplugin.zip` on a computer and unzip it.
   You get a folder `rusreader.koplugin`.
2. Plug in the Kindle. Copy the folder into **`koreader/plugins/`** on the Kindle drive.
3. Eject the Kindle, open KOReader. The menu is at the top: look in the tools (wrench) tab → **More tools → RusReader**.
   (If it is not there: restart KOReader, and check the folder is `koreader/plugins/rusreader.koplugin/main.lua`.)

## Update (every time after that, no cable)
Connect the Kindle to Wi-Fi, then **RusReader → Check for updates → Update → Restart**.
It downloads the new files from `amangargindia.github.io/RusReader/kindle/`, checks every file's checksum and that
the code compiles, keeps the old version, and only then switches. If anything fails nothing changes.
**RusReader → Go back to the previous version** undoes an update.

## The tests (about 10 minutes)
Do them in this order and send me what you see (a photo of the screen is fine, or copy
`koreader/rusreader/probe.log` from the Kindle drive):
1. **Test 1: environment report**: photo.
2. **Test 4: internet**: photo of the message (it should say `HTTPS test: 200`).
3. **Test 2: open the test story**. On the first page, each numbered line is one underline style: tell me which
   you can tell apart. Then, in the story:
   - **long press** a word: what appears? Is there a RusReader button (in KOReader's menu or the dictionary box)? Tap it.
   - **short tap** on a word: popup, nothing, a page turn, or a link box?
   - **turn 3 pages**; look at the bottom bar for the text `RR test`.
4. **Test 3: sample popup**: tap the buttons. Does it look and feel quick enough?
5. **Test 6: log every tap**: switch on, tap around the story, switch off.
6. **Test 5: change a word and reload**: how long does the page take to come back?
7. **Show test log**: photo.

## For the project (developers)
- Source: `kindle/rusreader.koplugin/`. `main.lua` is a tiny **safe starter**: it loads `rr_main.lua` (the real plugin) and, if that fails for any reason, shows a menu entry "RusReader (needs repair)" with the error and a working repair button, so a broken version can always be replaced over Wi-Fi. Keep `main.lua` minimal. `rr_updater.lua` has no KOReader code (testable on a computer); `rr_deps.lua` holds the real network/file/checksum functions.
- **Every change to the plugin needs a new `version = "x.y.z"` in `_meta.lua`**, then `npm run build`. That rewrites
  `kindle/manifest.json` (file list + checksums) and `kindle/rusreader.koplugin.zip` (first install). Commit
  them; pushing to `main` publishes the update (GitHub Pages).
- `.nojekyll` at the repo root is required: without it Pages would not serve `_meta.lua`.
- `npm run test:kindle` rebuilds, compiles every Lua file with LuaJIT and runs `tests/kindle/*.lua` (updater against a
  fake cloud; the whole plugin against stand-ins for KOReader). Needs `apt install luajit`.
- The tests cannot prove KOReader's real behaviour. That is what the plugin's own test menu is for.
