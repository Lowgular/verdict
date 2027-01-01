// artifacts features: the feature files read, the scenarios chosen, and what each tester is told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chooseScenarios, parseFeature, peopleOf, readScenarios, resolveFeaturesDir, stepText } from '../server/features.mjs';
import { callsOf } from '../server/calls.mjs';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.mjs');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'verdict-features-')));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };

/** The command, run without blocking this process (a test's own server has to answer it). */
const cliRun = (args, cwd) => new Promise((resolve) => {
  const child = spawn(process.execPath, [cli, ...args], { cwd, env: { PATH: process.env.PATH, DOTENV: 'off' } });
  let stdout = '', stderr = '';
  child.stdout.on('data', (c) => { stdout += c; }); child.stderr.on('data', (c) => { stderr += c; });
  child.on('error', (e) => resolve({ status: -1, stdout, stderr: String(e) }));
  child.on('close', (status) => resolve({ status, stdout, stderr }));
});

const LIST = `@list
Feature: A to-do list in a channel
  A list has a name and an owner.

  Background:
    Given the freshly seeded data
    And "the list Release 2.0" stands for a list published by user-1 with the items
      "Write release notes" and "Tag the release"

  Rule: a draft is private
    Only its owner sees it.
    Admins too see nothing.

    @core @criterion-1
    Scenario: A draft is private until it is published
      Given I am logged in as user-1
      When I send "/todo Release 2.0"
      Then I see a draft card "Release 2.0"
      And keith.ryan, in another browser, sees nothing of it

    @open
    Scenario: The command needs a name
      When I send "/todo"
      Then I see a hint:
        """
        /todo <name>
        """

  Rule: items
    Scenario: The command needs a name
      Given a table:
        | a | b |
      * nothing else
`;

const APP = `# The app
## People
| Login | Password | Is |
|---|---|---|
| \`user-1\` | x | owner |
| \`keith.ryan\` | y | member |
`;

test('a feature file: its background, rules, tags, steps written over two lines, doc strings and tables', () => {
  const f = parseFeature(LIST);
  assert.equal(f.name, 'A to-do list in a channel');
  assert.equal(f.description, 'A list has a name and an owner.');
  assert.deepEqual(f.background.map((s) => s.text), ['Given the freshly seeded data', 'And "the list Release 2.0" stands for a list published by user-1 with the items "Write release notes" and "Tag the release"']);
  const [a, b, c] = f.scenarios;
  assert.deepEqual([a.name, a.tags, a.rule, a.ruleText], ['A draft is private until it is published', ['list', 'core', 'criterion-1'], 'a draft is private', 'Only its owner sees it.\nAdmins too see nothing.']);
  assert.deepEqual(a.steps.map((s) => s.kind), ['given', 'when', 'then', 'then'], 'And takes the kind of the step before it');
  assert.deepEqual(b.tags, ['list', 'open']);
  assert.equal(stepText(b.steps[1]), 'Then I see a hint:\n    """\n    /todo <name>\n    """');
  assert.deepEqual([c.rule, c.tags, c.steps.map((s) => s.text)], ['items', ['list'], ['Given a table:', '* nothing else']]);
  assert.equal(stepText(c.steps[0]), 'Given a table:\n    | a | b |');
});

