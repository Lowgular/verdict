// The `file` adapter: ./notes.json of the current folder, {"notes": [ … ]}, each note with the same fields
// as a row of the table (model.mjs). Keys of the file and fields of a note that this code does not know stay
// exactly as they are. Every write is: read the file as it is now, change one note, write a temp file, rename
// it over. A note that has no reviewer (somebody's hand-written file) is read as the configured reviewer's.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { mustBeMine, NotesError, UI } from './model.mjs';

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
export const notesFile = (dir) => path.join(dir, 'notes.json');

/** { doc } — the file as it is ({notes: []} when there is none, with `missing`) — or { error } when it is there and unreadable. */
export async function readNotesFile(file) {
  let text;
  try { text = await fsp.readFile(file, 'utf8'); } catch (e) {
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

export async function writeNotesFile(file, doc) {
  const tmp = `${file}.${process.pid}.${Date.now()}.${randomBytes(3).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(tmp, JSON.stringify(doc, null, 1) + '\n', { flag: 'wx' });
    await fsp.rename(tmp, file);
  } catch (e) {
    await fsp.rm(tmp, { force: true });
    throw e;
  }
}

export class FileNotesStore {
  kind = 'file';
  #queue = Promise.resolve();

  /** @param {{ dir: string, run: string, facts: object, reviewer: string, file?: string, model?: object }} o
   *  dir: the current folder; file: another file than <dir>/notes.json; model: what a note is (model.mjs UI or CODE) */
  constructor({ dir, run, facts, reviewer, file, model = UI }) {
    this.file = file ?? notesFile(dir); this.run = run; this.facts = facts; this.reviewer = reviewer; this.model = model;
  }

  #view(note) { return typeof note.reviewer === 'string' && note.reviewer ? note : { ...note, reviewer: this.reviewer }; }

  async #read() {
    const got = await readNotesFile(this.file);
    // a notes.json that is there but cannot be read is somebody's notes all the same: it is never written over
    if (got.error) throw new NotesError(409, `notes.json cannot be read and is left as it is: ${got.error}`);
    return got.doc;
  }

  /** One change at a time. */
  #change(fn) {
    const next = this.#queue.then(fn);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  async list() {
    return (await this.#read()).notes.map((n) => this.#view(n));
  }

  async create(input) {
    const c = this.model.cleanNew(input);
    return this.#change(async () => {
      const doc = await this.#read();
      const ids = new Set(doc.notes.map((n) => n.id));
      let id;
      do { id = 'n' + Date.now().toString(36) + randomBytes(2).toString('hex'); } while (ids.has(id));
      const now = new Date().toISOString();
      const note = { id, reviewer: this.reviewer, run: this.run, ...this.facts, ...c, created_at: now, updated_at: now };
      await writeNotesFile(this.file, { ...doc, notes: [...doc.notes, note] });
      return note;
    });
  }

  #mine(doc, id) {
    const i = doc.notes.findIndex((n) => n.id === id);
    if (i < 0) throw new NotesError(404, 'No such note');
    mustBeMine(this.#view(doc.notes[i]), this.reviewer);
    return i;
  }

  async update(id, input) {
    const patch = this.model.cleanPatch(input);
    return this.#change(async () => {
      const doc = await this.#read();
      const i = this.#mine(doc, id);
      const note = { ...this.#view(doc.notes[i]), ...patch, updated_at: new Date().toISOString() };
      const notes = [...doc.notes]; notes[i] = note;
      await writeNotesFile(this.file, { ...doc, notes });
      return note;
    });
  }

  async remove(id) {
    return this.#change(async () => {
      const doc = await this.#read();
      const i = this.#mine(doc, id);
      await writeNotesFile(this.file, { ...doc, notes: doc.notes.filter((_, j) => j !== i) });
    });
  }
}
