// npm test
// The two notes adapters behind the one interface, which of them is chosen, push and pull, and the server's
// notes API over each. The Supabase adapter runs against test/fake-postgrest.mjs: no real project is involved.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_REVIEWER, readConfig } from '../server/config.mjs';
import { describeFolder } from '../server/folder.mjs';
import { FileNotesStore } from '../server/notes/file-store.mjs';
import { createNotesStore } from '../server/notes/index.mjs';
import { SupabaseNotesStore } from '../server/notes/supabase-store.mjs';
import { pull, push } from '../server/notes/sync.mjs';
import { startFakePostgrest } from './fake-postgrest.mjs';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.mjs');
const COLUMNS = ['id', 'reviewer', 'run', 'env', 'task', 'agent', 'model', 'screen', 'state', 'picture', 'x', 'y', 'note', 'created_at', 'updated_at'];
const FACTS = { env: 'e', task: 't', agent: 'none', model: 'opus' };
let tmp, fake;
before(async () => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'notes-test-'))); fake = await startFakePostgrest(); });
after(async () => { await fake.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

/** A run folder with a run.json and, inside it, the folder the commands are run in: <tmp>/<name>/run-a/tests/ui. */
function folder(name) {
  const run = path.join(tmp, name, 'run-a'), dir = path.join(run, 'tests', 'ui');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(run, 'run.json'), JSON.stringify({ ...FACTS, started: '2026-01-01' }));
  return dir;
}
const file = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'notes.json'), 'utf8'));
const note = { screen: 'list-owner', state: 'card', picture: 'built', x: 10.5, y: 20, note: '  my words, as typed  ' };

test('config: which store, and whose notes', () => {
  assert.equal(DEFAULT_REVIEWER, 'reviewer', 'the default reviewer is nobody in particular');
  assert.deepEqual(readConfig({}, {}), { reviewer: 'reviewer', supabaseUrl: '', supabaseKey: '', notesStore: 'file', runsStore: 'file', runsDir: '', runsBucket: '', runsProject: '', tester: '' });
  const both = { SUPABASE_URL: 'https://x.supabase.co/', SUPABASE_SERVICE_KEY: 'k' };
  const c = readConfig({ NOTES_REVIEWER: 'env-rev' }, { NOTES_REVIEWER: 'file-rev', ...both });
  assert.deepEqual([c.reviewer, c.notesStore, c.supabaseUrl], ['env-rev', 'supabase', 'https://x.supabase.co'], 'the environment over .env; both set means supabase');
  assert.equal(readConfig({ SUPABASE_URL: 'https://x' }, {}).notesStore, 'file', 'an address without a key is not Supabase');
  assert.equal(readConfig({ NOTES_STORE: 'file' }, both).notesStore, 'file', 'NOTES_STORE says so, whatever else is set');
  assert.equal(readConfig({ NOTES_STORE: 'supabase', ...both }, {}).notesStore, 'supabase');
  assert.throws(() => readConfig({ NOTES_STORE: 'supabase' }, {}), /SUPABASE_URL and SUPABASE_SERVICE_KEY/, 'asked for, but not set up');
  assert.throws(() => readConfig({ NOTES_STORE: 'sqlite' }, {}), /supabase or file/);
  const here = { dir: tmp, run: 'r', facts: FACTS };
  assert.equal(createNotesStore(readConfig({}, {}), here).kind, 'file');
  assert.equal(createNotesStore(readConfig({}, both), here).kind, 'supabase');
});

test('the run a folder belongs to: the nearest run.json at or above it', () => {
  const dir = folder('where');
  assert.deepEqual(describeFolder(dir), { dir, run: 'run-a', runDir: path.dirname(path.dirname(dir)), facts: FACTS });
  const alone = path.join(tmp, 'alone'); fs.mkdirSync(alone);
  assert.deepEqual(describeFolder(alone), { dir: alone, run: 'alone', runDir: null, facts: { env: null, task: null, agent: null, model: null } });
});

