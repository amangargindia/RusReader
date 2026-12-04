# Instructions for Claude

- Always commit and push changes directly to `main` (GitHub Pages serves from it), so updates go live immediately. The owner has given standing permission for this. If you work on another branch, merge it into `main` and push when done.
- Edit the source in `src/` (index.html, css/, js/). Then run `npm install` (first time) and `npm run build`. This regenerates the root `index.html`: ES5 with polyfills for the Kindle browser, which is the file Pages serves. Commit both. Never hand-edit the root `index.html`.
- Run `npm test` before pushing (build, audit, feature tests, 10k end-to-end test, 60-day stress test).
- API keys live only in `ENCRYPTED_VAULT` in `src/js/vault.js` (XOR-hex, unlocked by the owner's PIN once per device; devices that unlocked before auto-unlock new vaults). The site must work out of the box after a push: no export step. Never write the PIN or plaintext keys into the repo. To change a key, re-encrypt the JSON `{"g": gist_token, "k": openai_key, "w": webhook_url}` with the PIN and replace the `ENCRYPTED_VAULT` string, then build.
- Never remove or replace the owner's keys/vault without being asked.
- Cloud sync is Supabase (project "RusReader", ref `hwttvokywncjuohcwrcb`), not GitHub Gists. The vault's `g` GitHub token is the sync key: the `leximeter-sync` edge function verifies it with GitHub. Function source: `supabase/functions/leximeter-sync/`. Schema: `supabase/migrations/`.
- The vocab sheet is `data/russian_10000.csv`. To ship a changed sheet, bump `BUNDLED_VOCAB_VERSION` in `src/js/state.js`. The next device to sync then replaces everyone's word list with it.
