# Instructions for Claude

- Always commit and push changes directly to `main` (the GitHub Pages site serves from it), so updates go live immediately. The owner has given standing permission for this.
- The app is a single file: `index.html`.
- API keys live in `ENCRYPTED_VAULT` inside `index.html` (XOR-hex, unlocked by the owner's PIN on each device). Never write the PIN or plaintext keys into the repo. To change a key, re-encrypt the JSON `{"g": gist_token, "k": openai_key, "w": webhook_url}` with the PIN and replace the `ENCRYPTED_VAULT` string.
