// Server for "1337 Discord Profile Hover" (Cloudflare Worker).
//
// It is the only place that knows the 42 client secret. Students log in with
// 42, receive a signed session from this server, and read profiles through it.
// Their own 42 token is used once, to learn who they are, then dropped.

const API = 'https://api.intra.42.fr';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX_ENTRIES = 500;
const USAGE_MAX_ENTRIES = 2000;
const REQUESTS_PER_MINUTE = 60;
const REFRESH_REQUESTS_PER_MINUTE = 10;
const LOGIN_REQUESTS_PER_MINUTE = 120;
const LOGIN_FAILURES_PER_MINUTE = 20;
const LOGIN_PATTERN = /^[a-z][a-z0-9_-]{1,19}$/;

// Per-instance memory. It is lost when the Worker restarts, which is fine.
const cache = new Map();
const pending = new Map();
const usage = new Map();
let appToken = null;
let appTokenPending = null;

class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

const json = (body, status = 200, extraHeaders = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extraHeaders },
  });

const list = (value) => (value || '').split(',').map((v) => v.trim()).filter(Boolean);

// ---- Sessions --------------------------------------------------------------

const encoder = new TextEncoder();
const toBase64Url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const fromBase64Url = (text) =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

function hmacKey(secret) {
  if (!secret || secret.length < 32) {
    throw new HttpError(500, 'Server is not configured (SESSION_KEY)');
  }
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

async function signSession(login, env) {
  const payload = toBase64Url(
    encoder.encode(JSON.stringify({ login, exp: Date.now() + SESSION_TTL_MS }))
  );
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(env.SESSION_KEY), encoder.encode(payload));
  return `${payload}.${toBase64Url(signature)}`;
}

async function requireSession(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const expired = new HttpError(401, 'Log in with 42 again');
  if (!auth.startsWith('Bearer ')) throw expired;
  const [payload, signature, extra] = auth.slice(7).split('.');
  if (!payload || !signature || extra !== undefined) throw expired;

  const key = await hmacKey(env.SESSION_KEY);
  let session;
  try {
    const valid = await crypto.subtle.verify('HMAC', key, fromBase64Url(signature), encoder.encode(payload));
    if (!valid) throw expired;
    session = JSON.parse(new TextDecoder().decode(fromBase64Url(payload)));
  } catch {
    throw expired;
  }
  if (!(session.exp > Date.now())) throw expired;
  return session;
}