// The same behaviour is asked of both adapters.
async function contract(make) {
  const { mine, theirs } = await make();
  assert.deepEqual(await mine.list(), []);
  const a = await mine.create({ ...note, id: 'forged', reviewer: 'forged', run: 'forged', env: 'forged' });
  assert.deepEqual(Object.keys(a).sort(), [...COLUMNS].sort(), 'a note has the table\'s columns, and only those');
  assert.equal(a.note, note.note, 'words exactly as typed');
  assert.deepEqual([a.reviewer, a.run, a.env, a.task, a.agent, a.model], ['me', 'run-a', 'e', 't', 'none', 'opus'], 'whose and of what are the store\'s to say');
  assert.deepEqual([a.screen, a.state, a.picture, a.x, a.y], ['list-owner', 'card', 'built', 10.5, 20]);
  assert.ok(a.id && a.id !== 'forged' && !isNaN(Date.parse(a.created_at)) && a.updated_at === a.created_at);
  const b = await theirs.create({ ...note, picture: 'reference', x: 3.14159, note: 'theirs' });
  assert.deepEqual([b.reviewer, b.picture, b.x], ['them', 'reference', 3.14]);
  assert.deepEqual((await mine.list()).map((n) => [n.reviewer, n.note]), [['me', note.note], ['them', 'theirs']], 'everyone\'s notes are listed, oldest first');

  const e = await mine.update(a.id, { note: 'changed', picture: 'window', x: 55, screen: 'forged', reviewer: 'forged', id: 'forged' });
  assert.deepEqual([e.note, e.picture, e.x, e.y, e.screen, e.reviewer, e.id, e.created_at], ['changed', 'window', 55, 20, 'list-owner', 'me', a.id, a.created_at], 'its words and its pin; nothing else');
  assert.ok(Date.parse(e.updated_at) >= Date.parse(a.updated_at));
  await assert.rejects(mine.update(b.id, { note: 'not mine' }), (err) => err.status === 403);
  await assert.rejects(mine.remove(b.id), (err) => err.status === 403);
  await assert.rejects(mine.update('nope', { note: 'x' }), (err) => err.status === 404);
  await assert.rejects(mine.remove('nope'), (err) => err.status === 404);
  for (const bad of [{ note: '   ' }, { x: 140 }, { y: -1 }, { picture: 'elsewhere' }, { screen: '' }, { state: 'a/b' }]) {
    await assert.rejects(mine.create({ ...note, ...bad }), (err) => err.status === 400, JSON.stringify(bad));
  }
  await assert.rejects(mine.update(a.id, { note: '' }), (err) => err.status === 400);
  await assert.rejects(mine.update(a.id, { y: 101 }), (err) => err.status === 400);
  assert.equal((await mine.list()).find((n) => n.id === b.id).note, 'theirs', 'the other reviewer\'s note is untouched');
  await theirs.remove(b.id);
  assert.deepEqual((await mine.list()).map((n) => n.id), [a.id]);
  return a;
}

test('file adapter: the contract, and a file that stays what it was', async () => {
  const dir = folder('file');
  const store = (reviewer) => new FileNotesStore({ dir, run: 'run-a', facts: FACTS, reviewer });
  const a = await contract(async () => ({ mine: store('me'), theirs: store('them') }));
  assert.deepEqual(file(dir), { notes: [{ ...a, note: 'changed', picture: 'window', x: 55, updated_at: file(dir).notes[0].updated_at }] }, 'the file holds the note as the API gives it');
  assert.deepEqual(Object.keys(file(dir).notes[0]), COLUMNS, 'the fields in the table\'s order');
  assert.deepEqual(fs.readdirSync(dir), ['notes.json'], 'no temp file is left');

  // what this code does not know stays: keys of the file, fields of a note, a note with no reviewer
  const old = { id: 'h1', screen: 'a', state: 'b', picture: 'built', x: 1, y: 2, note: 'by hand', mood: 'curious' };
  fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify({ schema: 7, notes: [old] }));
  const mine = store('me');
  assert.deepEqual((await mine.list()).map((n) => [n.id, n.reviewer]), [['h1', 'me']], 'no reviewer: read as the configured one\'s');
  const added = await mine.create(note);
  assert.deepEqual([file(dir).schema, file(dir).notes[0]], [7, old], 'written back as it was');
  await mine.update('h1', { note: 'by hand, edited' });
  assert.deepEqual([file(dir).notes[0].reviewer, file(dir).notes[0].mood, file(dir).notes[0].x], ['me', 'curious', 1], 'edited, it is the editor\'s; its unknown field stays');
  await assert.rejects(store('them').update('h1', { note: 'x' }), (e) => e.status === 403);
  await mine.remove(added.id);

  // a file that cannot be read is never written over
  fs.writeFileSync(path.join(dir, 'notes.json'), '{ not json');
  await assert.rejects(mine.create(note), (e) => e.status === 409);
  await assert.rejects(mine.list(), (e) => e.status === 409);
  assert.equal(fs.readFileSync(path.join(dir, 'notes.json'), 'utf8'), '{ not json');

  // twenty at once: every one lands
  fs.rmSync(path.join(dir, 'notes.json'));
  await Promise.all(Array.from({ length: 20 }, (_, i) => mine.create({ ...note, note: 'n' + i })));
  assert.equal(new Set(file(dir).notes.map((n) => n.id)).size, 20);
});

