# Running the Local Server on macOS

Runs `store/server/worker.js` natively on macOS with Node.js (v18+) and zero npm packages.

## 1. Prerequisites
- **Node.js** (v18+) on macOS — `install-startup.command` installs Node.js automatically via Homebrew if it's missing.
- A 42 OAuth app created at `https://profile.intra.42.fr/oauth/applications/new` with Redirect URI:
  ```
  https://odjjcjcdkclompgcnnidkmngnnlgplib.chromiumapp.org/
  ```

## 2. Add your keys
Copy `store/server/.dev.vars.example` to `store/server/.dev.vars` (gitignored) and fill in:
- `CLIENT_ID` (your 42 OAuth UID, starts with `u-`)
- `CLIENT_SECRET` (your 42 OAuth Secret, starts with `s-`)
- `SESSION_KEY` (any random 32+ character string)

## 3. Build the extension for localhost
From the repo root:
```bash
node store/build.mjs --api http://localhost:8787 --client-id YOUR_CLIENT_ID --no-zip
```
Load `store/dist-share` as an unpacked extension in `chrome://extensions`.

## 4. Enable auto-start
- Double-click **`store/server/macos/install-startup.command`** (or run it in Terminal).
- It installs a macOS LaunchAgent (`~/Library/LaunchAgents/com.profile-hover-42.local-server.plist`), starts the server immediately, and auto-starts it at login so you just open Chrome normally.
- Logs are written to `~/Library/Logs/profile-hover-42-server.log`.
- To stop and remove it later, run **`store/server/macos/uninstall-startup.command`**.
