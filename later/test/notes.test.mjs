// npm test
// The two notes backends behind the one interface, the push/pull tool, and the server's notes API over each.
// The Supabase backend runs against test/fake-postgrest.mjs: no real Supabase project is involved.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readConfig, DEFAULT_REVIEWER, NAME } from '../server/config.mjs';
import { FileNotesStore } from '../server/notes/file-store.mjs';
import { SupabaseNotesStore } from '../server/notes/supabase-store.mjs';
import { pull, push } from '../server/notes-sync.mjs';
import { startFakePostgrest } from './fake-postgrest.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let tmp, fake;
before(async () => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-test-')); fake = await startFakePostgrest(); });
after(async () => { await fake.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

function runsDir(name, runs = ['run-a']) {
  const dir = path.join(tmp, name, 'runs');
  for (const r of runs) { fs.mkdirSync(path.join(dir, r), { recursive: true }); fs.writeFileSync(path.join(dir, r, 'run.json'), '{"env":"e","task":"t"}'); }
  return dir;
}
const file = (dir, run) => JSON.parse(fs.readFileSync(path.join(dir, run, 'notes.json'), 'utf8'));
const ui = { type: 'ui', artifact: 'ui-review/built/a__b.png', x: 10.5, y: 20, note: '  my words, as typed  ' };
const feature = { type: 'feature', artifact: 'features-report/results.json', scenario: 'l1', step: 2, person: 'user-1', time: 12.3, note: 'slow' };
const code = { type: 'code', artifact: 'checkout', path: 'src/a.ts', side: 'modified', range: { startLine: 3, startColumn: 1, endLine: 4, endColumn: 9 }, note: 'why?' };
const LEGACY = { id: 'n1', type: 'ui', artifact: 'ui-review/built/a__b.png', x: 1, y: 2, note: 'old note' };

test('config: defaults, .env, and the environment over .env', () => {
  const dir = '/somewhere/demo/runs';
  assert.equal(DEFAULT_REVIEWER, 'reviewer', 'the default reviewer is nobody in particular');
  assert.deepEqual(readConfig(dir, {}, {}), { project: 'demo', reviewer: DEFAULT_REVIEWER, supabaseUrl: '', supabaseKey: '', notesBackend: 'file' });
  const c = readConfig(dir, { NOTES_REVIEWER: 'env-rev' }, { NOTES_REVIEWER: 'file-rev', NOTES_PROJECT: 'p', SUPABASE_URL: 'https://x.supabase.co/', SUPABASE_SERVICE_KEY: 'k' });
  assert.equal(c.reviewer, 'env-rev'); assert.equal(c.project, 'p'); assert.equal(c.notesBackend, 'supabase'); assert.equal(c.supabaseUrl, 'https://x.supabase.co');
  assert.equal(readConfig(dir, { SUPABASE_URL: 'https://x' }, {}).notesBackend, 'file', 'a URL without a key is not Supabase');
});

// The same behaviour is asked of both backends.
async function contract(t, make) {
  const { mine, theirs, raw } = await make();
  const a = await mine.create('run-a', ui);
  assert.ok(a.id); assert.equal(a.note, ui.note, 'words exactly as typed');
  assert.equal(a.reviewer, 'me'); assert.equal(a.project, 'proj');
  assert.deepEqual([a.code, a.polarity, a.source, a.judge, a.status], [null, null, 'human', null, null]);
  assert.equal(a.x, 10.5); assert.equal(a.y, 20); assert.ok(!isNaN(Date.parse(a.created)));
  const f = await mine.create('run-a', { ...feature, id: 'ignored', reviewer: 'forged', project: 'forged' });
  assert.equal(f.reviewer, 'me', 'a client cannot name the reviewer'); assert.notEqual(f.id, 'ignored'); assert.equal(f.project, 'proj');
  const c = await theirs.create('run-a', { ...code, mood: 'curious' });
  assert.equal(c.reviewer, 'them'); assert.deepEqual(c.range, code.range); assert.equal(c.mood, 'curious', 'a field nobody knows is kept');

  const list = await mine.list('run-a');
  assert.deepEqual(list.map((n) => [n.type, n.reviewer]), [['ui', 'me'], ['feature', 'me'], ['code', 'them']], 'everyone\'s notes are listed');
  assert.deepEqual((await mine.list('run-b')), [], 'another run has its own notes');

  const e = await mine.update('run-a', a.id, { note: 'changed', x: 55, artifact: 'ui-review/built-window/a__b.png', reviewer: 'forged', id: 'forged', type: 'code' });
  assert.deepEqual([e.note, e.x, e.y, e.artifact, e.reviewer, e.id, e.type, e.created], ['changed', 55, 20, 'ui-review/built-window/a__b.png', 'me', a.id, 'ui', a.created]);
  await assert.rejects(mine.update('run-a', c.id, { note: 'not mine' }), (err) => err.status === 403);
  await assert.rejects(mine.remove('run-a', c.id), (err) => err.status === 403);
  await assert.rejects(mine.update('run-a', 'nope', { note: 'x' }), (err) => err.status === 404);
  await assert.rejects(mine.update('run-b', a.id, { note: 'x' }), (err) => err.status === 404, 'a note is of its run');
  await assert.rejects(mine.create('run-a', { ...ui, note: '   ' }), (err) => err.status === 400);
  await assert.rejects(mine.update('run-a', a.id, { note: '' }), (err) => err.status === 400);
  assert.equal((await mine.list('run-a')).find((n) => n.id === c.id).note, 'why?', 'the other reviewer\'s note is untouched');

  const counts = await mine.counts(['run-a', 'run-b']);
  assert.deepEqual(counts.get('run-a').counts, { total: 3, ui: 1, feature: 1, code: 1, other: 0 });

  await mine.remove('run-a', f.id);
  await theirs.remove('run-a', c.id);
  assert.deepEqual((await mine.list('run-a')).map((n) => n.id), [a.id]);
  return { a, raw };
}

test('file backend: the four operations, reviewers, and a file that stays what it was', async (t) => {
  const dir = runsDir('file', ['run-a', 'run-b']);
  const alien = { id: 'x', type: 'judge', artifact: 'TASK.md', verdict: { score: 3 }, note: 'another tool' };
  fs.writeFileSync(path.join(dir, 'run-b', 'notes.json'), JSON.stringify({ notes: [LEGACY, alien], schema: 7 }));
  const make = async () => ({
    mine: new FileNotesStore({ runsDir: dir, project: 'proj', reviewer: 'me' }),
    theirs: new FileNotesStore({ runsDir: dir, project: 'proj', reviewer: 'them' }),
  });
  // run-b first: unknown things and a note without a reviewer, which is read as the configured reviewer's
  const { mine, theirs } = await make();
  assert.deepEqual((await mine.list('run-b')).map((n) => [n.id, n.reviewer, n.project]), [['n1', 'me', 'proj'], ['x', 'me', 'proj']]);
  assert.deepEqual((await theirs.list('run-b')).map((n) => n.reviewer), ['them', 'them'], 'whoever is configured');
  const added = await mine.create('run-b', ui);
  let doc = file(dir, 'run-b');
  assert.deepEqual(doc.notes[0], LEGACY, 'an old note is written back as it was: no reviewer added');
  assert.deepEqual(doc.notes[1], alien, 'an unknown type with unknown fields survives');
  assert.equal(doc.schema, 7, 'an unknown top-level key survives');
  assert.equal(doc.notes[2].reviewer, 'me'); assert.ok(!('project' in doc.notes[2]), 'the project is implied, not written');
  await assert.rejects(theirs.update('run-b', added.id, { note: 'x' }), (e) => e.status === 403, 'a note with a reviewer is that reviewer\'s');
  await mine.update('run-b', 'n1', { note: 'old note, edited' });
  doc = file(dir, 'run-b');
  assert.equal(doc.notes[0].reviewer, 'me', 'edited, it gets the reviewer who edited it');
  assert.deepEqual([doc.notes[0].x, doc.notes[0].id], [1, 'n1']);
  await assert.rejects(theirs.update('run-b', 'n1', { note: 'x' }), (e) => e.status === 403, 'and from then on it is theirs alone');
  await mine.remove('run-b', added.id);
  fs.rmSync(path.join(dir, 'run-b', 'notes.json'));

  await contract(t, make);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'run-a')).sort(), ['notes.json', 'run.json'], 'no temp file is left');
  assert.ok(fs.readFileSync(path.join(dir, 'run-a', 'notes.json'), 'utf8').startsWith('{\n "notes": [\n  {'), 'written as the older page wrote it');

  // a file that cannot be read is never written over
  fs.writeFileSync(path.join(dir, 'run-a', 'notes.json'), '{ not json');
  await assert.rejects(mine.create('run-a', ui), (e) => e.status === 409);
  assert.equal(fs.readFileSync(path.join(dir, 'run-a', 'notes.json'), 'utf8'), '{ not json');
  assert.equal((await mine.counts(['run-a'])).get('run-a').error, 'it is not valid JSON');

  // twenty at once: every one lands
  fs.rmSync(path.join(dir, 'run-a', 'notes.json'));
  await Promise.all(Array.from({ length: 20 }, (_, i) => mine.create('run-a', { ...ui, note: 'n' + i })));
  assert.equal(new Set(file(dir, 'run-a').notes.map((n) => n.id)).size, 20);
});

