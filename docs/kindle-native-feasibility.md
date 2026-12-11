# Feasibility: RusReader as a native app on a jailbroken Kindle

Goal: the **whole lexical reader experience** (pre-made stories, tap a word for meaning, New / Learning /
Known / Ignore, auto-known on page turn, vocab page, progress, sync) running natively on a jailbroken
Kindle, with **easy updates from the cloud by pressing a button on the device**.

Two routes, as asked:

- **Route 1: a KOReader plugin** ("RusReader" section inside KOReader).
- **Route 2: a standalone app**, launched from KUAL like KOReader itself is, with no KOReader underneath.

This replaces and extends `docs/koreader-plugin-report.md` (which covered Route 1 only).
I read "CoreReader" as KOReader.

## 0. Verdict

| | Route 1: KOReader plugin | Route 2: standalone app |
|---|---|---|
| Feasible? | **Yes** | **Yes, but much more work and more risk** |
| Effort (my estimate) | 3 to 5 working sessions | 8 to 14 working sessions |
| What you get for free | Page turns, fonts, margins, brightness, e-ink refresh, position memory, sleep/wake, Wi-Fi handling | Nothing: all of it is yours to build |
| Main risk | Can a plugin cleanly take over the word tap? | Touch input, e-ink drawing, power/sleep and the stock UI on your firmware, all unverified |
| Depends on | KOReader installed and kept working | Only the jailbreak + a launcher (KUAL or its successor) |
| Cloud updates | Easy (pattern already used by other plugins) | Doable (own updater script), more care needed |

**Update after your answers (section 10): Route 1 is now clearly the choice.** Original recommendation: build Route 1 first, **but split the code so the logic is not tied to KOReader**
(see section 6). Then Route 2 later only reuses the logic and needs just a new screen layer. That way "explore both"
costs little extra. Do **one device test** (section 8) before committing to either.

## 1. How sure am I?

I could not read KOReader's source (outside this project's allowed repositories), one reference page was
rate-limited, and the standalone route has little documentation. So:

- **Confirmed from sources** are marked ✔.
- **From my own knowledge, not checked in this session** are marked ?.
- Anything marked ? gets re-checked in the first step of the build.

## 2. What the Kindle side must do (the feature list)

Everything the website reader does today, split by where it can live:

| Feature | Where it runs | On the Kindle |
|---|---|---|
| Write stories (AI), 95% check, regenerate | GitHub job (pymorphy3) | Not needed. Unchanged. |
| Word-form tables for every story | GitHub job | Just read them from the story |
| Story list + "stories ready" buffer | Supabase doc `reader` | Download, cache offline |
| Paginated text, big fonts | device | Route 1: KOReader. Route 2: own code |
| Underlines: dotted = new, solid = learning, plain = known | device | CSS spans (R1) or drawn lines (R2) |
| Tap a word: popup with dictionary form + meaning | device | Hook (R1) or own hit-testing (R2) |
| Cycle New → Learning → Known; Ignore; "not this word" | device | Same logic as `reader.js` |
| Untapped new words become Known on page turn (toggle) | device | Same |
| Vocab page at the end of each story | device | Last page |
| Tiny progress line | device | One line at top or bottom |
| Auto-save + auto-sync | device + Supabase | Outbox, retry when Wi-Fi comes back |
| "Make a story now" | GitHub workflow dispatch | One HTTPS POST |
| Settings (buffer, target %, auto-known, text size) | device | Small menu, synced |
| Kindle email / EPUB | later | Stays hidden; not part of this |

The Kindle never needs a lemmatiser or an AI key: both stay on GitHub, same as the web reader.

## 3. Route 1: KOReader plugin

