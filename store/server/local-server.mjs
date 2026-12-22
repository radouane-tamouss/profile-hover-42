// Local Node.js runner for store/server/worker.js (Windows / macOS / Linux).
// Zero npm dependencies: runs the Cloudflare Worker directly on 127.0.0.1.
//
// Setup:
//   1. Copy store/server/.dev.vars.example to store/server/.dev.vars
//   2. Fill in your 42 OAuth CLIENT_ID, CLIENT_SECRET, and SESSION_KEY
//   3. Run: node store/server/local-server.mjs
import { webcrypto } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from './worker.js';

if (!globalThis.crypto) {
  globalThis.crypto = webcrypto;
}

const serverDir = dirname(fileURLToPath(import.meta.url));
const varsPath = join(serverDir, '.dev.vars');
const quietIfRunning = process.argv.includes('--quiet-if-running');

function parseDevVars(filePath) {
  if (!existsSync(filePath)) return {};
  const result = {};
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) result[key] = value;
  }
  return result;
}

const fileVars = parseDevVars(varsPath);
const env = {
  CLIENT_ID: process.env.CLIENT_ID || fileVars.CLIENT_ID || '',
  CLIENT_SECRET: process.env.CLIENT_SECRET || fileVars.CLIENT_SECRET || '',
  SESSION_KEY: process.env.SESSION_KEY || fileVars.SESSION_KEY || '',
  ALLOWED_REDIRECTS: process.env.ALLOWED_REDIRECTS || fileVars.ALLOWED_REDIRECTS || '',
  ALLOWED_CAMPUS_IDS: process.env.ALLOWED_CAMPUS_IDS || fileVars.ALLOWED_CAMPUS_IDS || '',
};

const missing = ['CLIENT_ID', 'CLIENT_SECRET', 'SESSION_KEY', 'ALLOWED_REDIRECTS'].filter(
  (key) => !env[key] || env[key].startsWith('REPLACE_WITH_')
);
if (missing.length) {
  console.error(`Missing required config in ${varsPath}: ${missing.join(', ')}`);
  console.error('Copy store/server/.dev.vars.example to store/server/.dev.vars and fill in your keys.');
  process.exit(1);
}

const host = process.env.HOST || fileVars.HOST || '127.0.0.1';
const port = Number(process.env.PORT || fileVars.PORT || 8787);

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

const server = createServer(handleRequest);
let ipv6Server = null;

async function handleRequest(req, res) {
  try {
    const url = `http://${req.headers.host || `${host}:${port}`}${req.url || '/'}`;
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        for (const v of value) headers.append(key, v);
      } else {
        headers.set(key, value);
      }
    }
    if (!headers.has('CF-Connecting-IP') && req.socket?.remoteAddress) {
      headers.set('CF-Connecting-IP', req.socket.remoteAddress);
    }

    const method = req.method || 'GET';
    const hasBody = method !== 'GET' && method !== 'HEAD';
    const body = hasBody ? await readBody(req) : undefined;
    const request = new Request(url, { method, headers, body });

    const response = await worker.fetch(request, env);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    const buffer = Buffer.from(await response.arrayBuffer());
    res.end(buffer);
  } catch (error) {
    console.error(error);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Local server error' }));
  }
}

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE' && quietIfRunning) {
    process.exit(0);
  }
  console.error(error.message);
  process.exit(1);
});

server.listen(port, host, () => {
  console.log(`1337 Discord Profile Hover local server listening on http://${host}:${port}`);
  // Also bind IPv6 loopback so Windows Chrome's `localhost` lookup doesn't stall waiting for ::1
  if (host === '127.0.0.1') {
    ipv6Server = createServer(handleRequest);
    ipv6Server.on('error', () => {});
    ipv6Server.listen(port, '::1');
  }
});