test('the features folder, its scenarios, and which a command means', () => {
  const run = tmp();
  write(path.join(run, 'tests', 'features', 'list.feature'), LIST);
  write(path.join(run, 'tests', 'features', 'items.feature'), 'Feature: Items\n  Scenario: One\n    Given x\n');
  write(path.join(run, 'tests', 'features', 'app.md'), APP);
  assert.equal(resolveFeaturesDir(run), path.join(run, 'tests', 'features'), 'from the run: its tests/features');
  assert.equal(resolveFeaturesDir(path.join(run, 'tests', 'features')), path.join(run, 'tests', 'features'));
  assert.equal(resolveFeaturesDir(path.join(run, 'tests')), path.join(run, 'tests', 'features'), 'from tests/: its features');
  assert.equal(resolveFeaturesDir(path.join(run, 'tests', 'features', 'list')), null);
  const all = readScenarios(path.join(run, 'tests', 'features'));
  assert.deepEqual(all.map((s) => s.id), ['items/one', 'list/a-draft-is-private-until-it-is-published', 'list/the-command-needs-a-name', 'list/the-command-needs-a-name-2'], 'a repeated name gets -2');
  assert.equal(all[1].dir, path.join(run, 'tests', 'features', 'list', 'a-draft-is-private-until-it-is-published'));
  const ids = (r) => r.chosen.map((s) => s.id);
  assert.deepEqual(ids(chooseScenarios(all, ['list'])).length, 3);
  assert.deepEqual(ids(chooseScenarios(all, ['list/a-draft'])), ['list/a-draft-is-private-until-it-is-published']);
  assert.deepEqual(ids(chooseScenarios(all, [], ['@core'])), ['list/a-draft-is-private-until-it-is-published']);
  assert.deepEqual(ids(chooseScenarios(all, ['list'], ['open'])), ['list/the-command-needs-a-name']);
  assert.deepEqual(chooseScenarios(all, ['nope']).unknown, ['nope']);
  assert.deepEqual(peopleOf(APP), ['user-1', 'keith.ryan']);
});

