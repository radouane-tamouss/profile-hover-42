# Running the Local Server on Windows (No WSL Required)

Runs `store/server/worker.js` natively on Windows with Node.js (v18+) and zero npm packages.

## 1. Prerequisites
- **Node.js** (v18+) on Windows — `install-startup.bat` installs Node.js LTS automatically via `winget` if it's missing.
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
From the repo root (in Windows PowerShell or Command Prompt):
```powershell
node store/build.mjs --api http://localhost:8787 --client-id YOUR_CLIENT_ID --no-zip
```
Load `store/dist-share` as an unpacked extension in `chrome://extensions`.

## 4. Enable auto-start
- Double-click **`store\server\windows\install-startup.bat`** once.
- It starts the server silently in the background right away and sets it to start automatically at Windows login, so you just open Chrome normally.
- To stop and remove it later, double-click **`store\server\windows\uninstall-startup.bat`**.
