// The local server of `view ui`: reads the folder the command is run in, serves the built app and a small JSON
// API over it. It binds to 127.0.0.1 only, gives out the pictures of the screenshot folders and nothing else of
// the folder, and writes one file at most: ./notes.json, when the notes are kept in the file.
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { DEFAULT_PORT, NAME, readConfig, ROOT, usageError } from './config.mjs';
import { describeFolder, readSettings } from './folder.mjs';
import { createNotesStore, NotesError } from './notes/index.mjs';
import { CODE, FEATURES } from './notes/model.mjs';
import { CodeError, openSnapshot } from './code/snapshot.mjs';
import { pointAt } from './code/nodes.mjs';
import { relatedFiles } from './code/related.mjs';
import { featureFiles, playOf, readScenarios, resolveFeaturesDir, tagMatcher } from './features.mjs';
import { exportNotes } from './notes/export.mjs';
import { callsModel } from './calls.mjs';
import { traceEntry, traceModel } from './trace.mjs';
import { featureNotesPath, readProject, verdictRoot } from './status.mjs';
import { progressOf } from './progress.mjs';
import { createRunsStore } from './runs/index.mjs';
import { makeBaseline, readScreens, restoreBaseline } from './pictures.mjs';
import { publishBaseline, sourceOf, unpublishBaseline } from './source.mjs';
import { isName } from './prompts.mjs';

/** Where `ng build` puts the app. */
export const APP = path.join(ROOT, 'dist', 'app', 'browser');
export const appBuilt = () => fs.existsSync(path.join(APP, 'index.html'));
/** Playwright's own trace viewer, a static web app that opens a run's trace zip (the link at the player's top right). */
const TRACE_VIEWER = (() => { try { return path.join(path.dirname(createRequire(import.meta.url).resolve('playwright-core/package.json')), 'lib', 'vite', 'traceViewer'); } catch { return path.join(ROOT, 'node_modules', 'playwright-core', 'lib', 'vite', 'traceViewer'); } })();
/** Monaco, the editor of the code view, as its package ships it: loaded by its own AMD loader from /vs/. */
const MONACO = (() => { try { return path.join(path.dirname(createRequire(import.meta.url).resolve('monaco-editor/package.json')), 'min', 'vs'); } catch { return path.join(ROOT, 'node_modules', 'monaco-editor', 'min', 'vs'); } })();   // beside verdict, or above it when verdict is a project's dependency

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webm': 'video/webm', '.mp4': 'video/mp4',
  '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.zip': 'application/zip', '.webmanifest': 'application/manifest+json',
};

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

/** Where `view code` finds the code of the run a folder belongs to: <run>/checkout, compared with its tag `start`. */
export function codePlaces(folder, { checkout, base } = {}) {
  const runDir = folder.runDir ?? folder.dir;
  return { runDir, checkout: path.resolve(checkout ?? path.join(runDir, 'checkout')), base: base || 'start', notesFile: path.join(runDir, 'code', 'notes.json') };
}

/** The screenshot folders of a run, for `view` of everything: the folder it is run in when it holds them, else its
 *  ui/, else the run's tests/ui. null when none has. */
export function resolveUiDir(folder) {
  const runDir = folder.runDir ?? folder.dir;
  for (const d of [folder.dir, path.join(folder.dir, 'ui'), path.join(runDir, 'tests', 'ui')]) {
    try { if (fs.statSync(d).isDirectory() && readScreens(d).length) return fs.realpathSync(d); } catch { /* not this one */ }
  }
  return null;
}

/**
 * Starts the server on 127.0.0.1:<port>; resolves with it once it listens.
 * @param {{ view?: 'ui'|'code'|'features'|'all', dir?: string, port?: number, noApp?: boolean, checkout?: string, base?: string }} o
 *   view: what is reviewed — the pictures of the folder (ui), the code of its run (code), its scenarios
 *   (features), or all of them that the run has (all: one window, the three side by side);
 *   dir: the folder (default: where the command is run); checkout, base: for code, where the code is and what it is compared with
 */