### 3.1 What is confirmed
- ✔ A plugin is a folder `<name>.koplugin` with `main.lua` and `_meta.lua`; `main.lua` extends `WidgetContainer`;
  it can add a main-menu entry (`addToMainMenu`) and a Dispatcher action (gesture/button). ([plugin tutorial](https://kindlemodshelf-me.pages.dev/koreaderplugindev.html))
- ✔ KOReader has one shared HTTP/HTTPS helper (LuaSocket + LuaSec, with short timeouts). ([commit](https://git.blob42.xyz/Archives/koreader/commit/2f9db25969f4af2f2961d45d981f57174ee638c0))
- ✔ On Kindle plugins go in the `koreader/plugins` folder; install is via KUAL; firmware 5.16.3+ needs the `hf` build (forum note, verify). ([guide](https://kindlemodding.org/jailbreaking/post-jailbreak/koreader))
- ✔ KOReader is AGPL-3.0. ([repo](https://github.com/koreader/koreader/))
- ? Bundled JSON module, `NetworkMgr` (Wi-Fi on demand), `LuaSettings` / `DataStorage` (local storage), Cyrillic in bundled fonts,
  `TextBoxWidget` / `InputContainer` / `GestureRange` (custom screens and taps), `ReaderHighlight` hooks for word taps.

### 3.2 Design A: stories become documents (recommended)
The plugin writes each story as a small HTML/EPUB file, every word in a `<span>` with a CSS class
(dotted / solid / plain underline), and opens it in KOReader's own reader. It replaces the word-tap popup with
the RusReader popup (via KOReader's word-selection/dictionary hook ?). Page turn → mark untapped new words known.
Last page = vocab list. Menu entry "RusReader" → story list.

- Pros: least code; e-ink behaviour already tuned; position memory, fonts and margins free; works offline.
- Cons: needs the tap hook to work (the one unknown); an underline change may need a re-render of the page.
- It *is* native: no webview.

### 3.3 Design B: custom full-screen reader inside the plugin
Plugin draws its own screen: own pagination, per-word drawing and hit-testing, own popup.
- Pros: exact control, behaves like the web reader.
- Cons: you rebuild pagination, word styling (? `TextBoxWidget` probably cannot style single words), tap-to-word and refresh tuning. 2 to 3 times Design A.
- Use only if the tap hook in A fails.

### 3.4 Updates in Route 1 (the button)
Other plugins already do exactly this, so the pattern is proven:
- ✔ *Updates Manager* reads the version in each plugin's `_meta.lua`, compares it with the latest GitHub release tag, and downloads the plugin ZIP asset (`<name>.koplugin.zip`). ([repo](https://gh.r-mj.com/ironhak/updatesmanager.koplugin))
- ✔ *appstore.koplugin* browses, installs and updates community plugins on the device (needs a GitHub token). ([releases](https://github.com/omer-faruq/appstore.koplugin/releases))
- ✔ Other plugins ship a "Check for updates" menu item that reads GitHub's releases and unpacks the zip (KOSyncthing+, assistant.koplugin, LocalSend). ([example](https://newreleases.io/project/github/d0nizam/kosyncthing_plus.koplugin/release/v1.1.6))
- ✔ A caveat noted by KOAssistant: a KOReader release changed the extraction API, so an updater can break on a KOReader upgrade: pin and test. ([note](https://newreleases.io/project/github/zeeyado/koassistant.koplugin/release/v0.17.0))

**Proposed for RusReader:** in the plugin menu: **RusReader → Check for updates**. It downloads
`https://amangargindia.github.io/RusReader/kindle/manifest.json` (served by GitHub Pages from `main`, so
"push to main" is "publish the update", exactly as for the website). The manifest holds `{version, zip url, sha256,
notes, min_koreader}`. If newer: show the notes, download the zip, **check the sha256**, unpack into a temporary
folder, swap it in (keeping the previous version as a backup), ask to restart KOReader. A failed check or unpack keeps the old
version. No release tooling needed (a GitHub Release also works if you prefer).

## 4. Route 2: standalone app (not inside KOReader)

The idea is right: KOReader itself is just software launched from KUAL, so RusReader could be too.

### 4.1 What is confirmed
- ✔ **Launching:** KUAL extensions are folders with `menu.json`/`config.xml` and scripts; a menu item runs a shell script. ([forum](https://www.mobileread.com/forums/showthread.php?p=4605609))
- ✔ **Launcher risk:** on firmware 5.19.3+ the old Java KUAL launcher no longer works; a community native launcher ("KUAL Next") exists for 5.16.3+, status unverified. This affects Route 1 too (KOReader is also started from KUAL).
- ✔ **Drawing:** FBInk (NiLuJe) is a C library + CLI to draw text and images on e-ink framebuffers, with bindings for LuaJIT, Python and Go; its readme says most features were tested on Kobo; some users run it on Kindle. ([FBInk](https://GitHub.com/NiLuJe/FBInk), [lua-fbink](https://github.com/NiLuJe/lua-fbink))
- ✔ **Taking over the screen:** KOReader's launcher stops the Kindle framework while running and resumes it on exit; scripts that stop it must trap the stop signal. Power handling gets awkward: a plugin (SuspendHack) exists just to let the device sleep when the framework is stopped. ([SuspendHack](https://github.com/shezik/SuspendHack), [thread](https://www.mobileread.com/forums/showthread.php?p=4593862))
- ? Touch input (read the touch device directly), fonts with Cyrillic (FBInk TrueType support), Wi-Fi/HTTPS from a standalone binary (certificates!), a runtime (Lua/Python/static binary) on your firmware.

### 4.2 What you must build yourself
1. Runtime: a static binary (Go/Rust/C) or LuaJIT/Python + FBInk, cross-compiled for your CPU (ARM; `hf` vs `sf` depends on firmware).
2. Screen: text layout and pagination (with Russian wrapping), per-word underlines, popup, buttons, partial/full e-ink refresh, light.
3. Touch: raw input → word hit-testing, long press, swipe/page turn.
4. System: stop and restore the Kindle UI, Wi-Fi on demand, sleep/wake, battery, safe exit to the library.
5. HTTPS: certificates and TLS on the device, JSON, sync.
6. Everything in the section-2 list.

### 4.3 Pros and cons
- Pros: no KOReader dependency (its API changes cannot break you); full control; tiny footprint; you own the experience.
- Cons: you rebuild what KOReader already solved over a decade (suspend, refresh, fonts, Wi-Fi); every firmware update can break it;
  you only learn real behaviour by testing on the device; the longest and riskiest route.

### 4.4 Updates in Route 2
- ✔ Precedent: KOReader itself updates over the air (an "OTA" check against a server, per device model and channel). ([otamanager.lua](https://git.blob42.xyz/Archives/koreader/src/commit/015fb4d34e9e52e9965e639a6485fcacb7f2f70a/frontend/ui/otamanager.lua))
- ✔ Caveat: Amazon firmware updates and OTA-blocking tweaks can interfere with installs. ([guide](https://kindlemodding.gitbook.io/kindlemodding/post-jailbreak/optional-disable-ota-updates-on-5.11+))
- Proposed: the same manifest as Route 1. KUAL menu has **RusReader** and **Update RusReader**. The update script downloads the manifest and zip over HTTPS, checks the sha256, unpacks next to the current version, switches a `current` link, keeps the previous version, and rolls back if the new version fails to start. Needs a download tool on the device (`curl`/`wget`) ?: to confirm.

## 5. "Push a button, get the update" (both routes)

One publishing flow for both:
1. You change the plugin/app in the repo and push to `main` (existing rule).
2. The build writes `kindle/manifest.json` + `kindle/rusreader-<version>.zip` (with sha256) into the Pages output.
3. On the Kindle, **Check for updates** reads the manifest, compares versions, and offers the update.
4. Safety: checksum over HTTPS, backup of the previous version, automatic rollback, and "restart now?" prompt.

Security notes (this is code that runs on your device):
- The update comes from your own repo over HTTPS; the checksum protects against a damaged or partial download, **not** against someone who can push to your repo or serve a fake Pages site. A stronger version signs the zip with a key whose public half is built into the app (needs a signature library on the device ?).
- The zip must **never contain the PIN or plain keys**. It can carry the encrypted vault like the website does (that part is already public on Pages). Note: the vault is XOR with a PIN; a short numeric PIN can be brute-forced by anyone who downloads the public page. This is existing behaviour, not something this feature adds, but a native app puts the same blob in one more place. A longer PIN or stronger encryption would fix it; say if you want that.
- Licensing: KOReader is AGPL-3.0. A plugin that uses its code is probably a derived work, so publish the plugin folder under AGPL-3.0 (personal use is unaffected). ? Check before publishing widely. FBInk's license also needs checking for Route 2.

## 6. Shared core (so we can explore both)

Put everything that is not drawing into one UI-independent Lua package, `rusreader-core`:
sync (GET/POST with the existing compare-and-set protocol), vault/PIN decrypt, story cache, status cycling,
auto-known rules, outbox of changes, update check, settings. Both routes then only add a thin layer:
Route 1: KOReader menu + document builder + tap hook. Route 2: screen/touch layer. The core can be unit-tested
on the build machine with plain LuaJIT, so only the thin layer needs the real Kindle.

Writing back changes (both routes): don't merge the 1.7 MB `data` doc in Lua. The device writes a small list of
`{lemma, status, time}` changes to a new doc `kobox`, and the existing web/GitHub code folds them into `data` using
the merge it already has. One more doc name added to the `leximeter-sync` edge function.

## 7. Risks (ranked)

1. **Tap hook (Route 1A):** the plugin may only add a button beside KOReader's popup, not replace it. Fallback: a gesture that opens the RusReader popup; or Design B for the popup only.
2. **Launcher / firmware:** KUAL changes on new firmware affect both routes. Your exact model and firmware decide the options.
3. **Route 2 platform work:** touch, sleep, Wi-Fi and the stock UI are all unverified on your device.
4. **Updater breakage:** a KOReader API change can break the Route 1 updater; pin a tested KOReader version, keep the updater tiny.
5. **Two clients changing the same word:** handled by the `kobox` doc + existing merge.
6. **Memory and speed:** 1.7 MB JSON is fine on 512 MB devices; read only needed fields.

## 8. Plan

| Step | What | Needs you |
|---|---|---|
| 0 | **Device test pack** (one zip): (a) a bare KOReader plugin testing the word-tap hook, styled spans, Cyrillic, a page turn; (b) a KUAL entry running an FBInk probe that draws Russian text and reads one tap. You copy it, run both, send me screenshots/logs. | 30 to 45 minutes with the Kindle |
| 1 | `rusreader-core` in Lua + desktop unit tests + `kobox` doc in the edge function | OK to deploy the edge function change |
| 2 | Route 1: story to document, story list, popup, status cycling, auto-known, vocab page | A test on the device |
| 3 | Updates: manifest + zip in the build, **Check for updates** in the plugin | A test on the device |
| 4 | Route 2 (only if wanted after step 0): screen/touch layer on the same core | Several device tests |

## 9. Questions for you
1. Kindle model, firmware version, KOReader version installed.
2. Is the point of Route 2 *independence from KOReader*, or just a separate icon? (If just an icon, a KOReader plugin plus a KUAL shortcut that starts KOReader straight into RusReader gives that, for much less work.)
3. OK to add the `kobox` doc to the edge function?
4. Plain numeric PIN today: want a stronger vault while we're at it?

## 10. Follow-up: your device, "is standalone rebuilding the firmware?", and replacing the long-press menu

### 10.1 Standalone does not mean rewriting the firmware
No. The Kindle's operating system (Linux, the Wi-Fi stack, the drivers, the battery and sleep handling) stays exactly as it
is. A standalone app only replaces the **Amazon reading app on top of it**: you stop Amazon's UI, then your program
draws on the screen and reads the touch panel itself. KOReader works the same way. What you would own:

- drawing to the e-ink screen and choosing when to do a fast vs a full refresh;
- reading touches;
- asking the OS to turn Wi-Fi on (Amazon exposes this through its own command tool, `lipc`: ? unverified in detail), and sleep/wake;
- certificates for HTTPS.

Wi-Fi itself, the screen driver and the filesystem are not yours to fix. **But** your device matters: the Paperwhite 12th
generation (2024) is new. Reports say KOReader needed a small device-definition file (`device.lua`) or a nightly build to run on it,
which is exactly the "device bring-up" work (which touch device, which screen, front light) that KOReader's developers already did
and a standalone app would have to redo. That is the strongest practical reason to stay inside KOReader.

### 10.2 Your device
- ✔ The WinterBreak jailbreak is reported to work on 2024 models including the 12th-gen Paperwhite; users report success on
  firmware 5.17.0 and 5.17.1.0.4, and a hotfix is needed to stay jailbroken after updates. Amazon may patch it, so **do not
  update the firmware**. ([Android Authority](https://www.androidauthority.com/amazon-kindle-jailbreak-3514143/), [MobileRead](https://www.mobileread.com/forums/showthread.php?p=4479514))
- ✔ One 12th-gen user needed a `device.lua` edit and others used nightly KOReader builds (early 2025 reports). Since you already
  run KOReader, you are past this; the version you have installed is still worth knowing.
- Black-and-white screen: good for us. Underlines (dotted / solid / plain) are the design anyway, no colour needed.

### 10.3 Replacing the long-press menu: what is possible
What you want: the web reader's feel inside KOReader. A fast RusReader popup (dictionary form, meaning, big New / Learning /
Known / Ignore buttons, "not this word") instead of the dictionary-only screen, drawn with **KOReader's own widgets**.
This is not a webview: it is native Lua widgets, like KOReader's own menus. There are three ways to catch the word, in order of safety:

| Way to catch the word | How it works | Status |
|---|---|---|
| **1. Long press (as today), popup replaced or extended** | KOReader selects the word and shows its highlight/dictionary popup. The plugin adds its buttons there or shows the RusReader popup first. | ✔ Precedent: KOAssistant adds its own buttons next to KOReader's dictionary results when a word is selected. ([release notes](https://newreleases.io/project/github/zeeyado/koassistant.koplugin/release/v0.11.0)) ? Exact hook names (`addToHighlightDialog`, a dictionary-buttons event) not confirmed: I could not read them. Adding buttons is proven; fully replacing the popup is not. |
| **2. Single tap on a word (faster)** | Because RusReader builds the document itself, each word can be a link. A tap on a word is then handled by KOReader's link code, which the plugin can intercept. No finger-to-word calculation needed. | ? Idea, not confirmed: depends on whether a plugin can intercept links with a custom address before KOReader shows its "open link" box. First thing to test. |
| **3. Single tap through your own tap zone** | The plugin registers a touch zone, works out which word is under the finger, shows the popup. | ✔ Risk confirmed: KOReader's developers **removed** the function that finds the word at a position because it was unreliable (wrong word, or far-away words near the margins). So this needs a different method and is the least safe. ([commit](https://git.blob42.xyz/Archives/koreader/src/commit/dd74194e0a1b2f722ef6acae08e8d395c958dc4c)) |

Plan: build **1** first (it works even if 2 fails), test **2** on the device in step 0 (it is the one that makes it as fast as the website),
and use **3** only as a last resort. Also confirmed: touch zones are checked in order, and a handler must consume the tap or
it falls through to the next one. ([same commit](https://git.blob42.xyz/Archives/koreader/src/commit/dd74194e0a1b2f722ef6acae08e8d395c958dc4c))

Popup look (copying the website): a bordered box under the word with the dictionary form large, meaning, then four large
touch buttons (New, Learning, Known, Ignore), the current one inverted, plus "Not this word" and the example sentence. Built from
KOReader's frame, text and button widgets, with big fonts and tap targets for the e-ink screen.

Speed: the popup is local (no network). Setting a status updates the underline on the page and queues the change for sync; the
only slow part is a possible e-ink refresh, which can be limited to the small area that changed (fast partial refresh) ? to measure on
your device in the test.

### 10.4 Updated recommendation
1. **Route 1 (KOReader plugin)**, long-press popup first, single-tap-on-a-word as the goal.
2. Shared logic in `rusreader-core` so a standalone version stays possible later.
3. Cloud updates through the manifest on GitHub Pages (section 5).
4. Step 0 test on your Paperwhite: (a) does the plugin catch a long press and show our popup? (b) does a tap on a word-link reach the plugin?
   (c) Cyrillic and dotted underlines on screen, (d) cost of one status change on the page.

Still needed from you: your firmware version and KOReader version (KOReader menu → ⓘ About, and Kindle Settings → Device
Options → Device Info), and a go-ahead for the `kobox` doc in the edge function.
