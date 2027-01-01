// A shared runs store: the file store of this machine, and a place everyone's runs are kept (objects in a
// bucket). What is shared of a run is what the viewer shows: result.json, agent.log, the step frames and each
// person's trace, slimmed to what the player reads (trace.mjs slimTrace). Videos stay where they were made.
//
//   <project>/index/<checksum>.json       a run's manifest: its result.json, and the files it has
//   <project>/runs/<checksum>/<file>      those files
//
// refresh() learns of the runs others left: each becomes a folder here with its result.json and a note of
// the files it has there (.remote.json), so it is listed like any other; a file of it is brought when it is
// first asked for (fetch). push() sends a run of this machine.
import fs from 'node:fs';
import path from 'node:path';
import { FileRunsStore } from './file-store.mjs';
import { slimLog, slimTrace } from '../trace.mjs';

const MARK = '.remote.json';
const readJson = (f) => { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return j && typeof j === 'object' ? j : null; } catch { return null; } };
const TYPES = { '.json': 'application/json', '.png': 'image/png', '.zip': 'application/zip', '.log': 'text/plain; charset=utf-8' };
const when = (result, taken = '') => result?.finished ?? taken ?? '';

export class RemoteRunsStore extends FileRunsStore {
  /** @param {{ root, featuresDir, dir?, objects, project: string, kind: string }} o  objects: put, get, list, remove, ready */
  constructor({ objects, project, kind, ...local }) {
    super(local);
    this.kind = kind; this.objects = objects; this.project = project;
    this.local = this.where;
    this.where = `${objects.where}, ${project}`;
    this.fetching = new Map();
  }

  #index = (checksum) => `${this.project}/index/${checksum}.json`;
  #object = (checksum, rel) => `${this.project}/runs/${checksum}/${rel}`;

  /** A run's files of a kind, by name: the ones here, and the ones it has in the shared place. */
  files(run, sub, ext) {
    const here = super.files(run, sub, ext);
    const there = (readJson(path.join(run.dir, MARK))?.files ?? []).map((f) => f.path).filter((p) => p.startsWith(sub + '/') && p.endsWith(ext)).map((p) => p.slice(sub.length + 1));
    return [...new Set([...here, ...there])].sort();
  }

  /** A run's file, brought from the shared place when it is not here yet. Returns its path (which may still not exist). */
  async fetch(run, rel) {
    const file = path.join(run.dir, rel);
    if (fs.existsSync(file)) return file;
    if (!(readJson(path.join(run.dir, MARK))?.files ?? []).some((f) => f.path === rel)) return file;
    if (!this.fetching.has(file)) {
      this.fetching.set(file, (async () => {
        try {
          const bytes = await this.objects.get(this.#object(run.checksum, rel));
          if (bytes) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(`${file}.part`, bytes); fs.renameSync(`${file}.part`, file); }
        } finally { this.fetching.delete(file); }
      })());
    }
    await this.fetching.get(file);
    return file;
  }

  /** Learns of the runs in the shared place. Returns how many are new here or newer than the one here. */
  async refresh() {
    const listed = await this.objects.list(`${this.project}/index`);
    const local = new Map(this.list().map((r) => [r.checksum, r]));
    let taken = 0;
    for (const o of listed) {
      const checksum = o.name.replace(/\.json$/, '');
      if (!/^[a-z0-9][a-z0-9-]{3,63}$/.test(checksum)) continue;
      const dir = path.join(this.dir, checksum);
      const mark = readJson(path.join(dir, MARK));
      if (mark?.stamp === o.stamp) continue;
      const bytes = await this.objects.get(this.#index(checksum));
      let m = null; try { m = JSON.parse(bytes.toString('utf8')); } catch { continue; }
      if (!m?.result) continue;
      const mine = local.get(checksum);
      const same = mine && when(mine.result, mine.taken) === when(m.result);
      // the run here is that one, or a later one: it stays, and is known to be there (or is still to push)
      if (mine && (same || when(mine.result, mine.taken) > when(m.result))) {
        if (same && !mine.legacy) fs.writeFileSync(path.join(mine.dir, MARK), JSON.stringify({ stamp: o.stamp, finished: when(m.result), files: m.files ?? [] }, null, 1) + '\n');
        continue;
      }
      // a run of someone else's, or a later one than the one here: its result now, its files when asked for
      if (mine && !mine.legacy) fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(m.result, null, 2) + '\n');
      fs.writeFileSync(path.join(dir, MARK), JSON.stringify({ stamp: o.stamp, finished: when(m.result), files: m.files ?? [] }, null, 1) + '\n');
      taken++;
    }
    return taken;
  }

  /** What is shared of a run: [{ path, bytes() }], the traces slimmed. */
  #parts(run) {
    const parts = [{ path: 'result.json', bytes: () => fs.readFileSync(path.join(run.dir, 'result.json')) }];
    if (fs.existsSync(path.join(run.dir, 'agent.log'))) parts.push({ path: 'agent.log', bytes: () => Buffer.from(slimLog(fs.readFileSync(path.join(run.dir, 'agent.log'), 'utf8'))) });
    for (const f of super.files(run, 'steps', '.png')) parts.push({ path: `steps/${f}`, bytes: () => fs.readFileSync(path.join(run.dir, 'steps', f)) });
    for (const f of super.files(run, 'trace', '.zip')) parts.push({ path: `trace/${f}`, bytes: () => slimTrace(path.join(run.dir, 'trace', f)) });
    return parts;
  }

  /**
   * Sends a run of this machine to the shared place, in place of an earlier one of the same steps.
   * @returns {Promise<{ sent: boolean, why?: string, files?: number, bytes?: number }>}
   */
  async push(run, { force = false } = {}) {
    const mark = readJson(path.join(run.dir, MARK));
    const missing = (mark?.files ?? []).filter((f) => !fs.existsSync(path.join(run.dir, f.path)));
    if (missing.length) return { sent: false, why: 'it is a run from the shared place, not all of it is here' };
    const was = await this.objects.get(this.#index(run.checksum));
    let before = null; try { before = was ? JSON.parse(was.toString('utf8')) : null; } catch { /* unreadable: replaced */ }
    const finished = when(run.result, run.taken);
    if (!force && before && when(before.result) === finished) return { sent: false, why: 'it is there already' };
    if (!force && before && when(before.result) > finished) return { sent: false, why: 'a later run of these steps is there' };
    const files = [];
    let total = 0;
    for (const p of this.#parts(run)) {
      const bytes = p.bytes();
      await this.objects.put(this.#object(run.checksum, p.path), bytes, TYPES[path.extname(p.path)] ?? 'application/octet-stream');
      files.push({ path: p.path, size: bytes.length }); total += bytes.length;
    }
    const gone = (before?.files ?? []).map((f) => f.path).filter((p) => !files.some((f) => f.path === p));
    if (gone.length) await this.objects.remove(gone.map((p) => this.#object(run.checksum, p)));
    const result = { ...run.result, id: run.id, checksum: run.checksum };
    await this.objects.put(this.#index(run.checksum), Buffer.from(JSON.stringify({ checksum: run.checksum, id: run.id, finished, pushed: new Date().toISOString(), result, files })), 'application/json');
    return { sent: true, files: files.length, bytes: total };
  }

  /** How large a run would be in the shared place, without sending it. */
  measure(run) { return this.#parts(run).reduce((n, p) => n + p.bytes().length, 0); }
}