test('supabase backend (against the fake PostgREST): notes on pictures in ui_notes, the others in the file', async (t) => {
  fake.rows.length = 0;
  const dir = runsDir('supabase');
  fs.writeFileSync(path.join(dir, 'run-a', 'run.json'), '{"env":"e","task":"t","agent":"none","model":"opus"}');
  const store = (reviewer, url = fake.url) => new SupabaseNotesStore({ url, key: fake.key, project: 'proj', reviewer, runsDir: dir, files: new FileNotesStore({ runsDir: dir, project: 'proj', reviewer }) });
  const { a } = await contract(t, async () => ({ mine: store('me'), theirs: store('them', fake.url + '/') }));
  assert.match(a.id, /^[0-9a-f-]{36}$/);
  const [row] = fake.rows;
  assert.equal(fake.rows.length, 1, 'only the note on a picture is in the table');
  assert.deepEqual([row.reviewer, row.run, row.screen, row.state, row.picture, row.x, row.y, row.note], ['me', 'run-a', 'a', 'b', 'window', 55, 20, 'changed']);
  assert.deepEqual([row.env, row.task, row.agent, row.model], ['e', 't', 'none', 'opus'], 'what the run is goes on the row');
  assert.ok(!('project' in row) && !('type' in row) && !('artifact' in row), 'the table has only its own columns');
  assert.deepEqual(file(dir, 'run-a').notes, [], 'the notes on scenarios and code went to the file, and were removed from it');
  const mine = store('me');
  // a ui note a file still holds is not shown twice once Supabase keeps them
  fs.writeFileSync(path.join(dir, 'run-a', 'notes.json'), JSON.stringify({ notes: [LEGACY] }));
  assert.deepEqual((await mine.list('run-a')).map((n) => n.id), [a.id]);
  assert.deepEqual((await mine.counts(['run-a'])).get('run-a').counts, { total: 1, ui: 1, feature: 0, code: 0, other: 0 });
  // where a picture is, and what is refused
  const ref = await mine.create('run-a', { ...ui, artifact: 'ui-review/baseline/list-owner__nothing-done.png' });
  assert.deepEqual([fake.rows.at(-1).picture, fake.rows.at(-1).screen, fake.rows.at(-1).state, ref.artifact], ['reference', 'list-owner', 'nothing-done', 'ui-review/baseline/list-owner__nothing-done.png']);
  await assert.rejects(mine.create('run-a', { ...ui, artifact: 'somewhere/else.png' }), (e) => e.status === 400);
  await assert.rejects(mine.create('run-a', { ...ui, x: 140 }), (e) => e.status === 400);
  await assert.rejects(mine.update('run-a', a.id, { y: -1 }), (e) => e.status === 400);
  // every request carried the key in both headers, and nothing but eq filters (the fake refuses anything else)
  await assert.rejects(new SupabaseNotesStore({ url: fake.url, key: 'wrong', project: 'proj', reviewer: 'me' }).list('run-a'), (e) => e.status === 502 && /401/.test(e.message));
  await assert.rejects(new SupabaseNotesStore({ url: 'http://127.0.0.1:9', key: 'k', project: 'p', reviewer: 'me' }).list('r'), (e) => e.status === 502);
});