test('supabase adapter (against the fake PostgREST): the contract, and rows that are the notes', async () => {
  fake.rows.length = 0;
  const store = (reviewer, o = {}) => new SupabaseNotesStore({ url: fake.url, key: fake.key, run: 'run-a', facts: FACTS, reviewer, ...o });
  const a = await contract(async () => ({ mine: store('me'), theirs: store('them', { url: fake.url + '/' }) }));
  assert.match(a.id, /^[0-9a-f-]{36}$/);
  assert.equal(fake.rows.length, 1);
  assert.deepEqual({ ...fake.rows[0] }, (await store('me').list())[0], 'the row is the note: nothing is mapped');
  assert.deepEqual((await store('me', { run: 'run-b' }).list()), [], 'another run has its own notes');
  await assert.rejects(store('me', { run: 'run-b' }).update(a.id, { note: 'x' }), (e) => e.status === 404, 'a note is of its run');
  // every request carried the key in both headers, and nothing but eq filters (the fake refuses anything else)
  await assert.rejects(store('me', { key: 'wrong' }).list(), (e) => e.status === 502 && /401/.test(e.message));
  await assert.rejects(store('me', { url: 'http://127.0.0.1:9' }).list(), (e) => e.status === 502);
});

test('supabase adapter: more rows than one page', async () => {
  const big = await startFakePostgrest({ maxRows: 1000 });
  try {
    const now = Date.now();
    big.rows.push(...Array.from({ length: 2300 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, run: 'r', reviewer: 'me', screen: 's', state: 't', picture: 'built', x: 1, y: 2, note: 'n' + i, created_at: new Date(now + i).toISOString(), updated_at: new Date(now + i).toISOString() })));
    const list = await new SupabaseNotesStore({ url: big.url, key: big.key, run: 'r', facts: {}, reviewer: 'me' }).list();
    assert.equal(new Set(list.map((n) => n.id)).size, 2300);
  } finally { await big.close(); }
});

