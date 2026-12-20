// A folder of prompts usually comes from somewhere: a task keeps the prompts and their references, and each run
// works in a copy of them. ./verdict.json remembers where the copy came from ("ui": { "source": "<path>" }), so
//   - `init <source>` makes the copy (prompts, app.md, references — never pictures, notes or settings),
//   - `sync` brings the source's prompts and references into the copy again, leaving what the run made alone,
//   - a reference made in the viewer is written to the source too, so every other run gets it on its next sync.
// The source is the truth for prompts and references; a run's own are its pictures (actual/) and its notes.
import fs from 'node:fs';
import path from 'node:path';
import { SETTINGS } from './folder.mjs';
import { isName } from './prompts.mjs';

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; } }

/** The folder this one was copied from, as an absolute path, or '' when it has none (or it is gone). */
export function sourceOf(dir) {
  const given = readJson(path.join(dir, SETTINGS))?.ui?.source;
  if (typeof given !== 'string' || !given) return '';
  const abs = path.resolve(dir, given);
  return fs.existsSync(abs) && fs.statSync(abs).isDirectory() && path.resolve(abs) !== path.resolve(dir) ? abs : '';
}

/** Remembers the source, relative to the folder, so the pair can be moved together. */
export function rememberSource(dir, source) {
  const file = path.join(dir, SETTINGS);
  const doc = readJson(file);
  const next = { ...(isObject(doc) ? doc : {}) };
  next.ui = { ...(isObject(next.ui) ? next.ui : {}), source: path.relative(dir, source) || '.' };
  fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
}

const same = (a, b) => fs.existsSync(b) && fs.readFileSync(a).equals(fs.readFileSync(b));
function put(from, to, counts) {
  if (same(from, to)) return;
  counts[fs.existsSync(to) ? 'changed' : 'added']++;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

/**
 * The source's prompts and references, into `dir`: app.md, each <id>/index.md and whatever else the prompt
 * folder holds, and <id>/baseline/*.png. Never touched in `dir`: actual/, notes.json, verdict.json, .env.
 * A reference `dir` has and the source has not is left. Returns { screens, added, changed }.
 */
export function sync(dir, source) {
  const counts = { screens: 0, added: 0, changed: 0 };
  if (fs.existsSync(path.join(source, 'app.md'))) put(path.join(source, 'app.md'), path.join(dir, 'app.md'), counts);
  for (const e of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, e.name);
    if (!e.isDirectory() || !isName(e.name) || !fs.existsSync(path.join(from, 'index.md'))) continue;
    counts.screens++;
    const walk = (rel) => {
      for (const f of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) {
        const at = path.join(rel, f.name);
        if (f.name.startsWith('.') || at === 'actual') continue;   // a source may have been used as a run itself
        if (f.isDirectory()) walk(at); else if (f.isFile()) put(path.join(from, at), path.join(dir, e.name, at), counts);
      }
    };
    walk('');
  }
  return counts;
}

/** A reference made in a copy, written to its source too. Returns the source file's path, or '' with no source. */
export function publishBaseline(dir, id, state) {
  const source = sourceOf(dir);
  if (!source || !fs.existsSync(path.join(source, id, 'index.md'))) return '';
  const to = path.join(source, id, 'baseline', `${state}.png`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(path.join(dir, id, 'baseline', `${state}.png`), to);
  return to;
}
/** The undo of it: the source's reference becomes what the copy's is again (or goes, when the copy has none). */
export function unpublishBaseline(dir, id, state) {
  const source = sourceOf(dir);
  if (!source) return;
  const mine = path.join(dir, id, 'baseline', `${state}.png`), to = path.join(source, id, 'baseline', `${state}.png`);
  if (fs.existsSync(mine)) fs.copyFileSync(mine, to); else fs.rmSync(to, { force: true });
}
