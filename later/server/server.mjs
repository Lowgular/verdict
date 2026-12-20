#!/usr/bin/env node
// The local server: reads a runs directory, serves the built app and a small JSON API over it. The command's
// `view` starts it (bin/cli.mjs); it can also be started by itself:
//
//   node server/server.mjs <runs folder> [--port N] [--no-app]
//   RUNS_DIR=<runs folder> PORT=N node server/server.mjs
//
// It binds to 127.0.0.1 only, never leaves the runs directory, never serves a dot-file or dot-folder,
// and the only file it ever writes is <runs>/<run>/notes.json (write temp, rename) — or, when SUPABASE_URL
// and SUPABASE_SERVICE_KEY are set, no file at all: the notes are then rows of a Supabase table (server/notes/).
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readCode, codeAvailable } from './code.mjs';
import { DEFAULT_PORT, NAME, readConfig, ROOT } from './config.mjs';
import { createNotesStore, NotesError } from './notes/index.mjs';
import { isRunDir, isRunId, listRuns, readManifest } from './runs.mjs';

/** Where `ng build` puts the app. */
export const APP = path.join(ROOT, 'dist', 'app', 'browser');
export const appBuilt = () => fs.existsSync(path.join(APP, 'index.html'));

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webm': 'video/webm', '.mp4': 'video/mp4',
  '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};
// What /files/<run>/… gives out: a run's pictures and videos, nothing else.
const MEDIA = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.webm', '.mp4']);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers,
  });
  res.end(data);
}

// A path inside `root`, from the segments of a URL: no dot-segments at all (so no "..", no ".git", no ".claude"),
// and, once symbolic links are followed, still inside `root`.
async function inside(root, segments) {
  if (!segments.length || segments.some((s) => !s || s.startsWith('.') || s.includes('/') || s.includes('\\') || s.includes('\0'))) {
    throw new HttpError(404, 'Not found');
  }
  const file = path.join(root, ...segments);
  let real;
  try { real = await fsp.realpath(file); } catch { throw new HttpError(404, 'Not found'); }
  const rel = path.relative(root, real);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep).some((s) => s.startsWith('.'))) {
    throw new HttpError(404, 'Not found');
  }
  return real;
}

