// What the tool is told from outside: the process environment, then the .env of the folder it is run in or the
// nearest above it (the environment wins). Nothing here is sent to the browser except what /api/config gives: the reviewer and
// the name of the notes store. The Supabase key stays in this process.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The reviewer when NOTES_REVIEWER is not set. */
export const DEFAULT_REVIEWER = 'reviewer';

/** The repository's root: where .env, dist/ and node_modules/ are. */
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
/** What the tool is called: the one place the command, the server and the app's header take it from (package.json "name"). */
export const NAME = pkg.name;
export const VERSION = pkg.version;
/** The port of `view ui` when neither --port nor PORT says another. */
export const DEFAULT_PORT = 4310;

export function readDotEnv(file = path.join(ROOT, '.env')) {
  const out = {};
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return out; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/** The .env file, unless DOTENV=off (the tests use it, so a real .env never reaches them). */
/** The nearest .env at or above a folder, or '' when there is none up to the home folder or the disk's root. */
export function nearestDotEnv(from) {
  const home = process.env.HOME ? path.resolve(process.env.HOME) : '';
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    const file = path.join(dir, '.env');
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
    if (dir === home || dir === path.dirname(dir)) return '';
  }
}

/** The settings from .env files, unless DOTENV=off (the tests use it, so a real .env never reaches them).
 *  The settings belong to the work, not to the tool: the .env of the folder the command is run in, or the
 *  nearest one above it. Inside a repository, the .env files between that one and the repository's root are
 *  read too, a nearer one winning, so the file at a project's root serves every folder in it even when a
 *  folder between has a .env of its own (an agent's keys). Nothing above the repository is merged in. The
 *  tool's own folder has none. The process environment wins over the files (readConfig, setting). */
export function dotEnv(env = process.env, cwd = process.cwd()) {
  if (env.DOTENV === 'off') return {};
  const near = nearestDotEnv(cwd);
  if (!near) return {};
  const files = [near];
  let top = '';
  for (let dir = path.resolve(cwd); !top && dir !== path.dirname(dir); dir = path.dirname(dir)) if (fs.existsSync(path.join(dir, '.git'))) top = dir;
  if (top) for (let dir = path.dirname(path.dirname(near)); (dir + path.sep).startsWith(top + path.sep); dir = path.dirname(dir)) {
    const file = path.join(dir, '.env');
    if (fs.existsSync(file) && fs.statSync(file).isFile()) files.unshift(file);
  }
  return Object.assign({}, ...files.map((file) => readDotEnv(file)));
}

/** One setting: the environment's, else .env's, else ''. */
export function setting(name, env = process.env, dotenv = dotEnv(env)) {
  return (env[name] != null && env[name] !== '' ? env[name] : dotenv[name]) || '';
}

export const usageError = (message) => Object.assign(new Error(message), { usage: true });

/**
 * Who reviews and where the notes are kept. NOTES_STORE says which store; when it says nothing, Supabase if
 * both its address and its key are set, else the file.
 */
export function readConfig(env = process.env, dotenv = dotEnv(env)) {
  const get = (k) => setting(k, env, dotenv);
  const supabaseUrl = get('SUPABASE_URL').replace(/\/+$/, '');
  const supabaseKey = get('SUPABASE_SERVICE_KEY');
  const asked = get('NOTES_STORE').toLowerCase();
  if (asked && asked !== 'supabase' && asked !== 'file') throw usageError(`NOTES_STORE is "${asked}": it is supabase or file`);
  if (asked === 'supabase' && !(supabaseUrl && supabaseKey)) throw usageError('NOTES_STORE is supabase, but SUPABASE_URL and SUPABASE_SERVICE_KEY are not both set');
  return {
    reviewer: get('NOTES_REVIEWER') || DEFAULT_REVIEWER,
    supabaseUrl, supabaseKey,
    notesStore: asked || (supabaseUrl && supabaseKey ? 'supabase' : 'file'),
    // where the runs are kept (server/runs/): file, in <project>/.verdict/runs or RUNS_DIR; supabase, a bucket too
    runsStore: get('RUNS_STORE') || 'file', runsDir: get('RUNS_DIR'), runsBucket: get('RUNS_BUCKET'), runsProject: get('RUNS_PROJECT'),
    // the command that plays a scenario, the scenario's id added to it ("e2e-tester run"): the Run button's
    tester: get('VERDICT_TESTER'),
  };
}
