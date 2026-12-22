// Store version of the service worker. It holds no secret: login and profile
// lookups go through the server in config.js.
// Chrome runs this as a service worker. Firefox lists config.js in the manifest.
if (typeof importScripts === 'function') importScripts('config.js');

const { API_BASE, CLIENT_ID } = self.CONFIG;
const CACHE_TTL_MS = 5 * 60 * 1000;
const PROFILE_CACHE_MAX = 200;
const AVATAR_CACHE_MAX = 100;
const DEFAULT_LOOKUPS_LIMIT = 60;
const DEFAULT_REFRESHES_LIMIT = 10;

const profiles = new Map();
const coalitions = new Map();
const avatars = new Map();
const pending = new Map();

class LoginRequired extends Error {
  constructor() {
    super('Click the extension icon and log in with 42');
    this.code = 'login_required';
  }
}

const getSession = async () => (await chrome.storage.local.get('session')).session || null;

async function logOut() {
  profiles.clear();
  coalitions.clear();
  avatars.clear();
  pending.clear();
  await chrome.storage.local.remove(['session', 'login', 'rateLimit']);
}

function normalizeRateLimit(saved) {
  const now = Date.now();
  const nextMinute = (Math.floor(now / 60000) + 1) * 60000;
  if (!saved || !(saved.resetAt > now)) {
    return {
      lookupsUsed: 0,
      lookupsLimit: saved?.lookupsLimit || DEFAULT_LOOKUPS_LIMIT,
      refreshesUsed: 0,
      refreshesLimit: saved?.refreshesLimit || DEFAULT_REFRESHES_LIMIT,
      resetAt: nextMinute,
    };
  }
  return {
    lookupsUsed: Math.max(0, Number(saved.lookupsUsed) || 0),
    lookupsLimit: Number(saved.lookupsLimit) || DEFAULT_LOOKUPS_LIMIT,
    refreshesUsed: Math.max(0, Number(saved.refreshesUsed) || 0),
    refreshesLimit: Number(saved.refreshesLimit) || DEFAULT_REFRESHES_LIMIT,
    resetAt: saved.resetAt,
  };
}

async function recordRateLimit(response, { isRefresh = false } = {}) {
  const current = normalizeRateLimit((await chrome.storage.local.get('rateLimit')).rateLimit);
  const limit = Number(response.headers?.get?.('X-RateLimit-Limit'));
  const remaining = Number(response.headers?.get?.('X-RateLimit-Remaining'));
  const resetSec = Number(response.headers?.get?.('X-RateLimit-Reset'));
  const refLimit = Number(response.headers?.get?.('X-RefreshLimit-Limit'));
  const refRemaining = Number(response.headers?.get?.('X-RefreshLimit-Remaining'));

  const next =
    Number.isFinite(limit) && limit > 0 && Number.isFinite(remaining)
      ? {
          lookupsUsed: Math.max(0, limit - remaining),
          lookupsLimit: limit,
          refreshesUsed:
            Number.isFinite(refLimit) && refLimit > 0 && Number.isFinite(refRemaining)
              ? Math.max(0, refLimit - refRemaining)
              : current.refreshesUsed + (isRefresh ? 1 : 0),
          refreshesLimit: Number.isFinite(refLimit) && refLimit > 0 ? refLimit : current.refreshesLimit,
          resetAt: Number.isFinite(resetSec) && resetSec > 0 ? resetSec * 1000 : current.resetAt,
        }
      : {
          ...current,
          lookupsUsed: current.lookupsUsed + 1,
          refreshesUsed: current.refreshesUsed + (isRefresh ? 1 : 0),
        };

  await chrome.storage.local.set({ rateLimit: next });
}