/** Starts the server on 127.0.0.1:<port>; resolves with it once it listens. */
export async function serve({ runsDir, port = DEFAULT_PORT, noApp = false }) {
  let RUNS;
  try {
    RUNS = fs.realpathSync(path.resolve(runsDir));
    if (!fs.statSync(RUNS).isDirectory()) throw new Error('not a directory');
  } catch (e) {
    throw Object.assign(new Error(`cannot read the runs folder ${runsDir} (${e.message})`), { usage: true });
  }
  const config = readConfig(RUNS);
  const notes = createNotesStore(config, RUNS);

  async function runDir(run) {
    if (!isRunId(run)) throw new HttpError(404, 'No such run');
    const dir = await inside(RUNS, [run]);
    const st = await fsp.stat(dir);
    if (!st.isDirectory() || !isRunDir(dir)) throw new HttpError(404, 'No such run');
    return dir;
  }

  async function sendFile(req, res, file, type, cache) {
    const st = await fsp.stat(file).catch(() => null);
    if (!st || !st.isFile()) throw new HttpError(404, 'Not found');
    const headers = {
      'content-type': type, 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff',
      'last-modified': st.mtime.toUTCString(), 'cache-control': cache,
    };
    let start = 0, end = st.size - 1, status = 200;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    if (range && (range[1] || range[2])) {
      if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); }
      else { start = Math.max(0, st.size - Number(range[2])); }
      if (start > end || start >= st.size) {
        res.writeHead(416, { 'content-range': `bytes */${st.size}` }); res.end(); return;
      }
      status = 206; headers['content-range'] = `bytes ${start}-${end}/${st.size}`;
    }
    headers['content-length'] = st.size === 0 ? 0 : end - start + 1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || st.size === 0) { res.end(); return; }
    fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  }

  async function body(req, limit = 20 * 1024 * 1024) {
    const chunks = []; let size = 0;
    for await (const c of req) {
      size += c.length;
      if (size > limit) throw new HttpError(413, 'Too large');
      chunks.push(c);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  async function json(req) {
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'Send application/json');
    try { return JSON.parse(await body(req)); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'Not JSON'); }
  }

  async function api(req, res, parts) {
    const only = (...methods) => { if (!methods.includes(req.method)) throw new HttpError(405, 'Method not allowed'); };
    // /api/config: who is reviewing what, and where the notes are kept. Never the Supabase address or key.
    if (parts.length === 1 && parts[0] === 'config') {
      only('GET');
      return send(res, 200, { name: NAME, project: config.project, reviewer: config.reviewer, notesBackend: notes.kind });
    }
    if (parts.length === 1 && parts[0] === 'runs') {
      only('GET');
      return send(res, 200, { runs: await listRuns(RUNS, notes) });
    }
    if (parts[0] !== 'runs' || parts.length < 2) throw new HttpError(404, 'Not found');
    const run = parts[1];
    const dir = await runDir(run);
    if (parts.length === 2) {
      only('GET');
      return send(res, 200, await readManifest(dir, run));
    }
    // /api/runs/:run/notes — GET the list, POST one; /api/runs/:run/notes/:id — PATCH it, DELETE it
    if (parts[2] === 'notes' && parts.length <= 4) {
      if (parts.length === 3) {
        only('GET', 'POST');
        if (req.method === 'GET') return send(res, 200, { notes: await notes.list(run) });
        return send(res, 201, await notes.create(run, await json(req)));
      }
      only('PATCH', 'DELETE');
      if (req.method === 'PATCH') return send(res, 200, await notes.update(run, parts[3], await json(req)));
      await notes.remove(run, parts[3]);
      return send(res, 200, { removed: parts[3] });
    }
    if (parts.length === 3 && parts[2] === 'code') {
      only('GET');
      const checkout = path.join(dir, 'checkout');
      const why = await codeAvailable(checkout);
      if (why) throw new HttpError(404, why);
      return send(res, 200, await readCode(checkout));
    }
    throw new HttpError(404, 'Not found');
  }

  async function handle(req, res) {
    // Only this machine's own pages talk to it: the Host must be the loopback one (a page elsewhere that resolves
    // its own name to 127.0.0.1 is turned away), and so must the Origin of anything that writes.
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) throw new HttpError(403, 'Forbidden');
    const origin = req.headers.origin;
    if (origin && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin)) throw new HttpError(403, 'Forbidden');

    const url = new URL(req.url, 'http://127.0.0.1');
    let parts;
    try { parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent); } catch { throw new HttpError(400, 'Bad path'); }

    if (parts[0] === 'api') return api(req, res, parts.slice(1));
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');

    if (parts[0] === 'files') {
      const dir = await runDir(parts[1] ?? '');
      const file = await inside(dir, parts.slice(2));
      const ext = path.extname(file).toLowerCase();
      if (!MEDIA.has(ext)) throw new HttpError(404, 'Not found');
      return sendFile(req, res, file, TYPES[ext], 'no-cache');
    }

    if (noApp) throw new HttpError(404, 'Not found');
    if (!appBuilt()) return send(res, 503, `The app is not built yet: run \`npm run build\` in ${ROOT}`);
    // the built app; any other address is a route of the app
    let file = null;
    if (parts.length && path.extname(parts[parts.length - 1])) {
      file = await inside(APP, parts).catch(() => null);
      if (!file) throw new HttpError(404, 'Not found');
    }
    if (!file) return sendFile(req, res, path.join(APP, 'index.html'), TYPES['.html'], 'no-store');
    const ext = path.extname(file).toLowerCase();
    const hashed = /[-.][A-Za-z0-9_]{8,}\.(js|css)$/.test(file) || parts[0] === 'vs';
    return sendFile(req, res, file, TYPES[ext] ?? 'application/octet-stream', hashed ? 'public, max-age=86400' : 'no-cache');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (res.headersSent) { res.destroy(); return; }
      const status = e instanceof HttpError || e instanceof NotesError ? e.status : 500;
      if (status === 500) console.error(e);
      send(res, status, { error: status === 500 ? 'Something went wrong on the server' : e.message });
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      console.log(`${NAME}: ${RUNS}`);
      console.log(`  project ${config.project} · reviewer ${config.reviewer} · notes in ${notes.kind === 'supabase' ? 'Supabase' : 'notes.json files'}`);
      console.log(`  http://127.0.0.1:${port}/`);
      resolve(server);
    });
  });
}

/** `--port N` out of a list of arguments (which loses the two), else PORT, else 4310. */
export function portOf(args, env = process.env) {
  const i = args.indexOf('--port');
  const given = i >= 0 ? args.splice(i, 2)[1] : env.PORT;
  const port = Number(given || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`not a port: ${given}`);
  return port;
}

if (import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1] ?? '')).href) {
  const args = process.argv.slice(2);
  const noApp = args.includes('--no-app');
  if (noApp) args.splice(args.indexOf('--no-app'), 1);
  let port;
  try { port = portOf(args); } catch (e) { console.error(`${NAME}: ${e.message}`); process.exit(2); }
  const runsDir = args[0] ?? process.env.RUNS_DIR;
  if (!runsDir) {
    console.error('Usage: node server/server.mjs <runs folder> [--port N] [--no-app]   (or RUNS_DIR=<runs folder>)');
    process.exit(2);
  }
  serve({ runsDir, port, noApp }).catch((e) => { console.error(`${NAME}: ${e.message}`); process.exit(e.usage ? 2 : 1); });
}
