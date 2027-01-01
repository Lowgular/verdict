// Objects in a bucket of Supabase Storage, over its REST API with the project's service key (the one the notes
// adapter uses). This is all a shared runs store needs of a place: put, get, list a folder, remove. Another
// place (an S3 bucket) is another file with the same four functions.
const enc = (key) => key.split('/').map(encodeURIComponent).join('/');

export class SupabaseObjects {
  /** @param {{ url: string, key: string, bucket: string }} o  url: the project's address; key: its service key */
  constructor({ url, key, bucket }) {
    this.base = `${url.replace(/\/+$/, '')}/storage/v1`; this.key = key; this.bucket = bucket;
    this.where = `Supabase Storage, bucket ${bucket}`;
  }

  async #call(method, path, { body, headers = {} } = {}) {
    let res;
    try { res = await fetch(`${this.base}${path}`, { method, headers: { authorization: `Bearer ${this.key}`, apikey: this.key, ...headers }, body }); }
    catch (e) { throw new Error(`Supabase Storage cannot be reached: ${e.cause?.code ?? e.message}`); }
    return res;
  }
  async #fail(res, what) {
    let detail = ''; try { const j = await res.json(); detail = j.message ?? j.error ?? ''; } catch { /* no JSON */ }
    throw new Error(`Supabase Storage: ${what}: ${res.status}${detail ? ` ${detail}` : ''}`);
  }

  /** The bucket, made when it is not there yet (private). */
  async ready() {
    const res = await this.#call('POST', '/bucket', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: this.bucket, name: this.bucket, public: false }) });
    if (res.ok) return true;
    const text = await res.text();
    if (res.status === 409 || /already exists|Duplicate/i.test(text)) return false;
    throw new Error(`Supabase Storage: the bucket ${this.bucket} could not be made: ${res.status} ${text.slice(0, 200)}`);
  }

  async put(key, bytes, type = 'application/octet-stream') {
    const res = await this.#call('POST', `/object/${enc(this.bucket)}/${enc(key)}`, { headers: { 'content-type': type, 'x-upsert': 'true', 'cache-control': 'max-age=3600' }, body: bytes });
    if (!res.ok) await this.#fail(res, `${key} was not stored`);
  }

  /** The object's bytes, or null when there is none. */
  async get(key) {
    const res = await this.#call('GET', `/object/${enc(this.bucket)}/${enc(key)}`);
    if (res.status === 404 || res.status === 400) { await res.arrayBuffer(); return null; }
    if (!res.ok) await this.#fail(res, `${key} was not read`);
    return Buffer.from(await res.arrayBuffer());
  }

  /** The objects directly in a folder: [{ name, stamp, size }], stamp changing when the object does. */
  async list(folder) {
    const out = [];
    for (let offset = 0; ; offset += 1000) {
      const res = await this.#call('POST', `/object/list/${enc(this.bucket)}`, { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefix: folder.replace(/\/+$/, ''), limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }) });
      if (!res.ok) await this.#fail(res, `${folder} was not listed`);
      const page = await res.json();
      for (const o of page) if (o.id) out.push({ name: o.name, stamp: o.metadata?.eTag ?? o.updated_at ?? '', size: o.metadata?.size ?? 0 });
      if (page.length < 1000) return out;
    }
  }

  async remove(keys) {
    for (let i = 0; i < keys.length; i += 500) {
      const res = await this.#call('DELETE', `/object/${enc(this.bucket)}`, { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: keys.slice(i, i + 500) }) });
      if (!res.ok) await this.#fail(res, 'objects were not removed');
    }
  }
}
