// The runner (runner/): which scenarios a command means, what a dry run says, and a real run with a stand-in for
// the agent, from the command and from the viewer's Run buttons. No model and no browser are used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chooseScenarios, peopleOf } from '../runner/scenarios.mjs';


const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'cli.mjs');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'verdict-runner-')));
const write = (file, text, mode) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, mode ? { mode } : undefined); };
const ENV = { PATH: process.env.PATH, DOTENV: 'off', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const git = (cwd, ...args) => { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: ENV }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
/** The command, without blocking this process: the app it checks is served here. */
const tester = (cwd, args, env = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [cli, ...args], { cwd, env: { ...ENV, ...env } });
  let stdout = '', stderr = '';
  child.stdout.on('data', (c) => { stdout += c; }); child.stderr.on('data', (c) => { stderr += c; });
  child.on('close', (status) => resolve({ status, stdout, stderr }));
});
const verdict = (cwd, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: ENV });

const LIST = `@list
Feature: A to-do list in a channel

  Background:
    Given the freshly seeded data

  @core
  Scenario: A draft is private until it is published
    Given I am logged in as user-1
    When I send "/todo Release 2.0"
    Then keith.ryan, in another browser, sees nothing of it

  Scenario: The command needs a name
    When I send "/todo"
    Then I see a hint
`;
const APP = `# The app\n\n| Login | Password |\n| --- | --- |\n| \`user-1\` | x |\n| \`keith.ryan\` | y |\n`;

/** A stand-in for the agent: a harness that does what its first line of the brief's own folder says. */
const HARNESS = `#!/bin/sh
[ "$1" = check ] && { printf 'the stand-in\\there\\n'; exit 0; }
[ "\${VERDICT_DRY:-}" = 1 ] && { echo stand-in "$VERDICT_ALLOW"; exit 0; }
out=$(sed -n 's/^- Where to save: \`\\([^\`]*\\)\\/\`.*/\\1/p' "$VERDICT_PROMPT_FILE" | head -1)
if [ -n "$out" ]; then
  mkdir -p "$out/steps"
  printf '{"scenario":"x","verdict":"pass","summary":"stand-in","steps":[{"n":1,"text":"Given the freshly seeded data","status":"pass"}]}' > "$out/result.json"
  echo "played into $out"
else
  out=$(sed -n 's/^- Where to write your account of it: \`\\([^\`]*\\)\\/sync.json\`.*/\\1/p' "$VERDICT_PROMPT_FILE" | head -1)
  printf '\\n  Scenario: Items are sorted\\n    Given a list\\n    Then its items are in order\\n' >> features/list.feature
  printf '{"summary":"the list sorts now","changes":[{"action":"add","file":"features/list.feature","scenario":"Items are sorted","why":"ABC-3 sorts the items","code":["src/list.ts"]}],"replay":["list/the-command-needs-a-name","nope"],"unseen":[]}' > "$out/sync.json"
fi
`;