export async function serve({ view = 'ui', dir: given, port = DEFAULT_PORT, noApp = false, checkout, base } = {}) {
  const folder = describeFolder(given);
  const config = readConfig();
  const ALL = view === 'all';
  /** What this server shows, and where each kind of note is kept. */
  const has = { ui: false, code: false, features: false };
  const stores = {};
  let snapshot = null, code = null, featuresDir = null, uiDir = null, uiFolder = folder, featureNotesFile = null;
  if (view === 'ui' || ALL) {
    uiDir = ALL ? resolveUiDir(folder) : folder.dir;
    if (uiDir) {
      uiFolder = describeFolder(uiDir);
      has.ui = true;
      stores.ui = createNotesStore(config, uiFolder);
    }
  }
  if (view === 'features' || ALL) {
    featuresDir = resolveFeaturesDir(folder.dir) ?? (folder.runDir ? resolveFeaturesDir(folder.runDir) : null);
    if (!featuresDir && !ALL) throw usageError(`no feature files in ${folder.dir} nor anywhere under it: run this in a folder with .feature files, or above them`);
    if (featuresDir) {
      has.features = true;
      featureNotesFile = featureNotesPath(featuresDir);
      fs.mkdirSync(path.dirname(featureNotesFile), { recursive: true });
      stores.features = createNotesStore(config, folder, { model: FEATURES, file: featureNotesFile });
    }
  }
  if (view === 'code' || ALL) {
    code = codePlaces(folder, { checkout, base });
    try { snapshot = await openSnapshot(code.checkout, code.base); } catch (e) { if (!ALL) throw e; }
    if (snapshot) {
      // "Changed + 1", worked out once in the background: the page asks for it until it is there
      const t = snapshot.tree();
      code.related = null;
      relatedFiles(snapshot.checkout, t.paths, t.changed.map((c) => c.path), { base: snapshot.sha, added: new Set(t.changed.filter((c) => c.status === 'A').map((c) => c.path)) })
        .then((r) => { code.related = r; }, (e) => { code.related = { related: [], many: [], error: e.message }; });
    }
    if (snapshot) {
      has.code = true;
      if (config.notesStore === 'file') fs.mkdirSync(path.dirname(code.notesFile), { recursive: true });
      stores.code = createNotesStore(config, folder, { model: CODE, file: code.notesFile });
    }
  }
  if (ALL && !has.ui && !has.code && !has.features) {
    throw usageError(`nothing to review from ${folder.dir}: no screenshot folders (here, ./ui or the run's tests/ui), no feature files (here, tests/features or features), no checkout with a tag start`);
  }
  /** /api/notes without a kind: the notes of the one thing shown (the tests and `notes push` use it). */
  const notes = stores[view] ?? stores.ui ?? stores.features ?? stores.code;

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
    // /api/config: who is reviewing and where the notes are kept. Never the Supabase address or key.
    if (parts.length === 1 && parts[0] === 'config') {
      only('GET');
      return send(res, 200, { reviewer: config.reviewer, notes: notes.kind, ...(has.features && featureNotesFile ? { notesFile: path.relative(featuresDir, featureNotesFile) } : {}), view, views: has });
    }
    if (has.code && parts[0] === 'code') return codeApi(req, res, parts.slice(1), only);
    if (has.features && parts[0] === 'features') return featuresApi(req, res, parts.slice(1), only);
    // /api/ui: the folder, the run it belongs to and what that is, and the screens
    if (has.ui && parts.length === 1 && parts[0] === 'ui') {
      only('GET');
      return send(res, 200, { name: NAME, folder: path.basename(uiDir), dir: uiDir, run: uiFolder.run, within: uiFolder.runDir ? path.relative(uiFolder.runDir, uiDir) : '', facts: uiFolder.facts, url: readSettings(uiDir).url, source: sourceOf(uiDir), screens: readScreens(uiDir) });
    }
    // /api/ui/:id/index: the screenshot folder's index.md, as its author wrote it
    if (has.ui && parts.length === 3 && parts[0] === 'ui' && parts[2] === 'index') {
      only('GET');
      if (!isName(parts[1])) throw new HttpError(404, 'Not found');
      const text = await fsp.readFile(path.join(uiDir, parts[1], 'index.md'), 'utf8').catch(() => null);
      if (text == null) throw new HttpError(404, 'Not found');
      return send(res, 200, { text });
    }
    // /api/ui/:id/:state/baseline — POST makes the state's actual picture its reference; DELETE puts back the one it replaced
    if (has.ui && parts.length === 4 && parts[0] === 'ui' && parts[3] === 'baseline') {
      only('POST', 'DELETE');
      if (!isName(parts[1]) || !isName(parts[2]) || !fs.existsSync(path.join(uiDir, parts[1], 'index.md'))) throw new HttpError(404, 'Not found');
      const done = req.method === 'POST' ? makeBaseline(uiDir, parts[1], parts[2]) : restoreBaseline(uiDir, parts[1], parts[2]);
      if (!done) throw new HttpError(409, req.method === 'POST' ? 'This state has no actual picture to make the reference from' : 'No earlier reference was kept for this state');
      // the folder these prompts were copied from gets the reference too, so every other copy has it on its next sync
      let source = '';
      if (req.method === 'POST') source = publishBaseline(uiDir, parts[1], parts[2]); else unpublishBaseline(uiDir, parts[1], parts[2]);
      return send(res, 200, { screens: readScreens(uiDir), source });
    }
    // /api/notes/<kind> — GET the list, POST one; /api/notes/<kind>/:id — PATCH it, DELETE it (kind: ui, code,
    // features); /api/notes and /api/notes/:id, the same for the one thing this server shows
    if (parts[0] === 'notes' && parts.length <= 3) {
      let store = notes, rest = parts.slice(1);
      if (rest.length && ['ui', 'code', 'features'].includes(rest[0])) {
        store = stores[rest[0]];
        if (!store) throw new HttpError(404, `This server shows no ${rest[0]}`);
        rest = rest.slice(1);
      }
      if (rest.length > 1) throw new HttpError(404, 'Not found');
      if (!rest.length) {
        only('GET', 'POST');
        if (req.method === 'GET') return send(res, 200, { notes: (await store.list()).map((n) => (store === stores.features && pictureOf(n.id) ? { ...n, picture: true } : n)) });
        const given = await json(req);
        const made = await store.create(given);
        // a note on a scenario keeps the picture it was written on: the run may be played again
        if (store === stores.features && typeof given?.frame === 'string') {
          const pic = frameBytes(given.frame);
          if (pic) { fs.mkdirSync(picturesDir(), { recursive: true }); fs.writeFileSync(path.join(picturesDir(), made.id + pic.ext), pic.bytes); made.picture = true; }
        }
        return send(res, 201, made);
      }
      only('PATCH', 'DELETE');
      if (req.method === 'PATCH') return send(res, 200, await store.update(rest[0], await json(req)));
      await store.remove(rest[0]);
      if (store === stores.features && /^[\w-]+$/.test(rest[0])) { const pic = pictureOf(rest[0]); if (pic) fs.rmSync(pic, { force: true }); }
      return send(res, 200, { removed: rest[0] });
    }
    throw new HttpError(404, 'Not found');
  }

  /**
   * The code of the run (view code):
   *   GET  /api/code            the run, the base, every path and the changed ones
   *   GET  /api/code/file?path= both texts of one path
   *   POST /api/code/point      { path, side, from_line, from_char, to_line, to_char } -> the node that selection means
   *   GET  /api/code/related    the files one import away from the changed ones ({ ready: false } while worked out)
   */
  async function codeApi(req, res, parts, only) {
    if (parts.length === 0) {
      only('GET');
      return send(res, 200, { name: NAME, run: folder.run, dir: code.runDir, checkout: code.checkout, facts: folder.facts, ...snapshot.tree() });
    }
    if (parts.length === 1 && parts[0] === 'file') {
      only('GET');
      return send(res, 200, await snapshot.file(new URL(req.url, 'http://127.0.0.1').searchParams.get('path') ?? ''));
    }
    if (parts.length === 1 && parts[0] === 'related') {
      only('GET');
      return send(res, 200, code.related ? { ready: true, ...code.related } : { ready: false });
    }
    if (parts.length === 1 && parts[0] === 'point') {
      only('POST');
      const sel = await json(req);
      const file = await snapshot.file(typeof sel?.path === 'string' ? sel.path : '');
      const text = sel.side === 'original' ? file.original : file.modified;
      if (text == null) throw new HttpError(409, 'That side of the file has no text to point at');
      const n = (k) => { const v = Number(sel[k]); if (!Number.isInteger(v) || v < 1) throw new HttpError(400, `${k}: a whole number from 1`); return v; };
      return send(res, 200, await pointAt(file.path, text, { from_line: n('from_line'), from_char: n('from_char'), to_line: n('to_line'), to_char: n('to_char') }));
    }
    throw new HttpError(404, 'Not found');
  }


  /** The scenarios the Run button is playing now: id -> when it started. */
  const playingNow = new Map();
  /** The runner's process of each: what Stop ends. A scenario played from a terminal has none here. */
  const runners = new Map();
  // the runs store, open once; a shared one is asked every minute for the runs others left, and says once when it cannot be
  const runsStore = has.features ? createRunsStore(config, { root: verdictRoot(featuresDir), featuresDir }) : null;
  let told = '';
  const learn = () => runsStore?.refresh().then((n) => { told = ''; if (n) { projectAt = 0; runsAt = 0; } }, (e) => { if (told !== e.message) console.error(`${NAME}: the shared runs were not read (${e.message}): showing the ones here`); told = e.message; });
  if (runsStore?.push) { learn(); setInterval(learn, 60000).unref(); }
  // the project as it is now, read again at most every second and a half
  let projectAt = 0, projectKept = null;
  const projectNow = (fresh = false) => {
    if (fresh || !projectKept || Date.now() - projectAt > 1500) { projectKept = readProject(featuresDir, { config, store: runsStore }); projectAt = Date.now(); }
    return projectKept;
  };
  /** A run by its key, as the store has it now. */
  let runsAt = 0, runsKept = new Map();
  const runOf = (key) => {
    if (Date.now() - runsAt > 1500 || !runsKept.has(key)) { runsKept = new Map(projectNow().store.list().map((r) => [r.key, r])); runsAt = Date.now(); }
    const run = runsKept.get(key ?? '');
    if (!run) throw new HttpError(404, 'No such run');
    return run;
  };
  const picturesDir = () => path.join(path.dirname(featureNotesFile), 'note-pictures');
  /** The picture a note was written on, from the address the page showed it at: a step's frame or a frame of the film. */
  function frameBytes(address) {
    let u; try { u = new URL(address, 'http://127.0.0.1'); } catch { return null; }
    const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    try {
      if (parts[0] === 'runs' && parts.length === 4 && parts[2] === 'steps' && /^[\w.-]+\.png$/.test(parts[3])) return { ext: '.png', bytes: fs.readFileSync(path.join(runOf(parts[1]).dir, 'steps', parts[3])) };   // shown already, so it is here
      if (u.pathname === '/api/features/trace/file') {
        const person = u.searchParams.get('person') ?? '', entry = u.searchParams.get('entry') ?? '';
        if (!/^[\w.-]+$/.test(person)) return null;
        const bytes = traceEntry(path.join(runOf(u.searchParams.get('run')).dir, 'trace', `${person}.zip`), entry);
        return bytes ? { ext: entry.endsWith('.png') ? '.png' : '.jpeg', bytes } : null;
      }
    } catch { /* no picture: the note stands without one */ }
    return null;
  }
  const pictureOf = (id) => ['.png', '.jpeg'].map((e) => path.join(picturesDir(), id + e)).find((f) => fs.existsSync(f)) ?? null;

  /**
   * The features (view features):
   *   GET  /api/features             the feature files, every scenario with its steps, its state (new, changed,
   *                                  played) and its run; the report of the tester's last sync
   *   GET  /api/features/file?file=  a feature file's lines
   *   POST /api/features/play        { id | path, tag?, headed? }: the runner plays a scenario, or those of a file or folder (with that tag) (runner/, its own process)
   *   POST /api/features/stop        { id? }: stops the runner playing it (or every runner started here)
   *   GET  /api/features/calls?run=  what its tester asked the browsers to do
   *   GET  /api/features/trace?run=&person=   a person's trace; /trace/file?…&entry= one file of it
   *   GET  /api/features/notes/export?state=&tag=&by=  the notes as a brief for whoever fixes them
   *   GET  /api/features/notes/picture?id=    the picture a note was written on
   */
  async function featuresApi(req, res, parts, only) {
    const q = new URL(req.url, 'http://127.0.0.1').searchParams;
    if (parts.length === 1 && parts[0] === 'stop') {
      only('POST');
      // { id }: the runner playing that scenario is told to stop, and with it what it plays beside it (a file's
      // or a folder's scenarios started together); no id: every runner started here
      const { id } = await json(req);
      const which = new Set(id != null ? [runners.get(id)].filter(Boolean) : runners.values());
      if (!which.size) throw new HttpError(409, id != null ? 'It is not playing, or was not started here' : 'Nothing started here is playing');
      for (const child of which) child.kill('SIGTERM');
      return send(res, 202, { stopped: [...runners].filter(([, c]) => which.has(c)).map(([sid]) => sid) });
    }
    if (parts.length === 1 && parts[0] === 'play') {
      only('POST');
      // which: { id } one scenario, or { path } a feature file or a folder of them ('' is everything), as the command takes it
      const { id, path: where, tag, headed } = await json(req);
      const p = projectNow();
      const under = String(where ?? '').replace(/^\.?\/+|\/+$/g, '');
      if (under.split('/').includes('..')) throw new HttpError(404, 'No such path');
      const tagged = tag ? tagMatcher(tag) : null;
      const asked = id != null ? p.scenarios.filter((sc) => sc.id === id) : p.scenarios.filter((sc) => (!under || sc.file === under || sc.file.startsWith(under + '/')) && (!tagged || sc.tags.some(tagged)));
      if (!asked.length) throw new HttpError(404, id != null ? 'No such scenario' : 'No scenarios there');
      const chosen = asked.filter((sc) => !playingNow.has(sc.id));
      if (!chosen.length) throw new HttpError(409, 'It is playing already');
      // the runner (runner/run.mjs) as its own process, one per app.md's folder, told where the scenarios are:
      // a scenario as <file>.feature:<line>. What it says goes to the terminal the viewer runs in.
      const groups = new Map();
      for (const sc of chosen) { const dir = playOf(sc, featuresDir).dir; groups.set(dir, [...(groups.get(dir) ?? []), sc]); }
      const started = new Date().toISOString();
      for (const [dir, group] of groups) {
        const paths = group.map((sc) => `${path.join(featuresDir, sc.file)}:${sc.line}`);
        const child = spawn(process.execPath, [path.join(ROOT, 'bin', 'cli.mjs'), 'run', ...paths, ...(headed ? ['--headed'] : [])], { cwd: path.join(featuresDir, dir), stdio: 'inherit' });
        for (const sc of group) { playingNow.set(sc.id, started); runners.set(sc.id, child); }
        const done = () => { for (const sc of group) { playingNow.delete(sc.id); runners.delete(sc.id); } projectAt = 0; runsAt = 0; };
        child.on('exit', done);
        child.on('error', done);
      }
      return send(res, 202, { playing: started, scenarios: chosen.map((sc) => sc.id) });
    }
    if (parts.length === 0) {
      only('GET');
      const p = projectNow(true);
      // what is played now: started here (the Run buttons) or by `verdict run` in a terminal, each in its begun folder
      const live = new Map((p.store.live?.() ?? []).map((l) => [l.id, l]));
      const scenarios = p.scenarios.map((s) => {
        const r = s.run?.result ?? null;
        let n = 0;
        const step = (st, background) => ({ n: ++n, text: st.text + (st.extra ? '\n' + st.extra.trimEnd() : ''), kind: st.kind, background });
        return {
          id: s.id, feature: s.feature, file: s.file, name: s.name, line: s.line, tags: s.tags, rule: s.rule, checksum: s.checksum,
          steps: [...s.background.map((st) => step(st, true)), ...s.steps.map((st) => step(st, false))],
          playing: playingNow.get(s.id) ?? live.get(s.id)?.started ?? null,
          stoppable: runners.has(s.id),
          progress: live.has(s.id) ? progressOf(live.get(s.id).dir, s.background.length + s.steps.length) : null, status: s.status, play: playOf(s, featuresDir),
          result: r && {
            key: s.run.key, verdict: r.verdict ?? null, summary: r.summary ?? '', started: r.started ?? null, finished: r.finished ?? null,
            steps: Array.isArray(r.steps) ? r.steps : [], traceFiles: p.store.files(s.run, 'trace', '.zip'),
            videoFiles: p.store.files(s.run, 'video', '.webm'), taken: s.run.taken, env: r.env ?? null,
          },
        };
      });
      return send(res, 200, {
        name: NAME, run: folder.run, facts: folder.facts, dir: featuresDir, within: folder.runDir ? path.relative(folder.runDir, featuresDir) : '',
        url: readSettings(featuresDir).url, files: p.files, scenarios, orphans: p.orphans,
        runs: { store: p.store.kind, where: p.store.where }, sync: p.sync,
      });
    }
    if (parts.length === 1 && parts[0] === 'file') {
      only('GET');
      const file = q.get('file') ?? '';
      if (!projectNow().files.includes(file)) throw new HttpError(404, 'No such feature file');
      return send(res, 200, { file, lines: fs.readFileSync(path.join(featuresDir, file), 'utf8').replace(/\n$/, '').split('\n') });
    }
    if (parts.length === 2 && parts[0] === 'notes' && parts[1] === 'export') {
      only('GET');
      const state = q.get('state') || 'accepted';
      return send(res, 200, { text: exportNotes(await stores.features.list(), projectNow(), { state, tag: q.get('tag') ?? '', by: q.get('by') ?? '', pictureOf }) });
    }
    if (parts.length === 2 && parts[0] === 'notes' && parts[1] === 'picture') {
      only('GET');
      const id = q.get('id') ?? '';
      const file = /^[\w-]+$/.test(id) ? pictureOf(id) : null;
      if (!file) throw new HttpError(404, 'This note has no picture');
      return sendFile(req, res, file, TYPES[path.extname(file)] ?? 'image/jpeg', 'private, max-age=86400');
    }
    // /api/features/calls?run=: what its tester asked the browsers to do, step by step, with the times
    if (parts[0] === 'calls' && parts.length === 1) {
      only('GET');
      return send(res, 200, callsModel(await runsStore.fetch(runOf(q.get('run')), 'agent.log')));
    }
    // /api/features/trace?run=&person=: a person's trace as the player shows it (steps, actions, film,
    // requests, console); /api/features/trace/file?…&entry=: one file of it (a film frame)
    if (parts[0] === 'trace' && parts.length <= 2) {
      only('GET');
      const person = q.get('person') ?? '';
      if (!/^[\w.-]+$/.test(person)) throw new HttpError(404, 'Not found');
      const zip = await runsStore.fetch(runOf(q.get('run')), `trace/${person}.zip`);
      if (!fs.existsSync(zip)) throw new HttpError(404, 'No such trace');
      if (parts.length === 1) return send(res, 200, traceModel(zip));
      if (parts[1] !== 'file') throw new HttpError(404, 'Not found');
      const name = q.get('entry') ?? '';
      const bytes = traceEntry(zip, name);
      if (!bytes) throw new HttpError(404, 'Not found');
      const type = name.endsWith('.jpeg') || name.endsWith('.jpg') ? 'image/jpeg' : name.endsWith('.png') ? 'image/png' : 'application/octet-stream';
      res.writeHead(200, { 'content-type': type, 'content-length': bytes.length, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
      return res.end(bytes);
    }
    throw new HttpError(404, 'Not found');
  }

  /** The evidence of a run: /runs/<key>/(steps/<n>.png | trace/<person>.zip | video/<person>.webm). */
  async function evidence(parts) {
    const [key, kind, name] = parts;
    const ext = { steps: '.png', trace: '.zip', video: '.webm' }[kind];
    if (parts.length !== 3 || !ext || !name.endsWith(ext) || !/^[\w.-]+$/.test(name)) throw new HttpError(404, 'Not found');
    const file = await runsStore.fetch(runOf(key), `${kind}/${name}`);
    if (!fs.existsSync(file)) throw new HttpError(404, 'Not found');
    return file;
  }

  /** The file of a picture's address: /files/<id>/actual/[window/]<state>.png, /files/<id>/baseline/<state>.png. */
  async function picture(parts) {
    const [id, kind, ...rest] = parts;
    const name = rest.at(-1) ?? '';
    const shape = rest.length === 1 || (kind === 'actual' && rest.length === 2 && rest[0] === 'window');
    if (!isName(id) || !['actual', 'baseline'].includes(kind) || !shape || !name.toLowerCase().endsWith('.png') || !isName(name.slice(0, -4))) throw new HttpError(404, 'Not found');
    return inside(uiDir, parts);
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

    // /runs/<key>/…: what a run left
    if (parts[0] === 'runs' && has.features) {
      const file = await evidence(parts.slice(1));
      return sendFile(req, res, file, TYPES[path.extname(file).toLowerCase()], 'no-cache');
    }
    if (has.ui && parts[0] === 'files') return sendFile(req, res, await picture(parts.slice(1)), TYPES['.png'], 'no-cache');

    // Playwright's trace viewer, of the Playwright the testers record with
    if (has.features && parts[0] === 'trace') {
      const file = parts.length > 1 ? await inside(TRACE_VIEWER, parts.slice(1)) : path.join(TRACE_VIEWER, 'index.html');
      return sendFile(req, res, file, TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'no-cache');
    }
    if ((has.code || has.features || ALL) && parts[0] === 'vs') {
      const file = await inside(MONACO, parts.slice(1));
      return sendFile(req, res, file, TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'public, max-age=86400');
    }

    if (noApp) throw new HttpError(404, 'Not found');
    if (!appBuilt()) return send(res, 503, `The app is not built yet: run \`npm run build\` in ${ROOT}`);
    // the built app; any other address is a route of the app
    let file = null;
    if (parts.length && path.extname(parts[parts.length - 1])) {
      file = await inside(APP, parts).catch(() => null);
      // in the code view an address is a file of the run (/server/app/todo_list.go): a page, not one of the app's files
      if (!file && !((has.code || ALL) && /text\/html/.test(req.headers.accept ?? ''))) throw new HttpError(404, 'Not found');
    }
    if (!file) return sendFile(req, res, path.join(APP, 'index.html'), TYPES['.html'], 'no-store');
    const ext = path.extname(file).toLowerCase();
    const hashed = /[-.][A-Za-z0-9_]{8,}\.(js|css)$/.test(file);
    return sendFile(req, res, file, TYPES[ext] ?? 'application/octet-stream', hashed ? 'public, max-age=86400' : 'no-cache');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (res.headersSent) { res.destroy(); return; }
      const status = e instanceof HttpError || e instanceof NotesError || e instanceof CodeError ? e.status : 500;
      if (status === 500) console.error(e);
      send(res, status, { error: status === 500 ? 'Something went wrong on the server' : e.message });
    });
  });
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => {
      console.log(`${NAME}: ${folder.dir}`);
      const where = (kind, table, file) => (stores[kind].kind === 'supabase' ? `Supabase (${table})` : path.relative(folder.dir, file) || file);
      if (!ALL) {
        // one thing shown: the line as it has always been
        const kept = view === 'features' ? where('features', 'feature_notes', featureNotesFile)
          : view === 'code' ? where('code', 'code_notes', code.notesFile)
          : stores.ui.kind === 'supabase' ? 'Supabase (ui_notes)' : './notes.json';
        console.log(`  reviewer ${config.reviewer} · notes in ${kept} · run ${folder.run}`);
        if (has.code) console.log(`  ${code.checkout}: ${snapshot.base} (${snapshot.sha.slice(0, 8)}) -> the working tree · ${snapshot.paths.length} files, ${snapshot.status.size} changed`);
        if (has.features) console.log(`  ${featuresDir}: ${featureFiles(featuresDir).length} feature files, ${readScenarios(featuresDir).length} scenarios`);
      } else console.log(`  reviewer ${config.reviewer} · run ${folder.run}`);
      if (ALL && has.ui) console.log(`  ui        ${uiDir}: ${readScreens(uiDir).length} screenshots · notes in ${where('ui', 'ui_notes', path.join(uiDir, 'notes.json'))}`);
      if (ALL && has.code) console.log(`  code      ${code.checkout}: ${snapshot.base} (${snapshot.sha.slice(0, 8)}) -> the working tree · ${snapshot.paths.length} files, ${snapshot.status.size} changed · notes in ${where('code', 'code_notes', code.notesFile)}`);
      if (ALL && has.features) console.log(`  features  ${featuresDir}: ${featureFiles(featuresDir).length} feature files, ${readScenarios(featuresDir).length} scenarios · notes in ${where('features', 'feature_notes', featureNotesFile)}`);
      console.log(`  http://127.0.0.1:${port}/`);
      resolve(server);
    });
  });
}

/** The port: what --port gave, else PORT, else 4310. */
export function portOf(given, env = process.env) {
  const value = given ?? env.PORT;
  const port = Number(value || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw usageError(`not a port: ${value}`);
  return port;
}