test('supabase backend: more rows than one page', async () => {
  const small = await startFakePostgrest({ maxRows: 1000 });
  try {
    const s = new SupabaseNotesStore({ url: small.url, key: small.key, project: 'p', reviewer: 'me' });
    const now = Date.now();
    small.rows.push(...Array.from({ length: 2300 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, run: 'r', reviewer: 'me', screen: 's', state: 't', picture: 'built', x: 1, y: 2, note: 'n' + i, created_at: new Date(now + i).toISOString(), updated_at: new Date(now + i).toISOString() })));
    const list = await s.list('r');
    assert.equal(list.length, 2300); assert.equal(new Set(list.map((n) => n.id)).size, 2300);
    assert.equal((await s.counts([])).get('r').counts.ui, 2300);
  } finally { await small.close(); }
});

test('notes:push and notes:pull (against the fake): idempotent, and a notes.json is never lost', async () => {
  fake.rows.length = 0;
  const dir = runsDir('sync', ['run-a', 'run-b', 'run-c']);
  const alien = { id: 'x', type: 'judge', artifact: 'TASK.md', note: 'another tool' };
  const inFile = { id: 'n2', ...code, created: '2026-01-02T03:04:05.000Z', reviewer: 'someone-else' };
  const dated = { id: 'n3', type: 'ui', artifact: 'ui-review/built-window/c__d.png', x: 3.333, y: 4, note: 'theirs', reviewer: 'someone-else', created: '2026-01-02T03:04:05.000Z' };
  const broken = { id: 'n4', type: 'ui', artifact: 'nowhere.png', x: 1, y: 1, note: 'lost its picture' };
  const before = JSON.stringify({ notes: [LEGACY, inFile, dated, broken, alien], schema: 7 }, null, 1) + '\n';
  fs.writeFileSync(path.join(dir, 'run-a', 'notes.json'), before);
  const store = new SupabaseNotesStore({ url: fake.url, key: fake.key, project: 'proj', reviewer: 'me', runsDir: dir });
  assert.deepEqual(await push(store, dir, () => {}), { added: 2, there: 0, skipped: 1 });
  assert.equal(fs.readFileSync(path.join(dir, 'run-a', 'notes.json'), 'utf8'), before, 'push does not touch the file');
  assert.deepEqual(await push(store, dir, () => {}), { added: 0, there: 2, skipped: 1 }, 'a second push adds nothing');
  const legacyRow = fake.rows.find((r) => r.note === 'old note'), datedRow = fake.rows.find((r) => r.note === 'theirs');
  assert.deepEqual([legacyRow.reviewer, legacyRow.screen, legacyRow.state, legacyRow.env], ['me', 'a', 'b', 'e'], 'a note without a reviewer goes up as the configured one');
  assert.deepEqual([datedRow.reviewer, datedRow.created_at, datedRow.picture, datedRow.x], ['someone-else', '2026-01-02T03:04:05.000Z', 'window', 3.33]);

  // written in Supabase meanwhile: a note on run-b, an edit, a note on a run that is not here
  await store.create('run-b', ui);
  await store.update('run-a', legacyRow.id, { note: 'old note, edited upstream' });
  await store.create('run-zzz', ui);
  await pull(store, dir, () => {});
  const a = file(dir, 'run-a');
  assert.deepEqual(a.notes.map((n) => [n.type, n.note]), [['ui', 'theirs'], ['ui', 'old note, edited upstream'], ['code', 'why?'], ['ui', 'lost its picture'], ['judge', 'another tool']], 'the table\'s ui notes, oldest first, then every other note of the file');
  assert.equal(a.schema, 7); assert.ok(!('project' in a.notes[0]));
  assert.deepEqual([file(dir, 'run-b').notes.length, file(dir, 'run-b').notes[0].reviewer], [1, 'me']);
  assert.ok(!fs.existsSync(path.join(dir, 'run-c', 'notes.json')), 'a run without notes gets no file');
  assert.ok(!fs.existsSync(path.join(dir, 'run-zzz')), 'no folder is made for a run that is not here');
  const again = fs.readFileSync(path.join(dir, 'run-a', 'notes.json'), 'utf8');
  await pull(store, dir, () => {});
  assert.equal(fs.readFileSync(path.join(dir, 'run-a', 'notes.json'), 'utf8'), again, 'a second pull changes nothing');
  assert.equal((await push(store, dir, () => {})).added, 0, 'pushing what was pulled adds nothing');
});

