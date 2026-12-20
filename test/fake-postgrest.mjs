// A small stand-in for Supabase's REST API (PostgREST), in memory, for the tests: one table, `ui_notes`, and only the
// requests server/notes/supabase-store.mjs sends — select with eq filters, order, limit
// and offset; insert; patch; delete. It applies the table's defaults, not-nulls and type check as
// supabase/schema.sql declares them. It is not Supabase: it proves the requests are well formed and the mapping
// is right, not that a real project accepts them.
import http from 'node:http';
import { randomUUID } from 'node:crypto';

const NOT_NULL = ['reviewer', 'run', 'screen', 'state', 'x', 'y', 'note'];
const COLUMNS = ['id', 'reviewer', 'run', 'env', 'task', 'agent', 'model', 'screen', 'state', 'picture', 'x', 'y', 'note', 'created_at', 'updated_at'];

export function startFakePostgrest({ key = 'test-service-key', maxRows = 1000 } = {}) {
  const rows = [];
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const text = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url, 'http://x');
    requests.push({ method: req.method, url: req.url, body: text ? JSON.parse(text) : undefined });
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
    const fail = (status, message, code = 'PGRST000') => send(status, { code, message, details: null, hint: null });
    if (req.headers.apikey !== key || req.headers.authorization !== `Bearer ${key}`) return fail(401, 'Invalid API key');
    if (url.pathname !== '/rest/v1/ui_notes') return fail(404, `relation "public.${url.pathname.split('/').pop()}" does not exist`, '42P01');

    // filters: <column>=eq.<value>
    const filters = [];
    let select = '*', order = [], limit = maxRows, offset = 0;
    for (const [k, v] of url.searchParams) {
      if (k === 'select') select = v;
      else if (k === 'order') order = v.split(',').map((o) => o.split('.'));
      else if (k === 'limit') limit = Math.min(maxRows, Number(v));
      else if (k === 'offset') offset = Number(v);
      else if (!COLUMNS.includes(k)) return fail(400, `column ui_notes.${k} does not exist`, '42703');
      else if (!v.startsWith('eq.')) return fail(400, `the fake knows only eq filters, not "${v}"`);
      else filters.push([k, v.slice(3)]);
    }
    const match = (r) => filters.every(([k, v]) => String(r[k]) === v);
    const shape = (r) => (select === '*' ? { ...r } : Object.fromEntries(select.split(',').map((c) => [c, r[c]])));
    const returning = /return=representation/.test(req.headers.prefer ?? '');

    if (req.method === 'GET') {
      const found = rows.filter(match).sort((a, b) => {
        for (const [col, dir] of order) { const c = String(a[col]).localeCompare(String(b[col])); if (c) return dir === 'desc' ? -c : c; }
        return 0;
      });
      return send(200, found.slice(offset, offset + limit).map(shape));
    }
    if (req.method === 'POST') {
      const input = JSON.parse(text); const added = [];
      for (const r of Array.isArray(input) ? input : [input]) {
        for (const k of Object.keys(r)) if (!COLUMNS.includes(k)) return fail(400, `Could not find the '${k}' column of 'ui_notes' in the schema cache`, 'PGRST204');
        for (const k of NOT_NULL) if (r[k] == null) return fail(400, `null value in column "${k}" of relation "ui_notes" violates not-null constraint`, '23502');
        if (r.picture != null && !['built', 'window', 'reference'].includes(r.picture)) return fail(400, 'new row for relation "ui_notes" violates check constraint "ui_notes_picture_check"', '23514');
        if (!(r.x >= 0 && r.x <= 100 && r.y >= 0 && r.y <= 100)) return fail(400, 'new row for relation "ui_notes" violates check constraint "ui_notes_x_check"', '23514');
        if (Array.isArray(input) && Object.keys(r).join() !== Object.keys(input[0]).join()) return fail(400, 'All object keys must match', 'PGRST102');
        const now = new Date().toISOString();
        added.push({ id: randomUUID(), env: null, task: null, agent: null, model: null, picture: 'built', created_at: now, updated_at: now, ...r });
      }
      rows.push(...added);
      return returning ? send(201, added.map(shape)) : send(201);
    }
    if (req.method === 'PATCH') {
      if (!filters.length) return fail(400, 'UPDATE requires a WHERE clause', '21000');
      const change = JSON.parse(text);
      for (const k of Object.keys(change)) if (!COLUMNS.includes(k)) return fail(400, `Could not find the '${k}' column of 'ui_notes' in the schema cache`, 'PGRST204');
      for (const k of NOT_NULL) if (k in change && change[k] == null) return fail(400, `null value in column "${k}" violates not-null constraint`, '23502');
      const hit = rows.filter(match); hit.forEach((r) => Object.assign(r, change));
      return returning ? send(200, hit.map(shape)) : send(204);
    }
    if (req.method === 'DELETE') {
      if (!filters.length) return fail(400, 'DELETE requires a WHERE clause', '21000');
      const hit = rows.filter(match);
      for (const r of hit) rows.splice(rows.indexOf(r), 1);
      return returning ? send(200, hit.map(shape)) : send(204);
    }
    return fail(405, 'Method not allowed');
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}`, key, rows, requests,
    close: () => new Promise((done) => server.close(done)),
  })));
}
