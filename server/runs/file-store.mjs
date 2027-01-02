// The `file` adapter: <root>/.verdict/runs/<checksum>/, one folder per run, the latest of each checksum. A run
// left the older way, beside its feature file at <feature>/<scenario>/, is read where it is (its checksum
// taken from the step texts its tester wrote down): `verdict runs adopt` moves those in.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checksumOfTexts, featureFiles } from '../features.mjs';
import { slimRun } from './slim.mjs';

const FACTS = '.run.json';
const readJson = (f) => { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return j && typeof j === 'object' ? j : null; } catch { return null; } };
const isKey = (k) => /^[a-z0-9][a-z0-9-]{3,63}$/.test(k);

export class FileRunsStore {
  kind = 'file';

  /**
   * @param {{ root: string, featuresDir: string, dir?: string, keep?: string }} o  dir: another folder than
   *   <root>/.verdict/runs. keep: 'all' keeps a run as its tester left it; otherwise it is kept slim (slim.mjs)
   */
  constructor({ root, featuresDir, dir, keep }) {
    this.featuresDir = featuresDir;
    this.keep = keep === 'all' ? 'all' : 'slim';
    this.dir = dir ? path.resolve(root, dir) : path.join(root, '.verdict', 'runs');
    this.where = path.relative(root, this.dir) || this.dir;
  }

  #run(key, dir, legacy = false) {
    const file = path.join(dir, 'result.json');
    const result = readJson(file);
    if (!result) return null;
    const checksum = typeof result.checksum === 'string' && result.checksum ? result.checksum
      : checksumOfTexts((Array.isArray(result.steps) ? result.steps : []).map((s) => s?.text ?? ''));
    let taken = ''; try { taken = fs.statSync(file).mtime.toISOString(); } catch { /* gone meanwhile */ }
    return { key, checksum, id: typeof result.id === 'string' ? result.id : '', dir, result, taken, legacy };
  }

  /** Runs beside the feature files, as verdict left them before it had a store: <folder>/<feature>/<scenario>/result.json. */
  #legacy() {
    const out = [], seen = new Set();
    for (const file of featureFiles(this.featuresDir)) {
      const feature = file.slice(0, -'.feature'.length);
      if (seen.has(feature)) continue;
      seen.add(feature);
      let runs = [];
      try { runs = fs.readdirSync(path.join(this.featuresDir, feature), { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { continue; }
      for (const r of runs) {
        const id = `${feature}/${r.name}`;
        const run = this.#run('l-' + crypto.createHash('sha1').update(id).digest('hex').slice(0, 14), path.join(this.featuresDir, id), true);
        if (run) out.push({ ...run, id: run.id || id });
      }
    }
    return out;
  }

  /** A run's files of a kind, by name: steps/*.png, trace/*.zip, video/*.webm. */
  files(run, sub, ext) {
    try { return fs.readdirSync(path.join(run.dir, sub)).filter((f) => f.endsWith(ext)).sort(); } catch { return []; }
  }

  /** The path of a run's file. (A shared store brings it here first.) */
  async fetch(run, rel) { return path.join(run.dir, rel); }

  /** Nothing to learn of: every run of this store is on this machine. */
  async refresh() { return 0; }

  list() {
    let names = [];
    try { names = fs.readdirSync(this.dir, { withFileTypes: true }).filter((e) => e.isDirectory() && isKey(e.name)).map((e) => e.name); } catch { /* no store yet */ }
    const kept = names.map((k) => this.#run(k, path.join(this.dir, k))).filter(Boolean);
    const have = new Set(kept.map((r) => r.checksum));
    // a run in the store stands before an older one of the same words beside the feature file
    return [...kept, ...this.#legacy().filter((r) => !have.has(r.checksum))];
  }

  begin(checksum, facts = {}) {
    if (!isKey(checksum)) throw new Error(`not a checksum: ${checksum}`);
    const dir = path.join(this.dir, `.new-${checksum}-${process.pid}-${Date.now().toString(36)}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, FACTS), JSON.stringify({ ...facts, checksum }, null, 2) + '\n');
    return dir;
  }

  /** The runs being played now: { id, dir, started } of each folder begin() gave that is still written to
   *  (something in it changed in the last quarter of an hour: a run that died leaves a folder behind). */
  live() {
    let names = [];
    try { names = fs.readdirSync(this.dir).filter((n) => n.startsWith('.new-')); } catch { return []; }
    const out = [];
    for (const name of names) {
      const dir = path.join(this.dir, name);
      const facts = readJson(path.join(dir, FACTS));
      if (!facts?.id) continue;
      let last = 0, started = 0;
      try {
        started = fs.statSync(path.join(dir, FACTS)).mtimeMs;
        for (const f of [FACTS, 'agent.log', 'progress.jsonl']) { try { last = Math.max(last, fs.statSync(path.join(dir, f)).mtimeMs); } catch { /* not there yet */ } }
      } catch { continue; }
      if (Date.now() - last < 15 * 60 * 1000) out.push({ id: facts.id, dir, started: new Date(started).toISOString() });
    }
    return out;
  }

  /** The run a tester finished in a folder begin() gave: its facts go into result.json, and it takes its place. */
  commit(dir) {
    const facts = readJson(path.join(dir, FACTS));
    if (!facts?.checksum) throw new Error(`${dir} was not begun as a run (no ${FACTS})`);
    const file = path.join(dir, 'result.json');
    const result = readJson(file);
    if (!result) { fs.rmSync(dir, { recursive: true, force: true }); return null; }
    fs.writeFileSync(file, JSON.stringify({ ...result, ...facts }, null, 2) + '\n');
    fs.rmSync(path.join(dir, FACTS), { force: true });
    fs.rmSync(path.join(dir, 'progress.jsonl'), { force: true });   // how it went while it played: the result says it now
    const to = path.join(this.dir, facts.checksum);
    fs.rmSync(to, { recursive: true, force: true });
    fs.renameSync(dir, to);
    if (this.keep !== 'all') { try { slimRun(to); } catch { /* kept as it was left */ } }
    return this.#run(facts.checksum, to);
  }

  /** Every run here cut to what the viewer shows (slim.mjs). Returns [{ id, before, after }], bytes. */
  slim({ video = false, dry = false } = {}) {
    return this.list().filter((r) => fs.existsSync(path.join(r.dir, 'result.json'))).map((r) => ({ id: r.id, ...slimRun(r.dir, { video, dry }) }));
  }

  /** Moves the runs beside the feature files into the store (the newest of each checksum). Returns what moved. */
  adopt() {
    const moved = [];
    fs.mkdirSync(this.dir, { recursive: true });
    const have = new Set(this.list().filter((r) => !r.legacy).map((r) => r.checksum));
    for (const r of this.#legacy().sort((a, b) => b.taken.localeCompare(a.taken))) {
      if (have.has(r.checksum)) continue;
      have.add(r.checksum);
      fs.writeFileSync(path.join(r.dir, 'result.json'), JSON.stringify({ ...r.result, id: r.id, checksum: r.checksum }, null, 2) + '\n');
      fs.renameSync(r.dir, path.join(this.dir, r.checksum));
      try { fs.rmdirSync(path.dirname(r.dir)); } catch { /* other runs still there */ }
      moved.push({ id: r.id, checksum: r.checksum });
    }
    return moved;
  }

  remove(key) {
    if (!isKey(key) || key.startsWith('l-')) throw new Error(`no such run in the store: ${key}`);
    fs.rmSync(path.join(this.dir, key), { recursive: true, force: true });
  }
}
