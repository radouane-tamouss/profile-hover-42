// Runs the built extension service worker against the real server code, with a
// fake 42 API, Chrome stubbed and no network.
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import worker, { buildProfile, resetState } from '../server/worker.js';

if (!globalThis.crypto) {
  globalThis.crypto = webcrypto;
}

const store = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = mkdtempSync(join(tmpdir(), 'ph42-'));
execFileSync('node', [
  join(store, 'build.mjs'), '--api', 'https://server.test', '--client-id', 'u-test', '--out', dist, '--no-zip',
]);

after(() => {
  for (const dir of [dist, `${dist}-share`, `${dist}-firefox`]) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const REDIRECT = 'https://abc.chromiumapp.org/';
const env = {
  CLIENT_ID: 'u-test',
  CLIENT_SECRET: 'fake-secret-for-tests',
  SESSION_KEY: 'k'.repeat(64),
  ALLOWED_REDIRECTS: REDIRECT,
};
let calls;

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
async function fake42(input, init = {}) {
  const url = new URL(input);
  calls.push(url.pathname);
  if (url.pathname === '/oauth/token') {
    const body = new URLSearchParams(init.body);
    if (body.get('code') === 'bad') return reply({ error: 'invalid_grant' }, 401);
    return reply({ access_token: body.get('grant_type'), expires_in: 7200 });
  }
  if (url.pathname === '/v2/me') return reply({ login: 'tester', campus: [{ id: 16 }] });
  if (url.pathname === '/v2/users/jdoe') {
    return reply({ id: 7, login: 'jdoe', phone: 'private', cursus_users: [], projects_users: [] });
  }
  if (url.pathname === '/v2/users/7/coalitions') return reply([{ name: 'Freax', color: '#b061ff' }]);
  return reply({}, 404);
}
globalThis.fetch = fake42;

const call = (path, init, overrides) =>
  worker.fetch(new Request(`https://server.test${path}`, init), { ...env, ...overrides });
const login = (body, overrides) =>
  call('/auth/login', { method: 'POST', body: JSON.stringify(body) }, overrides);

function startExtension({ tamperState = false, firefox = false } = {}) {
  const saved = {};
  let listener;
  const chrome = {
    storage: {
      local: {
        get: async (keys) => Object.fromEntries([keys].flat().map((k) => [k, saved[k]])),
        set: async (values) => Object.assign(saved, values),
        remove: async (keys) => [keys].flat().forEach((k) => delete saved[k]),
      },
    },
    identity: {
      getRedirectURL: () => REDIRECT,
      launchWebAuthFlow: async ({ url }) => {
        const state = tamperState ? 'other' : new URL(url).searchParams.get('state');
        return `${REDIRECT}?code=good&state=${state}`;
      },
    },
    runtime: { onMessage: { addListener: (fn) => (listener = fn) } },
  };
  const context = vm.createContext({
    chrome, URL, URLSearchParams, crypto, btoa, console,
    fetch: (url, init) => worker.fetch(new Request(url, init), env),
  });
  context.self = context;
  const dir = firefox ? `${dist}-firefox` : dist;
  const run = (file) => vm.runInContext(readFileSync(join(dir, file), 'utf8'), context);
  if (firefox) {
    // No importScripts: the manifest loads the files in order
    JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).background.scripts.forEach(run);
  } else {
    context.importScripts = run;
    run('background.js');
  }
  const send = (message) => new Promise((resolve) => listener(message, {}, resolve));
  return { send, saved };
}

beforeEach(() => {
  calls = [];
  resetState();
});

test('asks to log in before showing profiles', async () => {
  const result = await startExtension().send({ action: 'fetchUserProfile', username: 'jdoe' });
  assert.equal(result.code, 'login_required');
  assert.equal(calls.length, 0);
});

test('logs in, loads a profile once, then logs out', async () => {
  const { send, saved } = startExtension();
  assert.equal((await send({ action: 'login' })).login, 'tester');

  const first = await send({ action: 'fetchUserProfile', username: 'jdoe' });
  await send({ action: 'fetchUserProfile', username: 'jdoe' });
  assert.equal(first.data.login, 'jdoe');
  assert.equal(first.data.phone, undefined);
  assert.equal(calls.filter((p) => p === '/v2/users/jdoe').length, 1);
  assert.equal((await send({ action: 'fetchCoalition', userId: 7 })).coalition.name, 'Freax');

  await send({ action: 'logout' });
  assert.equal(saved.session, undefined);
  assert.equal((await send({ action: 'fetchUserProfile', username: 'jdoe' })).code, 'login_required');
});

test('the Firefox build logs in and loads a profile', async () => {
  const { send } = startExtension({ firefox: true });
  assert.equal((await send({ action: 'login' })).login, 'tester');
  assert.equal((await send({ action: 'fetchUserProfile', username: 'jdoe' })).data.login, 'jdoe');
});

test('rejects a login whose state does not match', async () => {
  const result = await startExtension({ tamperState: true }).send({ action: 'login' });
  assert.equal(result.success, false);
  assert.equal(calls.length, 0);
});

test('reports an unknown student', async () => {
  const { send } = startExtension();
  await send({ action: 'login' });
  const result = await send({ action: 'fetchUserProfile', username: 'nobody' });
  assert.match(result.error, /No 42 profile/);
});

test('server refuses unknown extensions, bad codes and other campuses', async () => {
  assert.equal((await login({ code: 'good', redirectUri: 'https://evil.chromiumapp.org/' })).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await login({ code: 'bad', redirectUri: REDIRECT })).status, 401);
  assert.equal((await login({ code: 'good', redirectUri: REDIRECT }, { ALLOWED_CAMPUS_IDS: '1' })).status, 403);
  assert.equal((await login({ code: 'good', redirectUri: REDIRECT }, { ALLOWED_CAMPUS_IDS: '1,16' })).status, 200);
});

