#!/usr/bin/env node
// The one command (package.json "bin"). Everything is about the folder it is run in. Two parts, kept apart:
//   the viewer (server/, src/)   view, status, scenarios, runs, notes: shows what there is, starts no agent
//   the runner (runner/)         run: an agent plays scenarios in real browsers and leaves their runs
import path from 'node:path';
import { parseArgs } from '../server/args.mjs';
import { DEFAULT_PORT, NAME, readConfig, ROOT, usageError, VERSION } from '../server/config.mjs';

const usage = (RUN_HELP) => `${NAME} — see a project's feature files and the runs of their scenarios, pin notes on what you see, and play
the scenarios. Two parts: the viewer shows and starts no agent; the runner is an agent in real browsers.

The viewer
  ${NAME} view [--port <n>]                 the feature files, their runs, your notes
  ${NAME} status [--json]                   which scenarios are to play
  ${NAME} scenarios [--to-play] [--json]    every scenario with its words, its checksum and its state
  ${NAME} runs [--json] | runs begin <scenario id> | runs commit <folder> | runs adopt | runs slim [--dry-run]
  ${NAME} runs push [--dry-run] [--force] | runs pull
  ${NAME} notes export [--state <state>] [--tag <tag>] [--by <tags>] [--json]
  ${NAME} view features | view ui | view code    one of the three views alone (view ui, view code: see the README)

The runner
  ${NAME} run                               plays every scenario
  ${NAME} run <folder>                      every scenario of the feature files in that folder
  ${NAME} run <file>.feature                that file's scenarios
  ${NAME} run <file>.feature:<line>         the one scenario that line is in
  ${NAME} run … --headed                    with the browsers in windows on this screen (headless by default)
  ${NAME} run … [--to-play] [--tag <tag>] [--env <name> | --url <address>] [--parallel <n>] [--model <model>] [--video] [--dry-run]

  ${NAME} --help | --version

view
  Serves the viewer on http://127.0.0.1:${DEFAULT_PORT}/. Run it in a project (or a folder of feature files):
  every .feature under it is listed, each scenario as new (never played), changed (played, but with other
  steps: what differs is shown) or played (with its verdict). Filters: to play, played today, with notes.
  A feature file opens whole. Notes are pinned on a run's pictures. The report of the tester's last sync
  (what was merged, what it did to the scenarios) is shown beside them.
  --port <n>          another port (or set PORT)

status
  Every scenario: new, changed since its run, or played; and how many are to play (new, changed, or asked
  to be played again by a sync). Exit 1 when some are.

runs
  A run is what a tester left of one scenario: result.json, steps/, trace/, video/, agent.log. It is kept under
  the checksum of the scenario's steps as they were played (Background and Examples included; white space,
  the scenario's name and the rest of the file do not count), so a run is out of date only when those steps
  change, and a scenario renamed keeps its run.
  Where: RUNS_STORE in .env.
    file (the default)  <project>/.verdict/runs/, or RUNS_DIR: this machine only
    supabase            that folder, and a bucket of a Supabase project everyone shares: SUPABASE_URL and
                        SUPABASE_SERVICE_KEY (the notes adapter's), RUNS_BUCKET (default verdict-runs),
                        RUNS_PROJECT, the folder the runs go under (default: the repository's name). Shared of a run is what the viewer
                        shows: its result, its log, the step frames and each trace slimmed to what the player
                        reads (no page files, no DOM snapshots, one screenshot a step); never videos.
  runs begin <id>     an empty folder for a tester to leave a run in, stamped with the checksum
  runs commit <dir>   that folder, finished, takes its place in the store
  runs adopt          moves the runs left beside the feature files (<feature>/<scenario>/) into the store
  A run is kept slim: what the viewer shows and no more. Each trace keeps its actions, requests, console and
  one frame a step, without the page's own files and DOM snapshots (most of a trace's size, and all that
  Playwright's own trace viewer adds); the log loses the pictures inside it. RUNS_KEEP=all keeps a run whole.
  runs slim           cuts the runs already on this machine the same way, and drops their videos
    --dry-run         changes nothing: says what each run would come to
    --keep-video      leaves the videos
  runs push           a shared store: sends the runs of this machine that are not there yet (a committed run is
                      sent by itself); --dry-run says how much it would take, --force sends them again
  runs pull           a shared store: brings every file of the runs others left; the viewer and the commands
                      learn of those runs by themselves, and the viewer brings a run's files when it is opened

notes
  Where notes are kept is chosen in a .env: this folder's, or the nearest one above it:
    NOTES_STORE=supabase|file   unset: supabase when SUPABASE_URL and SUPABASE_SERVICE_KEY are both set, else file
    NOTES_REVIEWER=<name>       whose notes they are (default: reviewer)
  A note on a scenario says what is wrong (the app, the scenario or the tester) and what was decided of it
  (open, accepted, rejected, closed); an accepted note whose scenario was played again is to verify.
  notes export        the notes as a brief for whoever fixes them (a coding agent, a ticket), each with its
                      scenario, step, what the tester saw and the picture it was written on
    --state <state>   accepted (default), open, rejected, closed, verify, or all
    --tag <tag>       only the notes of the scenarios with this tag: the brief of one change, when its
                      scenarios carry its ticket (@PROJ-12). * stands for anything: --tag 'PROJ-*'
    --by <tags>       a section for each tag like this in place of one for each file: --by 'PROJ-*' is a
                      brief for each ticket
    --json            as JSON
  notes push | pull   the notes on pictures (view ui), between ./notes.json and the table ui_notes

run (the runner)
${RUN_HELP}
  The agent runs on a harness (runner/harness/README.md): Claude Code by default, VERDICT_HARNESS for another.
  The project's own settings are in its .verdict/ folder: app.md, environments.json, .env.<environment>
  (secrets, never in git), .env.harness. VERDICT_VIEWPORT=<width>x<height> is the browsers' window (1280x720).
  The viewer's Run buttons start this command; what the agents say goes to the terminal the viewer runs in.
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

async function notesExport(args) {
  const { options } = parseArgs(args, { '--state': true, '--tag': true, '--by': true, '--json': false });
  const fs = await import('node:fs');
  const { resolveFeaturesDir } = await import('../server/features.mjs');
  const { featureNotesPath, readProject } = await import('../server/status.mjs');
  const { createNotesStore } = await import('../server/notes/index.mjs');
  const { FEATURES } = await import('../server/notes/model.mjs');
  const { exportNotes } = await import('../server/notes/export.mjs');
  const { describeFolder } = await import('../server/folder.mjs');
  const dir = resolveFeaturesDir(process.cwd());
  if (!dir) throw usageError(`no feature files in ${process.cwd()} nor anywhere under it`);
  const file = featureNotesPath(dir);
  const store = createNotesStore(readConfig(), describeFolder(dir), { model: FEATURES, file });
  const pictures = path.join(path.dirname(file), 'note-pictures');
  const pictureOf = (id) => ['.png', '.jpeg'].map((e) => path.join(pictures, id + e)).find((f) => fs.existsSync(f)) ?? null;
  console.log(exportNotes(await store.list(), readProject(dir), { state: options.state || 'accepted', tag: options.tag || '', by: options.by || '', json: !!options.json, pictureOf }));
}

async function notes(args) {
  if (args[0] === 'export') return notesExport(args.slice(1));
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
  import('../runner/run.mjs').then((m) => console.log(usage(m.RUN_HELP)), failed);
} else if (command === '--version' || command === '-v') {
  console.log(VERSION);
} else if (command === 'status' || command === 'scenarios') {
  import('../server/status.mjs').then((m) => m.statusCommand(all.slice(1), process.cwd(), { scenarios: command === 'scenarios' })).then((code) => { process.exitCode = code ?? 0; }, failed);
} else if (command === 'run') {
  import('../runner/run.mjs').then((m) => m.run(all.slice(1))).then((code) => { process.exitCode = code ?? 0; }, failed);
} else if (command === 'runs') {
  import('../server/status.mjs').then((m) => m.runsCommand(all.slice(1))).then((code) => { process.exitCode = code ?? 0; }, failed);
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
} else if (command === 'import') {
  fail(`import takes: ui-review <folder>`);
} else {
  fail(`no command "${command}" (view, run, status, scenarios, runs, notes export)`);
}
