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

test('which scenarios a command means, and the people of app.md', () => {
  const all = [{ id: 'list/a-draft', feature: 'list', file: 'list.feature', tags: ['core'] }, { id: 'list/the-command', feature: 'list', file: 'list.feature', tags: [] }, { id: 'items/one', feature: 'items', file: 'items.feature', tags: ['open'] }];
  const ids = (r) => r.chosen.map((s) => s.id);
  assert.equal(ids(chooseScenarios(all)).length, 3);
  assert.deepEqual(ids(chooseScenarios(all, ['list'])), ['list/a-draft', 'list/the-command']);
  assert.deepEqual(ids(chooseScenarios(all, ['items.feature'])), ['items/one'], 'a feature by its file, as a person sees it changed');
  assert.deepEqual(ids(chooseScenarios(all, ['list/the'])), ['list/the-command']);
  assert.deepEqual(ids(chooseScenarios(all, [], ['@core'])), ['list/a-draft']);
  assert.deepEqual(chooseScenarios(all, ['nope']).unknown, ['nope']);
  assert.deepEqual(peopleOf(APP), ['user-1', 'keith.ryan']);
});

test('run --dry-run: what is to play, a tester per scenario with a browser per person, nothing written', async () => {
  const top = repo();
  await withApp(async (url) => {
    const r = await tester(top, ['run', '--dry-run', '--url', url]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Testers: 2, 2 at a time/, 'nothing named: every scenario without a run of its steps');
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
    const again = await tester(top, ['run', '--url', url], { VERDICT_HARNESS: path.join(top, 'harness.sh') });
    assert.match(again.stdout, /nothing to play/);
    // a step changes: only that scenario is to play
    fs.writeFileSync(path.join(top, 'features', 'list.feature'), LIST.replace('Then I see a hint', 'Then I see a hint: "/todo <name>"'));
    const dry = await tester(top, ['run', '--dry-run', '--url', url]);
    assert.match(dry.stdout, /Testers: 1, 1 at a time/);
    assert.match(dry.stdout, /## list\/the-command-needs-a-name/);
  });
});
test('the viewer\'s Run buttons: a file\'s scenarios, then what is to play, played by the runner as its own process', async () => {
  const top = repo();
  await withApp(async (url) => {
    fs.writeFileSync(path.join(top, 'features', 'verdict.json'), JSON.stringify({ ui: { url } }));
    const port = 4900 + Math.floor(Math.random() * 500);
    const child = spawn(process.execPath, [cli, 'view', '--port', String(port), '--no-app'], { cwd: top, env: { ...ENV, NOTES_STORE: 'file', VERDICT_HARNESS: path.join(top, 'harness.sh') }, stdio: 'ignore' });
    const call = async (p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined); return { status: r.status, body: await r.json() }; };
    const until = async (fn) => { for (let i = 0; i < 100; i++) { const v = await fn().catch(() => null); if (v) return v; await new Promise((r) => setTimeout(r, 150)); } throw new Error('timed out'); };
    try {
      const first = await until(async () => (await call('/api/features')).body);
      assert.deepEqual([first.scenarios.map((s) => s.status.state)], [['new', 'new']]);
      const one = await call('/api/features/play', { ids: [first.scenarios[1].id] });
      assert.deepEqual([one.status, one.body.scenarios], [202, ['list/the-command-needs-a-name']]);
      assert.equal((await call('/api/features/play', { ids: [first.scenarios[1].id] })).status, 409, 'it is playing already');
      assert.equal((await call('/api/features/play', { ids: ['nope'] })).status, 404);
      await until(async () => (await call('/api/features')).body.scenarios[1].status.state === 'played');
      const due = await call('/api/features/play', { toPlay: true, headed: true });
      assert.deepEqual([due.status, due.body.scenarios], [202, ['list/a-draft-is-private-until-it-is-published']], 'what is to play: only the one with no run');
      const done = await until(async () => { const f = (await call('/api/features')).body; return f.scenarios.every((s) => s.status.state === 'played' && !s.playing) && f; });
      assert.deepEqual(done.scenarios.map((s) => s.result.verdict), ['pass', 'pass']);
      assert.equal((await call('/api/features/play', { toPlay: true })).status, 409, 'nothing is to play');
    } finally { child.kill(); }
  });
});
