// npm test — the command: its help, `generate code` for real on a small repository, `generate ui` and
// `generate features` as far as --dry-run goes (the agents are never started here), and what the viewer reads
// of what they write (states.json, a patch without a checkout).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NAME } from '../server/config.mjs';
import { summary } from '../generate/features.mjs';
import { readManifest, readScreens } from '../server/runs.mjs';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.mjs');
let tmp, run, checkout, bin;
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const command = (args, env = {}) => spawnSync(process.execPath, [cli, ...args], {
  encoding: 'utf8', cwd: os.tmpdir(),
  env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, DOTENV: 'off', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_API_KEY: '', EVAL_MODEL: '', ...env },
});
const git = (...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: checkout, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const listing = (dir) => JSON.stringify(fs.readdirSync(dir, { recursive: true }).filter((f) => !String(f).startsWith(path.join('checkout', '.git'))).sort());

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'generate-test-')));
  run = path.join(tmp, 'runs', 'run-a'); checkout = path.join(run, 'checkout'); bin = path.join(tmp, 'bin');
  // a stand-in for claude that would say so if it were ever started
  write(path.join(bin, 'claude'), '#!/bin/sh\necho started > "$(dirname "$0")/started"\n'); fs.chmodSync(path.join(bin, 'claude'), 0o755);
  write(path.join(run, 'TASK.md'), '# The ask\n');
  // the checkout: a start, a commit after it, and uncommitted work of every kind
  fs.mkdirSync(checkout, { recursive: true });
  git('init', '-q', '-b', 'main');
  write(path.join(checkout, 'kept.txt'), 'same\n'); write(path.join(checkout, 'changed.txt'), 'one\n');
  write(path.join(checkout, 'gone.txt'), 'bye\n'); write(path.join(checkout, 'staged.txt'), 'a\n'); write(path.join(checkout, '.gitignore'), 'ignored/\n');
  git('add', '-A'); git('commit', '-q', '-m', 'start'); git('tag', 'start');
  write(path.join(checkout, 'changed.txt'), 'one\ntwo\n'); write(path.join(checkout, 'committed.txt'), 'new\n');
  git('add', '-A'); git('commit', '-q', '-m', 'work');
  fs.rmSync(path.join(checkout, 'gone.txt'));
  write(path.join(checkout, 'staged.txt'), 'a\nb\n'); git('add', 'staged.txt');
  write(path.join(checkout, 'specs', 'todo', 'list.feature'), 'Feature: list\n'); write(path.join(checkout, 'specs', 'todo', 'items.feature'), 'Feature: items\n');
  write(path.join(checkout, 'other', 'one.feature'), 'Feature: one\n');
  write(path.join(checkout, 'ignored', 'x.txt'), 'x\n'); write(path.join(checkout, 'bin.dat'), Buffer.from([0, 1, 2, 0, 255]));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('--help names the commands and every option; a wrong command is refused', () => {
  const help = command(['--help']);
  assert.equal(help.status, 0);
  for (const s of [`${NAME} generate <kind> <run folder>`, `${NAME} view <runs folder>`, 'code | ui | features | all', '--states', '--spec', '--traces', '--out', '--model', '--dry-run', '4310']) assert.ok(help.stdout.includes(s), s);
  assert.equal(command([]).stdout, help.stdout);
  assert.equal(command(['nonsense']).status, 2);
  assert.equal(command(['generate']).status, 2);
  assert.equal(command(['generate', 'pictures', run]).status, 2, 'a kind is code, ui, features or all');
  assert.equal(command(['generate', 'code']).status, 2);
  assert.equal(command(['generate', 'code', path.join(tmp, 'nowhere')]).status, 2);
  assert.equal(command(['generate', 'code', run, '--out', '../elsewhere']).status, 2, '--out is a name inside the run');
  assert.equal(command(['generate', 'code', run, '--states', 'x']).status, 2, '--states is for ui');
  assert.equal(command(['generate', 'ui', run, '--traces', '--dry-run']).status, 2, '--traces is for features');
  assert.equal(command(['view']).status, 2);
});

