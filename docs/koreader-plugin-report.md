> Superseded by [kindle-native-feasibility.md](kindle-native-feasibility.md), which covers both routes and updates.

# Report: a native RusReader plugin for KOReader (jailbroken Kindle)

Question: can RusReader run as a fully independent KOReader plugin, with its own native Russian reading
section (not a webview), keeping everything the web reader does today?

**Short answer: yes, it is feasible, and I'd build it as "Architecture A" below (about 3 to 5 working
sessions). A truly custom full-screen reader ("Architecture B") is possible but 2 to 3 times the work for little
gain.** One open risk needs a 1-hour spike on a real device before I commit to A: how reliably a plugin can
take over the word tap. Details below.

## 1. How sure am I? (read this first)

| Level | What |
|---|---|
| **Confirmed from sources I read** | A plugin is a folder `<name>.koplugin` with `main.lua` and `_meta.lua`; `main.lua` extends `WidgetContainer`; a plugin can add a main-menu entry and a Dispatcher action; `UIManager:show` shows widgets; KOReader's own HTTP helper wraps LuaSocket/LuaSec and handles both http and https with timeouts; plugins on Kindle go in the `koreader/plugins` folder; install is via KUAL, and firmware 5.16.3+ needs the `hf` build (forum post, verify). |
| **From my own knowledge, NOT verified in this session** | The widget names and tap handling (InputContainer, TextBoxWidget, GestureRange), the bundled JSON module, `NetworkMgr`, `LuaSettings`/`DataStorage`, Cyrillic in the bundled fonts, how document types are registered, ReaderHighlight hooks. |
| **Could not check** | KOReader source on GitHub (outside this project's allowed repos) and the DeepWiki page (rate-limited, HTTP 429). The searches never reached the plugin API reference. |

So the architecture below rests on APIs I know well but have not re-read. Step 0 of the plan re-checks every one
against the source before any real code is written.

## 2. What KOReader gives a plugin

Confirmed:
- Plugins are Lua, loaded at startup, with a menu entry and a Dispatcher hook (so a gesture or button can start the reader).
- KOReader already bundles HTTPS (LuaSec) and a JSON library, so the plugin needs no extra binaries.
- No jailbreak-specific work in the plugin itself: KOReader runs on the Kindle after install.

Probably true (verify): bundled Noto fonts include Cyrillic; KOReader already paginates, remembers page position
and handles e-ink refresh, which is exactly the part that is painful to rebuild.

## 3. Three ways to build it

### A. "Stories become documents" (recommended)
The plugin downloads stories, writes each as a small HTML/EPUB file with every word wrapped in a span
(dotted underline = new, solid = learning, plain = known, via CSS), and opens it in KOReader's own reader
(crengine). The plugin then **hooks the word tap** (KOReader's word-selection / dictionary lookup) to show
RusReader's popup (dictionary form, meaning, New / Learning / Known / Ignore, "not this word") instead of the
normal dictionary. On page turn it marks the untapped new words known. A "RusReader" menu entry (and a gesture)
opens the story list; the last page is the vocab list.

- **Pros:** pagination, fonts, margins, brightness, page-turn refresh and position memory come free and are
  already tuned for e-ink. Least code. Works offline once stories are downloaded.
- **Cons:** depends on how cleanly a plugin can intercept the tap and re-render underlines after a status
  change (re-rendering the document vs patching styles live). This is the main unknown.
- **"Native":** yes. It is KOReader's native reader, not a webview.

### B. Fully custom reader screen
A full-screen widget the plugin draws itself (own pagination, own word hit-testing, own popup), independent of
the document engine.

- **Pros:** complete control; the popup and status marks work exactly as in the web reader.
- **Cons:** you rebuild pagination, per-word underline drawing, tap-to-word hit-testing and e-ink refresh
  tuning. TextBoxWidget does not (to my knowledge) style individual words, so this likely means per-word
  drawing code. 2 to 3 times A, and more things to break on different Kindle models.

### C. Webview
Not a real option: KOReader has no browser engine to embed. (It can render simple HTML in a box widget, but that
is Architecture A or B in disguise.) The current website keeps serving phones.

## 4. Independence: what "fully independent" needs

The plugin must work without the website, and the reader must never call an AI (project rule). It needs four things:

1. **Stories:** read the `reader` doc through the existing `leximeter-sync` edge function (GET). Stories are
   already lemmatised (pymorphy3) by the GitHub job, so the plugin needs **no lemmatiser**. Just the
   form-to-dictionary-word tables stored in each story. Same as the web reader.
2. **Statuses:** the plugin needs the word list statuses to underline words. The `data` doc is about 1.7 MB
   (9,106 words, packed): fine to parse in Lua.
3. **Login:** the same vault: re-implement the XOR-hex PIN decrypt in Lua (tiny) to get the GitHub token the
   edge function checks (`x-lexi-token`).
4. **Writing changes back (the real risk):** the web app merges word state with a compare-and-set protocol, an
   event log and per-word timestamps. Re-implementing the full `data` merge in Lua would be fragile.
   **Recommendation:** the plugin never writes `data`. It writes a small new doc (for example `kobox`: a list of
   `{lemma, status, time}` changes) through the same edge function, and the web app / GitHub job folds it into
   `data` with the existing merge code. Small change to the edge function (one more doc name, like `reader` was).
   The plugin also keeps its own local copy of statuses so it works offline and shows changes at once.

Everything else (making stories, the buffer, 95% target, rotation, usage counts, vocab list) stays in the
GitHub job exactly as it is.

## 5. Effort and plan (Architecture A)

| Step | What | Est. |
|---|---|---|
| 0 | **Spike on your Kindle**: install the plugin skeleton, then test: open a generated HTML file with styled spans, intercept the word tap, show a custom popup, re-draw one underline after a tap, and measure a page turn. Also confirm Cyrillic and the install path for your firmware. | 1 session (needs you to copy a folder and send back a screenshot or log) |
| 1 | Sync layer in Lua: PIN, vault decrypt, GET `reader` + `data`, offline cache, `kobox` write-back, edge-function change | 1 session |
| 2 | Story to document builder (spans, paragraphs, vocab page) and the story list menu | 1 session |
| 3 | Tap popup, status cycling, auto-known on page turn, finish story and refill request | 1 to 2 sessions |
| 4 | Tests: a Lua test runner on the build machine (desktop LuaJIT) for sync/merge/document building; real-device checklist for taps and refresh | included |

Tests: the Lua logic (sync, status cycling, document builder, outbox) can be unit-tested here. The tap hook and
screen refresh can only be verified on a real Kindle, so step 0 and a final checklist need you.

## 6. Risks

- **Tap hook (medium):** the plugin may not be able to fully replace the dictionary popup for word taps, only
  add a button next to it. Fallback: a one-tap RusReader popup via a gesture, or Architecture B for the popup
  only.
- **Live underline refresh (medium):** changing a word's underline after a tap may need a document re-render.
  Fallback: batch the changes and re-render on page turn.
- **Firmware/device (medium):** your exact Paperwhite model and firmware decide which KOReader build you can
  run. I don't know them yet.
- **Memory/speed (low):** a 1.7 MB JSON is fine on 512 MB devices; reading only the needed fields is faster.
- **Two clients (low):** the web reader and the plugin can both change a word. The `kobox` write-back plus the
  existing last-change-wins merge keeps them consistent.
- **Maintenance (low to medium):** KOReader's internal API can change between releases; pin to a tested
  KOReader version in the README.

## 7. What I need from you to start

1. Your Kindle model and firmware version (Settings, Device Options, Device Info) and the KOReader version installed.
2. OK to add a `kobox` doc to the edge function (one-line change, redeployed like version 4).
3. 30 minutes with the Kindle for the step 0 spike.

Sources used: KOReader plugin tutorial (kindlemodshelf-me.pages.dev/koreaderplugindev.html), KOReader
commit history mirror (git.blob42.xyz) for the shared HTTP helper, kindlemodding.org KOReader install guide, and
MobileRead forum threads for the install path and firmware note.
