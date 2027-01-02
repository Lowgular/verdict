// The project as the viewer reads it: a scenario's checksum, the runs store, each scenario's state (new, changed,
// played), the tester's last sync as it reported it, and the notes as a brief. No browser, no model, no network,
// and no git: verdict reads none.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksumOfTexts, parseFeature, readScenarios } from '../server/features.mjs';
import { readProject, stepsDiff, toPlay } from '../server/status.mjs';
import { createRunsStore } from '../server/runs/index.mjs';
import { exportNotes } from '../server/notes/export.mjs';

const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'cli.mjs');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'verdict-project-')));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const ENV = { PATH: process.env.PATH, DOTENV: 'off', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const git = (cwd, ...args) => { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', env: ENV }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
const verdict = (cwd, ...args) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: ENV });
const CONFIG = { runsStore: 'file', runsDir: '', tester: '' };

const feature = ({ name = 'A list', about = 'A list has a name.', background = 'Given the seeded data', then = 'Then I see a card', extra = '' } = {}) => `@list
Feature: ${name}
  ${about}

  Background:
    ${background}

  @core
  Scenario: A draft is private
    Given I am logged in as user-1
    When I send "/todo Release"
    ${then}

  Scenario: The command needs a name
    When I send "/todo"
    Then I see a hint:
      | a | b |
${extra}`;
const sums = (text) => { const dir = tmp(); write(path.join(dir, 'list.feature'), text); return Object.fromEntries(readScenarios(dir).map((s) => [s.id, s.checksum])); };

test('a scenario\'s checksum: its steps, its Background and its Examples, and nothing else', () => {
  const base = sums(feature());
  const a = 'list/a-draft-is-private', b = 'list/the-command-needs-a-name';
  assert.match(base[a], /^[0-9a-f]{16}$/);
  assert.notEqual(base[a], base[b]);
  const same = (text, why) => assert.equal(sums(text)[a], base[a], why);
  same(feature({ about: 'Reworded, and longer.' }), 'the feature\'s description');
  same(feature({ name: 'Another name' }), 'the feature\'s name');
  same(feature().replace('@core', '@core @criterion-9'), 'its tags');
  same(feature().replace(/^    Given I am/m, '\n        Given   I am'), 'white space and blank lines');
  same(feature().replace('Then I see a hint:', 'Then I see a tip:'), 'another scenario of the file');
  same(feature({ extra: '\n  Scenario: A new one\n    Given x\n' }), 'a scenario added to the file');
  assert.equal(sums(feature().replace('Scenario: A draft is private', 'Scenario: A draft is hidden'))['list/a-draft-is-hidden'], base[a], 'a new name: the same steps, the same checksum');
  assert.notEqual(sums(feature({ then: 'Then I see a draft card' }))[a], base[a], 'a step');
  assert.notEqual(sums(feature({ background: 'Given fresh data' }))[a], base[a], 'the Background: it is played too');
  assert.notEqual(sums(feature().replace('| a | b |', '| a | c |'))[b], base[b], 'a step\'s table');
  const outline = (rows) => `Feature: F\n  Scenario Outline: O\n    Given <x>\n    Examples:\n      | x |\n${rows}`;
  assert.notEqual(sums(outline('      | 1 |\n'))['list/o'], sums(outline('      | 2 |\n'))['list/o'], 'the Examples');
  // the step texts a tester wrote into result.json give the same checksum: older runs find their scenario
  const s = parseFeature(feature());
  const texts = [...s.background, ...s.scenarios[0].steps].map((x) => '  ' + x.text + '  ');
  assert.equal(checksumOfTexts(texts), base[a]);
});

const result = (id, steps, more = {}) => JSON.stringify({ id, scenario: id, verdict: 'pass', summary: '', started: '2026-12-01T10:00:00.000Z', finished: '2026-12-01T10:05:00.000Z', steps: steps.map((text, i) => ({ n: i + 1, text, status: 'pass', note: `saw ${i + 1}` })), ...more });
const STEPS = ['Given the seeded data', 'Given I am logged in as user-1', 'When I send "/todo Release"', 'Then I see a card'];

