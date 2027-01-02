// npm test — the command as a person runs it, in a prompts folder: its help, the convention it reads,
// `artifacts ui` as far as --dry-run goes and for real with a stand-in for the agent (no browser, no model, no
// network), what the viewer's server gives out, and `import ui-review`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAME } from '../server/config.mjs';
import { readScreens } from '../server/pictures.mjs';
import { parseStates, readPrompts } from '../server/prompts.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'cli.mjs');
let tmp, bin, app, url;
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const INDEX = (states) => `# A screenshot\n\n1. Do this. → take the picture.\n\n## States\n\n${states.map((s) => `- \`${s}\`: after step 1 — the ${s} one. The card alone.`).join('\n')}\n`;

/** A prompts folder: app.md and the screenshot folders `card` (two states, a baseline, a data file) and `menu`. */
function prompts(name) {
  const dir = path.join(tmp, name);
  write(path.join(dir, 'app.md'), 'Log in as user-1. {{url}} is not a placeholder here.\n');
  write(path.join(dir, 'card', 'index.md'), INDEX(['empty', 'full']));
  write(path.join(dir, 'card', 'baseline', 'full.png'), 'reference-png');
  write(path.join(dir, 'card', 'data', 'items.md'), 'three items\n');
  write(path.join(dir, 'menu', 'index.md'), INDEX(['open']));
  write(path.join(dir, 'not-a-screenshot', 'notes.txt'), 'no index.md: not a screenshot\n');
  return fs.realpathSync(dir);
}
const command = (dir, args, env = {}) => spawnSync(process.execPath, [cli, ...args], {
  encoding: 'utf8', cwd: dir,
  env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, DOTENV: 'off', ...env },
});
const listing = (dir) => JSON.stringify(fs.readdirSync(dir, { recursive: true }).sort());

before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ui-test-')));
  bin = path.join(tmp, 'bin');
  // A stand-in for claude: it notes how it was started and "photographs" one state of the folder it is
  // briefed on (`empty` of card, never `full`), where it is started. The real one is given the same arguments and the same folder.
  write(path.join(bin, 'claude'), `#!/bin/sh
