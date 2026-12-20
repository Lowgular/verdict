// `view code`: the run's code as two snapshots of a checkout, the node a selection means, and the notes on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openSnapshot } from '../server/code/snapshot.mjs';
import { pointAt } from '../server/code/nodes.mjs';
import { FileNotesStore } from '../server/notes/file-store.mjs';
import { CODE } from '../server/notes/model.mjs';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.mjs');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'verdict-code-')));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString();

const GO = `package app

func (a *App) Get(id string) (*List, error) {
	list, err := a.store.Get(id)
	if err != nil {
		return nil, err
	}
	return list, nil
}
`;

/** A run: run.json, and a checkout whose tag start is before the agent's change. */
function run() {
  const dir = tmp();
  write(path.join(dir, 'run.json'), JSON.stringify({ env: 'mattermost', task: 'todo', agent: 'none', model: 'opus' }));
  const co = path.join(dir, 'checkout');
  write(path.join(co, 'app', 'list.go'), GO);
  write(path.join(co, 'app', 'same.go'), 'package app\n');
  write(path.join(co, 'old.txt'), 'old\n');
  write(path.join(co, 'img.png'), Buffer.from([137, 80, 78, 71, 0, 1, 2]));
  write(path.join(co, '.gitignore'), 'build/\n');
  git(co, 'init', '-q'); git(co, 'add', '-A'); git(co, 'commit', '-qm', 'base'); git(co, 'tag', 'start');
  // the agent: changes one file, adds one (committed) and one (not), deletes one, touches one, builds something ignored
  write(path.join(co, 'app', 'list.go'), GO.replace('return list, nil', 'return list, nil // done'));
  write(path.join(co, 'app', 'new.go'), 'package app\n\nconst Limit = 10\n');
  git(co, 'add', 'app/new.go'); git(co, 'commit', '-qm', 'agent');
  write(path.join(co, 'web', 'card.tsx'), 'export const Card = () => <div className="c">hi</div>;\n');
  fs.rmSync(path.join(co, 'old.txt'));
  fs.utimesSync(path.join(co, 'app', 'same.go'), new Date(), new Date(Date.now() + 5000));
  write(path.join(co, 'build', 'out.js'), 'x');
  return { dir, co };
}

test('the snapshots: every path, the changed ones with A M D, and both texts of a file', async () => {
  const { co } = run();
  const s = await openSnapshot(co);
  const t = s.tree();
  assert.equal(t.base, 'start');
  assert.deepEqual(t.paths, ['.gitignore', 'app/list.go', 'app/new.go', 'app/same.go', 'img.png', 'old.txt', 'web/card.tsx'], 'ignored files are not listed');
  assert.deepEqual(t.changed, [{ path: 'app/list.go', status: 'M' }, { path: 'app/new.go', status: 'A' }, { path: 'old.txt', status: 'D' }, { path: 'web/card.tsx', status: 'A' }],
    'a file touched but not changed is not changed');
  const f = await s.file('app/list.go');
  assert.equal(f.original, GO);
  assert.ok(f.modified.includes('// done'));
  assert.deepEqual(await s.file('old.txt'), { path: 'old.txt', status: 'D', original: 'old\n', modified: null, skip: null });
  assert.deepEqual(await s.file('app/new.go'), { path: 'app/new.go', status: 'A', original: null, modified: 'package app\n\nconst Limit = 10\n', skip: null });
  const same = await s.file('app/same.go');
  assert.deepEqual([same.status, same.original, same.modified], [null, 'package app\n', 'package app\n']);
  assert.equal((await s.file('img.png')).skip, 'binary');
  for (const p of ['nope.go', '../run.json', 'build/out.js', '.git/config']) await assert.rejects(s.file(p), { status: 404 }, p);
  // nothing was written into the checkout's git folder: no index refresh, no objects
  assert.equal(git(co, 'status', '--porcelain').includes('same.go'), false);
  await assert.rejects(openSnapshot(co, 'nope'), { status: 404 });
  await assert.rejects(openSnapshot(path.join(co, 'app')), { status: 404 });
});