test('the runs store: a run is kept under the checksum of the steps it played; an older one is read where it is', () => {
  const root = tmp(), featuresDir = path.join(root, 'features');
  write(path.join(featuresDir, 'list.feature'), feature());
  const store = createRunsStore(CONFIG, { root, featuresDir });
  assert.deepEqual([store.kind, store.where, store.list()], ['file', path.join('.verdict', 'runs'), []]);
  assert.throws(() => createRunsStore({ ...CONFIG, runsStore: 's3' }, { root, featuresDir }), /it is file or supabase/);
  assert.throws(() => createRunsStore({ ...CONFIG, runsStore: 'supabase' }, { root, featuresDir }), /SUPABASE_URL and SUPABASE_SERVICE_KEY are not both set/);
  const [s] = readScenarios(featuresDir);
  // beside the feature file, as verdict left runs before: read in place, its checksum from its step texts
  write(path.join(featuresDir, 'list', 'a-draft-is-private', 'result.json'), result(s.id, STEPS));
  let runs = store.list();
  assert.deepEqual(runs.map((r) => [r.checksum, r.id, r.legacy]), [[s.checksum, s.id, true]]);
  // a tester's run: begun, written, committed
  const dir = store.begin(s.checksum, { id: s.id });
  assert.ok(dir.startsWith(path.join(root, '.verdict', 'runs')));
  assert.equal(store.list().length, 1, 'a run being played is not a run yet');
  write(path.join(dir, 'result.json'), result('whatever the tester wrote', STEPS, { finished: '2026-12-02T10:00:00.000Z' }));
  write(path.join(dir, 'steps', '01.png'), 'png');
  const run = store.commit(dir);
  assert.deepEqual([run.key, run.checksum, run.id, run.result.checksum, run.legacy], [s.checksum, s.checksum, s.id, s.checksum, false], 'stamped with what verdict knew when it began, whatever the tester wrote');
  assert.ok(fs.existsSync(path.join(root, '.verdict', 'runs', s.checksum, 'steps', '01.png')));
  runs = store.list();
  assert.deepEqual(runs.map((r) => r.legacy), [false], 'the store\'s run stands before the older one of the same steps');
  // played again: it takes the place of the one before; without a result nothing is kept
  const again = store.begin(s.checksum, { id: s.id });
  write(path.join(again, 'result.json'), result(s.id, STEPS, { verdict: 'fail' }));
  assert.equal(store.commit(again).result.verdict, 'fail');
  assert.equal(store.list().length, 1);
  assert.equal(store.commit(store.begin(s.checksum, { id: s.id })), null);
  assert.equal(store.list()[0].result.verdict, 'fail');
  // adopt: the ones beside the feature files move in, the newest of each checksum
  store.remove(s.checksum);
  assert.deepEqual(store.adopt(), [{ id: s.id, checksum: s.checksum }]);
  assert.equal(fs.existsSync(path.join(featuresDir, 'list')), false);
  assert.deepEqual(store.list().map((r) => [r.key, r.legacy]), [[s.checksum, false]]);
});

/** A project: a features folder with one file, and nothing else. */
function project() {
  const top = tmp(), featuresDir = path.join(top, 'features');
  fs.mkdirSync(path.join(top, '.git'));   // where a project ends; verdict never asks git anything
  write(path.join(featuresDir, 'list.feature'), feature());
  return { top, featuresDir };
}
const play = (p, id, more = {}) => {
  const s = p.scenarios.find((x) => x.id === id);
  const dir = p.store.begin(s.checksum, { id: s.id });
  write(path.join(dir, 'result.json'), result(s.id, [...s.background, ...s.steps].map((x) => x.text), { finished: new Date().toISOString(), ...more }));
  return p.store.commit(dir);
};
const states = (p) => Object.fromEntries(p.scenarios.map((s) => [s.id, s.status.state]));


