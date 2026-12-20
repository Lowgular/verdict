// Notes in files: <runs>/<run>/notes.json, {"notes": [ … ]}, one file per run. The default backend.
// A note carries its reviewer; the project is implied by where the file is and is not written. A note that has
// no reviewer (written before reviewers existed) is read as the configured reviewer's, and gets the field only
// when it is edited. Notes and fields this code does not know stay exactly as they are.
// Every write is: read the file as it is now, change one note, write a temp file, rename it over.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { cleanNew, cleanPatch, count, emptyCounts, NotesError } from './model.mjs';

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** { doc } — the file as it is ({notes: []} when there is none) — or { error } when it is there and unreadable. */
export async function readNotesFile(dir) {
  let text;
  try { text = await fsp.readFile(path.join(dir, 'notes.json'), 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return { doc: { notes: [] }, missing: true };
    return { error: e.code ?? 'unreadable' };
  }
  try {
    const doc = JSON.parse(text);
    if (!isObject(doc)) return { error: 'it is not a JSON object' };
    if (doc.notes === undefined) doc.notes = [];
    if (!Array.isArray(doc.notes) || doc.notes.some((n) => !isObject(n))) return { error: '"notes" is not a list of notes' };
    return { doc };
  } catch { return { error: 'it is not valid JSON' }; }
}

export async function writeNotesFile(dir, doc) {
  const tmp = path.join(dir, `notes.json.${process.pid}.${Date.now()}.${randomBytes(3).toString('hex')}.tmp`);
  try {
    await fsp.writeFile(tmp, JSON.stringify(doc, null, 1) + '\n', { flag: 'wx' });
    await fsp.rename(tmp, path.join(dir, 'notes.json'));
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    throw e;
  }
}

export class FileNotesStore {
  kind = 'file';
  #queues = new Map();

  /** @param {{ runsDir: string, project: string, reviewer: string }} o */
  constructor({ runsDir, project, reviewer }) {
    this.runsDir = runsDir; this.project = project; this.reviewer = reviewer;
  }

  #dir(run) { return path.join(this.runsDir, run); }
  #owner(note) { return typeof note.reviewer === 'string' && note.reviewer ? note.reviewer : this.reviewer; }
  /** A note of the file as the API gives it: with the project it is implied to be in, and a reviewer. */
  #view(note) { return { ...note, project: this.project, reviewer: this.#owner(note) }; }

  async #read(run) {
    const got = await readNotesFile(this.#dir(run));
    // a notes.json that is there but cannot be read is somebody's notes all the same: it is never written over
    if (got.error) throw new NotesError(409, `notes.json of this run cannot be read and is left as it is: ${got.error}`);
    return got.doc;
  }

  /** One change at a time per run. */
  #change(run, fn) {
    const next = (this.#queues.get(run) ?? Promise.resolve()).then(fn);
    this.#queues.set(run, next.catch(() => undefined));
    return next;
  }

  async list(run) {
    return (await this.#read(run)).notes.map((n) => this.#view(n));
  }

  /** run id -> { counts, error } for every run folder that has a notes.json */
  async counts(runs) {
    const out = new Map();
    for (const run of runs) {
      const got = await readNotesFile(this.#dir(run));
      const counts = emptyCounts();
      for (const n of got.doc?.notes ?? []) count(counts, n.type);
      out.set(run, { counts, error: got.error ?? null });
    }
    return out;
  }

  async create(run, input) {
    const c = cleanNew(input);
    return this.#change(run, async () => {
      const doc = await this.#read(run);
      const ids = new Set(doc.notes.map((n) => n.id));
      let id;
      do { id = 'n' + Date.now().toString(36) + randomBytes(2).toString('hex'); } while (ids.has(id));
      const note = { id, type: c.type, artifact: c.artifact, ...c.where, note: c.note, created: new Date().toISOString(), reviewer: this.reviewer, ...c.reserved };
      await writeNotesFile(this.#dir(run), { ...doc, notes: [...doc.notes, note] });
      return this.#view(note);
    });
  }

  #mine(doc, id) {
    const i = doc.notes.findIndex((n) => n.id === id);
    if (i < 0) throw new NotesError(404, 'No such note');
    const owner = this.#owner(doc.notes[i]);
    if (owner !== this.reviewer) throw new NotesError(403, `This note is ${owner}'s: only its reviewer can change or remove it`);
    return i;
  }

  async update(run, id, input) {
    const patch = cleanPatch(input);
    return this.#change(run, async () => {
      const doc = await this.#read(run);
      const i = this.#mine(doc, id);
      const note = { ...doc.notes[i], ...patch, reviewer: this.#owner(doc.notes[i]), updated: new Date().toISOString() };
      const notes = [...doc.notes]; notes[i] = note;
      await writeNotesFile(this.#dir(run), { ...doc, notes });
      return this.#view(note);
    });
  }

  async remove(run, id) {
    return this.#change(run, async () => {
      const doc = await this.#read(run);
      const i = this.#mine(doc, id);
      await writeNotesFile(this.#dir(run), { ...doc, notes: doc.notes.filter((_, j) => j !== i) });
    });
  }
}
