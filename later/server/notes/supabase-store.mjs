// UI notes in Supabase: the table `ui_notes` of supabase/schema.sql, reached through Supabase's REST API
// (PostgREST) with fetch and the service role key. The key is used here, in the local server, and nowhere else.
//
// Only the notes on pictures live there. A note on a scenario or on code stays in the run's notes.json, kept by
// the file store this one is given: the interface is the same, the server does not know which note went where.
//
// A ui note's flat shape and its row:
//   artifact "ui-review/built/list-owner__card.png"  <->  picture "built", screen "list-owner", state "card"
//   x, y (percent of the picture)                    <->  x, y
// A row also carries what the run is (env, task, agent, model, read from the run's run.json when the note is
// made), so notes can be compared across runs without the runs at hand.
import fs from 'node:fs';
import path from 'node:path';
import { cleanNew, cleanPatch, NotesError } from './model.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE = 1000;   // Supabase gives at most this many rows per request by default
const FOLDER = { built: 'built', window: 'built-window', reference: 'baseline' };
const PICTURE = Object.fromEntries(Object.entries(FOLDER).map(([picture, folder]) => [folder, picture]));
const ARTIFACT = /^ui-review\/(baseline|built|built-window)\/([^/]+)\.png$/;
const eq = (v) => 'eq.' + encodeURIComponent(v);

/** The picture a ui note is on, from its artifact path: which picture of which screen and state. */
export function where(artifact) {
  const m = ARTIFACT.exec(artifact ?? '');
  if (!m) throw new NotesError(400, 'A ui note is on a picture: its artifact is ui-review/built/<screen>__<state>.png (or built-window, or baseline)');
  const [screen, ...state] = m[2].split('__');
  return { picture: PICTURE[m[1]], screen, state: state.join('__') };
}

/** A row of ui_notes as the flat note of the API. */
export function fromRow(row, project) {
  return {
    id: row.id, type: 'ui',
    artifact: `ui-review/${FOLDER[row.picture] ?? 'built'}/${row.screen}${row.state ? '__' + row.state : ''}.png`,
    x: Number(row.x), y: Number(row.y), note: row.note,
    created: row.created_at, updated: row.updated_at, project, reviewer: row.reviewer,
    env: row.env ?? null, task: row.task ?? null, agent: row.agent ?? null, model: row.model ?? null,
    code: null, polarity: null, source: 'human', judge: null, status: null,
  };
}

const percent = (v, name) => {
  const n = Number(v);
  if (v == null || v === '' || !Number.isFinite(n) || n < 0 || n > 100) throw new NotesError(400, `A ui note needs ${name}: a percent of the picture, 0 to 100`);
  return Math.round(n * 100) / 100;
};

export class SupabaseNotesStore {
  kind = 'supabase';

  /** @param {{ url: string, key: string, project: string, reviewer: string, runsDir?: string, files?: object, fetch?: typeof fetch }} o
   *  files: the store of the notes that are not on pictures (a FileNotesStore); without one there are none. */
  constructor({ url, key, project, reviewer, runsDir, files, fetch: f }) {
    this.base = url.replace(/\/+$/, '') + '/rest/v1/ui_notes';
    this.key = key; this.project = project; this.reviewer = reviewer;
    this.runsDir = runsDir; this.files = files ?? null;
    this.fetch = f ?? fetch;
  }

  async #call(method, query, body, prefer) {
    let res;
    try {
      res = await this.fetch(`${this.base}?${query}`, {
        method,
        headers: {
          apikey: this.key, authorization: `Bearer ${this.key}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(prefer ? { prefer } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new NotesError(502, `Supabase could not be reached: ${e.message}`);
    }
    const text = await res.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) throw new NotesError(502, `Supabase answered ${res.status}: ${data?.message ?? text.slice(0, 200)}`);
    return data;
  }

  /** Every row a query matches, a page at a time. */
  async select(filter, columns = '*') {
    const rows = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await this.#call('GET', `select=${columns}${filter ? '&' + filter : ''}&order=created_at.asc,id.asc&limit=${PAGE}&offset=${offset}`);
      rows.push(...page);
      if (page.length < PAGE) return rows;
    }
  }

  insert(rows) {
    return this.#call('POST', 'select=*', rows, 'return=representation');
  }

  /** What the run is, from its run.json: copied onto a note when it is made. */
  facts(run) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.runsDir, run, 'run.json'), 'utf8'));
      const text = (v) => (typeof v === 'string' && v ? v : null);
      return { env: text(j.env), task: text(j.task), agent: text(j.agent), model: text(j.model) };
    } catch { return { env: null, task: null, agent: null, model: null }; }
  }

  /** The notes that are not on pictures: the file store's, without any ui note a file still holds. */
  async #others(run) {
    return this.files ? (await this.files.list(run)).filter((n) => n.type !== 'ui') : [];
  }

  async list(run) {
    const rows = await this.select(`run=${eq(run)}`);
    return [...rows.map((r) => fromRow(r, this.project)), ...(await this.#others(run))];
  }

  async counts(runs) {
    const out = this.files ? await this.files.counts(runs) : new Map();
    for (const entry of out.values()) { entry.counts.total -= entry.counts.ui; entry.counts.ui = 0; }
    for (const r of await this.select('', 'run')) {
      if (!out.has(r.run)) out.set(r.run, { counts: { total: 0, ui: 0, feature: 0, code: 0, other: 0 }, error: null });
      const c = out.get(r.run).counts; c.ui++; c.total++;
    }
    return out;
  }

  async create(run, input) {
    if (input?.type !== 'ui') {
      if (!this.files) throw new NotesError(400, 'Only notes on pictures are kept here');
      return this.files.create(run, input);
    }
    const c = cleanNew(input);
    const [row] = await this.insert([{
      reviewer: this.reviewer, run, ...this.facts(run), ...where(c.artifact),
      x: percent(c.where.x, 'x'), y: percent(c.where.y, 'y'), note: c.note,
    }]);
    return fromRow(row, this.project);
  }

  /** The row of a note of this run, if the configured reviewer may change it. */
  async #mine(run, id) {
    const [row] = await this.#call('GET', `select=*&id=${eq(id)}&run=${eq(run)}`);
    if (!row) throw new NotesError(404, 'No such note');
    if (row.reviewer !== this.reviewer) throw new NotesError(403, `This note is ${row.reviewer}'s: only its reviewer can change or remove it`);
    return row;
  }
  #own(id) { return `id=${eq(id)}&reviewer=${eq(this.reviewer)}`; }

  async update(run, id, input) {
    if (!UUID.test(id)) {
      if (!this.files) throw new NotesError(404, 'No such note');
      return this.files.update(run, id, input);
    }
    const patch = cleanPatch(input);
    await this.#mine(run, id);
    const change = { updated_at: new Date().toISOString() };
    if ('note' in patch) change.note = patch.note;
    if ('artifact' in patch) Object.assign(change, where(patch.artifact));
    if ('x' in patch) change.x = percent(patch.x, 'x');
    if ('y' in patch) change.y = percent(patch.y, 'y');
    const [next] = await this.#call('PATCH', `${this.#own(id)}&select=*`, change, 'return=representation');
    if (!next) throw new NotesError(404, 'No such note');
    return fromRow(next, this.project);
  }

  async remove(run, id) {
    if (!UUID.test(id)) {
      if (!this.files) throw new NotesError(404, 'No such note');
      return this.files.remove(run, id);
    }
    await this.#mine(run, id);
    await this.#call('DELETE', this.#own(id));
  }
}