test('a scenario is new, changed or played: by the run there is of its steps, and what differs is said', () => {
  const { top, featuresDir } = project();
  const a = 'list/a-draft-is-private', b = 'list/the-command-needs-a-name';
  let p = readProject(featuresDir, { config: CONFIG });
  assert.deepEqual([p.root, p.rel, states(p), toPlay(p).map((s) => s.id)], [top, 'features', { [a]: 'new', [b]: 'new' }, [a, b]]);
  play(p, a);
  p = readProject(featuresDir, { config: CONFIG });
  assert.deepEqual([states(p), toPlay(p).map((s) => s.id), p.scenarios[0].status.diff], [{ [a]: 'played', [b]: 'new' }, [b], null]);
  // the file around it changes, and its name: still played, and the run is still its run
  write(path.join(featuresDir, 'list.feature'), feature({ about: 'Reworded.' }).replace('Scenario: A draft is private', 'Scenario: A draft is hidden'));
  p = readProject(featuresDir, { config: CONFIG });
  assert.deepEqual([p.scenarios[0].id, p.scenarios[0].status.state, p.scenarios[0].run.result.id, p.orphans], ['list/a-draft-is-hidden', 'played', a, []], 'a renamed scenario keeps its run');
  // a step changes: changed; the run of the earlier steps is still its run, and the steps that differ are said
  write(path.join(featuresDir, 'list.feature'), feature({ then: 'Then I see a draft card\n    And nobody else sees it' }));
  p = readProject(featuresDir, { config: CONFIG });
  assert.deepEqual([p.scenarios[0].status.state, p.scenarios[0].run.result.verdict, toPlay(p).length], ['changed', 'pass', 2]);
  assert.deepEqual(p.scenarios[0].status.diff.map((l) => l.t + l.text), [' Given the seeded data', ' Given I am logged in as user-1', ' When I send "/todo Release"', '-Then I see a card', '+Then I see a draft card', '+And nobody else sees it']);
  assert.deepEqual(stepsDiff(['a  b', 'c'], ['a b', 'd', 'c']).map((l) => l.t + l.text), [' a b', '+d', ' c'], 'white space does not count');
  // played again with the new steps: played; the earlier run stays in the store, owned by nobody listed
  play(p, a);
  p = readProject(featuresDir, { config: CONFIG });
  assert.deepEqual([p.scenarios[0].status.state, p.store.list().length, p.orphans.length], ['played', 2, 0]);
  // a scenario removed: its run is an earlier run of a scenario gone since
  write(path.join(featuresDir, 'list.feature'), 'Feature: F\n  Scenario: Another\n    Given x\n');
  p = readProject(featuresDir, { config: CONFIG });
  assert.deepEqual([states(p), p.orphans.map((o) => o.id)], [{ 'list/another': 'new' }, [a, a]]);
});

test('what the tester says of its last sync is shown as it is, and what it asked to be played again is to play', () => {
  const { top, featuresDir } = project();
  const a = 'list/a-draft-is-private', b = 'list/the-command-needs-a-name';
  play(readProject(featuresDir, { config: CONFIG }), a, { finished: '2026-12-10T10:00:00.000Z' });
  let p = readProject(featuresDir, { config: CONFIG });
  assert.deepEqual([p.sync, toPlay(p).map((s) => s.id)], [null, [b]]);
  write(path.join(top, '.verdict', 'synced.json'), JSON.stringify({ commit: 'abc', at: '2026-12-11T10:00:00.000Z', replay: { [a]: '2026-12-11T10:00:00.000Z', nope: 'x' } }));
  const report = { at: '2026-12-11T10:00:00.000Z', from: 'abc', to: 'def', summary: 'the list sorts', merged: [{ short: 'def', subject: 'ABC-3 sort', tickets: ['ABC-3'], merge: false }], changes: [], replay: [a] };
  write(path.join(top, '.verdict', 'sync', '2026-12-10T09-00-00', 'report.json'), JSON.stringify({ summary: 'an earlier one' }));
  write(path.join(top, '.verdict', 'sync', '2026-12-11T10-00-00', 'report.json'), JSON.stringify(report));
  p = readProject(featuresDir, { config: CONFIG });
  assert.deepEqual(p.sync, report, 'the newest report');
  assert.deepEqual([p.scenarios[0].status, toPlay(p).map((s) => s.id)], [{ state: 'played', replay: true, diff: null }, [a, b]], 'its steps hold, its code changed: played again');
  play(p, a, { finished: '2026-12-12T10:00:00.000Z' });
  assert.deepEqual(toPlay(readProject(featuresDir, { config: CONFIG })).map((s) => s.id), [b], 'played since it was asked');
});