test('server rejects missing, forged and expired sessions', async () => {
  const { session } = await (await login({ code: 'good', redirectUri: REDIRECT })).json();
  const get = (token, overrides) =>
    call('/profiles/jdoe', { headers: { Authorization: `Bearer ${token}` } }, overrides);
  const forged = `${Buffer.from('{"login":"x","exp":9e15}').toString('base64url')}.${session.split('.')[1]}`;

  assert.equal((await call('/profiles/jdoe')).status, 401);
  assert.equal((await get(forged)).status, 401);
  assert.equal((await get('%%%.%%%')).status, 401);
  assert.equal((await get(session, { SESSION_KEY: 'z'.repeat(64) })).status, 401);
  assert.equal((await get(session)).status, 200);

  const realNow = Date.now;
  Date.now = () => realNow() + 31 * 86400000;
  try {
    assert.equal((await get(session)).status, 401);
  } finally {
    Date.now = realNow;
  }
});

test('server limits how fast one student can look people up', async () => {
  const { session } = await (await login({ code: 'good', redirectUri: REDIRECT })).json();
  let status;
  for (let i = 0; i < 62; i++) {
    status = (await call('/profiles/jdoe', { headers: { Authorization: `Bearer ${session}` } })).status;
  }
  assert.equal(status, 429);
});

test('server allows campus Wi-Fi login bursts while limiting failed attempts per IP', async () => {
  const sharedHeaders = { 'CF-Connecting-IP': '198.51.100.10' };
  for (let i = 0; i < 25; i++) {
    const res = await call(
      '/auth/login',
      { method: 'POST', headers: sharedHeaders, body: JSON.stringify({ code: 'good', redirectUri: REDIRECT }) }
    );
    assert.equal(res.status, 200);
  }

  const attackerHeaders = { 'CF-Connecting-IP': '198.51.100.99' };
  for (let i = 0; i < 20; i++) {
    const res = await call(
      '/auth/login',
      { method: 'POST', headers: attackerHeaders, body: JSON.stringify({ code: 'bad', redirectUri: REDIRECT }) }
    );
    assert.equal(res.status, 401);
  }
  const blocked = await call(
    '/auth/login',
    { method: 'POST', headers: attackerHeaders, body: JSON.stringify({ code: 'good', redirectUri: REDIRECT }) }
  );
  assert.equal(blocked.status, 429);
});

test('the package holds no secret and no debug logging', () => {
  for (const dir of [dist, `${dist}-share`, `${dist}-firefox`]) {
    const files = readdirSync(dir, { recursive: true }).filter((f) => /\.(js|json|html)$/.test(f));
    for (const file of files) {
      assert.doesNotMatch(readFileSync(join(dir, file), 'utf8'), /s-s4t2|CLIENT_SECRET|client_secret/, file);
    }
    assert.match(readFileSync(join(dir, 'content.js'), 'utf8'), /^const DEBUG = false;/m);
  }
});

test('only the shared Chrome package carries the fixed key', () => {
  const manifest = (dir) => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  assert.ok(manifest(`${dist}-share`).key);
  assert.equal(manifest(dist).key, undefined);
  assert.equal(manifest(`${dist}-firefox`).key, undefined);
});