test('generate code: the whole change since start, on an index of its own', () => {
  const status = git('status', '--porcelain'), index = fs.readFileSync(path.join(checkout, '.git', 'index'));
  const r = command(['generate', 'code', run, '--out', 'try']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /▸ code: .*try\/code\/change\.patch — 8 files since start/);
  const files = fs.readFileSync(path.join(run, 'try', 'code', 'files.txt'), 'utf8').trim().split('\n').sort();
  assert.deepEqual(files.map((f) => f.split('\t')[1]).sort(), ['bin.dat', 'changed.txt', 'committed.txt', 'gone.txt', 'other/one.feature', 'specs/todo/items.feature', 'specs/todo/list.feature', 'staged.txt'], 'committed, staged, unstaged, deleted and untracked — not the ignored, not the unchanged');
  const patch = fs.readFileSync(path.join(run, 'try', 'code', 'change.patch'), 'utf8');
  assert.ok(patch.includes('GIT binary patch') && patch.includes('+two') && patch.includes('deleted file mode') && !patch.includes('ignored/'));
  assert.equal(git('status', '--porcelain'), status, 'git status of the checkout is what it was');
  assert.ok(fs.readFileSync(path.join(checkout, '.git', 'index')).equals(index), 'its index is byte for byte what it was');
  assert.ok(!fs.existsSync(path.join(run, 'code')), '--out leaves <run>/code alone');
  // the patch is the change: applied to a tree at start it gives the working tree
  const apply = spawnSync('git', ['apply', '--check', '-R', path.join(run, 'try', 'code', 'change.patch')], { cwd: checkout, encoding: 'utf8' });
  assert.equal(apply.status, 0, apply.stderr);
  fs.rmSync(path.join(run, 'try'), { recursive: true });

  const dry = command(['generate', 'code', run, '--dry-run']);
  assert.equal(dry.status, 0); assert.ok(dry.stdout.includes('git read-tree start') && !fs.existsSync(path.join(run, 'code')));
  // no tag, no checkout
  const bare = path.join(tmp, 'runs', 'run-bare'); fs.mkdirSync(bare, { recursive: true });
  assert.equal(command(['generate', 'code', bare]).status, 2);
});

test('generate ui --dry-run: the filled brief, the command, the preconditions — nothing is run or written', () => {
  const was = listing(run);
  write(path.join(tmp, 'given-states.json'), '{"states": []}');
  const none = command(['generate', 'ui', run, '--dry-run', '--model', 'some-model']);
  assert.equal(none.status, 0, none.stdout + none.stderr);
  assert.ok(!/\{\{\w+\}\}/.test(none.stdout), 'no placeholder is left in the brief');
  assert.ok(none.stdout.includes('none are given: write them yourself'), 'no states: the agent writes its own');
  assert.ok(none.stdout.includes('Where to save: `run-a/ui-review/`'));
  assert.ok(none.stdout.includes(path.join('examples', 'mattermost', 'capture.cjs')));
  assert.ok(none.stdout.includes(`cd ${path.join(tmp, 'runs')}`), 'it runs in the folder above the run');
  assert.match(none.stdout, /claude -p "<the brief above>" --model some-model --allowedTools 'Bash Read Write Edit Glob Grep' < \/dev\/null \| tee run-a\/ui-review\/agent\.log/);
  assert.match(none.stdout, /PLAYWRIGHT=\S*node_modules\/playwright /);
  assert.ok(none.stdout.includes('as `claude` is logged in on this machine'));
  assert.ok(!none.stdout.includes('MISSING'));

  const given = command(['generate', 'ui', run, '--dry-run', '--out', 'try', '--states', path.join(tmp, 'given-states.json')]);
  assert.equal(given.status, 0, given.stderr);
  assert.ok(given.stdout.includes('Where to save: `run-a/try/ui-review/`'));
  assert.ok(given.stdout.includes(`\`${path.join(tmp, 'given-states.json')}\` — photograph exactly these, and copy the file to \`run-a/try/ui-review/states.json\`.`));
  assert.equal(command(['generate', 'ui', run, '--dry-run', '--states', path.join(tmp, 'no-such.json')]).status, 1);

  // a token: a profile of its own, and the token is never printed
  const token = command(['generate', 'ui', run, '--dry-run'], { CLAUDE_CODE_OAUTH_TOKEN: 'secret-token-value' });
  assert.ok(token.stdout.includes('CLAUDE_CONFIG_DIR=<a temporary folder> CLAUDE_CODE_OAUTH_TOKEN=<from the environment>'));
  assert.ok(!(token.stdout + token.stderr).includes('secret-token-value'));
  assert.equal(listing(run), was, 'nothing was written');
  assert.ok(!fs.existsSync(path.join(bin, 'started')), 'claude was not started');
});