echo "$@" | grep -o -- '--model.*' >> "${tmp}/started"
id=$(echo "$2" | sed -n 's/^- What to photograph: the screenshot \`\\(.*\\)\`\\..*/\\1/p')
case $id in card) s=empty;; *) s=open;; esac
echo png > "$id/actual/$s.png"; echo png > "$id/actual/window/$s.png"
[ $id = card ] && echo '{"id":"card","taken":"2026-01-01T00:00:00Z","states":[{"state":"empty","captured":true,"note":"as described"},{"state":"full","captured":false,"note":"nothing to fill it with"}]}' > "$id/actual/result.json"
echo "photographed $id"
`);
  fs.chmodSync(path.join(bin, 'claude'), 0o755);
  // the app under review: anything that answers — in a process of its own, since the commands here are run and waited for
  app = spawn(process.execPath, ['-e', "const s = require('node:http').createServer((_, res) => res.end('ok')); s.listen(0, '127.0.0.1', () => console.log(s.address().port));"], { stdio: ['ignore', 'pipe', 'inherit'] });
  url = `http://127.0.0.1:${await new Promise((r) => app.stdout.once('data', (d) => r(String(d).trim())))}`;
});
after(() => { app.kill(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('--help names the commands and every option; what is not a command is refused', () => {
  const help = command(tmp, ['--help']);
  assert.equal(help.status, 0);
  for (const s of [`${NAME} view [--port <n>]`, `${NAME} status [--json]`, `${NAME} scenarios [--to-play] [--json]`, `${NAME} runs [--json] | runs begin <scenario id> | runs commit <folder> | runs adopt`,
    `${NAME} notes export [--state <state>] [--tag <tag>] [--by <tags>] [--json]`, 'RUNS_STORE', `${NAME} run <folder>`, `${NAME} run <file>.feature:<line>`, '--parallel <n>', '--headed', 'VERDICT_HARNESS', 'NOTES_STORE=supabase|file', 'NOTES_REVIEWER', '4310']) assert.ok(help.stdout.includes(s), s);
  assert.equal(command(tmp, []).stdout, help.stdout);
  for (const args of [['nonsense'], ['artifacts'], ['artifacts', 'code'], ['view'], ['view', 'ui', 'some-folder'], ['view', 'ui', '--port', 'x', '--no-app'], ['import'], ['import', 'ui-review'], ['generate', 'ui', '.']]) {
    assert.equal(command(tmp, args).status, 2, args.join(' '));
  }
});

test('the convention: the States section of index.md, and what a screenshot folder holds', () => {
  assert.deepEqual(parseStates('# T\n\n## Steps\n1. x\n\n## States\n\nThe pictures:\n\n- `card`: after step 3, the card alone\n  - a sub-item that explains\n* `menu-open` — the open menu\n1. `plain`\n- not a state\n\n## After\n- `ignored`: another section\n'),
    [{ state: 'card', line: 'after step 3, the card alone' }, { state: 'menu-open', line: 'the open menu' }, { state: 'plain', line: '' }]);
  assert.throws(() => parseStates('# T\n\n1. step\n'), /no "## States" section/);
  assert.throws(() => parseStates('## States\n\nnone yet\n'), /names no state/);
  assert.throws(() => parseStates('## States\n- `Card One`: x\n'), /lowercase letters, digits and dashes/);
  assert.throws(() => parseStates('## States\n- `a`: x\n- `a`: y\n'), /twice/);

  const dir = prompts('convention');
  write(path.join(dir, 'Bad Name', 'index.md'), INDEX(['a']));
  write(path.join(dir, 'no-states', 'index.md'), '# Only steps\n');
  write(path.join(dir, 'card', 'actual', 'empty.png'), 'png');
  const found = readPrompts(dir);
  assert.deepEqual(found.map((p) => [p.id, p.states.map((s) => s.state), !!p.error]), [['Bad Name', [], true], ['card', ['empty', 'full'], false], ['menu', ['open'], false], ['no-states', [], true]]);
  assert.deepEqual([found[1].baselines, found[1].extra], [['full'], [path.join('data', 'items.md')]], 'what the agent may read: not the baseline, not earlier pictures');
});

test('view ui: the folder, its screens, index.md and the pictures — and nothing else of the folder', async () => {
  const dir = prompts('view');
  write(path.join(dir, 'card', 'actual', 'empty.png'), 'png-bytes');
  write(path.join(dir, 'card', 'actual', 'window', 'empty.png'), 'window');
  write(path.join(dir, 'card', 'actual', 'agent.log'), 'log');
  write(path.join(dir, '.secret', 'index.md'), INDEX(['a'])); write(path.join(dir, '.secret', 'actual', 'a.png'), 'x');
  const port = 4800 + Math.floor(Math.random() * 150);
  const child = spawn(process.execPath, [cli, 'view', 'ui', '--port', String(port), '--no-app'], { cwd: dir, env: { PATH: process.env.PATH, DOTENV: 'off' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (c) => { out += c; });
  try {
    for (let i = 0; i < 100 && !out.includes('http://'); i++) await new Promise((r) => setTimeout(r, 50));
    const get = (u, headers) => fetch(`http://127.0.0.1:${port}${u}`, { headers });
    const ui = await (await get('/api/ui')).json();
    assert.deepEqual([ui.name, ui.folder, ui.dir, ui.run, ui.within, ui.facts.env, ui.url], [NAME, 'view', dir, 'view', '', null, ''], 'no run.json above: the folder is the run');
    assert.deepEqual(ui.screens.map((s) => [s.id, s.pictures, s.states.map((t) => t.state)]), [['card', true, ['empty', 'full']], ['menu', false, ['open']]], 'a folder not made yet is listed too');
    assert.deepEqual(await (await get('/api/ui/card/index')).json(), { text: INDEX(['empty', 'full']) });
    assert.equal((await get('/api/ui/nope/index')).status, 404);
    assert.equal(await (await get('/files/card/actual/empty.png')).text(), 'png-bytes');
    assert.equal(await (await get('/files/card/actual/window/empty.png')).text(), 'window');
    assert.equal(await (await get('/files/card/baseline/full.png')).text(), 'reference-png');
    const part = await get('/files/card/actual/empty.png', { range: 'bytes=4-8' });
    assert.deepEqual([part.status, part.headers.get('content-range'), await part.text()], [206, 'bytes 4-8/9', 'bytes']);
    for (const u of ['/files/card/actual/agent.log', '/files/card/index.md', '/files/card/data/items.md', '/files/app.md', '/files/verdict.json', '/files/.secret/actual/a.png',
      '/files/card/actual/%2e%2e/%2e%2e/app.md', '/files/card/actual/..%2f..%2f.secret%2factual%2fa.png', '/files/card/baseline/window/full.png', '/files/card/other/empty.png']) {
      assert.equal((await get(u)).status, 404, u);
    }
    // the port is taken: the second one says so, and how to choose another
    const second = command(dir, ['view', 'ui', '--port', String(port), '--no-app']);
    assert.equal(second.status, 1);
    assert.ok(second.stderr.includes(`port ${port} is taken; choose another: ${NAME} view ui --port ${port + 1}`));
  } finally { child.kill(); }
});

test('import ui-review: the pictures of the old layout, into the screenshot folders that are here', () => {
  const dir = prompts('import');
  const old = path.join(tmp, 'old-run', 'ui-review');
  for (const f of ['built/card__empty.png', 'built/card__full.png', 'built-window/card__empty.png', 'built/menu__open.png', 'built/elsewhere__state.png', 'baseline/card__empty.png']) write(path.join(old, f), f);
  write(path.join(old, 'capture.json'), JSON.stringify({ address: 'http://localhost:1', taken: '2026-01-01T00:00:00Z', states: [{ id: 'card__full', captured: true, note: 'nine items' }, { id: 'card__gone', captured: false, note: 'no such control' }] }));
  write(path.join(dir, 'card', 'actual', 'full.png'), 'already here');
  const before = listing(path.dirname(old));
  const r = command(dir, ['import', 'ui-review', old]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /3 pictures copied, 1 already there, into 2 screenshot folders \(card, menu\)/);
  assert.match(r.stdout, /skipped, having no screenshot folder with an index\.md here: built\/elsewhere__state\.png/);
  assert.equal(fs.readFileSync(path.join(dir, 'card', 'actual', 'empty.png'), 'utf8'), 'built/card__empty.png');
  assert.equal(fs.readFileSync(path.join(dir, 'card', 'actual', 'window', 'empty.png'), 'utf8'), 'built-window/card__empty.png');
  assert.equal(fs.readFileSync(path.join(dir, 'card', 'actual', 'full.png'), 'utf8'), 'already here', 'a picture that is here is left');
  assert.ok(!fs.existsSync(path.join(dir, 'elsewhere')), 'no screenshot folder is made up');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'card', 'actual', 'result.json'), 'utf8')).states, [{ state: 'full', captured: true, note: 'nine items' }, { state: 'gone', captured: false, note: 'no such control' }]);
  assert.equal(listing(path.dirname(old)), before, 'nothing old is changed or removed');
  assert.match(command(dir, ['import', 'ui-review', old]).stdout, /0 pictures copied, 4 already there/);
  assert.equal(command(dir, ['import', 'ui-review', tmp]).status, 2, 'not an old ui-review folder');
});

test('settings: the .env of the folder the command is run in, or the nearest above it; inside a repository, those up to its root too', async () => {
  const { dotEnv, nearestDotEnv } = await import('../server/config.mjs');
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'verdict-env-'));
  try {
    const deep = path.join(top, 'run', 'tests', 'ui'); fs.mkdirSync(deep, { recursive: true });
    assert.equal(nearestDotEnv(deep).startsWith(top), false, 'none in this tree');
    fs.writeFileSync(path.join(top, '.env'), 'NOTES_REVIEWER=from-above\nSUPABASE_URL=https://above.example\n');
    assert.equal(nearestDotEnv(deep), path.join(top, '.env'));
    assert.equal(dotEnv({}, deep).NOTES_REVIEWER, 'from-above');
    fs.writeFileSync(path.join(deep, '.env'), 'NOTES_REVIEWER=from-here\n');
    assert.equal(dotEnv({}, deep).NOTES_REVIEWER, 'from-here', 'the nearest file is the one read');
    assert.equal(dotEnv({}, deep).SUPABASE_URL, undefined, 'one file, not a merge of every file above');
    fs.mkdirSync(path.join(top, '.git'));
    assert.equal(dotEnv({}, deep).SUPABASE_URL, 'https://above.example', 'inside a repository, the files up to its root are read too');
    assert.equal(dotEnv({}, deep).NOTES_REVIEWER, 'from-here', 'the nearer file wins');
    assert.deepEqual(dotEnv({ DOTENV: 'off' }, deep), {});
  } finally { fs.rmSync(top, { recursive: true, force: true }); }
});