function repo() {
  const top = tmp();
  git(top, 'init', '-q', '-b', 'main');
  write(path.join(top, '.gitignore'), '.verdict/runs/\n.verdict/sync/\n');
  write(path.join(top, 'features', 'list.feature'), LIST);
  write(path.join(top, 'features', 'app.md'), APP);
  write(path.join(top, 'src', 'list.ts'), '1\n');
  write(path.join(top, 'harness.sh'), HARNESS, 0o755);
  git(top, 'add', '-A'); git(top, 'commit', '-qm', 'first');
  return top;
}
async function withApp(fn) {
  const app = http.createServer((_, res) => res.end('ok'));
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${app.address().port}`); } finally { app.closeAllConnections?.(); app.close(); }
}

test('which scenarios a command means: nothing, a folder, a feature file, a line of one; and the people of app.md', () => {
  const F = path.join(path.sep, 'p', 'features');
  const all = [{ id: 'list/a-draft', file: 'list.feature', line: 8, tags: ['core'] }, { id: 'list/the-command', file: 'list.feature', line: 13, tags: [] }, { id: 'admin/items/one', file: 'admin/items.feature', line: 3, tags: ['open'] }];
  const ids = (paths, cwd = F, tags = []) => chooseScenarios(all, F, cwd, paths, tags).chosen.map((s) => s.id);
  assert.equal(ids([]).length, 3, 'nothing named: every scenario');
  assert.deepEqual(ids(['list.feature']), ['list/a-draft', 'list/the-command']);
  assert.deepEqual(ids(['admin']), ['admin/items/one'], 'a folder: the files in it and below');
  assert.deepEqual(ids(['items.feature'], path.join(F, 'admin')), ['admin/items/one'], 'a path is read from where the command is run');
  assert.equal(ids(['features'], path.join(path.sep, 'p')).length, 3, 'the features folder itself, from above');
  assert.equal(ids(['.'], path.join(path.sep, 'p')).length, 3, 'a folder above it: everything');
  assert.deepEqual(ids(['list.feature:13']), ['list/the-command']);
  assert.deepEqual(ids(['list.feature:11']), ['list/a-draft'], 'a line inside a scenario is that scenario');
  assert.deepEqual(ids([], F, ['@core']), ['list/a-draft']);
  assert.deepEqual([ids([], F, ['CO*']), ids([], F, ['co']), ids([], F, ['nope-*'])], [['list/a-draft'], [], []], 'a tag in any case; * is anything, and nothing less is a part of a tag');
  for (const nope of ['nope', 'nope.feature', 'list.feature:2', '../elsewhere']) assert.deepEqual(chooseScenarios(all, F, F, [nope]).unknown, [nope]);
  assert.deepEqual(peopleOf(APP), ['user-1', 'keith.ryan']);
});

test('run --dry-run: what is to play, a tester per scenario with a browser per person, nothing written', async () => {
  const top = repo();
  await withApp(async (url) => {
    const r = await tester(top, ['run', '--dry-run', '--url', url]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Testers: 2, 2 at a time/, 'nothing named: every scenario');
    assert.match(r.stdout, /## list\/a-draft-is-private-until-it-is-published — 4 steps — @list @core/);
    assert.match(r.stdout, /user-1: the tools of `browser_user_1`/);
    assert.match(r.stdout, /keith\.ryan: the tools of `browser_keith_ryan`/);
    assert.match(r.stdout, /01\. Given the freshly seeded data {3}\(background\)/);
    assert.match(r.stdout, /Where to save: `\.\.\/\.verdict\/runs\/[0-9a-f]{16}\/`/, 'the run\'s folder is the one verdict keeps it in');
    assert.equal(fs.existsSync(path.join(top, '.verdict')), false, 'a dry run begins no run');
    assert.equal(fs.existsSync(path.join(top, 'features', 'verdict.json')), false, 'and remembers nothing');
    const one = await tester(top, ['run', '--dry-run', '--url', url, '--tag', 'core']);
    assert.match(one.stdout, /Testers: 1, 1 at a time/);
    assert.equal((await tester(top, ['run', '--dry-run', '--url', url, 'nope'])).status, 2);
  });
});

test('run for real (a stand-in for the agent): the run is kept by verdict under its steps\' checksum; then nothing is to play', async () => {
  const top = repo();
  await withApp(async (url) => {
    const r = await tester(top, ['run', '--url', url], { VERDICT_HARNESS: path.join(top, 'harness.sh') });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /list\/the-command-needs-a-name: pass/);
    assert.match(r.stdout, /2 scenarios: 2 pass/);
    const st = JSON.parse(verdict(top, 'status', '--json').stdout);
    assert.deepEqual(st.toPlay, [], 'verdict agrees: each has a run of its steps');
    const runs = JSON.parse(verdict(top, 'runs', '--json').stdout);
    assert.deepEqual(runs.map((x) => [x.id, x.verdict, x.key === x.checksum]).sort(), [['list/a-draft-is-private-until-it-is-published', 'pass', true], ['list/the-command-needs-a-name', 'pass', true]]);
    const kept = JSON.parse(fs.readFileSync(path.join(runs[0].dir, 'result.json'), 'utf8'));
    assert.deepEqual([kept.url, kept.commit, kept.checksum], [url, git(top, 'rev-parse', 'HEAD'), runs[0].checksum], 'the checksum is verdict\'s; the commit is said with it');
    assert.ok(fs.existsSync(path.join(runs[0].dir, 'agent.log')));
    assert.deepEqual(fs.readdirSync(path.join(top, '.verdict', 'runs')).filter((f) => f.startsWith('.')), [], 'nothing half-made is left');
    const again = await tester(top, ['run', '--to-play', '--url', url], { VERDICT_HARNESS: path.join(top, 'harness.sh') });
    assert.match(again.stdout, /nothing to play/);
    // a step changes: only that scenario is to play
    fs.writeFileSync(path.join(top, 'features', 'list.feature'), LIST.replace('Then I see a hint', 'Then I see a hint: "/todo <name>"'));
    const dry = await tester(top, ['run', '--dry-run', '--to-play', '--url', url]);
    assert.match((await tester(top, ['run', '--dry-run', '--url', url, 'features/list.feature:10'])).stdout, /Testers: 1, 1 at a time[\s\S]*## list\/a-draft-is-private/, 'one scenario, by a line of its file');
    assert.match((await tester(top, ['run', '--dry-run', '--url', url, 'features'])).stdout, /Testers: 2, 2 at a time/, 'a folder');
    assert.match(dry.stdout, /Testers: 1, 1 at a time/);
    assert.match(dry.stdout, /## list\/the-command-needs-a-name/);
  });
});
test('the viewer\'s Run buttons: a scenario, a feature file, everything, played by the runner as its own process', async () => {
  const top = repo();
  await withApp(async (url) => {
    fs.writeFileSync(path.join(top, 'features', 'verdict.json'), JSON.stringify({ ui: { url } }));
    const port = 5600 + Math.floor(Math.random() * 300);
    const child = spawn(process.execPath, [cli, 'view', '--port', String(port), '--no-app'], { cwd: top, env: { ...ENV, NOTES_STORE: 'file', VERDICT_HARNESS: path.join(top, 'harness.sh') }, stdio: 'ignore' });
    const call = async (p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined); return { status: r.status, body: await r.json() }; };
    const until = async (fn) => { for (let i = 0; i < 100; i++) { const v = await fn().catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, 150)); } throw new Error('timed out'); };
    try {
      const first = await until(async () => (await call('/api/features')).body);
      assert.deepEqual([first.scenarios.map((s) => s.status.state)], [['new', 'new']]);
      const one = await call('/api/features/play', { id: first.scenarios[1].id });
      assert.deepEqual([one.status, one.body.scenarios], [202, ['list/the-command-needs-a-name']], 'one scenario: the player\'s Run');
      assert.equal((await call('/api/features/play', { id: first.scenarios[1].id })).status, 409, 'it is playing already');
      assert.equal((await call('/api/features/play', { id: 'nope' })).status, 404);
      assert.equal((await call('/api/features/play', { path: '../x' })).status, 404);
      assert.equal((await call('/api/features/play', { path: '', tag: 'nope' })).status, 404, 'no scenario has that tag');
      const after = await until(async () => { const f = (await call('/api/features')).body; return f.scenarios[1].status.state === 'played' && !f.scenarios[1].playing && f; });
      assert.equal(after.scenarios[0].status.state, 'new', 'only the one asked for was played');
      const file = await call('/api/features/play', { path: 'list.feature', headed: true });
      assert.deepEqual([file.status, file.body.scenarios.length], [202, 2], 'a feature file: all its scenarios');
      const done = await until(async () => { const f = (await call('/api/features')).body; return f.scenarios.every((s) => s.status.state === 'played' && !s.playing) && f; });
      assert.deepEqual(done.scenarios.map((s) => s.result.verdict), ['pass', 'pass']);
      const tagged = await call('/api/features/play', { path: '', tag: '@CORE' });
      assert.deepEqual([tagged.status, tagged.body.scenarios], [202, ['list/a-draft-is-private-until-it-is-published']], 'a tag: the scenarios that carry it');
      await until(async () => (await call('/api/features')).body.scenarios.every((s) => !s.playing));
      assert.equal((await call('/api/features/play', { path: '' })).status, 202, 'nothing named: everything');
      await until(async () => (await call('/api/features')).body.scenarios.every((s) => !s.playing));
    } finally { child.kill(); }
  });
});

test('while a scenario plays: the steps judged so far and the one the agent is on, from its begun folder', async () => {
  const { progressOf } = await import('../server/progress.mjs');
  const { FileRunsStore } = await import('../server/runs/file-store.mjs');
  const top = tmp();
  const store = new FileRunsStore({ root: top, featuresDir: top, dir: path.join(top, 'runs') });
  const dir = store.begin('abcd1234abcd1234', { id: 'list/a-draft' });
  assert.deepEqual(store.live().map((l) => [l.id, l.dir]), [['list/a-draft', dir]]);
  assert.deepEqual(progressOf(dir, 4), { current: 1, steps: [] }, 'nothing yet: the first step');
  const group = (n) => JSON.stringify({ type: 'assistant', input: { code: `async (page) => { await page.context().tracing.group('0${n} · When I do'); }` } }) + '\n';
  fs.writeFileSync(path.join(dir, 'agent.log'), group(1));
  fs.writeFileSync(path.join(dir, 'progress.jsonl'), '{"n":1,"status":"pass"}\n');
  assert.deepEqual(progressOf(dir, 4), { current: 2, steps: [{ n: 1, status: 'pass' }] }, 'judged, the next not opened yet: the first not judged');
  fs.appendFileSync(path.join(dir, 'agent.log'), group(2) + group(3));
  fs.appendFileSync(path.join(dir, 'progress.jsonl'), '{"n":2,"status":"fail"}\n{"n":9,"status":"pass"}\nnot json\n{"n":3,"sta');
  assert.deepEqual(progressOf(dir, 4), { current: 3, steps: [{ n: 1, status: 'pass' }, { n: 2, status: 'fail' }] }, 'the step opened in the trace; a line half written or of no step is left out');
  fs.writeFileSync(path.join(dir, 'result.json'), '{"verdict":"fail","steps":[]}');
  store.commit(dir);
  assert.deepEqual([store.live(), fs.existsSync(path.join(top, 'runs', 'abcd1234abcd1234', 'progress.jsonl'))], [[], false], 'kept: no longer playing, and the progress is gone');
});

test('Stop: the runner the viewer started ends, what it had begun is dropped, and the scenario is as it was', async () => {
  const top = repo();
  // an agent that never finishes by itself
  write(path.join(top, 'slow.sh'), '#!/bin/sh\n[ "$1" = check ] && { printf \'slow\\there\\n\'; exit 0; }\nsleep 60 &\npid=$!\ntrap \'kill "$pid" 2>/dev/null\' INT TERM\nwait "$pid"\n', 0o755);
  await withApp(async (url) => {
    fs.writeFileSync(path.join(top, 'features', 'verdict.json'), JSON.stringify({ ui: { url } }));
    const port = 6000 + Math.floor(Math.random() * 300);
    const child = spawn(process.execPath, [cli, 'view', '--port', String(port), '--no-app'], { cwd: top, env: { ...ENV, NOTES_STORE: 'file', VERDICT_HARNESS: path.join(top, 'slow.sh') }, stdio: 'ignore' });
    const call = async (p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined); return { status: r.status, body: await r.json() }; };
    const until = async (fn) => { for (let i = 0; i < 100; i++) { const v = await fn().catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, 150)); } throw new Error('timed out'); };
    const begun = () => { try { return fs.readdirSync(path.join(top, '.verdict', 'runs')).filter((n) => n.startsWith('.new-')); } catch { return []; } };
    try {
      await until(async () => (await call('/api/features')).body);
      assert.equal((await call('/api/features/stop', {})).status, 409, 'nothing is playing');
      assert.equal((await call('/api/features/play', { path: 'list.feature' })).status, 202);
      const playing = await until(async () => { const f = (await call('/api/features')).body; return begun().length === 2 && f.scenarios.every((s) => s.playing && s.stoppable && s.progress) && f; });
      assert.deepEqual(playing.scenarios.map((s) => s.progress.current), [1, 1]);
      const stopped = await call('/api/features/stop', { id: playing.scenarios[0].id });
      assert.deepEqual([stopped.status, stopped.body.stopped.length], [202, 2], 'started together, stopped together');
      const after = await until(async () => { const f = (await call('/api/features')).body; return f.scenarios.every((s) => !s.playing) && f; });
      assert.deepEqual([after.scenarios.map((s) => s.status.state), begun()], [['new', 'new'], []], 'nothing half-played is kept');
      assert.equal((await call('/api/features/stop', { id: playing.scenarios[0].id })).status, 409);
    } finally { child.kill(); }
  });
});
