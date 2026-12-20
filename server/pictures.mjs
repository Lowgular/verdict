// What the viewer shows: every screenshot folder of the current folder (prompts.mjs), with the pictures
// `artifacts ui` wrote into it.
//
//   <screenshot id>/actual/<state>.png          the part photographed
//   <screenshot id>/actual/window/<state>.png   the whole window at the same moment
//   <screenshot id>/actual/result.json          what the photographer said of each state
//   <screenshot id>/baseline/<state>.png        the reference, when somebody prepared one
//
// Nothing here writes.
import fs from 'node:fs';
import path from 'node:path';
import { isName, pngs, readPrompts } from './prompts.mjs';

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
}

/**
 * The screens of a folder, by id. A state is { state, line, actual, window, reference, previous, note, tried }:
 * the three pictures are addresses under /files/, or null; `note` and `tried` come from result.json.
 */
export function readScreens(dir) {
  return readPrompts(dir).map((prompt) => {
    const actual = path.join(prompt.dir, 'actual');
    const parts = pngs(actual), windows = pngs(path.join(actual, 'window'));
    const result = readJson(path.join(actual, 'result.json'));
    const said = new Map((Array.isArray(result?.states) ? result.states : []).filter((s) => isName(s?.state)).map((s) => [s.state, s]));
    // the order: what index.md names, then what the photographer listed, then any other picture
    const names = [...new Set([...prompt.states.map((s) => s.state), ...said.keys(), ...parts, ...windows])];
    // the address carries when the file was last written, so a picture that was replaced is not shown from memory
    const url = (...at) => {
      let v = 0; try { v = Math.round(fs.statSync(path.join(prompt.dir, ...at)).mtimeMs); } catch { /* gone meanwhile */ }
      return '/files/' + [prompt.id, ...at].map(encodeURIComponent).join('/') + '?v=' + v;
    };
    const kept = pngs(path.join(prompt.dir, 'baseline', PREVIOUS));
    return {
      id: prompt.id,
      pictures: parts.length + windows.length > 0,
      problem: prompt.error,
      taken: typeof result?.taken === 'string' ? result.taken : null,
      states: names.map((state) => ({
        state,
        line: prompt.states.find((s) => s.state === state)?.line ?? '',
        actual: parts.includes(state) ? url('actual', `${state}.png`) : null,
        window: windows.includes(state) ? url('actual', 'window', `${state}.png`) : null,
        reference: prompt.baselines.includes(state) ? url('baseline', `${state}.png`) : null,
        // the reference this one replaced is kept, once, and can be put back
        previous: kept.includes(state) || fs.existsSync(path.join(prompt.dir, 'baseline', PREVIOUS, `${state}.png.none`)),
        note: typeof said.get(state)?.note === 'string' ? said.get(state).note : '',
        tried: said.has(state),
      })),
    };
  });
}

/** Where the reference that was replaced is kept: one step back, per state. Not served, not read by the agent. */
const PREVIOUS = '.previous';

/**
 * Make a state's actual picture its reference: <id>/actual/<state>.png is copied to <id>/baseline/<state>.png.
 * The reference it replaces, if any, is kept in baseline/.previous/, so the step can be undone once.
 * Returns false when there is no such actual picture.
 */
export function makeBaseline(dir, id, state) {
  const actual = path.join(dir, id, 'actual', `${state}.png`), baseline = path.join(dir, id, 'baseline', `${state}.png`);
  const previous = path.join(dir, id, 'baseline', PREVIOUS, `${state}.png`);
  if (!fs.existsSync(actual)) return false;
  fs.mkdirSync(path.dirname(previous), { recursive: true });
  if (fs.existsSync(baseline)) { fs.copyFileSync(baseline, previous); fs.rmSync(previous + '.none', { force: true }); }
  else { fs.rmSync(previous, { force: true }); fs.writeFileSync(previous + '.none', ''); }   // there was none: undoing removes the reference again
  fs.copyFileSync(actual, baseline + '.new'); fs.renameSync(baseline + '.new', baseline);
  return true;
}

/** Put back the reference `makeBaseline` replaced. Returns false when nothing was kept. */
export function restoreBaseline(dir, id, state) {
  const baseline = path.join(dir, id, 'baseline', `${state}.png`), previous = path.join(dir, id, 'baseline', PREVIOUS, `${state}.png`);
  if (fs.existsSync(previous)) { fs.renameSync(previous, baseline); return true; }
  if (fs.existsSync(previous + '.none')) { fs.rmSync(baseline, { force: true }); fs.rmSync(previous + '.none'); return true; }
  return false;
}
