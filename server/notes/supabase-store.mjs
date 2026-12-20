// The `supabase` adapter: the table `ui_notes` of supabase/schema.sql, reached through Supabase's REST API
// (PostgREST) with fetch and the service role key. The key is used here, in the local process, and nowhere else.
// A row is a note as it is (model.mjs): nothing is mapped. The store is of one run: it lists and changes the rows whose
// `run` is that run's name (folder.mjs says which run the current folder belongs to).
import { mustBeMine, NotesError, UI } from './model.mjs';

const PAGE = 1000;   // Supabase gives at most this many rows per request by default
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const eq = (v) => 'eq.' + encodeURIComponent(v);

export class SupabaseNotesStore {
  kind = 'supabase';

  /** @param {{ url: string, key: string, run: string, facts: object, reviewer: string, model?: object, fetch?: typeof fetch }} o
   *  model: what a note is and which table keeps it (model.mjs UI: ui_notes, CODE: code_notes) */
  constructor({ url, key, run, facts, reviewer, model = UI, fetch: f }) {
    this.model = model;
    this.base = url.replace(/\/+$/, '') + '/rest/v1/' + model.table;
    this.key = key; this.run = run; this.facts = facts; this.reviewer = reviewer;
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

  /** Every row of this run, oldest first, a page at a time. */
  async list() {
    const rows = [];
    for (let offset = 0; ; offset += PAGE) {
      const page = await this.#call('GET', `select=*&run=${eq(this.run)}&order=created_at.asc,id.asc&limit=${PAGE}&offset=${offset}`);
      rows.push(...page.map(this.model.fromRow));
      if (page.length < PAGE) return rows;
    }
  }

  /** Adds rows as they are given (`notes push` uses it: rows with their own reviewer and dates). */
  async insert(rows) {
    return (await this.#call('POST', 'select=*', rows, 'return=representation')).map(this.model.fromRow);
  }

  async create(input) {
    const [row] = await this.insert([{ reviewer: this.reviewer, run: this.run, ...this.facts, ...this.model.cleanNew(input) }]);
    return row;
  }

  /** The row of a note of this run, if the configured reviewer may change it. */
  async #mine(id) {
    const [row] = UUID.test(id) ? await this.#call('GET', `select=*&id=${eq(id)}&run=${eq(this.run)}`) : [];
    if (!row) throw new NotesError(404, 'No such note');
    mustBeMine(row, this.reviewer);
  }
  #own(id) { return `id=${eq(id)}&reviewer=${eq(this.reviewer)}`; }

  async update(id, input) {
    const patch = this.model.cleanPatch(input);
    await this.#mine(id);
    const [next] = await this.#call('PATCH', `${this.#own(id)}&select=*`, { ...patch, updated_at: new Date().toISOString() }, 'return=representation');
    if (!next) throw new NotesError(404, 'No such note');
    return this.model.fromRow(next);
  }

  async remove(id) {
    await this.#mine(id);
    await this.#call('DELETE', this.#own(id));
  }
}