test('buildProfile prefers 42cursus over piscine and selects primary campus', () => {
  const profile = buildProfile({
    id: 42,
    login: 'jdoe',
    displayname: 'Jane Doe',
    campus: [
      { id: 1, name: 'Paris' },
      { id: 16, name: 'Khouribga' },
    ],
    campus_users: [
      { campus_id: 1, is_primary: false },
      { campus_id: 16, is_primary: true },
    ],
    cursus_users: [
      { cursus_id: 9, level: 4.5, cursus: { name: '42 Piscine', slug: 'c-piscine' }, skills: [] },
      { cursus_id: 21, level: 9.25, grade: 'Member', cursus: { name: '42cursus', slug: '42cursus' }, skills: [] },
    ],
    projects_users: [],
  });
  assert.equal(profile.cursus_name, '42cursus');
  assert.equal(profile.level, 9.25);
  assert.equal(profile.campus, 'Khouribga');
});

test('background worker handles invalid coalition IDs and forceRefresh bypasses worker cache', async () => {
  const { send } = startExtension();
  await send({ action: 'login' });
  const bad = await send({ action: 'fetchCoalition', userId: 'not-a-number' });
  assert.equal(bad.success, false);
  assert.equal(calls.filter((p) => p.includes('/coalitions')).length, 0);

  await send({ action: 'fetchUserProfile', username: 'jdoe' });
  await send({ action: 'fetchUserProfile', username: 'jdoe', forceRefresh: true });
  assert.equal(calls.filter((p) => p === '/v2/users/jdoe').length, 2);

  const statusAfter = await send({ action: 'status' });
  assert.equal(statusAfter.rateLimit.lookupsUsed, 2);
  assert.equal(statusAfter.rateLimit.lookupsLimit, 60);
  assert.equal(statusAfter.rateLimit.refreshesUsed, 1);
  assert.equal(statusAfter.rateLimit.refreshesLimit, 10);

  await send({ action: 'fetchCoalition', userId: 7 });
  await send({ action: 'fetchCoalition', userId: 7, forceRefresh: true });
  assert.equal(calls.filter((p) => p === '/v2/users/7/coalitions').length, 2);

  // Refresh rate limit (10/min per user; 2 already used above)
  let throttled;
  for (let i = 0; i < 9; i++) {
    throttled = await send({ action: 'fetchUserProfile', username: 'jdoe', forceRefresh: true });
  }
  assert.equal(throttled.success, false);
  assert.match(throttled.error, /Too many refreshes/);
});

test('content.js login extraction ignores uppercase tags and UI headings, and blocks unsafe URLs', () => {
  const noop = () => {};
  const ctx = vm.createContext({
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Node: { ELEMENT_NODE: 1 },
    Element: class {},
    MutationObserver: class { observe() {} },
    document: { readyState: 'loading', addEventListener: noop, querySelector: () => null, querySelectorAll: () => [] },
    window: { innerWidth: 1280, innerHeight: 720 },
    chrome: { runtime: { sendMessage: noop } },
  });
  vm.runInContext(readFileSync(join(store, '..', 'content.js'), 'utf8'), ctx);

  assert.equal(ctx.extract42Login('Sam [srivers]'), 'srivers');
  assert.equal(ctx.extract42Login('Sam [DBZ]'), null);
  assert.equal(ctx.extract42Login('Settings'), null);
  assert.equal(ctx.extract42Login('John Doe'), null);
  assert.equal(ctx.extract42Login('@jdoe'), 'jdoe');
  assert.equal(ctx.extract42Login('se7tlilServer Tag'), 'se7tlil');
  assert.equal(ctx.safeHref('javascript:alert(1)'), '#');
  assert.equal(ctx.safeHref('https://profile.intra.42.fr/users/jdoe'), 'https://profile.intra.42.fr/users/jdoe');

  const html = ctx.buildCardMarkup({
    login: 'jdoe',
    display_name: 'Jane Doe',
    level: 5.25,
    cursus_name: '42cursus',
    intra_url: 'https://profile.intra.42.fr/users/jdoe',
    current_projects: [{ name: 'Philosophers' }],
    recent_projects: [{ name: 'minishell', mark: 100, validated: true }],
    skills: [{ name: 'Unix', level: 4.5 }],
  });
  const [compactPart, expandedPart] = html.split('<div class="expanded-details">');
  assert.match(compactPart, /Philosophers/);
  assert.doesNotMatch(compactPart, /minishell|Top skills/);
  assert.match(expandedPart, /minishell/);
  assert.match(expandedPart, /Top skills/);
  assert.match(html, /class="toggle-expand"/);
  assert.match(html, /class="copy-login-button"/);
  assert.match(html, /class="refresh-button"/);

  // Default: allowed on any Discord server
  ctx.window.location = { hostname: 'discord.com', pathname: '/channels/111111111111111111/222222222222222222' };
  assert.equal(ctx.isAllowedServer(), true);

  // When restricted via setting: only allowed on the 1337 server (and non-Discord pages)
  ctx.setOnly1337Server(true);
  ctx.window.location = { hostname: 'discord.com', pathname: '/channels/788078738905628682/1070659312705343548' };
  assert.equal(ctx.isAllowedServer(), true);
  ctx.window.location = { hostname: 'discord.com', pathname: '/channels/111111111111111111/222222222222222222' };
  assert.equal(ctx.isAllowedServer(), false);
  ctx.window.location = { hostname: 'discord.com', pathname: '/channels/@me/123456' };
  assert.equal(ctx.isAllowedServer(), false);
  ctx.window.location = { hostname: '', pathname: '/demo/index.html' };
  assert.equal(ctx.isAllowedServer(), true);

  ctx.setOnly1337Server(false);
  ctx.window.location = { hostname: 'discord.com', pathname: '/channels/@me/123456' };
  assert.equal(ctx.isAllowedServer(), true);
});