test('a selection snaps to the node it means: Lowgular\'s scoring, with tree-sitter', async () => {
  const at = (line, char, toLine = line, toChar = char) => ({ from_line: line, from_char: char, to_line: toLine, to_char: toChar });
  // a click in `if err != nil` is the if statement; wider: the method
  let r = await pointAt('list.go', GO, at(5, 5));
  assert.deepEqual([r.pointer.kind, r.pointer.from_line, r.pointer.from_char, r.pointer.to_line, r.pointer.to_char], ['if_statement', 5, 2, 7, 3]);
  assert.equal(r.pointer.snippet, 'if err != nil {\n\t\treturn nil, err\n\t}');
  assert.deepEqual(r.wider.map((w) => w.kind), ['method_declaration']);
  // a rough selection (a bit more than the statement) lands on it too
  r = await pointAt('list.go', GO, at(5, 1, 7, 4));
  assert.equal(r.pointer.kind, 'if_statement');
  // a click on the method's name: the method
  r = await pointAt('list.go', GO, at(3, 16));
  assert.equal(r.pointer.kind, 'method_declaration');
  // JSX: the element, then what holds it
  const tsx = 'export const Card = () => <div className="c">hi</div>;\n';
  r = await pointAt('card.tsx', tsx, at(1, 30));
  assert.equal(r.pointer.kind, 'jsx_element');
  assert.equal(r.pointer.snippet, '<div className="c">hi</div>');
  assert.deepEqual(r.wider.map((w) => w.kind), ['arrow_function', 'variable_declarator', 'lexical_declaration', 'export_statement']);
  // columns are the editor's (UTF-16), whatever the letters
  r = await pointAt('a.ts', 'const a = "ąęść";\nconst b = 1;\n', at(1, 8));
  assert.deepEqual([r.pointer.kind, r.pointer.from_char, r.pointer.to_char, r.pointer.snippet], ['variable_declarator', 7, 17, 'a = "ąęść"']);
  // HTML (an Angular template too): the element, its attribute
  const html = '<div class="card">\n  <button (click)="save()">Save</button>\n</div>\n';
  r = await pointAt('card.html', html, at(2, 5));
  assert.deepEqual([r.pointer.kind, r.pointer.snippet, r.wider.map((w) => w.kind)], ['element', '<button (click)="save()">Save</button>', ['element']]);
  r = await pointAt('card.html', html, at(2, 13));
  assert.deepEqual([r.pointer.kind, r.pointer.snippet], ['attribute', '(click)="save()"']);
  // CSS, and SCSS read as CSS: // comments do not get in the way, nesting is read, and the snippet is the file's own text
  const scss = '.card { // the frame\n  color: red;\n  .title { font-weight: 600; }\n}\n';
  r = await pointAt('card.scss', scss, at(2, 4));
  assert.deepEqual([r.pointer.kind, r.pointer.snippet, r.wider.map((w) => w.kind)], ['declaration', 'color: red;', ['rule_set']]);
  r = await pointAt('card.scss', scss, at(3, 5));
  assert.equal(r.pointer.kind, 'rule_set');
  assert.equal(r.pointer.snippet, '.title { font-weight: 600; }');
  // where a grammar cannot read the code, whole lines
  r = await pointAt('odd.scss', '@include x {\n  $a: {{ b }};\n}\n', at(2, 4));
  assert.equal(r.pointer.kind === null || !r.pointer.snippet.includes('{{'), true);
  // no grammar: the selection's whole lines
  r = await pointAt('q.sql', 'select 1;\nselect 2;\n', at(2, 3));
  assert.deepEqual([r.pointer.kind, r.pointer.from_line, r.pointer.from_char, r.pointer.to_line, r.pointer.to_char, r.wider], [null, 2, 1, 2, 10, []]);
});

test('a note on the code: where it points, its words, and only its words change', async () => {
  const dir = tmp();
  const store = new FileNotesStore({ dir, file: path.join(dir, 'code', 'notes.json'), run: 'r', facts: { env: 'e', task: 't', agent: 'a', model: 'm' }, reviewer: 'me', model: CODE });
  fs.mkdirSync(path.join(dir, 'code'));
  const ptr = { path: 'app/list.go', kind: 'if_statement', from_line: 5, from_char: 2, to_line: 7, to_char: 3, snippet: 'if err != nil {…}' };
  const n = await store.create({ ...ptr, note: 'error without context ' });
  assert.deepEqual({ ...n, id: 'x', created_at: 'c', updated_at: 'u' }, { id: 'x', reviewer: 'me', run: 'r', env: 'e', task: 't', agent: 'a', model: 'm', ...ptr, side: 'modified', note: 'error without context ', created_at: 'c', updated_at: 'u' });
  for (const bad of [{ path: '../x' }, { path: '/etc/passwd' }, { path: 'a//b' }, { side: 'left' }, { from_line: 0 }, { to_line: 4 }, { to_line: 5, to_char: 1 }, { note: '  ' }]) {
    await assert.rejects(store.create({ ...ptr, note: 'n', ...bad }), { status: 400 }, JSON.stringify(bad));
  }
  const moved = await store.update(n.id, { note: 'wrap it', from_line: 1, path: 'other.go' });
  assert.deepEqual([moved.note, moved.from_line, moved.path], ['wrap it', 5, 'app/list.go'], 'the pointer stays');
  const theirs = new FileNotesStore({ dir, file: path.join(dir, 'code', 'notes.json'), run: 'r', facts: {}, reviewer: 'them', model: CODE });
  await assert.rejects(theirs.remove(n.id), { status: 403 });
  await store.remove(n.id);
  assert.deepEqual(await store.list(), []);
});