// ---- the server itself, over HTTP ----
async function withServer(dir, env, fn) {
  const port = 4400 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, [path.join(here, '..', 'server', 'server.mjs'), dir, '--port', String(port), '--no-app'], {
    env: { PATH: process.env.PATH, DOTENV: 'off', NOTES_PROJECT: '', NOTES_REVIEWER: '', SUPABASE_URL: '', SUPABASE_SERVICE_KEY: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = ''; child.stdout.on('data', (c) => { out += c; }); child.stderr.on('data', (c) => { out += c; });
  try {
    for (let i = 0; i < 100 && !out.includes('http://'); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(out.includes('http://'), 'the server started: ' + out);
    const call = async (method, url, body, headers = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    await fn(call, out);
  } finally { child.kill(); }
}

async function api(call, backend) {
  assert.deepEqual((await call('GET', '/api/config')).body, { name: NAME, project: 'proj', reviewer: 'me', notesBackend: backend });
  assert.deepEqual((await call('GET', '/api/runs/run-a/notes')).body, { notes: [] });
  const made = await call('POST', '/api/runs/run-a/notes', ui);
  assert.equal(made.status, 201); assert.equal(made.body.reviewer, 'me'); assert.equal(made.body.note, ui.note);
  const id = made.body.id;
  const patched = await call('PATCH', `/api/runs/run-a/notes/${id}`, { note: 'edited', x: 1 });
  assert.deepEqual([patched.status, patched.body.note, patched.body.x, patched.body.y], [200, 'edited', 1, 20]);
  assert.equal((await call('GET', '/api/runs')).body.runs.find((r) => r.id === 'run-a').notes.ui, 1);
  assert.equal((await call('PUT', '/api/runs/run-a/notes', { notes: [] })).status, 405, 'the whole file can no longer be put');
  assert.equal((await call('POST', '/api/runs/run-a/notes', { type: 'ui' })).status, 400);
  assert.equal((await call('PATCH', '/api/runs/run-a/notes/nope', { note: 'x' })).status, 404);
  assert.equal((await call('POST', '/api/runs/no-such-run/notes', ui)).status, 404);
  assert.equal((await call('POST', '/api/runs/run-a/notes', ui, { origin: 'https://evil.example' })).status, 403, 'another site cannot write');
  assert.equal((await call('GET', '/api/runs/..%2f..%2fetc/notes')).status, 404);
  assert.equal((await call('DELETE', `/api/runs/run-a/notes/${id}`)).status, 200);
  assert.deepEqual((await call('GET', '/api/runs/run-a/notes')).body, { notes: [] });
  return id;
}

test('the server\'s notes API over the file backend', async () => {
  const dir = runsDir('http-file');
  fs.mkdirSync(path.join(dir, '.claude')); fs.writeFileSync(path.join(dir, '.claude', 'secret.png'), 'x'); fs.writeFileSync(path.join(dir, '.claude', 'run.json'), '{}');
  fs.mkdirSync(path.join(dir, 'run-a', 'ui-review', 'built'), { recursive: true }); fs.writeFileSync(path.join(dir, 'run-a', 'ui-review', 'built', 'a__b.png'), 'png-bytes');
  fs.writeFileSync(path.join(dir, 'run-a', 'secret.txt'), 'x'); fs.mkdirSync(path.join(dir, 'run-a', '.git')); fs.writeFileSync(path.join(dir, 'run-a', '.git', 'x.png'), 'x');
  await withServer(dir, { NOTES_PROJECT: 'proj', NOTES_REVIEWER: 'me' }, async (call, out) => {
    assert.match(out, /notes in notes\.json files/);
    await api(call, 'file');
    assert.deepEqual(file(dir, 'run-a'), { notes: [] });
    // what it serves and what it does not
    assert.ok(!(await call('GET', '/api/runs')).body.runs.some((r) => r.id.startsWith('.')), 'a dot-folder is not a run');
    // run.json is optional: a folder with any other part of a run is one; an unrelated folder is not
    fs.mkdirSync(path.join(dir, 'run-bare', 'checkout'), { recursive: true }); fs.mkdirSync(path.join(dir, 'not-a-run'));
    const listed = (await call('GET', '/api/runs')).body.runs.map((r) => r.id);
    assert.ok(listed.includes('run-bare') && !listed.includes('not-a-run'));
    const bare = (await call('GET', '/api/runs/run-bare')).body;
    assert.deepEqual([bare.run, bare.screens, bare.scenarios, bare.code.available, bare.code.checkout, bare.code.patch, bare.dir], [{}, [], [], false, true, null, fs.realpathSync(path.join(dir, 'run-bare'))]);
    const get = (u, h) => fetch(`${out.match(/http:\/\/\S+?(?=\/\s)/)[0]}${u}`, { headers: h });
    assert.equal((await get('/files/run-a/ui-review/built/a__b.png')).status, 200);
    const part = await get('/files/run-a/ui-review/built/a__b.png', { range: 'bytes=4-8' });
    assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, 'bytes 4-8/9', 'bytes']);
    for (const u of ['/files/.claude/secret.png', '/files/run-a/.git/x.png', '/files/run-a/secret.txt', '/files/run-a/run.json', '/files/run-a/%2e%2e/%2e%2e/etc/passwd', '/files/run-a/ui-review/built/..%2f..%2f..%2f.claude%2fsecret.png']) {
      assert.equal((await get(u)).status, 404, u);
    }
    // a page elsewhere whose name resolves to 127.0.0.1 sends its own name as Host
    const port = Number(out.match(/127\.0\.0\.1:(\d+)/)[1]);
    const status = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: '/api/runs', headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject));
    assert.equal(status, 403, 'only the loopback Host is answered');
  });
  // with nothing set: the project is the folder above the runs directory
  await withServer(dir, {}, async (call) => {
    assert.deepEqual((await call('GET', '/api/config')).body, { name: NAME, project: 'http-file', reviewer: 'reviewer', notesBackend: 'file' });
  });
});