test('popup search reads a login and draws the card inside the popup', async () => {
  const element = () => ({
    dataset: {}, value: '', textContent: '', hidden: false, checked: false,
    listeners: {},
    addEventListener(type, fn) { this.listeners[type] = fn; },
    replaceChildren() {}, focus() {},
  });
  const elements = {
    status: element(), action: element(), search: element(), query: element(),
    'search-status': element(), result: element(), 'rate-limit': element(),
    'server-setting': element(), 'only-1337': element(),
  };
  const saved = { only1337Server: true };
  let storageListener;
  const sent = [];
  const shown = [];
  const ctx = vm.createContext({
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    MutationObserver: class { observe() { throw new Error('page observer must stay off in the popup'); } },
    document: { readyState: 'complete', body: {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => elements[id] },
    window: { location: { protocol: 'chrome-extension:', hostname: 'abc' } },
    chrome: {
      permissions: { contains: async () => true },
      storage: {
        local: {
          get: async (keys) => Object.fromEntries([keys].flat().map((k) => [k, saved[k]])),
          set: async (values) => Object.assign(saved, values),
        },
        onChanged: {
          addListener: (fn) => (storageListener = fn),
        },
      },
      runtime: {
        getManifest: () => ({ host_permissions: [], content_scripts: [{ matches: [] }] }),
        sendMessage: async (message) => {
          sent.push(message);
          return message.action === 'status'
            ? {
                success: true,
                login: 'tester',
                rateLimit: { lookupsUsed: 3, lookupsLimit: 60, refreshesUsed: 1, refreshesLimit: 10, resetAt: Date.now() + 30000 },
              }
            : { success: true, data: { login: message.username } };
        },
      },
    },
  });
  for (const file of ['content.js', 'popup.js']) vm.runInContext(readFileSync(join(dist, file), 'utf8'), ctx);
  ctx.showCard = (data, anchor, options) => shown.push([data.login, options.container]);

  assert.equal(ctx.readLogin('Jane [jdoe]'), 'jdoe');
  assert.equal(ctx.readLogin(' @JDoe '), 'jdoe');
  assert.equal(ctx.readLogin('../auth'), null);
  await new Promise((resolve) => setTimeout(resolve, 0)); // let the popup finish starting
  assert.equal(elements.search.hidden, false);
  assert.equal(elements['rate-limit'].hidden, false);
  assert.equal(elements['rate-limit'].textContent, 'Lookups: 3/60 · Refreshes: 1/10 (per min)');
  storageListener(
    { rateLimit: { newValue: { lookupsUsed: 50, lookupsLimit: 60, refreshesUsed: 2, refreshesLimit: 10, resetAt: Date.now() + 30000 } } },
    'local'
  );
  assert.equal(elements['rate-limit'].textContent, 'Lookups: 50/60 · Refreshes: 2/10 (per min)');
  assert.equal(elements['rate-limit'].className, 'rate-limit warn');
  assert.equal(elements['server-setting'].hidden, false);
  assert.equal(elements['only-1337'].checked, true);
  elements['only-1337'].checked = false;
  elements['only-1337'].listeners.change();
  assert.equal(saved.only1337Server, false);
  await ctx.findProfile('jdoe');
  // Copied, because the message object comes from the popup's own context
  assert.deepEqual({ ...sent.at(-1) }, { action: 'fetchUserProfile', username: 'jdoe' });
  assert.deepEqual(shown, [['jdoe', elements.result]]);
});
