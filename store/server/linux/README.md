# Running the Local Server on Linux

Runs `store/server/worker.js` natively on Linux with Node.js (v18+) and zero npm packages.

## 1. Prerequisites
- **Node.js** (v18+) on Linux — `install-startup.sh` attempts to install `nodejs` automatically via `apt-get`, `dnf`, `pacman`, or `zypper` if it's missing.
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
- Run:
  ```bash
  ./store/server/linux/install-startup.sh
  ```
- It installs and enables a `systemd --user` service (`~/.config/systemd/user/profile-hover-42-server.service`), starts the server immediately, and auto-starts it at login so you just open Chrome normally.
- View logs with `journalctl --user -u profile-hover-42-server.service -f`.
- To stop and remove it later, run:
  ```bash
  ./store/server/linux/uninstall-startup.sh
  ```
