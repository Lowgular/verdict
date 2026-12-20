// The layout of earlier work, read so that nothing made with it is lost:
//
//   <ui-review>/built/<screen>__<state>.png, <ui-review>/built-window/…, <ui-review>/capture.json
//   notes.json   {"notes": [{"type": "ui", "artifact": "ui-review/built/<screen>__<state>.png", "x", "y", "note", "created"}]}
//
// `import ui-review <folder>` copies the pictures into the screenshot folders of today; `notes push --from
// <file>` reads the old notes. Neither changes or removes anything old.
import fs from 'node:fs';
import path from 'node:path';
import { usageError } from './config.mjs';
import { isName, readPrompts } from './prompts.mjs';

const PICTURE = { built: 'built', 'built-window': 'window', baseline: 'reference' };
const ARTIFACT = /^ui-review\/(baseline|built|built-window)\/([^/]+)\.png$/;

/** "<screen>__<state>" as the two; a name without "__" is a screen with the one state "default". */
export function oldName(name) {
  const cut = name.indexOf('__');
  const [screen, state] = cut < 0 ? [name, 'default'] : [name.slice(0, cut), name.slice(cut + 2).replaceAll('__', '-')];
  return isName(screen) && isName(state) ? { screen, state } : null;
}

/** An old note as a note of today (without id, run and facts), or null when it is not on a picture. */
export function fromOldNote(n) {
  const m = n?.type === 'ui' ? ARTIFACT.exec(n.artifact ?? '') : null;
  const at = m && oldName(m[2]);
  if (!at) return null;
  const date = (v) => (typeof v === 'string' && !isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined);
  const created_at = date(n.created);
  return {
    reviewer: typeof n.reviewer === 'string' ? n.reviewer : '', ...at, picture: PICTURE[m[1]], x: n.x, y: n.y, note: n.note,
    ...(created_at ? { created_at, updated_at: date(n.updated) ?? created_at } : {}),
  };
}

/**
 * Copies an old ui-review folder's pictures into the screenshot folders of `dir` — only those that are here
 * (a folder with an index.md); the other pictures are listed as skipped. A picture already there is left.
 * capture.json's words on each state become <screen>/actual/result.json, where there is none.
 * @returns {{ copied: number, there: number, skipped: string[], screens: string[] }}
 */
export function importUiReview(dir, given) {
  const old = path.resolve(given ?? '');
  if (!given || (!fs.existsSync(path.join(old, 'built')) && !fs.existsSync(path.join(old, 'built-window')))) {
    throw usageError(`import ui-review takes an old ui-review folder (one with built/ in it)${given ? `: ${old} is not one` : ''}`);
  }
  const here = new Set(readPrompts(dir).map((p) => p.id));
  const out = { copied: 0, there: 0, skipped: [], screens: [] };
  const screens = new Map();   // screen -> the states that have a picture
  for (const [from, into] of [['built', ''], ['built-window', 'window']]) {
    let names = [];
    try { names = fs.readdirSync(path.join(old, from)).filter((f) => f.toLowerCase().endsWith('.png')).sort(); } catch { /* no such folder */ }
    for (const f of names) {
      const at = oldName(f.slice(0, -4));
      if (!at || !here.has(at.screen)) { out.skipped.push(path.join(from, f)); continue; }
      const target = path.join(dir, at.screen, 'actual', into, `${at.state}.png`);
      if (!screens.has(at.screen)) screens.set(at.screen, new Set());
      screens.get(at.screen).add(at.state);
      if (fs.existsSync(target)) { out.there++; continue; }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(old, from, f), target);
      out.copied++;
    }
  }
  let capture;
  try { capture = JSON.parse(fs.readFileSync(path.join(old, 'capture.json'), 'utf8')); } catch { /* none */ }
  for (const [screen, states] of screens) {
    const file = path.join(dir, screen, 'actual', 'result.json');
    const said = (Array.isArray(capture?.states) ? capture.states : []).flatMap((s) => {
      const at = typeof s?.id === 'string' ? oldName(s.id) : null;
      return at?.screen === screen ? [{ state: at.state, captured: s.captured !== false && states.has(at.state), note: typeof s.note === 'string' ? s.note : '' }] : [];
    });
    if (said.length && !fs.existsSync(file)) {
      fs.writeFileSync(file, JSON.stringify({ id: screen, taken: capture.taken ?? null, url: capture.address ?? null, states: said }, null, 2) + '\n');
    }
  }
  out.screens = [...screens.keys()].sort();
  return out;
}
