# Handoff: finding the Focus Android app

This repository is **RusReader**: the reader website, the story job and the KOReader plugin. The **Focus
Android app** is in a different repository, **amangargindia/Test**.

- In Test, all code is on branch **`claude/vibrant-newton-eni1lp`**. Test's `main` is empty.
- Test's handoff guide is `docs/HANDOFF.md` on that branch. It covers the Android SDK setup, the build, test and
  release flow, and the owner's rules.
- To read it from here:
  ```
  gh api repos/amangargindia/Test/contents/docs/HANDOFF.md?ref=claude/vibrant-newton-eni1lp --jq .content | base64 -d
  ```
- To work on the app, start the session with the **"Focus and RusReader"** environment, attach
  **amangargindia/Test**, and pick that branch. The environment's setup script installs the Android SDK.

The two repositories meet in KindleStack sync: the plugin's `rr_stack.lua` and Test's `cloud/` share one
document. The format is in `docs/kindlestack-sync.md`. Change it in both repositories together.
