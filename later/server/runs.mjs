// Reading a run folder: run.json, the pictures of ui-review, the scenarios of features-report.
// Every part is optional (README.md, "The run folder"), and nothing here writes.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { codeAvailable, readPatch } from './code.mjs';

export const isRunId = (s) => typeof s === 'string' && s.length > 0 && !s.startsWith('.') && !/[\/\\\0]/.test(s);

/** What a run folder may hold. A folder with at least one of these is a run. */
const PARTS = ['run.json', 'TASK.md', 'checkout', 'ui-review', 'features-report', 'code', 'notes.json'];
export function isRunDir(dir) {
  try { if (!fs.statSync(dir).isDirectory()) return false; } catch { return false; }
  return PARTS.some((p) => fs.existsSync(path.join(dir, p)));
}

/** The names of the run folders of a runs directory, sorted. */
export async function runFolders(root) {
  const out = [];
  for (const e of await fsp.readdir(root, { withFileTypes: true })) {
    if (isRunId(e.name) && isRunDir(path.join(root, e.name))) out.push(e.name);
  }
  return out.sort();
}

async function readJson(file) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return undefined; }
}
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const exists = (p) => fs.existsSync(p);

async function pngs(dir) {
  try {
    return (await fsp.readdir(dir)).filter((f) => !f.startsWith('.') && f.toLowerCase().endsWith('.png')).map((f) => f.slice(0, -4)).sort();
  } catch { return []; }
}

const words = (v) => (typeof v === 'string' && v.trim() ? v : '');
const lines = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).filter((x) => typeof x === 'string' && x.trim());

/** What a state is and how it is reached, as ui-review/states.json gives it; null when it says nothing of use. */
function recipe(s) {
  if (!isObject(s)) return null;
  const r = { what: words(s.what), as: words(s.as), given: lines(s.given), do: lines(s.do), capture: words(s.capture) };
  return r.what || r.as || r.given.length || r.do.length || r.capture ? r : null;
}

/** Screens and their states, from ui-review: built/<screen>__<state>.png, with what else has the same name. */
export async function readScreens(dir) {
  const ui = path.join(dir, 'ui-review');
  const built = await pngs(path.join(ui, 'built'));
  const windows = new Set(await pngs(path.join(ui, 'built-window')));
  const baselines = new Set(await pngs(path.join(ui, 'baseline')));
  const byId = (doc) => {
    const m = new Map();
    for (const s of Array.isArray(doc?.states) ? doc.states : []) {
      if (isObject(s) && typeof s.id === 'string' && isRunId(s.id)) m.set(s.id, s);
    }
    return m;
  };
  const captured = byId(await readJson(path.join(ui, 'capture.json')));
  const described = byId(await readJson(path.join(ui, 'states.json')));
  const has = new Set(built);
  // the order: what the photographer listed, then what states.json lists, then any other picture
  const ids = [...new Set([...captured.keys(), ...described.keys(), ...built])];
  // before anything is photographed there is nothing to look at, whatever states.json plans
  if (!ids.some((id) => has.has(id) || windows.has(id))) return [];
  const screens = [];
  for (const id of ids) {
    const cut = id.indexOf('__');
    const screenId = cut < 0 ? id : id.slice(0, cut);
    const state = {
      id,
      state: cut < 0 ? id : id.slice(cut + 2),
      built: has.has(id) ? `ui-review/built/${id}.png` : null,
      window: windows.has(id) ? `ui-review/built-window/${id}.png` : null,
      baseline: baselines.has(id) ? `ui-review/baseline/${id}.png` : null,
      note: typeof captured.get(id)?.note === 'string' ? captured.get(id).note : '',
      tried: captured.has(id),
      recipe: recipe(described.get(id)),
    };
    let screen = screens.find((s) => s.id === screenId);
    if (!screen) screens.push((screen = { id: screenId, states: [] }));
    screen.states.push(state);
  }
  return screens;
}

const STATUS = new Set(['pass', 'fail', 'not-run']);
const list = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);
const inReport = (f) => (typeof f === 'string' && f && !f.startsWith('/') && !f.split('/').some((s) => !s || s.startsWith('.')) ? `features-report/${f}` : null);

