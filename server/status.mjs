// The state of a project's feature files, worked out from what is on disk and never kept: which run each
// scenario has, by the checksum of its steps. A scenario is new (never played), changed (played, but with
// other steps: what differs is said) or played (a run of its steps as they are). verdict reads no git: what
// was merged and how far the feature files are behind the code is the tester's to say, in the report of its
// last sync (.verdict/sync/<time>/report.json), which is shown as it is.
import fs from 'node:fs';
import path from 'node:path';
import { featureFiles, playOf, readScenarios, resolveFeaturesDir } from './features.mjs';
import { createRunsStore } from './runs/index.mjs';
import { NAME, readConfig, usageError } from './config.mjs';
import { parseArgs } from './args.mjs';

/** Where the project's .verdict/ is: the nearest folder at or above the features folder that has one, else the nearest that is a run (run.json) or a repository (.git), else the features folder. */
export function verdictRoot(featuresDir) {
  let repo = null;
  for (let d = featuresDir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.verdict'))) return d;
    if (!repo && (fs.existsSync(path.join(d, '.git')) || fs.existsSync(path.join(d, 'run.json')))) repo = d;
    if (repo || path.dirname(d) === d) break;
  }
  return repo ?? featuresDir;
}

/** Where the notes on the scenarios are kept, in a file: <project>/.verdict/notes.json; a notes.json already beside the feature files stays the one. */
export function featureNotesPath(featuresDir) {
  const beside = path.join(featuresDir, 'notes.json');
  return fs.existsSync(beside) ? beside : path.join(verdictRoot(featuresDir), '.verdict', 'notes.json');
}

const readJson = (f) => { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return j && typeof j === 'object' ? j : null; } catch { return null; } };

/** The scenarios a sync asked to be played again: { "<scenario id>": "<when>" }, from the tester's .verdict/synced.json. */
export function readReplay(root) {
  const r = readJson(path.join(root, '.verdict', 'synced.json'))?.replay;
  return r && typeof r === 'object' && !Array.isArray(r) ? r : {};
}

/** The report of the tester's last sync, as it wrote it, or null: what was merged, what it did to the scenarios. */
export function lastSync(root) {
  const dir = path.join(root, '.verdict', 'sync');
  let names = [];
  try { names = fs.readdirSync(dir).sort().reverse(); } catch { return null; }
  for (const n of names) { const j = readJson(path.join(dir, n, 'report.json')); if (j) return j; }
  return null;
}

const when = (run) => run.result.finished ?? run.taken ?? '';
/** Each scenario's run: the one of its checksum (played), else the newest left for its id under other steps (changed), else none (new). */
export function matchRuns(scenarios, runs) {
  const newest = (map, key, run) => { const was = map.get(key); if (!was || when(run) > when(was)) map.set(key, run); };
  const byChecksum = new Map(), byId = new Map();
  for (const r of runs) { newest(byChecksum, r.checksum, r); if (r.id) newest(byId, r.id, r); }
  const out = new Map();
  for (const s of scenarios) {
    const same = byChecksum.get(s.checksum);
    const run = same ?? byId.get(s.id) ?? null;
    out.set(s.id, { run, state: same ? 'played' : run ? 'changed' : 'new' });
  }
  return out;
}

const squash = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
/**
 * What differs between the steps a run played and the steps as they are: [{ t: ' ' | '+' | '-', text }], in
 * order ('-' was played and is gone, '+' is new). White space does not count, as for the checksum.
 */
export function stepsDiff(played, now) {
  const a = played.map(squash), b = now.map(squash);
  const lcs = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push({ t: ' ', text: now[j] }); i++; j++; }
    else if (i < a.length && (j >= b.length || lcs[i + 1][j] >= lcs[i][j + 1])) { out.push({ t: '-', text: played[i] }); i++; }
    else { out.push({ t: '+', text: now[j] }); j++; }
  }
  return out;
}
const textOf = (st) => st.text + (st.extra ? '\n' + st.extra.trimEnd() : '');

/**
 * The project as the viewer and the commands see it.
 * @param {string} featuresDir
 * @param {{ config?: object, store?: object }} [o]  store: the runs store, when one is open already
 */
