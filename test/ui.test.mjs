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
  for (const s of [`${NAME} artifacts ui [--url <address>] [<screenshot id>…]`, `${NAME} view ui [--port <n>]`, `${NAME} notes push [--from <file>] | notes pull`, `${NAME} import ui-review <folder>`,
    '--parallel', '--model', '--dry-run', 'VERDICT_BROWSER_MCP', 'NOTES_STORE=supabase|file', 'NOTES_REVIEWER', '4310', 'verdict.json']) assert.ok(help.stdout.includes(s), s);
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

test('artifacts ui --dry-run: the filled brief, the command, the browser, the preconditions — nothing is run', () => {
  const dir = prompts('dry');
  assert.equal(command(dir, ['artifacts', 'ui', '--dry-run']).status, 2, 'the first time, the app\'s address is needed');
  assert.equal(command(dir, ['artifacts', 'ui', '--url', 'localhost', '--dry-run']).status, 2);
  const was = listing(dir);
  const dry = command(dir, ['artifacts', 'ui', '--url', url + '/', '--dry-run', '--model', 'some-model']);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'verdict.json'), 'utf8')), { ui: { url } }, 'the address is remembered');
  assert.ok(!/\{\{(?!url)\w+\}\}/.test(dry.stdout), 'no placeholder is left in a brief');
  assert.ok(dry.stdout.includes('{{url}} is not a placeholder here'), 'what app.md says goes in as it is');
  for (const s of ['## card — 2 states: empty, full', '## menu — 1 state: open', `- The app: ${url}\n`, 'The pictures to take, one per state: `empty`, `full`', 'Where to save: `card/actual/`',
    'card/actual/window/<state>.png', '`card/data/items.md`', '1. Do this. → take the picture.', `cd ${dir}\n`, '> menu/actual/agent.log',
    'as `claude` is logged in on this machine', 'ok       the app answers', 'ok       claude on PATH']) assert.ok(dry.stdout.includes(s), s);
  assert.ok(!dry.stdout.includes('baseline'), 'the agent is not pointed at the reference pictures');
  assert.match(dry.stdout, /claude -p "<the brief above>" --model some-model --mcp-config '<the browser config below, in a file>' --strict-mcp-config --allowedTools 'mcp__browser Read Write Bash' --output-format stream-json --verbose < \/dev\/null/);
  assert.ok(dry.stdout.includes(`"--viewport-size",\n        "1920,1080",\n        "--output-dir",\n        "${path.join(dir, 'card', 'actual')}"`), 'the default browser, saving into that screenshot\'s folder');
  // the brief and the convention name no browser tool: the browser is the setting alone
  const brief = fs.readFileSync(path.join(root, 'briefs', 'ui.md'), 'utf8');
  assert.ok(!/playwright|browser_|mcp__/i.test(brief), 'briefs/ui.md names no browser tool');

  // remembered: the next call needs no option; ids limit it
  const one = command(dir, ['artifacts', 'ui', 'menu', '--dry-run']);
  assert.equal(one.status, 0, one.stderr);
  assert.ok(one.stdout.includes('## menu') && !one.stdout.includes('## card') && one.stdout.includes('Agents: 1, 1 at a time'));
  assert.match(command(dir, ['artifacts', 'ui', 'nope', '--dry-run']).stderr, /no screenshot folder "nope" here \(there is: card, menu\)/);
  assert.equal(command(dir, ['artifacts', 'ui', '--parallel', '0', '--dry-run']).status, 2);

  // another browser: an MCP config of one's own, used as it is
  const mine = path.join(tmp, 'my-browser.json');
  write(mine, JSON.stringify({ mcpServers: { chrome: { command: 'my-browser-server' } } }));
  const other = command(dir, ['artifacts', 'ui', 'menu', '--dry-run'], { VERDICT_BROWSER_MCP: mine });
  assert.ok(other.stdout.includes(`### The browser (VERDICT_BROWSER_MCP (${mine}))`) && other.stdout.includes("--allowedTools 'mcp__chrome Read Write Bash'") && !other.stdout.includes('npx on PATH'));
  assert.equal(command(dir, ['artifacts', 'ui', '--dry-run'], { VERDICT_BROWSER_MCP: path.join(tmp, 'none.json') }).status, 2);

  // a token: a profile of its own, and the token is never printed
  const token = command(dir, ['artifacts', 'ui', '--dry-run'], { CLAUDE_CODE_OAUTH_TOKEN: 'secret-token-value' });
  assert.ok(token.stdout.includes('CLAUDE_CONFIG_DIR=<a temporary folder> CLAUDE_CODE_OAUTH_TOKEN=<from the environment>'));
  assert.ok(!(token.stdout + token.stderr).includes('secret-token-value'));

  // what is needed and is not there
  const dead = command(dir, ['artifacts', 'ui', '--url', 'http://127.0.0.1:9', '--dry-run'], { PATH: '/nonexistent' });
  assert.equal(dead.status, 1);
  assert.match(dead.stdout, /MISSING {2}the app answers/); assert.match(dead.stdout, /MISSING {2}claude on PATH/);
  fs.rmSync(path.join(dir, 'verdict.json'));
  assert.equal(listing(dir), was.replace(',"verdict.json"', ''), 'no picture was written');
  assert.ok(!fs.existsSync(path.join(tmp, 'started')), 'claude was not started');
});

