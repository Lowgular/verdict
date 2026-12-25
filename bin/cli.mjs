#!/usr/bin/env node
// The one command (package.json "bin"). Everything is about the folder it is run in:
//   <name> artifacts ui   makes the pictures (artifacts/)
//   <name> view ui        serves the viewer over them (server/)
//   <name> notes push|pull, <name> import ui-review   move notes and older pictures (server/notes/, server/old-layout.mjs)
import path from 'node:path';
import { ARTIFACTS_UI_HELP, artifactsUi } from '../artifacts/ui.mjs';
import { ARTIFACTS_FEATURES_HELP, artifactsFeatures } from '../artifacts/features.mjs';
import { FEATURES_SYNC_HELP } from '../artifacts/sync.mjs';
import { parseArgs } from '../server/args.mjs';
import { DEFAULT_PORT, NAME, readConfig, ROOT, usageError, VERSION } from '../server/config.mjs';

const usage = () => `${NAME} — review any change to an app the way you would, and keep your review so it can become a judge.
This first slice is the UI: it photographs an app in the states you describe, shows the pictures, and keeps
the notes you pin on them. Every command works on the folder you are in.

Usage:
  ${NAME} artifacts ui [--url <address>] [<screenshot id>…] [--parallel <n>] [--model <model>] [--dry-run]
  ${NAME} artifacts features [--url <address>] [<feature | scenario>…] [--tag <tag>] [--pending | --unplayed | --stale] [--parallel <n>] [--model <model>] [--dry-run]
  ${NAME} features status [--files]
  ${NAME} features sync [--from <ref>] [--to <ref>] [--model <model>] [--dry-run]
  ${NAME} view [--port <n>]
  ${NAME} view ui [--port <n>]
  ${NAME} view code [--port <n>] [--checkout <folder>] [--base <ref>]
  ${NAME} view features [--port <n>]
  ${NAME} init <source> | sync
  ${NAME} notes push [--from <file>] | notes pull
  ${NAME} import ui-review <folder>
  ${NAME} --help | --version

artifacts ui
${ARTIFACTS_UI_HELP}

artifacts features
${ARTIFACTS_FEATURES_HELP}

features status
  Every scenario: not played, fresh, or stale (its words, its app.md or a file it covers changed since its
  run), and the results whose scenario is gone. Exit 1 when something is to play or to clean up.

features sync
${FEATURES_SYNC_HELP}

view
  One window for a run's whole review, as an editor lays it out: the code (Explorer), the scenarios (Testing)
  and the screenshots (UI), each as view code, view features and view ui show it, switched in the activity bar.
  Run it in a run's tests folder, or anywhere in the run: it finds the screenshot folders (here, ./ui or the
  run's tests/ui), the feature files (here, tests/features or features) and the checkout with its tag start,
  and shows the ones there are.

view ui
  Serves the viewer on http://127.0.0.1:${DEFAULT_PORT}/ — the screenshots of this folder, a state at a time: the
  picture, its baseline beside it when <screenshot id>/baseline/<state>.png exists, and the notes pinned on them.
  --port <n>          another port (or set PORT)

view code
  Serves the code review on http://127.0.0.1:${DEFAULT_PORT}/ — the run's code as an editor shows it: every file of
  the checkout, the changed ones marked, each change as a diff from where the agent started. Select code (or
  click in it) on the agent's side and the selection snaps to the syntax node it means; a note goes on that node.
  Run it anywhere in a run: the run is the nearest folder with a run.json.
  --checkout <folder> the code (default: <run>/checkout)
  --base <ref>        what it is compared with (default: the tag start)
  Notes go to the table code_notes, or to <run>/code/notes.json (see notes, below).

view features
  Serves the feature review on http://127.0.0.1:${DEFAULT_PORT}/ — the feature files of the features folder (the
  one you are in, or its tests/features), their scenarios, and what each tester left: the verdict and the
  steps, each person's video, and Playwright's trace of every action: the report of what artifacts features left.

init <source>, sync
  The prompts and their baselines usually belong to a task, and each run works in a copy of them.
  init <source>       makes this folder that copy: the source's app.md, prompts and baselines (never pictures or
                      notes), and remembers the source in ./verdict.json
  sync                brings the source's prompts and baselines here again; what this folder made itself —
                      actual/, notes.json, its settings — is left alone
  A baseline made in the viewer ("Make it the baseline") is written to the source too, so every other copy
  gets it on its next sync.

notes
  Where notes are kept is chosen in a .env: this folder's, or the nearest one above it:
    NOTES_STORE=supabase|file   unset: supabase when SUPABASE_URL and SUPABASE_SERVICE_KEY are both set, else file
    NOTES_REVIEWER=<name>       whose notes they are (default: reviewer)
  file is ./notes.json; supabase is the table ui_notes (supabase/schema.sql).
  notes push          ./notes.json -> ui_notes: adds what is not there yet; the file is never touched
    --from <file>     an older notes.json (notes on "ui-review/built/<screen>__<state>.png") in its place
  notes pull          the ui_notes rows of this run -> ./notes.json

import ui-review <folder>
  Copies an older ui-review folder's pictures (built/<screen>__<state>.png, built-window/) into the screenshot
  folders here that have an index.md, as <screen>/actual/<state>.png and actual/window/. Nothing old is removed.

A run: the nearest folder at or above this one with a run.json. Its name, and that file's env, task, agent and
model, go on every note; without one, this folder's name does.
`;

function fail(message) {
  console.error(`${NAME}: ${message}`);
  console.error(`Try: ${NAME} --help`);
  process.exit(2);
}
const failed = (e) => { if (e.usage) fail(e.message); console.error(`${NAME}: ${e.message}`); process.exit(1); };