export function readProject(featuresDir, { config = readConfig(), store: given } = {}) {
  const root = verdictRoot(featuresDir);
  const rel = path.relative(root, featuresDir).split(path.sep).join('/');
  const store = given ?? createRunsStore(config, { root, featuresDir });
  const replayAsked = readReplay(root);
  const scenarios = readScenarios(featuresDir);
  const runs = store.list();
  const matched = matchRuns(scenarios, runs);
  const out = scenarios.map((s) => {
    const m = matched.get(s.id);
    const replayAt = replayAsked[s.id];
    const replay = !!replayAt && m.state === 'played' && when(m.run) < replayAt;
    const diff = m.state === 'changed' ? stepsDiff((m.run.result.steps ?? []).map((x) => x?.text ?? ''), [...s.background, ...s.steps].map(textOf)) : null;
    return { ...s, run: m.run, status: { state: m.state, replay, diff } };
  });
  // runs nobody owns any more: no scenario has their steps, nor their id
  const owned = new Set(out.map((s) => s.run?.key).filter(Boolean)), ids = new Set(scenarios.map((s) => s.id)), sums = new Set(scenarios.map((s) => s.checksum));
  const orphans = runs.filter((r) => !owned.has(r.key) && !ids.has(r.id) && !sums.has(r.checksum))
    .map((r) => ({ key: r.key, id: r.id, scenario: r.result.scenario ?? '', verdict: r.result.verdict ?? null, finished: r.result.finished ?? null }));
  return { featuresDir, root, rel, store, files: featureFiles(featuresDir), scenarios: out, orphans, sync: lastSync(root) };
}

/** What is to play now: new scenarios, changed ones, and the ones a sync asked to play again. */
export const toPlay = (p) => p.scenarios.filter((s) => s.status.state !== 'played' || s.status.replay);

/** The project's runs store, with the runs others left learnt of first when it is a shared one (said, not fatal, when it cannot be reached). */
async function openStore(featuresDir, config = readConfig()) {
  const store = createRunsStore(config, { root: verdictRoot(featuresDir), featuresDir });
  try { await store.refresh(); } catch (e) { console.error(`${NAME}: the shared runs were not read (${e.message}): showing the ones here`); }
  return store;
}

const here = (cwd) => {
  const dir = resolveFeaturesDir(cwd);
  if (!dir) throw usageError(`no feature files in ${cwd} nor anywhere under it`);
  return dir;
};

/** What a tester needs of a scenario, as JSON: its words, where it is, its checksum and its state. */
const scenarioJson = (p, s) => ({
  id: s.id, file: s.file, feature: s.feature, name: s.name, line: s.line, tags: s.tags, checksum: s.checksum,
  featureName: s.featureName, featureText: s.featureText, rule: s.rule, ruleText: s.ruleText, examples: s.examples ?? '',
  background: s.background, steps: s.steps, play: playOf(s, p.featuresDir),
  state: s.status.state, replay: s.status.replay,
  run: s.run ? { key: s.run.key, dir: s.run.dir, verdict: s.run.result.verdict ?? null, finished: s.run.result.finished ?? null } : null,
});

/**
 * `verdict status [--json]`: which scenarios are to play. Exit 1 when some are.
 * `verdict scenarios [--to-play] [--json]`: every scenario with its words and its state, for a tester.
 */
export async function statusCommand(args, cwd = process.cwd(), { scenarios = false } = {}) {
  const { options } = parseArgs(args, { '--json': false, '--to-play': false });
  const dir = here(cwd);
  const p = readProject(dir, { store: await openStore(dir) });
  const play = toPlay(p);
  const list = options['to-play'] ? play : p.scenarios;
  if (options.json) {
    console.log(JSON.stringify({
      features: p.featuresDir, root: p.root, runs: { store: p.store.kind, where: p.store.where },
      toPlay: play.map((s) => s.id),
      scenarios: list.map((s) => (scenarios ? scenarioJson(p, s) : { id: s.id, name: s.name, file: s.file, checksum: s.checksum, state: s.status.state, replay: s.status.replay })),
    }, null, 2));
    return 0;
  }
  const mark = (s) => s.status.state === 'new' ? '○ new' : s.status.state === 'changed' ? '≠ changed' : s.status.replay ? '⟳ replay' : s.run.result.verdict === 'pass' ? '✓ pass' : `✗ ${s.run.result.verdict ?? '?'}`;
  for (const s of list) console.log(`${mark(s).padEnd(11)} ${s.id}`);
  const n = (k) => p.scenarios.filter((s) => s.status.state === k).length;
  console.log(`\n${list.length} scenarios${options['to-play'] ? ' to play' : ''}: ${n('played')} played, ${n('changed')} changed since their run, ${n('new')} new${p.orphans.length ? `; ${p.orphans.length} earlier runs of scenarios gone since` : ''}`);
  if (play.length && !options['to-play']) console.log(`To play: ${play.length} (${NAME} scenarios --to-play)`);
  return play.length ? 1 : 0;
}

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

/**
 * `verdict runs`: the runs store, for a tester.
 *   runs begin <scenario id>   an empty folder to leave the run in, stamped with the scenario's checksum (prints it)
 *   runs commit <folder>       the finished run takes its place in the store (and, a shared store: is sent)
 *   runs adopt                 moves the runs left beside the feature files into the store
 *   runs slim [--dry-run] [--keep-video]   cuts every run on this machine to what the viewer shows
 *   runs push [--dry-run] [--force]   a shared store: sends the runs of this machine that are not there yet
 *   runs pull                  a shared store: brings every file of the runs others left (the viewer brings them as they are opened)
 *   runs [--json]              what is there
 */
