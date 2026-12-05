const status = document.getElementById('status');
const button = document.getElementById('action');
const search = document.getElementById('search');
const query = document.getElementById('query');
const searchStatus = document.getElementById('search-status');
const result = document.getElementById('result');
const rateLimitEl = document.getElementById('rate-limit');
const serverSetting = document.getElementById('server-setting');
const only1337 = document.getElementById('only-1337');
let currentLogin = null;

function renderRateLimit(stats) {
  if (!rateLimitEl) return;
  if (!currentLogin) {
    rateLimitEl.hidden = true;
    rateLimitEl.textContent = '';
    rateLimitEl.className = 'rate-limit';
    return;
  }
  const now = Date.now();
  const expired = !stats || !(stats.resetAt > now);
  const lookupsLimit = Number(stats?.lookupsLimit) || 60;
  const lookupsUsed = expired ? 0 : Math.max(0, Number(stats?.lookupsUsed) || 0);
  const refreshesLimit = Number(stats?.refreshesLimit) || 10;
  const refreshesUsed = expired ? 0 : Math.max(0, Number(stats?.refreshesUsed) || 0);
  rateLimitEl.textContent = `Lookups: ${lookupsUsed}/${lookupsLimit} · Refreshes: ${refreshesUsed}/${refreshesLimit} (per min)`;
  const highUsage = lookupsUsed / lookupsLimit >= 0.8 || refreshesUsed / refreshesLimit >= 0.8;
  rateLimitEl.className = highUsage ? 'rate-limit warn' : 'rate-limit';
  rateLimitEl.hidden = false;
}

function show(login, error, rateLimit) {
  currentLogin = login || null;
  status.textContent =
    error ||
    (login
      ? `Logged in as ${login}. Hover a name on Discord in your browser.`
      : 'Log in to see 42 profiles on Discord.');
  button.textContent = login ? 'Log out' : 'Log in with 42';
  button.className = login ? 'secondary' : '';
  button.dataset.action = login ? 'logout' : 'login';
  button.disabled = false;
  button.hidden = false;
  if (serverSetting) serverSetting.hidden = false;
  search.hidden = !login;
  renderRateLimit(rateLimit);
  if (!login) {
    result.replaceChildren();
    say('');
  } else {
    query.focus();
  }
}

function say(message) {
  searchStatus.textContent = message;
  searchStatus.hidden = !message;
}

// Accepts "jdoe", "@jdoe" or a whole nickname such as "Jane [jdoe]"
function readLogin(text) {
  const value = text.trim().toLowerCase();
  const login = value.match(/\[\s*([a-z0-9_-]+)\s*\]/)?.[1] || value.replace(/^@/, '');
  return /^[a-z][a-z0-9_-]{1,19}$/.test(login) ? login : null;
}

let latestSearch = 0;

async function findProfile(text) {
  const request = ++latestSearch;
  result.replaceChildren();
  const login = readLogin(text);
  if (!login) return say('Type a 42 login, such as jdoe.');
  say('Searching');
  let response;
  try {
    response = await chrome.runtime.sendMessage({ action: 'fetchUserProfile', username: login });
  } catch (error) {
    response = { success: false, error: error.message };
  }
  if (request !== latestSearch) return;
  if (response?.code === 'login_required') return show(null, response.error);
  if (!response?.success) return say(response?.error || 'No response');
  say('');
  showCard(response.data, search, { container: result });
}

search.addEventListener('submit', (event) => {
  event.preventDefault();
  findProfile(query.value);
});

async function send(action) {
  try {
    return await chrome.runtime.sendMessage({ action });
  } catch (error) {
    return { success: false, error: error.message };
  }
}

function askForAccess() {
  status.textContent = 'Allow access to Discord, 42 photos and the profile server.';
  button.textContent = 'Allow access';
  button.className = '';
  button.dataset.action = 'access';
  button.disabled = false;
  button.hidden = false;
  if (serverSetting) serverSetting.hidden = true;
  if (rateLimitEl) rateLimitEl.hidden = true;
}

async function loadSettings() {
  if (!only1337 || !chrome.storage?.local?.get) return;
  const { only1337Server } = await chrome.storage.local.get('only1337Server');
  only1337.checked = Boolean(only1337Server);
}

if (only1337) {
  only1337.addEventListener('change', () => {
    chrome.storage?.local?.set?.({ only1337Server: only1337.checked });
  });
}

if (chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.rateLimit) {
      renderRateLimit(changes.rateLimit.newValue);
    }
  });
}

function neededOrigins() {
  const manifest = chrome.runtime.getManifest();
  return [...manifest.host_permissions, ...manifest.content_scripts[0].matches];
}

async function start() {
  const wanted = neededOrigins();
  if (!(await chrome.permissions.contains({ origins: wanted }))) return askForAccess();
  await loadSettings();
  const result = await send('status');
  show(result?.login || null, result?.success === false ? result.error : null, result?.rateLimit);
}

button.addEventListener('click', async () => {
  const { action } = button.dataset;
  if (action === 'access') {
    // Must be requested directly from the click
    if (await chrome.permissions.request({ origins: neededOrigins() })) await start();
    return;
  }
  button.disabled = true;
  const result = await send(action);
  if (action === 'login') {
    show(result?.success ? result.login : null, result?.success ? null : result?.error);
  } else {
    show(result?.success ? null : currentLogin, result?.success ? null : result?.error);
  }
});

start();