test('the server\'s notes API over the supabase backend (against the fake PostgREST)', async () => {
  fake.rows.length = 0;
  const dir = runsDir('http-supabase');
  await withServer(dir, { NOTES_PROJECT: 'proj', NOTES_REVIEWER: 'me', SUPABASE_URL: fake.url, SUPABASE_SERVICE_KEY: fake.key }, async (call, out) => {
    assert.match(out, /notes in Supabase/);
    assert.ok(!out.includes(fake.key), 'the key is not printed');
    const config = await call('GET', '/api/config');
    assert.ok(!JSON.stringify(config.body).includes(fake.key) && !JSON.stringify(config.body).includes(fake.url), 'the browser is told neither the key nor the address');
    await api(call, 'supabase');
    // another reviewer's note, put there directly: listed, read-only
    fake.rows.length = 0;
    fake.rows.push({ id: '11111111-1111-4111-8111-111111111111', run: 'run-a', reviewer: 'them', screen: 'a', state: 'b', picture: 'built', x: 1, y: 2, note: 'theirs', env: null, task: null, agent: null, model: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    assert.deepEqual((await call('GET', '/api/runs/run-a/notes')).body.notes.filter((n) => n.type === 'ui').map((n) => [n.reviewer, n.note, n.x]), [['them', 'theirs', 1]]);
    assert.equal((await call('PATCH', '/api/runs/run-a/notes/11111111-1111-4111-8111-111111111111', { note: 'x' })).status, 403);
    assert.equal((await call('DELETE', '/api/runs/run-a/notes/11111111-1111-4111-8111-111111111111')).status, 403);
    assert.equal(fake.rows[0].note, 'theirs');
  });
});