test('notes push and pull (against the fake): idempotent, and nothing written here is lost', async () => {
  fake.rows.length = 0;
  const dir = folder('sync');
  const files = new FileNotesStore({ dir, run: 'run-a', facts: FACTS, reviewer: 'me' });
  const mine = await files.create(note);
  const theirs = await new FileNotesStore({ dir, run: 'run-a', facts: FACTS, reviewer: 'them' }).create({ ...note, picture: 'window', x: 3.333, note: 'theirs' });
  const doc = file(dir);
  doc.notes.push({ id: 'h1', screen: 'a', state: 'b', picture: 'built', x: 1, y: 2, note: 'no reviewer' }, { id: 'h2', screen: 'a', note: 'no point' });
  const was = JSON.stringify({ ...doc, schema: 7 }, null, 1) + '\n';
  fs.writeFileSync(path.join(dir, 'notes.json'), was);

  const store = new SupabaseNotesStore({ url: fake.url, key: fake.key, run: 'run-a', facts: FACTS, reviewer: 'me' });
  const quiet = { log: () => {} };
  assert.deepEqual(await push(store, dir, quiet), { added: 3, there: 0, skipped: 1 });
  assert.equal(fs.readFileSync(path.join(dir, 'notes.json'), 'utf8'), was, 'push does not touch the file');
  assert.deepEqual(await push(store, dir, quiet), { added: 0, there: 3, skipped: 1 }, 'a second push adds nothing');
  const row = (words) => fake.rows.find((r) => r.note === words);
  assert.deepEqual([row('theirs').reviewer, row('theirs').created_at, row('theirs').picture, row('theirs').x, row('theirs').env], ['them', theirs.created_at, 'window', 3.33, 'e'], 'a note goes up as whose and when it was');
  assert.equal(row('no reviewer').reviewer, 'me', 'a note without a reviewer goes up as the configured one');
  assert.match(row(note.note).id, /^[0-9a-f-]{36}$/, 'the table gives its own ids');

  // the older notes file, given by path: notes named by the picture's old path
  const older = path.join(tmp, 'older-notes.json');
  fs.writeFileSync(older, JSON.stringify({ notes: [
    { id: 'n1', type: 'ui', artifact: 'ui-review/built/list-owner__card.png', x: 40, y: 50, note: 'old words', created: '2026-01-02T03:04:05.000Z' },
    { id: 'n2', type: 'ui', artifact: 'ui-review/built-window/list-menu__owner.png', x: 1, y: 2, note: 'on the window' },
    { id: 'n3', type: 'ui', artifact: 'ui-review/baseline/list-menu__owner.png', x: 1, y: 2, note: 'on the reference' },
    { id: 'n4', type: 'code', artifact: 'checkout', path: 'a.ts', note: 'not on a picture' },
    { id: 'n5', type: 'ui', artifact: 'nowhere.png', x: 1, y: 1, note: 'lost its picture' },
  ] }));
  assert.deepEqual(await push(store, dir, { ...quiet, from: older }), { added: 3, there: 0, skipped: 2 });
  assert.deepEqual(['old words', 'on the window', 'on the reference'].map((w) => [row(w).screen, row(w).state, row(w).picture, row(w).reviewer]),
    [['list-owner', 'card', 'built', 'me'], ['list-menu', 'owner', 'window', 'me'], ['list-menu', 'owner', 'reference', 'me']]);
  assert.equal(row('old words').created_at, '2026-01-02T03:04:05.000Z');
  assert.deepEqual(await push(store, dir, { ...quiet, from: older }), { added: 0, there: 3, skipped: 2 });
  await assert.rejects(push(store, dir, { ...quiet, from: path.join(tmp, 'no-such.json') }), /there is no/);

  // meanwhile: an edit and a new note in the table, a new note here, a note of another run
  await store.update(row(note.note).id, { note: 'edited upstream' });
  await store.create({ ...note, note: 'written upstream' });
  await new SupabaseNotesStore({ url: fake.url, key: fake.key, run: 'run-zzz', facts: {}, reviewer: 'me' }).create(note);
  const fresh = await files.create({ ...note, note: 'written here, not pushed' });
  assert.deepEqual(await pull(store, dir, quiet), { rows: 7, kept: 2, written: true });
  const after = file(dir);
  assert.equal(after.schema, 7, 'an unknown key of the file survives');
  assert.deepEqual(after.notes.slice(0, 7), fake.rows.filter((r) => r.run === 'run-a').sort((x, y) => x.created_at.localeCompare(y.created_at) || x.id.localeCompare(y.id)).map((r) => ({ ...r })), 'the table\'s rows of this run, as they are');
  // kept: the note never pushed, and the pushed one whose words changed upstream (its words here have no row)
  assert.deepEqual(after.notes.slice(7).map((n) => n.id), [mine.id, fresh.id]);
  const again = fs.readFileSync(path.join(dir, 'notes.json'), 'utf8');
  assert.deepEqual(await pull(store, dir, quiet), { rows: 7, kept: 2, written: false });
  assert.equal(fs.readFileSync(path.join(dir, 'notes.json'), 'utf8'), again, 'a second pull changes nothing');
  assert.equal((await push(store, dir, quiet)).added, 2, 'what was kept goes up with the next push');
});

// ---- the commands and the server, as a person runs them ----
const env = (more) => ({ PATH: process.env.PATH, DOTENV: 'off', ...more });

async function withServer(dir, more, fn) {
  const port = 4400 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, [cli, 'view', 'ui', '--port', String(port), '--no-app'], { cwd: dir, env: env(more), stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (c) => { out += c; }); child.stderr.on('data', (c) => { out += c; });
  try {
    for (let i = 0; i < 100 && !out.includes('http://'); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(out.includes('http://'), 'the server started: ' + out);
    const call = async (method, url, body, headers = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json().catch(() => null) };
    };
    await fn(call, out, port);
  } finally { child.kill(); }
}

async function api(call, store) {
  assert.deepEqual((await call('GET', '/api/config')).body, { reviewer: 'me', tester: false, notes: store, view: 'ui', views: { ui: true, code: false, features: false } }, 'the app is told who reviews, which store and what is shown; nothing else');
  assert.deepEqual((await call('GET', '/api/notes')).body, { notes: [] });
  const made = await call('POST', '/api/notes', note);
  assert.deepEqual([made.status, made.body.reviewer, made.body.note, made.body.run, made.body.task], [201, 'me', note.note, 'run-a', 't']);
  const id = made.body.id;
  const patched = await call('PATCH', `/api/notes/${id}`, { note: 'edited', x: 1, picture: 'reference' });
  assert.deepEqual([patched.status, patched.body.note, patched.body.x, patched.body.y, patched.body.picture], [200, 'edited', 1, 20, 'reference']);
  assert.equal((await call('GET', '/api/notes')).body.notes.length, 1);
  assert.equal((await call('PUT', '/api/notes', { notes: [] })).status, 405, 'the whole list cannot be put');
  assert.equal((await call('POST', '/api/notes', { screen: 'a' })).status, 400);
  assert.equal((await call('PATCH', '/api/notes/nope', { note: 'x' })).status, 404);
  assert.equal((await call('POST', '/api/notes', note, { origin: 'https://evil.example' })).status, 403, 'another site cannot write');
  assert.equal((await call('DELETE', `/api/notes/${id}`)).status, 200);
  assert.deepEqual((await call('GET', '/api/notes')).body, { notes: [] });
}