test('the commands a tester calls: status, scenarios, runs begin and commit', () => {
  const { top } = project();
  const a = 'list/a-draft-is-private', b = 'list/the-command-needs-a-name';
  const st = verdict(top, 'status', '--json');
  assert.equal(st.status, 0, st.stderr);
  const j = JSON.parse(st.stdout);
  assert.deepEqual([j.root, j.toPlay, j.runs, j.scenarios[0].state], [top, [a, b], { store: 'file', where: '.verdict/runs' }, 'new']);
  assert.equal(verdict(top, 'status').status, 1, 'something is to play');
  const sc = JSON.parse(verdict(top, 'scenarios', '--json').stdout).scenarios[0];
  assert.deepEqual([sc.id, sc.state, sc.steps.length, sc.background.length, sc.play, sc.run], [a, 'new', 3, 1, { dir: '', id: a }, null]);
  const begun = verdict(top, 'runs', 'begin', a);
  assert.equal(begun.status, 0, begun.stderr);
  const dir = begun.stdout.trim();
  write(path.join(dir, 'result.json'), result(a, STEPS));
  assert.match(verdict(top, 'runs', 'commit', dir).stdout, /a-draft-is-private: pass, kept as [0-9a-f]{16}/);
  assert.equal(verdict(top, 'runs', 'begin', 'nope').status, 2);
  assert.deepEqual(JSON.parse(verdict(top, 'scenarios', '--to-play', '--json').stdout).scenarios.map((s) => s.id), [b]);
  const kept = JSON.parse(verdict(top, 'runs', '--json').stdout);
  assert.deepEqual([kept.length, kept[0].id, kept[0].verdict], [1, a, 'pass']);
  assert.match(verdict(top, 'status').stdout, /2 scenarios: 1 played, 0 changed since their run, 1 new/);
  assert.equal(verdict(top, 'synced').status, 2, 'the sync point is the tester\'s');
});

test('the notes as a brief: what is wrong, where, what the tester saw; an accepted note played again is to verify', () => {
  const { featuresDir } = project();
  const a = 'list/a-draft-is-private';
  let p = readProject(featuresDir, { config: CONFIG });
  play(p, a, { finished: '2026-12-10T10:00:00.000Z' });
  p = readProject(featuresDir, { config: CONFIG });
  const note = (more) => ({ id: 'n1', reviewer: 'me', scenario: a, feature: 'list.feature', step: 4, step_text: 'Then I see a card', person: 'user-1', action: null, x: 10, y: 20, target: 'app', state: 'accepted', checksum: p.scenarios[0].checksum, note: 'The card has no name.', created_at: '2026-12-11T10:00:00.000Z', updated_at: '2026-12-11T10:00:00.000Z', ...more });
  const text = exportNotes([note({}), note({ id: 'n2', state: 'open', note: 'open one' })], p, { pictureOf: (id) => (id === 'n1' ? '/x/n1.png' : null) });
  for (const part of ['# 1 note from the review', '## features/list.feature', '### A draft is private (features/list.feature:9)', 'What is wrong: **app**', 'Step 04: Then I see a card', 'The tester there (pass): saw 4', '/x/n1.png (the point at 10% across, 20% down)', '> The card has no name.', 'note n1']) assert.ok(text.includes(part), part + '\n' + text);
  assert.ok(!text.includes('open one'));
  assert.equal(exportNotes([note({ state: 'open' })], p), 'No accepted notes.');
  // by tag: the brief of one change, and a brief for each
  const other = note({ id: 'n3', scenario: 'list/the-command-needs-a-name', step: null, note: 'no hint' });
  assert.ok(text.includes('- Tags: @list @core'));
  const ofCore = exportNotes([note({}), other], p, { tag: 'core' });
  assert.ok(ofCore.startsWith('# 1 note from the review of the scenarios tagged @core (accepted)') && !ofCore.includes('no hint'));
  assert.equal(exportNotes([note({}), other], p, { tag: '@PROJ-*' }), 'No accepted notes on the scenarios tagged @PROJ-*.');
  const each = exportNotes([note({}), other], p, { by: 'co*' });
  assert.deepEqual(each.split('\n').filter((l) => l.startsWith('## ')), ['## @core', '## no tag like @co*']);
  assert.ok(each.indexOf('### A draft is private (features/list.feature:9)') < each.indexOf('## no tag like') && each.indexOf('no hint') > each.indexOf('## no tag like'));
  assert.deepEqual(JSON.parse(exportNotes([note({}), other], p, { json: true, tag: 'list' })).map((r) => r.tags), [['list', 'core'], ['list']]);
  play(p, a, { finished: '2026-12-12T10:00:00.000Z' });
  p = readProject(featuresDir, { config: CONFIG });
  assert.deepEqual(JSON.parse(exportNotes([note({})], p, { state: 'all', json: true })).map((r) => [r.state, r.target, r.line, r.stale]), [['verify', 'app', 9, false]]);
  assert.equal(exportNotes([note({})], p), 'No accepted notes.');
});

