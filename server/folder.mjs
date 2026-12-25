// The folder a command is run in. It is the prompts folder (prompts.mjs) and the pictures go into it, beside
// the prompts. Two more things are read here: ./verdict.json (what `artifacts ui` was told, so the next call
// needs no option) and the run the folder belongs to — the nearest folder at or above it that has a run.json,
// which says what the pictures are of.
import fs from 'node:fs';
import path from 'node:path';

export const SETTINGS = 'verdict.json';
const FACTS = ['env', 'task', 'agent', 'model'];
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
}

/** ./verdict.json's "ui" part: { url, env }, '' when not remembered. */
export function readSettings(dir) {
  const ui = readJson(path.join(dir, SETTINGS))?.ui;
  const str = (v) => (typeof v === 'string' ? v : '');
  return { url: str(ui?.url), env: str(ui?.env) };
}

/** Remembers the app's address or the environment's name; whatever else the file holds stays. */
export function writeSettings(dir, given) {
  const file = path.join(dir, SETTINGS);
  const doc = readJson(file);
  const next = { ...(isObject(doc) ? doc : {}) };
  const keep = Object.fromEntries(Object.entries(given).filter(([, v]) => typeof v === 'string'));
  next.ui = { ...(isObject(next.ui) ? next.ui : {}), ...keep };
  fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
}

/** The nearest folder at or above `dir` that has a run.json which is an object: { dir, json }, or null. */
function runAbove(dir) {
  for (let at = dir; ; at = path.dirname(at)) {
    const json = readJson(path.join(at, 'run.json'));
    if (isObject(json)) return { dir: at, json };
    if (path.dirname(at) === at) return null;
  }
}

/**
 * The folder and what a note made in it carries.
 * @returns {{ dir: string, run: string, runDir: string | null, facts: { env, task, agent, model } }}
 *   run: the name of the run's folder — or, with no run.json at or above, this folder's name;
 *   facts: env, task, agent, model of that run.json, null where it says nothing.
 */
export function describeFolder(given = process.cwd()) {
  const dir = fs.realpathSync(path.resolve(given));
  const above = runAbove(dir);
  const fact = (k) => (typeof above?.json[k] === 'string' && above.json[k] ? above.json[k] : null);
  return { dir, run: path.basename(above?.dir ?? dir), runDir: above?.dir ?? null, facts: Object.fromEntries(FACTS.map((k) => [k, fact(k)])) };
}
