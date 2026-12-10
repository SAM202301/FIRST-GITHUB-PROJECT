# Habits app

Offline habit-tracker web app (plain HTML/CSS/JS, no build step), served by
GitHub Pages from the default branch: https://sam202301.github.io/FIRST-GITHUB-PROJECT/

## Releasing a change

The installed app only offers an update when the version changes. For every
change that should reach the phone:

1. Bump the version in **all three** places (they must match):
   - `APP_VERSION` in `app.js`
   - `VERSION` in `sw.js`
   - `"version"` in `version.json`
2. Write a one-sentence, user-facing `"notes"` in `version.json`; it is shown
   in the "Update available" banner.
3. If you add a new file the app needs offline, add it to `FILES` in `sw.js`.
4. `INSTALL_IMMEDIATELY` in `sw.js`: `true` makes the release install on its
   own (even while the app is locked); `false` waits for the person to tap
   "Install update". Use `true` for fixes that unblock someone.

The app lock (`habits.lock` in localStorage) is kept out of backups. Never add
a way past it that doesn't require the iPhone's own Face ID or passcode
(WebAuthn with user verification) or the backup PIN. The one exception is the
owner-requested, one-time reset in v1.5.4 (`LOCK_RESET_FLAG` in `app.js`); it
only ever fires on the first run of that code, so leave the flag logic intact.

User data lives only in the phone's localStorage (`habits.v1`); never change
its shape without migrating existing data in `load()`.

## Apply app (`apply/`)

A second, separate app served at
https://sam202301.github.io/FIRST-GITHUB-PROJECT/apply/ — the phone dashboard
for the study and work agents in the private repo `SAM202301/application-agents`.

- It has its own service worker scoped to `apply/`; don't touch the Habits
  files when changing it (and vice versa).
- **No personal data in this public repo.** The app reads and writes the
  private repo's `tracker/*.json`, `tracker/runs.log` and `drafts/` through the
  GitHub API with a token kept only in the phone's localStorage (`apply.token`).
- Releasing: bump `APP_VERSION` in `apply/app.js`, `VERSION` in `apply/sw.js`
  and `"version"` in `apply/version.json` together, with a one-sentence `"notes"`.