test('view features: every scenario with its state and its run, a file whole, a run\'s files by its key, and no tester unless one is set', async () => {
  const { top, featuresDir } = project();
  const a = 'list/a-draft-is-private';
  const run = play(readProject(featuresDir, { config: CONFIG }), a);
  write(path.join(run.dir, 'steps', '04.png'), 'png-bytes');
  write(path.join(featuresDir, 'list.feature'), feature({ then: 'Then I see a draft card' }));
  const asked = 4900 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, [cli, 'view', 'features', '--port', String(asked), '--no-app'], { cwd: top, env: ENV });
  let out = '';
  child.stdout.on('data', (c) => { out += c; }); child.stderr.on('data', (c) => { out += c; });
  try {
    const port = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('the server did not start: ' + out)), 8000);
      child.stdout.on('data', () => { const m = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(out); if (m) { clearTimeout(t); resolve(m[1]); } });
    });
    const get = async (p, init) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, init); return { status: r.status, body: await (r.headers.get('content-type')?.includes('json') ? r.json() : r.text()) }; };
    const f = (await get('/api/features')).body;
    assert.deepEqual([f.files, f.sync, f.runs.where, 'range' in f], [['list.feature'], null, '.verdict/runs', false]);
    const s = f.scenarios[0];
    assert.deepEqual([s.id, s.status.state, s.result.key, s.result.verdict, s.status.diff.filter((l) => l.t !== ' ').map((l) => l.t + l.text)], [a, 'changed', run.key, 'pass', ['-Then I see a card', '+Then I see a draft card']], 'its steps changed: the run of the earlier ones is shown, and what differs');
    assert.equal(f.scenarios[1].status.state, 'new');
    assert.equal((await get(`/runs/${run.key}/steps/04.png`)).body, 'png-bytes');
    assert.equal((await get(`/runs/${run.key}/result.json`)).status, 404, 'only a run\'s pictures, traces and videos');
    assert.equal((await get('/runs/nope/steps/04.png')).status, 404);
    const file = (await get('/api/features/file?file=list.feature')).body;
    assert.deepEqual([file.lines[1], file.lines[s.line - 1].trim()], ['Feature: A list', 'Scenario: A draft is private']);
    assert.equal((await get('/api/features/file?file=../x')).status, 404);
    assert.equal((await get('/api/features/play', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'nope' }) })).status, 404, 'the runner is asked only for scenarios there are');
    const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const made = (await get('/api/notes/features', json('POST', { scenario: a, feature: 'list.feature', step: 4, step_text: 'Then I see a card', note: 'wrong', target: 'scenario', checksum: s.checksum, frame: `/runs/${run.key}/steps/04.png?v=1` }))).body;
    assert.deepEqual([made.target, made.state, made.checksum, made.picture], ['scenario', 'open', s.checksum, true]);
    assert.equal((await get(`/api/features/notes/picture?id=${made.id}`)).body, 'png-bytes', 'the picture it was written on is kept with it');
    assert.equal((await get(`/api/notes/features/${made.id}`, json('PATCH', { state: 'accepted' }))).body.state, 'accepted');
    assert.match((await get('/api/features/notes/export')).body.text, /What is wrong: \*\*scenario\*\*[\s\S]*> wrong/);
    assert.ok(fs.existsSync(path.join(top, '.verdict', 'notes.json')), 'the notes are the project\'s: .verdict/notes.json');
  } finally { child.kill(); }
});