async function readJson(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Server error ${response.status}`);
  return data;
}

async function logIn() {
  const redirectUri = chrome.identity.getRedirectURL();
  const state = crypto.randomUUID();
  const authUrl = new URL('https://api.intra.42.fr/oauth/authorize');
  authUrl.search = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'public',
    state,
  });

  const result = await chrome.identity.launchWebAuthFlow({ url: authUrl.href, interactive: true });
  if (!result) throw new Error('Login was cancelled');
  const params = new URL(result).searchParams;
  if (params.get('state') !== state || !params.get('code')) {
    throw new Error('Login was not completed');
  }

  const { session, login } = await readJson(
    await fetch(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: params.get('code'), redirectUri }),
    })
  );
  await chrome.storage.local.set({ session, login });
  return login;
}

async function serverGet(path) {
  const session = await getSession();
  if (!session) throw new LoginRequired();
  const response = await fetch(`${API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${session}` },
  });
  if (response.status === 401) {
    await logOut();
    throw new LoginRequired();
  }
  await recordRateLimit(response, { isRefresh: path.includes('refresh=1') });
  return readJson(response);
}

function cacheGet(store, key) {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt && entry.expiresAt <= Date.now()) {
    store.delete(key);
    return undefined;
  }
  store.delete(key);
  store.set(key, entry);
  return entry.value;
}

function cacheSet(store, key, value, maxEntries, ttlMs = 0) {
  store.delete(key);
  if (store.size >= maxEntries) store.delete(store.keys().next().value);
  store.set(key, { value, expiresAt: ttlMs ? Date.now() + ttlMs : 0 });
}

// Keeps one in-flight request per key and caches successful results with a TTL
function once(store, key, load, { max = PROFILE_CACHE_MAX, ttlMs = CACHE_TTL_MS } = {}) {
  const hit = cacheGet(store, key);
  if (hit !== undefined) return Promise.resolve(hit);
  const pendingKey = `${store === coalitions ? 'c' : 'p'}:${key}`;
  if (!pending.has(pendingKey)) {
    const request = load()
      .then((value) => {
        cacheSet(store, key, value, max, ttlMs);
        return value;
      })
      .finally(() => pending.delete(pendingKey));
    pending.set(pendingKey, request);
  }
  return pending.get(pendingKey);
}

// The 42 image server refuses anonymous requests, so this uses the student's
// intra cookies. Discord blocks the CDN, so the page receives a data URL.
async function fetchImageAsDataUrl(url) {
  if (typeof url !== 'string' || !url.startsWith('https://cdn.intra.42.fr/')) return null;
  try {
    const response = await fetch(url, { credentials: 'include' });
    const type = response.headers.get('content-type') || '';
    if (!response.ok || !type.startsWith('image/')) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return `data:${type};base64,${btoa(binary)}`;
  } catch {
    return null;
  }
}

async function fetchAvatar(urls) {
  for (const url of urls) {
    const cached = cacheGet(avatars, url);
    if (cached) return cached;
    const dataUrl = await fetchImageAsDataUrl(url);
    if (dataUrl) {
      cacheSet(avatars, url, dataUrl, AVATAR_CACHE_MAX);
      return dataUrl;
    }
  }
  return null;
}

const handlers = {
  async status() {
    const { session, login, rateLimit } = await chrome.storage.local.get(['session', 'login', 'rateLimit']);
    return {
      success: true,
      login: session ? login : null,
      rateLimit: session ? normalizeRateLimit(rateLimit) : null,
    };
  },
  async login() {
    return { success: true, login: await logIn() };
  },
  async logout() {
    await logOut();
    return { success: true };
  },
  async fetchUserProfile({ username, forceRefresh = false }) {
    // Checked first, so cached profiles are not shown after logging out
    if (!(await getSession())) throw new LoginRequired();
    const login = String(username || '').trim().toLowerCase();
    if (!login) throw new Error('Invalid login');
    if (forceRefresh) profiles.delete(login);
    const query = forceRefresh ? '?refresh=1' : '';
    const data = await once(profiles, login, () =>
      serverGet(`/profiles/${encodeURIComponent(login)}${query}`)
    );
    if (Array.isArray(data?.possible_image_urls) && data.possible_image_urls.length) {
      fetchAvatar(data.possible_image_urls).catch(() => {});
    }
    return { success: true, data };
  },
  async fetchCoalition({ userId, forceRefresh = false }) {
    if (!(await getSession())) throw new LoginRequired();
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) return { success: false, coalition: null };
    if (forceRefresh) coalitions.delete(id);
    const query = forceRefresh ? '?refresh=1' : '';
    const { coalition } = await once(coalitions, id, () => serverGet(`/coalitions/${id}${query}`));
    return { success: Boolean(coalition), coalition };
  },
  async fetchAvatar({ urls }) {
    const dataUrl = await fetchAvatar(Array.isArray(urls) ? urls : []);
    return { success: Boolean(dataUrl), dataUrl };
  },
};

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || typeof request.action !== 'string' || !Object.hasOwn(handlers, request.action)) {
    return false;
  }
  handlers[request.action](request)
    .then(sendResponse)
    .catch((error) => sendResponse({ success: false, error: error.message, code: error.code }));
  return true;
});