export async function runsCommand(args, cwd = process.cwd()) {
  const [what, ...rest] = args;
  const dir = here(cwd);
  const p = readProject(dir, { store: await openStore(dir) });
  if (what === 'begin') {
    const s = p.scenarios.find((x) => x.id === rest[0]);
    if (!s) throw usageError(`no scenario "${rest[0] ?? ''}"`);
    console.log(p.store.begin(s.checksum, { id: s.id, checksum: s.checksum }));
    return 0;
  }
  if (what === 'commit') {
    if (!rest[0]) throw usageError('runs commit needs the folder runs begin gave');
    const run = p.store.commit(path.resolve(cwd, rest[0]));
    console.log(run ? `${run.id}: ${run.result.verdict ?? 'no verdict'}, kept as ${run.key}` : 'no result.json in it: nothing kept');
    if (run && p.store.push) {
      try { const r = await p.store.push(run, { force: true }); console.log(`sent to ${p.store.where}: ${r.files} files, ${mb(r.bytes)}`); }
      catch (e) { console.error(`${NAME}: the run is kept here but was not sent (${e.message}): ${NAME} runs push sends it later`); }
    }
    return run ? 0 : 1;
  }
  if (what === 'adopt') {
    const moved = p.store.adopt();
    for (const m of moved) console.log(`${m.checksum}  ${m.id}`);
    console.log(`${moved.length} ${moved.length === 1 ? 'run' : 'runs'} moved into ${p.store.local ?? p.store.where}`);
    return 0;
  }
  if (what === 'slim') {
    const { options } = parseArgs(rest, { '--dry-run': false, '--keep-video': false });
    const done = p.store.slim({ video: !!options['keep-video'], dry: !!options['dry-run'] });
    const before = done.reduce((n, r) => n + r.before, 0), after = done.reduce((n, r) => n + r.after, 0);
    for (const r of done) if (r.after < r.before) console.log(`${mb(r.before).padStart(10)} → ${mb(r.after).padStart(8)}  ${r.id}`);
    console.log(`${done.length} ${done.length === 1 ? 'run' : 'runs'}: ${mb(before)} ${options['dry-run'] ? 'would come to' : 'now'} ${mb(after)}`);
    return 0;
  }
  if (what === 'push' || what === 'pull') {
    if (!p.store.push) throw usageError(`runs ${what} is for a shared store: RUNS_STORE=supabase in .env (this one is ${p.store.kind})`);
    const { options } = parseArgs(rest, { '--dry-run': false, '--force': false });
    const runs = p.store.list();
    if (what === 'pull') {
      let n = 0;
      for (const r of runs) for (const sub of [['steps', '.png'], ['trace', '.zip']]) for (const f of p.store.files(r, ...sub)) { const file = path.join(r.dir, sub[0], f); if (!fs.existsSync(file)) { await p.store.fetch(r, `${sub[0]}/${f}`); n++; } }
      console.log(`${n} ${n === 1 ? 'file' : 'files'} brought from ${p.store.where}`);
      return 0;
    }
    if (!options['dry-run']) await p.store.objects.ready();
    let sent = 0, total = 0;
    for (const r of runs) {
      if (options['dry-run']) { const n = p.store.measure(r); total += n; console.log(`${mb(n).padStart(9)}  ${r.id}`); continue; }
      const got = await p.store.push(r, { force: !!options.force });
      if (got.sent) { sent++; total += got.bytes; }
      console.log(`${(got.sent ? mb(got.bytes) : '—').padStart(9)}  ${r.id}${got.sent ? '' : `  (${got.why})`}`);
    }
    console.log(options['dry-run'] ? `${runs.length} runs would take ${mb(total)} in ${p.store.where}` : `${sent} of ${runs.length} runs sent to ${p.store.where}: ${mb(total)}`);
    return 0;
  }
  if (what && what !== '--json') throw usageError(`runs ${what}: it is begin, commit, adopt, slim, push or pull`);
  const runs = p.store.list();
  if (what === '--json') { console.log(JSON.stringify(runs.map((r) => ({ key: r.key, checksum: r.checksum, id: r.id, dir: r.dir, verdict: r.result.verdict ?? null, finished: r.result.finished ?? null, legacy: r.legacy })), null, 2)); return 0; }
  for (const r of runs) console.log(`${r.key.padEnd(18)} ${(r.result.verdict ?? '?').padEnd(8)} ${r.id}${r.legacy ? '  (beside its feature file)' : ''}`);
  console.log(`${runs.length} runs (${p.store.where})`);
  return 0;
}