async function view(kind, args) {
  const { appBuilt, portOf, serve } = await import('../server/server.mjs');
  const spec = { '--port': true, '--no-app': false, ...(kind === 'code' || kind === 'all' ? { '--checkout': true, '--base': true } : {}) };
  const { options, rest } = parseArgs(args, spec);   // --no-app: the API alone (the tests)
  if (rest.length) throw usageError(`view${kind === 'all' ? '' : ' ' + kind} takes no folder: it shows the one you are in`);
  const port = portOf(options.port);
  if (!options['no-app'] && !appBuilt()) {
    console.error(`${NAME}: the app is not built yet. Run this once, then try again:\n  cd ${ROOT} && npm run build`);
    process.exit(1);
  }
  await serve({ view: kind, port, noApp: !!options['no-app'], checkout: options.checkout, base: options.base }).catch((e) => {
    if (e.code !== 'EADDRINUSE') throw e;
    console.error(`${NAME}: port ${port} is taken; choose another: ${NAME} view${kind === 'all' ? '' : ' ' + kind} --port ${port + 1}`);
    process.exit(1);
  });
}

async function notes(args) {
  const { options, rest } = parseArgs(args, { '--from': true });
  const [what, ...more] = rest;
  if (!['push', 'pull'].includes(what) || more.length || (what === 'pull' && options.from)) throw usageError('notes takes push [--from <file>] or pull');
  const config = readConfig();
  if (!(config.supabaseUrl && config.supabaseKey)) throw usageError(`notes ${what} needs SUPABASE_URL and SUPABASE_SERVICE_KEY (the environment, or a .env in this folder or above it)`);
  const { describeFolder } = await import('../server/folder.mjs');
  const { SupabaseNotesStore } = await import('../server/notes/supabase-store.mjs');
  const { pull, push } = await import('../server/notes/sync.mjs');
  const folder = describeFolder();
  const store = new SupabaseNotesStore({ url: config.supabaseUrl, key: config.supabaseKey, run: folder.run, facts: folder.facts, reviewer: config.reviewer });
  console.log(`notes ${what}: run ${folder.run}, reviewer ${config.reviewer}`);
  if (what === 'push') await push(store, folder.dir, { from: options.from && path.resolve(options.from) });
  else await pull(store, folder.dir);
}

async function initOrSync(command, args) {
  const { rememberSource, sourceOf, sync } = await import('../server/source.mjs');
  const fs = await import('node:fs');
  const dir = process.cwd();
  let source;
  if (command === 'init') {
    if (args.length !== 1) throw usageError('init takes the folder to copy the prompts from: init <source>');
    source = path.resolve(args[0]);
    if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) throw usageError(`no such folder: ${args[0]}`);
    if (source === dir) throw usageError('the source is this folder itself');
    rememberSource(dir, source);
  } else {
    if (args.length) throw usageError('sync takes nothing: the source is remembered in ./verdict.json');
    source = sourceOf(dir);
    if (!source) throw usageError('this folder has no source (or it is gone): say where the prompts come from with init <source>');
  }
  const r = sync(dir, source);
  console.log(`${command}: ${r.screens} screenshot folders from ${path.relative(dir, source)} — ${r.added} files added, ${r.changed} changed`);
}

async function importOld(args) {
  const { importUiReview } = await import('../server/old-layout.mjs');
  const r = importUiReview(process.cwd(), args[0]);
  console.log(`import ui-review: ${r.copied} pictures copied, ${r.there} already there, into ${r.screens.length} screenshot folders${r.screens.length ? ` (${r.screens.join(', ')})` : ''}`);
  if (r.skipped.length) console.log(`skipped, having no screenshot folder with an index.md here: ${r.skipped.join(', ')}`);
}

const [command, kind, ...args] = process.argv.slice(2);
const all = process.argv.slice(2);
if (!command || ['--help', '-h', 'help'].includes(command) || all.includes('--help') || all.includes('-h')) {
  console.log(usage());
} else if (command === '--version' || command === '-v') {
  console.log(VERSION);
} else if (command === 'artifacts' && kind === 'ui') {
  artifactsUi(args).then((code) => process.exit(code ?? 0), failed);
} else if (command === 'artifacts' && kind === 'features') {
  artifactsFeatures(args).then((code) => process.exit(code ?? 0), failed);
} else if (command === 'features' && kind === 'sync') {
  import('../artifacts/sync.mjs').then((m) => m.featuresSync(args)).then((code) => process.exit(code ?? 0), failed);
} else if (command === 'features' && kind === 'status') {
  import('../server/status.mjs').then((m) => m.featuresStatus(args)).then((code) => process.exit(code ?? 0), failed);
} else if (command === 'view' && (kind === 'ui' || kind === 'code' || kind === 'features')) {
  view(kind, args).catch(failed);
} else if (command === 'view' && (kind === undefined || kind.startsWith('--'))) {
  view('all', all.slice(1)).catch(failed);
} else if (command === 'init' || command === 'sync') {
  initOrSync(command, all.slice(1)).catch(failed);
} else if (command === 'notes') {
  notes(all.slice(1)).catch(failed);
} else if (command === 'import' && kind === 'ui-review' && args.length <= 1) {
  importOld(args).catch(failed);
} else if (command === 'view') {
  fail(`view takes nothing (everything there is) or a kind: ${NAME} view ui, ${NAME} view code, or ${NAME} view features`);
} else if (command === 'artifacts') {
  fail(`artifacts takes a kind: ${NAME} artifacts ui, or ${NAME} artifacts features`);
} else if (command === 'import') {
  fail(`import takes: ui-review <folder>`);
} else {
  fail(`no command "${command}" (artifacts ui, artifacts features, view ui, view code, notes push, notes pull, import ui-review)`);
}
