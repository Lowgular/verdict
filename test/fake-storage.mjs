// A stand-in for Supabase Storage's REST API, as supabase-objects.mjs uses it: a bucket made, objects put, read,
// listed by folder and removed. It keeps them in memory and counts what was asked of it.
import http from 'node:http';

export async function fakeStorage(key = 'service-key') {
  const buckets = new Set(), objects = new Map();   // "bucket/key" -> { bytes, type, version }
  const asked = { get: [], put: [] };
  let version = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const send = (status, value) => { const b = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)); res.writeHead(status, { 'content-type': Buffer.isBuffer(value) ? 'application/octet-stream' : 'application/json' }); res.end(b); };
    if (req.headers.authorization !== `Bearer ${key}`) return send(401, { message: 'Invalid JWT' });
    const parts = new URL(req.url, 'http://x').pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] !== 'storage' || parts[1] !== 'v1') return send(404, { message: 'not found' });
    const [, , what, ...rest] = parts;
    if (what === 'bucket' && req.method === 'POST') {
      const { id } = JSON.parse(body.toString());
      if (buckets.has(id)) return send(409, { message: 'The resource already exists' });
      buckets.add(id); return send(200, { name: id });
    }
    if (what !== 'object') return send(404, { message: 'not found' });
    if (rest[0] === 'list' && req.method === 'POST') {
      const { prefix, limit, offset } = JSON.parse(body.toString());
      const start = `${rest[1]}/${prefix}/`;
      const names = [...objects.keys()].filter((k) => k.startsWith(start)).map((k) => k.slice(start.length));
      const here = names.filter((n) => !n.includes('/')).sort().map((n) => { const o = objects.get(start + n); return { name: n, id: 'id-' + n, updated_at: 'now', metadata: { eTag: `"v${o.version}"`, size: o.bytes.length } }; });
      const folders = [...new Set(names.filter((n) => n.includes('/')).map((n) => n.split('/')[0]))].map((n) => ({ name: n, id: null }));
      return send(200, [...folders, ...here].slice(offset, offset + limit));
    }
    const [bucket, ...k] = rest;
    if (!buckets.has(bucket)) return send(404, { message: 'Bucket not found' });
    const id = `${bucket}/${k.join('/')}`;
    if (req.method === 'POST') { if (objects.has(id) && req.headers['x-upsert'] !== 'true') return send(409, { message: 'exists' }); objects.set(id, { bytes: body, type: req.headers['content-type'], version: ++version }); asked.put.push(k.join('/')); return send(200, { Key: id }); }
    if (req.method === 'GET') { asked.get.push(k.join('/')); const o = objects.get(id); return o ? send(200, o.bytes) : send(400, { message: 'Object not found' }); }
    if (req.method === 'DELETE') { for (const p of JSON.parse(body.toString()).prefixes) objects.delete(`${bucket}/${p}`); return send(200, []); }
    return send(405, { message: 'no' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, key, objects, asked, close: () => { server.closeAllConnections?.(); server.close(); } };
}
