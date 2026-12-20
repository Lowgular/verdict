// The prompts folder: what to photograph, and — once photographed — the pictures, side by side.
// The convention (README.md, "The prompts folder"), everything relative to the folder a command is run in:
//
//   app.md                                    optional: what every screenshot needs to know about the app
//   <screenshot id>/index.md                  the steps, in order, and when to take which picture
//   <screenshot id>/baseline/<state>.png      optional: a prepared picture of that state
//   <screenshot id>/…                         anything else the agent may read
//   <screenshot id>/actual/                   written by `artifacts ui` (pictures.mjs reads it)
//
// index.md is free text for the agent. One part is read here: the section headed "## States", whose list
// items start with a state's name in backticks. Those names are the pictures a folder is expected to yield.
// Nothing in this file knows which browser takes them.
import fs from 'node:fs';
import path from 'node:path';

const NAME = /^[a-z0-9][a-z0-9-]*$/;
/** A screenshot id and a state's name: lowercase letters, digits, dashes. */
export const isName = (s) => typeof s === 'string' && NAME.test(s);

/**
 * The states an index.md names, in its order: [{ state, line }], `line` being what the item says after the name.
 * Throws, with a message for the person who wrote the file, when there is no such section or it names nothing.
 */
export function parseStates(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+states\s*#*\s*$/i.test(l));
  if (start < 0) throw new Error('index.md has no "## States" section: add one, with a list item per picture that starts with the state\'s name in backticks, e.g. "- `card`: after step 3, the card alone"');
  const states = [];
  for (const l of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(l)) break;                       // the next section
    const m = /^\s{0,3}(?:[-*+]|\d+[.)])\s+`([^`]+)`\s*[:—–-]?\s*(.*)$/.exec(l);
    if (!m) continue;                                      // prose, or a sub-item that explains
    if (!isName(m[1])) throw new Error(`index.md names the state \`${m[1]}\`: a state's name is lowercase letters, digits and dashes`);
    if (states.some((s) => s.state === m[1])) throw new Error(`index.md names the state \`${m[1]}\` twice`);
    states.push({ state: m[1], line: m[2].trim() });
  }
  if (!states.length) throw new Error('the "## States" section of index.md names no state: each list item starts with the state\'s name in backticks, e.g. "- `card`: after step 3, the card alone"');
  return states;
}

function files(dir, under = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, under), { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const rel = path.join(under, e.name);
    if (e.isDirectory()) out.push(...files(dir, rel)); else out.push(rel);
  }
  return out.sort();
}

/** The names of the .png files of a folder that are state names, sorted; [] when there is no such folder. */
export function pngs(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.png')).map((f) => f.slice(0, -4)).filter(isName).sort();
  } catch { return []; }
}

/**
 * Every screenshot folder of a prompts folder, sorted by id:
 * { id, dir, index (the text), states, error (why it is refused, or null), baselines (state names), extra (other files, relative) }.
 * A folder counts when it has an index.md; its name must be a screenshot id.
 */
export function readPrompts(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const folder = path.join(dir, e.name);
    if (e.name.startsWith('.') || !fs.statSync(folder).isDirectory() || !fs.existsSync(path.join(folder, 'index.md'))) continue;
    const index = fs.readFileSync(path.join(folder, 'index.md'), 'utf8');
    let states = [], error = null;
    if (!isName(e.name)) error = 'the folder\'s name is the screenshot id: lowercase letters, digits and dashes';
    else try { states = parseStates(index); } catch (err) { error = err.message; }
    out.push({
      id: e.name, dir: folder, index, states, error,
      baselines: pngs(path.join(folder, 'baseline')),
      // what the agent may read besides index.md: not the references (they are the reviewer's) nor earlier pictures
      extra: files(folder).filter((f) => f !== 'index.md' && !['baseline', 'actual'].includes(f.split(path.sep)[0])),
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

/** <prompts>/app.md, or '' when there is none. */
export function readAppNotes(dir) {
  try { return fs.readFileSync(path.join(dir, 'app.md'), 'utf8'); } catch { return ''; }
}