// Best effort: counts per Worker instance, enough to stop a runaway client
function recordUsage(key) {
  const minute = Math.floor(Date.now() / 60000);
  if (usage.size >= USAGE_MAX_ENTRIES) {
    for (const [k, v] of usage) {
      if (v.minute !== minute) usage.delete(k);
    }
    if (usage.size >= USAGE_MAX_ENTRIES) usage.delete(usage.keys().next().value);
  }
  const entry = usage.get(key);
  if (!entry || entry.minute !== minute) {
    usage.set(key, { minute, count: 1 });
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

function rateLimit(key, limit = REQUESTS_PER_MINUTE, message = 'Too many lookups, wait a minute') {
  if (recordUsage(key) > limit) {
    throw new HttpError(429, message);
  }
}

function checkRateLimit(key, limit, message) {
  const minute = Math.floor(Date.now() / 60000);
  const entry = usage.get(key);
  if (entry && entry.minute === minute && entry.count >= limit) {
    throw new HttpError(429, message);
  }
}

function getUsageCount(key, minute) {
  const entry = usage.get(key);
  return entry && entry.minute === minute ? entry.count : 0;
}

function rateLimitHeaders(login) {
  const minute = Math.floor(Date.now() / 60000);
  const lookupsUsed = getUsageCount(`user:${login}`, minute);
  const refreshesUsed = getUsageCount(`refresh:${login}`, minute);
  return {
    'X-RateLimit-Limit': String(REQUESTS_PER_MINUTE),
    'X-RateLimit-Remaining': String(Math.max(0, REQUESTS_PER_MINUTE - lookupsUsed)),
    'X-RateLimit-Reset': String((minute + 1) * 60),
    'X-RefreshLimit-Limit': String(REFRESH_REQUESTS_PER_MINUTE),
    'X-RefreshLimit-Remaining': String(Math.max(0, REFRESH_REQUESTS_PER_MINUTE - refreshesUsed)),
  };
}

// ---- 42 API ----------------------------------------------------------------

async function requestToken(env, params) {
  const response = await fetch(`${API}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.CLIENT_ID,
      client_secret: env.CLIENT_SECRET,
      ...params,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.access_token) {
    // The reason goes to the server log only
    console.error('42 token request failed', response.status, data.error);
    return null;
  }
  return data;
}

async function getAppToken(env) {
  if (appToken && appToken.expiresAt > Date.now() + 30000) return appToken.value;
  if (!appTokenPending) {
    appTokenPending = requestToken(env, { grant_type: 'client_credentials' })
      .then((data) => {
        if (!data) throw new HttpError(502, 'The server could not sign in to 42');
        const ttlSeconds = Number(data.expires_in) || 3600;
        appToken = { value: data.access_token, expiresAt: Date.now() + ttlSeconds * 1000 };
        return appToken.value;
      })
      .finally(() => {
        appTokenPending = null;
      });
  }
  return appTokenPending;
}

async function apiGet(env, path, retries = 1) {
  const response = await fetch(`${API}/v2${path}`, {
    headers: { Authorization: `Bearer ${await getAppToken(env)}` },
  });
  if (response.ok) return response.json();
  if (retries > 0 && (response.status === 401 || response.status === 429)) {
    if (response.status === 401) {
      appToken = null;
    } else {
      const retryAfter = Number(response.headers.get('Retry-After'));
      const delayMs =
        Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 5000) : 1100;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    return apiGet(env, path, retries - 1);
  }
  if (response.status === 404) throw new HttpError(404, 'No 42 profile with this login');
  if (response.status === 429) throw new HttpError(429, '42 is busy, try again shortly');
  throw new HttpError(502, `42 answered with ${response.status}`);
}

// Serves from memory, and merges identical requests that arrive together
async function cached(key, load, { bypassCache = false } = {}) {
  if (!bypassCache) {
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) {
      cache.delete(key);
      cache.set(key, hit);
      return hit.value;
    }
    if (pending.has(key)) return pending.get(key);
  }
  const request = load()
    .then((value) => {
      cache.delete(key);
      if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
      cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
      return value;
    })
    .finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    });
  pending.set(key, request);
  return request;
}

function pickCursus(cursusUsers = []) {
  return (
    cursusUsers.find((c) => c.cursus_id === 21 || c.cursus?.slug === '42cursus') ||
    cursusUsers.find(
      (c) => /42/i.test(c.cursus?.name || '') && !/piscine/i.test(c.cursus?.name || '')
    ) ||
    cursusUsers.find((c) => /42/i.test(c.cursus?.name || '')) ||
    cursusUsers[cursusUsers.length - 1] ||
    {}
  );
}

function pickCampus(user) {
  const campuses = user.campus || [];
  const primary = (user.campus_users || []).find((cu) => cu.is_primary);
  if (primary) {
    const match = campuses.find((c) => c.id === primary.campus_id);
    if (match?.name) return match.name;
  }
  return campuses[campuses.length - 1]?.name || 'Unknown';
}

// Only the fields the card shows leave the server
export function buildProfile(user) {
  const cursus = pickCursus(user.cursus_users);
  const versions = user.image?.versions || {};
  const projects = (user.projects_users || []).filter(
    (p) => !cursus.cursus_id || (p.cursus_ids || []).includes(cursus.cursus_id)
  );
  const toProject = (p) => ({
    name: p.project?.name || 'Project',
    mark: p.final_mark,
    validated: p['validated?'] === true,
  });
  const finished = projects
    .filter((p) => p.status === 'finished')
    .sort((a, b) => String(b.marked_at || '').localeCompare(String(a.marked_at || '')));

  return {
    id: user.id,
    login: user.login,
    display_name: user.displayname || user.login,
    email: user.email,
    possible_image_urls: [versions.large, versions.medium, user.image?.link, versions.small].filter(Boolean),
    level: cursus.level || 0,
    cursus_name: cursus.cursus?.name || '42 Cursus',
    grade: cursus.grade || null,
    blackholed_at: cursus.blackholed_at || null,
    skills: [...(cursus.skills || [])]
      .sort((a, b) => b.level - a.level)
      .slice(0, 3)
      .map((skill) => ({ name: skill.name, level: skill.level })),
    current_projects: projects
      .filter((p) => p.status !== 'finished' && p.status !== 'parent')
      .slice(0, 4)
      .map(toProject),
    recent_projects: finished.slice(0, 4).map(toProject),
    validated_count: finished.filter((p) => p['validated?'] === true).length,
    campus: pickCampus(user),
    wallet: user.wallet || 0,
    correction_point: user.correction_point || 0,
    location: user.location || null,
    pool_month: user.pool_month || null,
    pool_year: user.pool_year || null,
    alumni: Boolean(user['alumni?']),
    staff: Boolean(user['staff?']),
    intra_url: `https://profile.intra.42.fr/users/${encodeURIComponent(user.login)}`,
  };
}

// ---- Routes ----------------------------------------------------------------

async function logIn(request, env) {
  const body = await request.json().catch(() => null);
  const { code, redirectUri } = body || {};
  if (typeof code !== 'string' || !code || typeof redirectUri !== 'string') {
    throw new HttpError(400, 'Missing login code');
  }
  if (!list(env.ALLOWED_REDIRECTS).includes(redirectUri)) {
    throw new HttpError(403, 'This copy of the extension is not allowed to log in');
  }

  const token = await requestToken(env, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });
  if (!token) throw new HttpError(401, '42 refused the login, try again');

  const response = await fetch(`${API}/v2/me`, {
    headers: { Authorization: `Bearer ${token.access_token}` },
  });
  if (!response.ok) throw new HttpError(502, 'Could not read your 42 account');
  const me = await response.json();

  // Optional: limit access to certain campuses
  const campuses = list(env.ALLOWED_CAMPUS_IDS);
  if (campuses.length && !(me.campus || []).some((c) => campuses.includes(String(c.id)))) {
    throw new HttpError(403, 'Your campus does not have access');
  }

  return json({ session: await signSession(me.login, env), login: me.login });
}

async function route(request, env) {
  const { pathname, searchParams } = new URL(request.url);

  if (pathname === '/auth/login') {
    if (request.method !== 'POST') throw new HttpError(405, 'Use POST');
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    checkRateLimit(`login-fail:${ip}`, LOGIN_FAILURES_PER_MINUTE, 'Too many failed login attempts, wait a minute');
    rateLimit(`login:${ip}`, LOGIN_REQUESTS_PER_MINUTE, 'Too many login attempts, wait a minute');
    try {
      return await logIn(request, env);
    } catch (error) {
      if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
        recordUsage(`login-fail:${ip}`);
      }
      throw error;
    }
  }

  const profile = pathname.match(/^\/profiles\/([^/]+)$/);
  const coalition = pathname.match(/^\/coalitions\/(\d{1,10})$/);
  if (request.method !== 'GET' || (!profile && !coalition)) throw new HttpError(404, 'Not found');

  const session = await requireSession(request, env);
  const refresh = searchParams.get('refresh') === '1';
  try {
    rateLimit(`user:${session.login}`);
    if (refresh) {
      rateLimit(`refresh:${session.login}`, REFRESH_REQUESTS_PER_MINUTE, 'Too many refreshes, wait a minute');
    }
  } catch (error) {
    if (error instanceof HttpError) error.headers = rateLimitHeaders(session.login);
    throw error;
  }
  const headers = rateLimitHeaders(session.login);

  if (profile) {
    const login = profile[1];
    if (!LOGIN_PATTERN.test(login)) throw new HttpError(400, 'Invalid login', headers);
    return json(
      await cached(`user:${login}`, async () => buildProfile(await apiGet(env, `/users/${login}`)), {
        bypassCache: refresh,
      }),
      200,
      headers
    );
  }

  return json(
    await cached(
      `coalition:${coalition[1]}`,
      async () => {
        const all = await apiGet(env, `/users/${coalition[1]}/coalitions`);
        const last = Array.isArray(all) ? all[all.length - 1] : null;
        return { coalition: last ? { name: last.name, color: last.color } : null };
      },
      { bypassCache: refresh }
    ),
    200,
    headers
  );
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status, error.headers);
      console.error(error);
      return json({ error: 'Server error' }, 500);
    }
  },
};

// Used by the tests
export function resetState() {
  cache.clear();
  pending.clear();
  usage.clear();
  appToken = null;
  appTokenPending = null;
}