test('view code: the run\'s code, a file, a pointer and a note, from anywhere in the run', async () => {
  const { dir, co } = run();
  fs.mkdirSync(path.join(dir, 'tests', 'ui'), { recursive: true });
  const port = 4950 + Math.floor(Math.random() * 40);
  const child = spawn(process.execPath, [cli, 'view', 'code', '--port', String(port), '--no-app'], { cwd: path.join(dir, 'tests', 'ui'), env: { PATH: process.env.PATH, DOTENV: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (c) => { out += c; });
  try {
    for (let i = 0; i < 100 && !out.includes('http://'); i++) await new Promise((r) => setTimeout(r, 50));
    const get = (u, init) => fetch(`http://127.0.0.1:${port}${u}`, init);
    const post = (u, body) => get(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal((await (await get('/api/config')).json()).view, 'code');
    const info = await (await get('/api/code')).json();
    assert.deepEqual([info.run, info.dir, info.checkout, info.facts.task, info.changed.length, info.paths.length], [path.basename(dir), dir, co, 'todo', 4, 7]);
    assert.equal((await (await get('/api/code/file?path=app%2Flist.go')).json()).status, 'M');
    assert.equal((await get('/api/code/file?path=..%2Frun.json')).status, 404);
    assert.equal((await get('/api/ui')).status, 404, 'the pictures are view ui\'s');
    const pointed = await (await post('/api/code/point', { path: 'app/list.go', side: 'modified', from_line: 5, from_char: 5, to_line: 5, to_char: 5 })).json();
    assert.equal(pointed.pointer.kind, 'if_statement');
    const note = await (await post('/api/notes', { ...pointed.pointer, path: 'app/list.go', side: 'modified', note: 'wrap it' })).json();
    assert.equal(note.task, 'todo');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'code', 'notes.json'), 'utf8')).notes.map((n) => n.note), ['wrap it'], 'the file store is <run>/code/notes.json');
    // an address of a file is the page, not a missing file of the app (with --no-app: nothing to serve)
    assert.equal((await get('/vs/loader.js')).status, 200, 'Monaco is served from its package');
  } finally {
    child.kill();
  }
});

test('Changed + 1: what the changed files import, and what imports them — scripts by path, alias and package; Go by what is used', async () => {
  const { relatedFiles } = await import('../server/code/related.mjs');
  const dir = tmp();
  const co = path.join(dir, 'checkout');
  const files = {
    'web/tsconfig.json': '{ "compilerOptions": { "baseUrl": "./src", // comment\n "paths": { "redux/*": ["packages/redux/src/*"], } } }',
    'web/src/components/card.tsx': "import {Button} from 'components/button';\nimport {save} from 'redux/actions';\nimport {Post} from '@app/types/posts';\nimport React from 'react';\nexport const Card = () => null;",
    'web/src/components/button.tsx': 'export const Button = () => null;',
    'web/src/packages/redux/src/actions.ts': 'export const save = 1;',
    'web/src/pages/page.tsx': "import {Card} from '../components/card';",
    'web/src/pages/other.tsx': "import {Button} from 'components/button';",
    'types/package.json': '{ "name": "@app/types" }',
    'types/src/posts.ts': 'export type Post = {};',
    'server/go.mod': 'module example.com/server\n',
    'server/app/list.go': 'package app\n\nfunc OldThing() {}\n\nfunc NewThing() {}\n',
    'server/api/handler.go': 'package api\n\nimport (\n\t"fmt"\n\t"example.com/server/app"\n)\n\nfunc H() { app.NewThing(); fmt.Println() }\n',
    'server/api/old.go': 'package api\n\nimport "example.com/server/app"\n\nfunc O() { app.OldThing() }\n',
  };
  for (const [p, t] of Object.entries(files)) write(path.join(co, p), t);
  git(co, 'init', '-q'); git(co, 'add', '-A'); git(co, 'commit', '-qm', 'base'); git(co, 'tag', 'start');
  write(path.join(co, 'web/src/components/card.tsx'), files['web/src/components/card.tsx'] + '\n// changed');
  write(path.join(co, 'server/app/list.go'), 'package app\n\nfunc OldThing() {}\n\nfunc NewThing() { println("changed") }\n');
  const all = Object.keys(files);
  const { related } = await relatedFiles(co, all, ['web/src/components/card.tsx', 'server/app/list.go'], { base: 'start' });
  const of = Object.fromEntries(related.map((r) => [r.path, { uses: r.uses, usedBy: r.usedBy }]));
  assert.deepEqual(of['web/src/components/button.tsx'], { uses: [], usedBy: ['web/src/components/card.tsx'] }, 'imported by the changed file, through baseUrl');
  assert.deepEqual(of['web/src/packages/redux/src/actions.ts']?.usedBy, ['web/src/components/card.tsx'], 'through the tsconfig paths');
  assert.deepEqual(of['types/src/posts.ts']?.usedBy, ['web/src/components/card.tsx'], 'a package of the repository, by its name');
  assert.deepEqual(of['web/src/pages/page.tsx'], { uses: ['web/src/components/card.tsx'], usedBy: [] }, 'imports the changed file, by a relative path');
  assert.equal(of['web/src/pages/other.tsx'], undefined, 'imports something else');
  assert.deepEqual(of['server/api/handler.go'], { uses: ['server/app/list.go'], usedBy: [] }, 'uses what changed in the Go file');
  assert.equal(of['server/api/old.go'], undefined, 'imports the package, but uses only what did not change');
});