// ---- a shared runs store ----
import { fakeStorage } from './fake-storage.mjs';
import { slimTrace, traceModel, writeZip } from '../server/trace.mjs';

/** A trace's zip as Playwright leaves it: the events (two of them DOM snapshots), the network log, the film's frames, and the page's own files. */
function traceZip() {
  const events = [
    { type: 'context-options', monotonicTime: 0, wallTime: 1000, options: { viewport: { width: 800, height: 600 } } },
    { type: 'before', callId: 'g', class: 'Tracing', method: 'tracingGroup', title: '01 · Given x', startTime: 10 },
    { type: 'screencast-frame', file: 'screencast/f0.jpeg', width: 800, height: 600, timestamp: 12 },
    { type: 'screencast-frame', file: 'screencast/between.jpeg', width: 800, height: 600, timestamp: 14 },
    { type: 'before', callId: 'c', parentId: 'g', class: 'Page', method: 'click', params: { selector: 'internal:role=button[name="Save"i]' }, startTime: 20 },
    { type: 'frame-snapshot', snapshot: { callId: 'c', html: 'x'.repeat(5000) } },
    { type: 'after', callId: 'c', endTime: 30 },
    { type: 'screencast-frame', file: 'screencast/f1.jpeg', width: 800, height: 600, timestamp: 35 },
    { type: 'frame-snapshot', snapshot: { callId: 'c', html: 'y'.repeat(5000) } },
    { type: 'after', callId: 'g', endTime: 40 },
  ].map((e) => JSON.stringify(e)).join('\n');
  return writeZip([
    { name: 'trace.trace', bytes: Buffer.from(events) }, { name: 'trace.network', bytes: Buffer.from('') },
    { name: 'screencast/f0.jpeg', bytes: Buffer.from('first') }, { name: 'screencast/between.jpeg', bytes: Buffer.from('never shown') },
    { name: 'screencast/f1.jpeg', bytes: Buffer.from('jpeg-bytes') },
    { name: 'resources/app.js', bytes: Buffer.from('z'.repeat(20000)) }, { name: 'resources/page.html', bytes: Buffer.from('<html>') },
  ]);
}

test('a trace slimmed to what the player shows: the same steps and actions, one frame a step, without the page\'s files and its snapshots', () => {
  const dir = tmp();
  const full = path.join(dir, 'full.zip'), slim = path.join(dir, 'slim.zip');
  fs.writeFileSync(full, traceZip());
  fs.writeFileSync(slim, slimTrace(full));
  const a = traceModel(full), b = traceModel(slim);
  assert.deepEqual({ ...b, frames: null }, { ...a, frames: null }, 'the same steps, actions, requests and console');
  assert.deepEqual([a.frames.map((f) => f.src), b.frames.map((f) => f.src)], [['screencast/f0.jpeg', 'screencast/between.jpeg', 'screencast/f1.jpeg'], ['screencast/f1.jpeg']], 'one frame a step: how the page was when it ended');
  assert.deepEqual(traceModel(slim).steps.map((s) => [s.n, s.actions.map((a) => a.title)]), [[1, ['Click button "Save"']]]);
  const names = spawnSync('unzip', ['-Z1', slim], { encoding: 'utf8' }).stdout.trim().split('\n').sort();
  assert.deepEqual(names, ['screencast/f1.jpeg', 'trace.network', 'trace.trace']);
  assert.ok(!spawnSync('unzip', ['-p', slim, 'trace.trace'], { encoding: 'utf8' }).stdout.includes('frame-snapshot'));
  assert.equal(spawnSync('unzip', ['-p', slim, 'screencast/f1.jpeg'], { encoding: 'utf8' }).stdout, 'jpeg-bytes');
  assert.equal(spawnSync('unzip', ['-tq', slim]).status, 0, 'a zip any tool reads');
  assert.ok(fs.statSync(full).size === traceZip().length && fs.statSync(slim).size < fs.statSync(full).size, 'the trace itself is left as it is');
});