test('artifacts ui: a folder that is not a prompts folder, and an index.md without its States', () => {
  const empty = path.join(tmp, 'nothing'); fs.mkdirSync(empty);
  assert.match(command(empty, ['artifacts', 'ui', '--url', url]).stderr, /no screenshot folders in .*a folder counts when it has an index\.md/);
  const dir = prompts('refused');
  write(path.join(dir, 'broken', 'index.md'), '# Steps only\n\n1. click\n');
  const r = command(dir, ['artifacts', 'ui', '--url', url]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /broken is refused: index\.md has no "## States" section/);
  assert.ok(!fs.existsSync(path.join(dir, 'card', 'actual')), 'nothing was run');
  assert.equal(command(dir, ['artifacts', 'ui', 'card', '--dry-run']).status, 0, 'the other folders can still be made');
});

test('artifacts ui for real (a stand-in for the agent): pictures counted, a folder made again is replaced', () => {
  const dir = prompts('real');
  write(path.join(dir, 'card', 'actual', 'full.png'), 'from an earlier time');
  const r = command(dir, ['artifacts', 'ui', '--url', url, '--model', 'm1', '--parallel', '2']);
  assert.equal(r.status, 1, 'a state is missing: ' + r.stdout + r.stderr);
  assert.match(r.stdout, /card: 1 of 2 states — missing: full \(\d+\.\d min\)/);
  assert.match(r.stdout, /menu: 1 of 1 states \(\d+\.\d min\)/);
  assert.match(r.stdout, /2 screenshots: 2 of 3 states photographed/);
  assert.ok(!fs.existsSync(path.join(dir, 'card', 'actual', 'full.png')), 'the earlier picture is gone with the earlier actual/');
  assert.equal(fs.readFileSync(path.join(dir, 'menu', 'actual', 'agent.log'), 'utf8'), 'photographed menu\n', 'what the agent said');
  const started = fs.readFileSync(path.join(tmp, 'started'), 'utf8').trim().split('\n');
  assert.equal(started.length, 2, 'one agent per screenshot folder');
  assert.match(started[0], /^--model m1 --mcp-config \S+mcp\.json --strict-mcp-config --allowedTools mcp__browser Read Write Bash --output-format stream-json --verbose$/);
  assert.ok(!fs.existsSync(started[0].split(' ')[3]), 'the temporary browser config is removed');
  assert.equal(command(dir, ['artifacts', 'ui', 'menu']).status, 0, 'every state of the folder asked for is there');

  // what the viewer reads of it
  const [card, menu] = readScreens(dir);
  assert.deepEqual([card.id, card.pictures, card.taken, menu.states.length], ['card', true, '2026-01-01T00:00:00Z', 1]);
  // a picture's address ends in when it was written (?v=…), so a replaced one is fetched again
  assert.match(card.states[0].actual, /^\/files\/card\/actual\/empty\.png\?v=\d+$/);
  const plain = (v) => (typeof v === 'string' ? v.replace(/\?v=\d+$/, '') : v);
  assert.deepEqual(card.states.map((t) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, plain(v)]))), [
    { state: 'empty', line: 'after step 1 — the empty one. The card alone.', actual: '/files/card/actual/empty.png', window: '/files/card/actual/window/empty.png', reference: null, previous: false, note: 'as described', tried: true },
    { state: 'full', line: 'after step 1 — the full one. The card alone.', actual: null, window: null, reference: '/files/card/baseline/full.png', previous: false, note: 'nothing to fill it with', tried: true },
  ]);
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

test('settings: the .env of the folder the command is run in, or the nearest above it, and no other', async () => {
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
