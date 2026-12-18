# KindleStack sync format (the shared `stack` document)

How the Kindle plugin (RusReader, section 18.21 of the handbook) and the owner's Android app (Singular Goals) share
notes and flashcards. There is no server of its own: both talk to RusReader's Supabase edge function
`leximeter-sync`, which stores the document `stack` in `public.leximeter_docs` (compare-and-set, like `data`).

## Talking to the function

Base URL: `https://hwttvokywncjuohcwrcb.supabase.co/functions/v1/leximeter-sync`

Every request has the header `x-lexi-token: <the owner's GitHub token>` (the `g` key of RusReader's encrypted vault,
unlocked with the PIN; the function checks it belongs to the owner). No other login.

| Request | Answer |
|---|---|
| `GET ?doc=stack` | `{ "content": <document or null>, "updatedAt": "<ISO time or null>" }` |
| `GET ?doc=stack&since=<updatedAt>` | `{ "unchanged": true }` when nothing changed (no download) |
| `POST { "doc": "stack", "content": <document>, "baseUpdatedAt": "<updatedAt you read, or null if content was null>" }` | `{ "updatedAt": "..." }`, or HTTP **409** `{ "conflict": true }` if another device wrote since: download again, merge, retry |

## The document

```json
{
  "v": 1,
  "notes": {
    "k:1a2b3c4d": {
      "b": "Deep Work",            // book / source name
      "a": "Cal Newport",          // author (optional)
      "k": "h",                    // kind: "h" highlight, "n" note, "b" bookmark
      "p": "12",                   // page (optional)
      "l": [183, 184],             // location start/end (optional)
      "t": "The ability to ...",   // the text
      "at": "Monday, 5 March 2018 10:22:11",   // when it was made (free text, optional)
      "src": "kindle",             // which app wrote it: "kindle" | "android"
      "ts": "2026-12-17T10:00:00Z" // UTC time of the last change of THIS item (required)
    }
  },
  "cards": {
    "c:k:1a2b3c4d": {
      "b": "Deep Work", "f": "The ability to ... is becoming _____ rare.",   // book, front
      "k": "increasingly\n\nThe ability to ...",                              // back
      "n": 2.5, "i": 6, "r": 2,    // ease, interval in days, repetitions (SM-2)
      "d": "2026-12-23",           // next due date, local "YYYY-MM-DD"
      "nid": "k:1a2b3c4d",         // the note it came from (optional)
      "h": [[1766052300, 4]],      // answer log: [unix seconds, SM-2 grade 0/3/4/5], newest 40 (optional)
      "src": "android", "ts": "2026-12-17T10:05:00Z"
    }
  }
}
```

* **The answer log** (since plugin 0.14.0): every answer given on the Kindle is appended to the card's `h` as
  `[unix seconds, grade]` (again 0, hard 3, good 4, easy 5); the newest 40 are kept. When two copies of a card meet, the
  winning copy (newer `ts`) gets the union of both logs (duplicates dropped, sorted by time), so no answer is lost even
  if the other copy's schedule loses. Writers that do not know `h` must keep it; the Android app does.
* **The task of a note** (Android app, since plugin 0.13.0): a note of kind `"a"` that belongs to a task in the app carries
  `"tid"` (the app's task id), `"tk"` (task title), `"hb"` (habit name) and `"ph"` (phase name). The Kindle lists notes by
  task with these. A note written on the Kindle inside a task's list copies `tid`/`tk`/`hb`/`ph`; the app then files it under
  that task (only if the task id exists there). When a note moves to another task, or the task is renamed, the app writes
  the new fields with a newer `ts` and keeps the cloud's `b`/`t` if those are newer than its own copy. Older clients
  ignore these fields and keep them, since they never drop fields they do not know.
* **Notes written on the Kindle** (the notes browser, handbook 18.21.3) are ordinary notes: id `k:a:<hash>`, kind `"a"`,
  title in `b`, body in `t`, `src: "kindle"`. Editing any note on the Kindle changes `t` (and `b` for kind `"a"`) and `ts`;
  deleting writes the tombstone, and also one for the card `c:<note id>` if there is one.
* **Ids are opaque strings.** The Kindle uses `k:` + a hash of the clipping for its notes and `c:` + the note id for
  the card of a note. The Android app should use its own prefix (`a:<uuid>`), and `c:<note id>` for the card of a note,
  so that a card is never made twice for the same note.
* **Merge rule (both sides, every sync):** for every id in either copy keep the item with the greater `ts` (compare the
  ISO strings; always write UTC with a trailing `Z`). Never drop an item you did not write. Equal `ts`: keep your own.
* **Changing an item** (a review, an edit): update its fields **and set `ts` to now**. A review sets `n`, `i`, `r`, `d`,
  `ts` and `src`.
* **Deleting:** do not remove the id; set `"x": true` and `ts` to now (a tombstone). Everyone hides items with `x`.
* **Cards for notes:** if a highlight (`k: "h"`) has no card, whoever syncs next may create `c:<note id>`: front with the
  longest word blanked, back with that word and the text. A note `k: "n"` whose text is `question :: answer` becomes a
  card with front = question, back = answer. If both sides create the same id the merge keeps the newer one, which is
  harmless.
* **Sync loop:** `GET` → merge into the local copy → if the merged result differs from what the cloud had, `POST` with
  `baseUpdatedAt` = the `updatedAt` of that `GET` → on 409 start again (up to 3 times).
* **Size:** a few thousand notes and cards is a few hundred KB; the document is one JSON value, so keep notes' `t`
  reasonable and do not store books.

## Spaced repetition (SM-2), as the Kindle does it

Grades: again = 0, hard = 3, good = 4, easy = 5. If grade < 3: reps = 0, interval = 1, ease = max(1.3, ease − 0.2).
Otherwise ease = max(1.3, ease + 0.1 − (5 − g) × (0.08 + (5 − g) × 0.02)); reps 0 → interval 1, reps 1 → 6, else
round(interval × ease); reps += 1. Due date = today + interval days.

Newsletters are not part of this document: each Kindle fetches them from its own mailbox.

## The Android app's side (Singular Goals, "Kindle sync" in Settings)

* Its cards are `a:<id>` and its notes `a:<id>` with kind `"a"` (title in `b`, body in `t`); the Kindle makes no cards
  from kind `"a"` notes. The app deck name is the card's `b`.
* A kind `"a"` note from the Kindle becomes an ordinary note titled `b`; renaming it on either side updates `b`.
* Kindle items it imports are kept under the Kindle's own id (stored on the phone as `kc:` / `kn:` + that id) in decks
  `Kindle · <book>`, and written back under the Kindle's id, so nothing is duplicated.
* The app compares `ts` in whole seconds. It records each `h` answer it has not seen as a review (id
  `kr:<card>:<seconds>:<n>`, grades mapped again 0 -> Again, hard 3 -> Hard, good 4 -> Good, easy 5 -> Easy) and replays
  every answer of the card, from both devices in time order, through its FSRS scheduler. It then writes the card with the
  FSRS schedule (`i`, `r`, `d`) and a newer `ts` in the same sync, so the Kindle shows the phone's schedule. A card from an
  older plugin without `h` still has its newer Kindle schedule adopted as is.