test('a shared runs store: a run played on one machine is listed on another, and its files come when they are asked for', async () => {
  const fake = await fakeStorage();
  try {
    const shared = { ...CONFIG, runsStore: 'supabase', supabaseUrl: fake.url, supabaseKey: fake.key, runsProject: 'todo' };
    const a = 'list/a-draft-is-private';
    // machine one: plays, and sends what the viewer shows (the trace slimmed, the video not at all)
    const one = project();
    let p = readProject(one.featuresDir, { config: shared });
    assert.deepEqual([p.store.kind, p.store.where], ['supabase', 'Supabase Storage, bucket verdict-runs, todo']);
    // without RUNS_PROJECT: under the repository's name, and below it the project's place in the repository
    const named = (root, featuresDir) => createRunsStore({ ...shared, runsProject: '' }, { root, featuresDir }).project;
    const repo = tmp(); fs.mkdirSync(path.join(repo, '.git')); fs.mkdirSync(path.join(repo, 'runs', 'build-7', 'features'), { recursive: true });
    assert.deepEqual([named(repo, path.join(repo, 'features')), named(path.join(repo, 'runs', 'build-7'), path.join(repo, 'runs', 'build-7', 'features'))], [path.basename(repo), `${path.basename(repo)}/runs/build-7`]);
    assert.throws(() => createRunsStore({ ...shared, runsProject: '../x' }, { root: repo, featuresDir: repo }), /the project's folder in the shared store/);
    const run = play(p, a, { finished: '2026-12-10T10:00:00.000Z' });
    write(path.join(run.dir, 'steps', '04.png'), 'png-bytes');
    write(path.join(run.dir, 'agent.log'), 'the log');
    fs.mkdirSync(path.join(run.dir, 'trace')); fs.writeFileSync(path.join(run.dir, 'trace', 'user-1.zip'), traceZip());
    write(path.join(run.dir, 'video', 'user-1.webm'), 'a video');
    await p.store.objects.ready();
    const sent = await p.store.push(run);
    assert.deepEqual([sent.sent, sent.files], [true, 4]);
    assert.deepEqual([...fake.objects.keys()].sort(), ['agent.log', 'result.json', 'steps/04.png', 'trace/user-1.zip'].map((f) => `verdict-runs/todo/runs/${run.checksum}/${f}`).concat(`verdict-runs/todo/index/${run.checksum}.json`).sort());
    assert.ok(fake.objects.get(`verdict-runs/todo/runs/${run.checksum}/trace/user-1.zip`).bytes.length < traceZip().length, 'slimmed');
    assert.deepEqual(await p.store.push(run), { sent: false, why: 'it is there already' });

    // machine two: the same feature files, nothing played
    const two = project();
    const store = createRunsStore(shared, { root: two.top, featuresDir: two.featuresDir });
    assert.equal(readProject(two.featuresDir, { config: shared, store }).scenarios[0].status.state, 'new');
    assert.equal(await store.refresh(), 1);
    p = readProject(two.featuresDir, { config: shared, store });
    const s = p.scenarios[0];
    assert.deepEqual([s.status.state, s.run.result.verdict, toPlay(p).map((x) => x.id)], ['played', 'pass', ['list/the-command-needs-a-name']], 'played, by someone else');
    assert.deepEqual([store.files(s.run, 'trace', '.zip'), store.files(s.run, 'steps', '.png'), store.files(s.run, 'video', '.webm')], [['user-1.zip'], ['04.png'], []]);
    assert.equal(fs.existsSync(path.join(s.run.dir, 'trace', 'user-1.zip')), false, 'not brought until asked for');
    fake.asked.get.length = 0;
    const [z1, z2] = await Promise.all([store.fetch(s.run, 'trace/user-1.zip'), store.fetch(s.run, 'trace/user-1.zip')]);
    assert.deepEqual([z1 === z2, fake.asked.get.length, traceModel(z1).steps.length], [true, 1, 1], 'asked for twice at once, brought once');
    assert.equal(fs.readFileSync(await store.fetch(s.run, 'steps/04.png'), 'utf8'), 'png-bytes');
    await store.fetch(s.run, 'steps/04.png');
    assert.equal(fake.asked.get.length, 2, 'and not again');
    assert.equal(fs.existsSync(await store.fetch(s.run, 'steps/99.png')), false);
    assert.equal(await store.refresh(), 0, 'nothing new');
    assert.deepEqual(await store.push(s.run), { sent: false, why: 'it is a run from the shared place, not all of it is here' }, 'a run that came from there is not sent back half');

    // machine two plays it again, later: its run goes up in place of the first, and machine one takes it
    const later = play(p, a, { finished: '2026-12-12T10:00:00.000Z', verdict: 'fail' });
    assert.equal((await store.push(later)).sent, true);
    assert.equal(fake.objects.has(`verdict-runs/todo/runs/${run.checksum}/trace/user-1.zip`), false, 'the earlier run\'s files that the later one has not are gone');
    const first = createRunsStore(shared, { root: one.top, featuresDir: one.featuresDir });
    assert.equal(await first.refresh(), 1);
    p = readProject(one.featuresDir, { config: shared, store: first });
    assert.deepEqual([p.scenarios[0].run.result.verdict, first.files(p.scenarios[0].run, 'trace', '.zip')], ['fail', []]);
    // the place cannot be reached: said, and the runs here are still shown
    const off = createRunsStore({ ...shared, supabaseUrl: 'http://127.0.0.1:9' }, { root: one.top, featuresDir: one.featuresDir });
    await assert.rejects(off.refresh(), /Supabase Storage cannot be reached/);
    assert.equal(readProject(one.featuresDir, { config: shared, store: off }).scenarios[0].status.state, 'played');
  } finally { fake.close(); }
});

test('the commands on a shared store: a committed run is sent, push sends what is not there, pull brings the files', async () => {
  const fake = await fakeStorage();
  try {
    const env = { ...ENV, RUNS_STORE: 'supabase', SUPABASE_URL: fake.url, SUPABASE_SERVICE_KEY: fake.key, RUNS_PROJECT: 'todo', NOTES_STORE: 'file' };
    const run = (cwd, ...args) => new Promise((resolve) => { const c = spawn(process.execPath, [cli, ...args], { cwd, env }); let stdout = '', stderr = ''; c.stdout.on('data', (d) => { stdout += d; }); c.stderr.on('data', (d) => { stderr += d; }); c.on('close', (status) => resolve({ status, stdout, stderr })); });
    const a = 'list/a-draft-is-private', b = 'list/the-command-needs-a-name';
    const one = project(), two = project();
    // beside the feature files, as before there was a store: push sends it from where it is
    write(path.join(one.featuresDir, 'list', 'the-command-needs-a-name', 'result.json'), result(b, ['Given the seeded data', 'When I send "/todo"', 'Then I see a hint:\n| a | b |']));
    const dry = await run(one.top, 'runs', 'push', '--dry-run');
    assert.match(dry.stdout, /1 runs would take 0\.0 MB in Supabase Storage, bucket verdict-runs, todo/);
    assert.equal(fake.objects.size, 0);
    assert.match((await run(one.top, 'runs', 'push')).stdout, /1 of 1 runs sent/);
    const dir = (await run(one.top, 'runs', 'begin', a)).stdout.trim();
    write(path.join(dir, 'result.json'), result(a, STEPS));
    write(path.join(dir, 'steps', '04.png'), 'png-bytes');
    const kept = await run(one.top, 'runs', 'commit', dir);
    assert.match(kept.stdout, /kept as [0-9a-f]{16}\nsent to Supabase Storage, bucket verdict-runs, todo: 2 files/, kept.stderr);
    assert.match((await run(one.top, 'runs', 'push')).stdout, /0 of 2 runs sent/);
    // the other machine: both are played, with nothing done there
    const st = JSON.parse((await run(two.top, 'status', '--json')).stdout);
    assert.deepEqual([st.toPlay, st.scenarios.map((s) => s.state)], [[], ['played', 'played']]);
    assert.match((await run(two.top, 'runs', 'pull')).stdout, /1 file brought/);
    assert.match((await run(two.top, 'runs', 'pull')).stdout, /0 files brought/);
    const file = await run(two.top, 'runs', 'push');
    assert.match(file.stdout, /0 of 2 runs sent/);
    assert.match(verdict(project().top, 'runs', 'push').stderr, /runs push is for a shared store: RUNS_STORE=supabase in \.env \(this one is file\)/);
  } finally { fake.close(); }
});