test('a copy and its source: init copies the prompts, sync brings them again, a reference made in the copy reaches the source', async () => {
  const { makeBaseline, restoreBaseline } = await import('../server/pictures.mjs');
  const { publishBaseline, rememberSource, sourceOf, sync, unpublishBaseline } = await import('../server/source.mjs');
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'verdict-source-'));
  try {
    const source = path.join(top, 'task', 'ui'), copy = path.join(top, 'run', 'tests', 'ui');
    const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
    write(source, 'app.md', 'the app'); write(source, 'card/index.md', '# Card\n\n## States\n\n- `empty`: the card\n'); write(source, 'card/baseline/empty.png', 'ref-1');
    write(source, 'card/actual/empty.png', 'a run made in the source'); write(source, 'notes.json', '{"notes":[]}');
    fs.mkdirSync(copy, { recursive: true });
    assert.equal(sourceOf(copy), '');
    rememberSource(copy, source);
    assert.equal(sourceOf(copy), source);
    assert.equal(JSON.parse(fs.readFileSync(path.join(copy, 'verdict.json'), 'utf8')).ui.source, path.relative(copy, source), 'kept relative');
    assert.deepEqual(sync(copy, source), { screens: 1, added: 3, changed: 0 });
    assert.ok(!fs.existsSync(path.join(copy, 'card', 'actual')) && !fs.existsSync(path.join(copy, 'notes.json')), 'pictures and notes are not prompts');
    // the run's own things stay through a sync; the source's prompt and reference win
    write(copy, 'card/actual/empty.png', 'mine'); write(copy, 'notes.json', 'mine'); write(source, 'card/index.md', 'changed upstream'); write(copy, 'card/baseline/extra.png', 'only here');
    assert.deepEqual(sync(copy, source), { screens: 1, added: 0, changed: 1 });
    assert.equal(fs.readFileSync(path.join(copy, 'card/actual/empty.png'), 'utf8'), 'mine'); assert.equal(fs.readFileSync(path.join(copy, 'notes.json'), 'utf8'), 'mine');
    assert.ok(fs.existsSync(path.join(copy, 'card/baseline/extra.png')), 'a reference only the copy has is left');
    assert.deepEqual(sync(copy, source), { screens: 1, added: 0, changed: 0 }, 'again changes nothing');
    // a reference made in the copy reaches the source, and its undo too
    assert.ok(makeBaseline(copy, 'card', 'empty'));
    assert.equal(publishBaseline(copy, 'card', 'empty'), path.join(source, 'card/baseline/empty.png'));
    assert.equal(fs.readFileSync(path.join(source, 'card/baseline/empty.png'), 'utf8'), 'mine');
    assert.ok(restoreBaseline(copy, 'card', 'empty')); unpublishBaseline(copy, 'card', 'empty');
    assert.equal(fs.readFileSync(path.join(source, 'card/baseline/empty.png'), 'utf8'), 'ref-1');
  } finally { fs.rmSync(top, { recursive: true, force: true }); }
});