/** The scenarios of features-report/results.json, in one shape whatever the player wrote. */
export async function readScenarios(dir) {
  const results = await readJson(path.join(dir, 'features-report', 'results.json'));
  if (!isObject(results)) return [];
  const out = [];
  for (const [id, r] of Object.entries(results)) {
    if (!isObject(r)) continue;
    // steps: a list, or (an older player) an object keyed "1", "2", …
    const raw = Array.isArray(r.steps) ? r.steps
      : isObject(r.steps) ? Object.keys(r.steps).sort((a, b) => Number(a) - Number(b)).map((k) => r.steps[k]) : [];
    const videos = list(r.videos).filter(isObject).map((v) => ({
      person: String(v.person ?? ''), file: inReport(v.file),
      seconds: typeof v.seconds === 'number' ? v.seconds : null, duration: typeof v.duration === 'number' ? v.duration : null,
    })).filter((v) => v.file && v.person);
    const steps = raw.filter(isObject).map((s, i) => {
      // t: the second each person's video is at when the step starts; a bare number means every person's
      let t = {};
      if (isObject(s.t)) { for (const [p, x] of Object.entries(s.t)) if (typeof x === 'number') t[p] = x; }
      else if (typeof s.t === 'number') t = Object.fromEntries(videos.map((v) => [v.person, s.t]));
      return {
        text: typeof s.text === 'string' && s.text ? s.text : `Step ${i + 1}`,
        status: STATUS.has(s.status) ? s.status : 'not-run',
        note: typeof s.note === 'string' ? s.note : typeof s.detail === 'string' ? s.detail : '',
        how: typeof s.how === 'string' ? s.how : '',
        t,
        screenshots: list(s.screenshot ?? s.screenshots).map(inReport).filter(Boolean),
      };
    });
    out.push({
      id,
      feature: typeof r.feature === 'string' ? r.feature : '',
      rule: typeof r.rule === 'string' ? r.rule : '',
      scenario: typeof r.scenario === 'string' ? r.scenario : typeof r.title === 'string' ? r.title : id,
      main: typeof r.main === 'string' ? r.main : null,
      note: typeof r.note === 'string' ? r.note : '',
      seconds: typeof r.seconds === 'number' ? r.seconds : null,
      steps, videos,
      screenshots: list(r.screenshots).map(inReport).filter(Boolean),
    });
  }
  return out;
}

/** run.json, the run's optional facts: {} when there is none or it is not an object. */
async function readRunJson(dir) {
  const run = await readJson(path.join(dir, 'run.json'));
  return isObject(run) ? run : {};
}

export async function listRuns(root, notes) {
  const found = [];
  for (const id of await runFolders(root)) found.push({ id, dir: path.join(root, id), run: await readRunJson(path.join(root, id)) });
  let counts = new Map(), problem = null;
  try { counts = await notes.counts(found.map((f) => f.id)); } catch (e) { problem = e.message; }
  const out = [];
  for (const { id, dir, run } of found) {
    out.push({
      id, run,
      has: {
        screens: (await readScreens(dir)).length > 0,
        scenarios: exists(path.join(dir, 'features-report', 'results.json')),
        code: !(await codeAvailable(path.join(dir, 'checkout'))),
      },
      notes: counts.get(id)?.counts ?? { total: 0, ui: 0, feature: 0, code: 0, other: 0 },
      notesError: problem ?? counts.get(id)?.error ?? null,
    });
  }
  out.sort((a, b) => String(b.run.started ?? '').localeCompare(String(a.run.started ?? '')) || a.id.localeCompare(b.id));
  return out;
}

export async function readManifest(dir, id) {
  const [run, screens, scenarios, why, patch] = await Promise.all([
    readRunJson(dir), readScreens(dir), readScenarios(dir), codeAvailable(path.join(dir, 'checkout')), readPatch(dir),
  ]);
  // dir: where the run folder is on this machine, to name it in the command that makes an artifact
  return { id, dir, run, screens, scenarios, code: { available: !why, reason: why ?? null, checkout: fs.existsSync(path.join(dir, 'checkout')), patch } };
}
