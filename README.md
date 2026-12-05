# 1337 Discord Profile Hover

Hover a 1337 / 42 login on Discord in your browser and see that student's profile
card. You can also search any login from the extension's popup.

Unofficial. Not made or endorsed by 1337, 42 or Discord.

## Download

| Browser | File |
|---|---|
| Chrome, Edge, Brave | [**Download for Chrome**](https://github.com/radouane-tamouss/profile-hover-42/releases/latest/download/profile-hover-42-chrome-share.zip) |
| Firefox 140 or newer | [**Download for Firefox**](https://github.com/radouane-tamouss/profile-hover-42/releases/latest/download/profile-hover-42-firefox.zip) |

<p align="center">
  <img src="demo/screenshot.png" width="700" alt="The profile card in its first view and expanded, with the photo and all student details blurred">
</p>

<p align="center"><sub>First view, and after clicking More. The photo and all student details are blurred.</sub></p>

## Install in Chrome, Edge or Brave

1. Unzip the download into a folder you will keep.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose that folder.
4. Click the extension icon, then **Log in with 42**.
5. Reload Discord in the browser and hover a name such as `Name [login]`.

To update, replace the folder's files with the new ones and click reload.

## Install in Firefox

The add-on is not signed by Mozilla yet, so Firefox removes it when it restarts.

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on** and choose the downloaded zip.
3. Click the extension icon, allow access if asked, then **Log in with 42**.
4. Reload Discord.

## Features

- A card with the photo, level, coalition, campus, seat and projects in progress.
- **More** shows evaluation points, wallet, recent projects, skills and email.
- Copy the login, refresh the card or open the profile on intra.
- Search any login from the popup, without finding that person on Discord.
- The popup shows how many lookups and refreshes you have used this minute.

## Good to know

- Cards appear on any Discord server. To limit them to the 1337 server, tick
  **Only show cards on the 1337 Discord server** in the popup.
- It works in Discord in the browser, not in the desktop app.
- Photos may need you to be signed in to intra in the same browser.
- You log in on 42's own page, so the extension never sees your password. See the
  [privacy policy](store/PRIVACY.md).

## How it works

- `content.js`, `styles.css`: find the login under the cursor and draw the card.
- `store/extension/`: background script and login popup. No secret is shipped.
- `store/server/`: a Cloudflare Worker that holds the 42 app secret and calls the
  42 API. Only logged-in students can look up profiles.

## Build your own

You need a 42 API app and a free Cloudflare account. Follow
[store/README.md](store/README.md). To build the Chrome and Firefox packages:

```bash
node store/build.mjs --api https://YOUR_SERVER --client-id YOUR_APP_UID
```

`store/server/wrangler.toml`, `SHARE_KEY`, and `FIREFOX_ID` in `store/build.mjs`
belong to the original deployment. Replace the app UID, redirect addresses, and
Firefox add-on ID (or pass `--firefox-id`) with yours.

## Tests

```bash
node --test store/test/*.test.mjs
```

## License

[MIT](LICENSE)