test('generate features --dry-run: the spec folder is found or named, traces are asked for when wanted', () => {
  const was = listing(run);
  const dry = command(['generate', 'features', run, '--dry-run']);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.ok(!/\{\{\w+\}\}/.test(dry.stdout));
  assert.ok(dry.stdout.includes('the .feature files in `run-a/checkout/specs/todo/`'), 'the folder with the most .feature files');
  assert.ok(dry.stdout.includes('Where to save: `run-a/features-report/`'));
  assert.ok(!dry.stdout.includes('Playwright trace per person'));
  assert.ok(dry.stdout.includes('write `play.log` afresh from `results.json`'), 'the log must agree with the results');
  assert.match(dry.stdout, /tee run-a\/features-report\/agent\.log/);
  const other = command(['generate', 'features', run, '--dry-run', '--spec', 'other', '--traces', '--out', 'try']);
  assert.equal(other.status, 0, other.stderr);
  assert.ok(other.stdout.includes('the .feature files in `run-a/checkout/other/`') && other.stdout.includes('Playwright trace per person') && other.stdout.includes('`run-a/try/features-report/`'));
  const wrong = command(['generate', 'features', run, '--dry-run', '--spec', 'nowhere']);
  assert.equal(wrong.status, 1); assert.match(wrong.stdout, /MISSING\s+the scenarios/);
  // all: the three, one after the other
  const all = command(['generate', 'all', run, '--dry-run']);
  assert.equal(all.status, 0, all.stderr);
  for (const k of ['code', 'ui', 'features']) assert.ok(all.stdout.includes(`# ${NAME} generate ${k} --dry-run`), k);
  assert.equal(listing(run), was, 'nothing was written');
  assert.ok(!fs.existsSync(path.join(bin, 'started')), 'claude was not started');
});

test('generate: a precondition that is not met stops it before the agent', () => {
  const bare = path.join(tmp, 'runs', 'run-bare');
  fs.mkdirSync(bare, { recursive: true });
  for (const args of [['generate', 'ui', bare, '--dry-run'], ['generate', 'ui', bare], ['generate', 'features', bare]]) {
    const r = command(args);
    assert.equal(r.status, 1);
    assert.match(r.stdout + r.stderr, /MISSING\s+its checkout, a git repository/);
    assert.match(r.stdout + r.stderr, /MISSING\s+TASK\.md/);
  }
  const noClaude = spawnSync(process.execPath, [cli, 'generate', 'ui', run, '--dry-run'], { encoding: 'utf8', env: { PATH: '/nonexistent', DOTENV: 'off' } });
  assert.equal(noClaude.status, 1);
  assert.match(noClaude.stdout, /MISSING\s+claude on PATH/);
  assert.ok(!fs.existsSync(path.join(bare, 'ui-review')) && !fs.existsSync(path.join(bin, 'started')));
});

test('features: the one-line summary of results.json', () => {
  const file = path.join(tmp, 'results.json');
  assert.equal(summary(file), null);
  write(file, JSON.stringify({ a: { steps: [{ status: 'pass' }, { status: 'pass' }] }, b: { steps: [{ status: 'pass' }, { status: 'fail' }, { status: 'not-run' }] } }));
  assert.equal(summary(file), '1 of 2 scenarios passed; steps: 3 passed, 1 failed, 1 not run');
});

test('what the viewer reads: states.json beside the pictures, and a patch without a checkout', async () => {
  const dir = path.join(tmp, 'runs', 'run-v');
  write(path.join(dir, 'ui-review', 'states.json'), JSON.stringify({ states: [
    { id: 'card__empty', what: 'The card, empty', as: 'user-1', given: ['a list'], do: [], capture: 'card' },
    { id: 'card__planned', what: 'Planned, never photographed' },
  ] }));
  assert.deepEqual(await readScreens(dir), [], 'states.json alone is a plan, not pictures');
  for (const f of ['built/card__empty.png', 'built/card__full.png', 'built-window/card__empty.png', 'built/menu__open.png']) write(path.join(dir, 'ui-review', f), 'png');
  write(path.join(dir, 'ui-review', 'capture.json'), JSON.stringify({ states: [{ id: 'card__full', captured: true, note: 'nine items' }] }));
  const screens = await readScreens(dir);
  assert.deepEqual(screens.map((s) => [s.id, s.states.map((t) => t.state)]), [['card', ['full', 'empty', 'planned']], ['menu', ['open']]]);
  const [full, empty, planned] = screens[0].states;
  assert.deepEqual([full.note, full.tried, full.recipe], ['nine items', true, null]);
  assert.deepEqual(empty.recipe, { what: 'The card, empty', as: 'user-1', given: ['a list'], do: [], capture: 'card' });
  assert.deepEqual([planned.built, planned.tried, planned.recipe.what], [null, false, 'Planned, never photographed']);

  write(path.join(dir, 'code', 'change.patch'), 'diff --git a/x b/x\n'); write(path.join(dir, 'code', 'files.txt'), 'M\tx\nA\ty\n');
  const m = await readManifest(dir, 'run-v');
  assert.deepEqual(m.code, { available: false, reason: 'This run has no checkout that is a git repository.', checkout: false, patch: { files: 2, bytes: 19 } });
  assert.equal(m.dir, dir);
});