test('the server\'s notes API over the file adapter', async () => {
  const dir = folder('http-file');
  await withServer(dir, { NOTES_REVIEWER: 'me' }, async (call, out, port) => {
    assert.match(out, /reviewer me · notes in \.\/notes\.json · run run-a/);
    await api(call, 'file');
    assert.deepEqual(file(dir), { notes: [] });
    // a page elsewhere whose name resolves to 127.0.0.1 sends its own name as Host
    const status = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: '/api/notes', headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject));
    assert.equal(status, 403, 'only the loopback Host is answered');
  });
  await withServer(dir, { SUPABASE_URL: fake.url, SUPABASE_SERVICE_KEY: fake.key, NOTES_STORE: 'file' }, async (call) => {
    assert.deepEqual((await call('GET', '/api/config')).body, { reviewer: 'reviewer', tester: false, notes: 'file', view: 'ui', views: { ui: true, code: false, features: false } }, 'NOTES_STORE=file, with Supabase set up all the same');
  });
});

test('the server\'s notes API over the supabase adapter (against the fake PostgREST)', async () => {
  fake.rows.length = 0;
  const dir = folder('http-supabase');
  await withServer(dir, { NOTES_REVIEWER: 'me', SUPABASE_URL: fake.url, SUPABASE_SERVICE_KEY: fake.key }, async (call, out) => {
    assert.match(out, /notes in Supabase/);
    assert.ok(!out.includes(fake.key), 'the key is not printed');
    for (const u of ['/api/config', '/api/ui']) {
      const said = JSON.stringify((await call('GET', u)).body);
      assert.ok(!said.includes(fake.key) && !said.includes(fake.url), `${u}: the browser is told neither the key nor the address`);
    }
    await api(call, 'supabase');
    assert.ok(!fs.existsSync(path.join(dir, 'notes.json')), 'no file is written');
    // another reviewer's note, put there directly: listed, read-only
    const id = '11111111-1111-4111-8111-111111111111';
    fake.rows.push({ id, run: 'run-a', reviewer: 'them', screen: 'a', state: 'b', picture: 'built', x: 1, y: 2, note: 'theirs', env: null, task: null, agent: null, model: null, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    assert.deepEqual((await call('GET', '/api/notes')).body.notes.map((n) => [n.reviewer, n.note, n.x]), [['them', 'theirs', 1]]);
    assert.equal((await call('PATCH', `/api/notes/${id}`, { note: 'x' })).status, 403);
    assert.equal((await call('DELETE', `/api/notes/${id}`)).status, 403);
    assert.equal(fake.rows[0].note, 'theirs');
  });
});

test('the notes commands: push and pull in a folder, and what they need', async () => {
  fake.rows.length = 0;
  const dir = folder('commands');
  await new FileNotesStore({ dir, run: 'run-a', facts: FACTS, reviewer: 'me' }).create(note);
  const run = (args, more = {}) => new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd: dir, env: env({ SUPABASE_URL: fake.url, SUPABASE_SERVICE_KEY: fake.key, NOTES_REVIEWER: 'me', ...more }) });
    let out = ''; child.stdout.on('data', (c) => { out += c; }); child.stderr.on('data', (c) => { out += c; });
    child.on('close', (status) => resolve({ status, out }));
  });
  const pushed = await run(['notes', 'push']);
  assert.equal(pushed.status, 0, pushed.out); assert.match(pushed.out, /run run-a, reviewer me\nrun-a: 1 added, 0 already there/);
  assert.equal(fake.rows.length, 1);
  await new SupabaseNotesStore({ url: fake.url, key: fake.key, run: 'run-a', facts: FACTS, reviewer: 'them' }).create({ ...note, note: 'theirs' });
  const pulled = await run(['notes', 'pull']);
  assert.equal(pulled.status, 0, pulled.out); assert.match(pulled.out, /2 from the table; notes\.json written/);
  assert.deepEqual(file(dir).notes.map((n) => n.reviewer), ['me', 'them']);
  assert.equal((await run(['notes', 'push'], { SUPABASE_SERVICE_KEY: '' })).status, 2, 'without Supabase there is nowhere to push');
  assert.equal((await run(['notes', 'sideways'])).status, 2);
  assert.equal((await run(['notes', 'pull', '--from', 'x'])).status, 2);
});