test('artifacts features --dry-run: a tester per scenario, a browser per person recording a trace, nothing written', async () => {
  const run = tmp();
  write(path.join(run, 'run.json'), '{}');
  write(path.join(run, 'tests', 'features', 'list.feature'), LIST);
  write(path.join(run, 'tests', 'features', 'app.md'), APP);
  const app = http.createServer((_, res) => res.end('ok'));
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${app.address().port}`;
  try {
    const r = await cliRun(['artifacts', 'features', '--dry-run', '--url', url, '--tag', 'core'], run);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Testers: 1, 1 at a time/);
    assert.match(r.stdout, /## list\/a-draft-is-private-until-it-is-published — 6 steps — @list @core @criterion-1/);
    assert.match(r.stdout, /user-1: the tools of `browser_user_1`/);
    assert.match(r.stdout, /keith\.ryan: the tools of `browser_keith_ryan`/);
    assert.match(r.stdout, /01\. Given the freshly seeded data {3}\(background\)/);
    assert.match(r.stdout, /03\. Given I am logged in as user-1/, 'the steps are numbered after the background');
    assert.match(r.stdout, /"outputDir": "[^"]+\/list\/a-draft-is-private-until-it-is-published\/\.tmp\/keith\.ryan"/);
    assert.match(r.stdout, /"capabilities": \[\s+"devtools"\s+\]/, 'the tools that start and stop tracing');
    assert.doesNotMatch(r.stdout, /recordVideo/);
    assert.match(r.stdout, /tracing\.group\('08 · /, 'a group per step in the trace');
    assert.match(r.stdout, /--allowedTools 'mcp__browser_user_1 mcp__browser_keith_ryan Read Write Bash'/);
    assert.equal(fs.existsSync(path.join(run, 'tests', 'features', 'list', 'a-draft-is-private-until-it-is-published')), false);
    assert.equal(fs.existsSync(path.join(run, 'tests', 'features', 'verdict.json')), false, 'a dry run remembers nothing');
    fs.mkdirSync(path.join(run, 'docs'));
    const none = await cliRun(['artifacts', 'features', '--dry-run', '--url', url], path.join(run, 'docs'));
    assert.equal(none.status, 2);
    assert.match(none.stderr, /no feature files/);
  } finally {
    app.closeAllConnections?.();
    app.close();
  }
});

test('a note on a scenario: on a step or on the whole of it, with the trace action selected then; only its words change', async () => {
  const { FileNotesStore } = await import('../server/notes/file-store.mjs');
  const { FEATURES } = await import('../server/notes/model.mjs');
  const dir = tmp();
  const store = new FileNotesStore({ dir, file: path.join(dir, 'notes.json'), run: 'r', facts: { env: 'e', task: 't', agent: 'a', model: 'm' }, reviewer: 'me', model: FEATURES });
  const on = { scenario: 'list/a-draft-is-private', feature: 'list.feature', step: 5, step_text: 'When I send "/todo Release 2.0"', person: 'user-1', action: "Click locator('#post_textbox')" };
  const n = await store.create({ ...on, note: 'the card appears at once ' });
  assert.deepEqual({ ...n, id: 'x', created_at: 'c', updated_at: 'u' }, { id: 'x', reviewer: 'me', run: 'r', env: 'e', task: 't', agent: 'a', model: 'm', ...on, ordinal: null, x: null, y: null, panel: null, note: 'the card appears at once ', created_at: 'c', updated_at: 'u' });
  const whole = await store.create({ scenario: 'list/a-draft-is-private', step: null, step_text: 'ignored without a step', note: 'slow overall' });
  assert.deepEqual([whole.step, whole.step_text, whole.person, whole.action], [null, null, null, null]);
  for (const bad of [{ scenario: '../x' }, { scenario: '' }, { step: 0 }, { step: 1.5 }, { note: ' ' }]) {
    await assert.rejects(store.create({ ...on, note: 'n', ...bad }), { status: 400 }, JSON.stringify(bad));
  }
  const moved = await store.update(n.id, { note: 'fine', step: 9, scenario: 'other' });
  assert.deepEqual([moved.note, moved.step, moved.scenario], ['fine', 5, 'list/a-draft-is-private']);
});

test('what the tester did: its log\'s browser calls, under the step whose group was open, with their times', () => {
  let ms = Date.parse('2026-01-01T10:00:00Z'), id = 0;
  const lines = [];
  const at = (s) => new Date(ms += s * 1000).toISOString();
  const call = (tool, input, took, result = 'ok', wait = 1) => {
    const use = `t${++id}`;
    lines.push({ type: 'assistant', timestamp: at(wait), message: { content: [{ type: 'tool_use', id: use, name: `mcp__browser__browser_${tool}`, input }] } });
    lines.push({ type: 'user', timestamp: at(took), message: { content: [{ type: 'tool_result', tool_use_id: use, content: [{ type: 'text', text: result }] }] } });
  };
  const group = (t) => `await page.context().tracing.group('${t}');`;
  const end = 'await page.context().tracing.groupEnd();';
  call('navigate', { url: 'http://app/' }, 2);
  call('start_tracing', {}, 1);
  call('run_code_unsafe', { code: `async (page) => { ${group('01 · Given I open "/"')} await page.goto('/'); }` }, 3);
  call('take_screenshot', { filename: 'out/steps/01.png' }, 1);
  call('run_code_unsafe', { code: `async (page) => { ${end} }` }, 1);
  call('snapshot', {}, 1);
  call('run_code_unsafe', { code: `async (page) => { ${group('02 · When I press it')} await page.getByRole('button').click(); await page.waitForTimeout(5); }` }, 4, '### Error\nTimeoutError: locator.click\nmore');
  call('take_screenshot', { filename: 'out/steps/02.png' }, 1);
  // the trace broke: no group, only the step's picture says whose calls these were
  call('click', { element: 'Send' }, 2);
  call('take_screenshot', { filename: 'out/steps/03.png' }, 1);
  call('run_code_unsafe', { code: `async (page) => { ${group('04 · Then a')} await page.count(); ${end} ${group('05 · And b')} await page.count(); ${end} }` }, 2);
  const m = callsOf(lines.map((l) => JSON.stringify(l)).join('\n') + '\nnot json');
  assert.deepEqual(m.steps.map((s) => [s.n, s.calls.map((c) => c.title)]), [
    [1, ['Navigate http://app/', 'Run code: navigate', 'Take a picture 01.png']],
    [2, ['Read the page', 'Run code: click, wait', 'Take a picture 02.png']],
    [3, ['Click Send', 'Take a picture 03.png']],
    [4, ['Run code: read']], [5, ['Run code: read']],
  ]);
  assert.equal(m.steps[1].calls[1].error, 'TimeoutError: locator.click');
  assert.doesNotMatch(m.steps[1].calls[1].code, /tracing/, 'the code it ran, without the evidence');
  assert.deepEqual(m.steps.map((s) => s.ms), [12000, 8000, 4000, null, null], 'a call shared by two steps gives neither a time');
  assert.equal(m.ms, 29000);
  assert.deepEqual(callsOf('plain text of another harness'), { ms: null, steps: [] });
});
