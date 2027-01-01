// run [<feature | scenario>…]: plays scenarios against the running app and leaves a run of each.
// Which scenarios there are, their steps and the checksum a run is kept under come from verdict
// (`verdict scenarios --json`); the run is left in the folder `verdict runs begin` gives and handed over with
// `verdict runs commit`, so the viewer and the tester cannot disagree about what a run is a run of.
// One tester agent per scenario, a few at a time, each with a browser per person (Playwright's MCP server,
// recording a trace with a group per step). A run: result.json, steps/<n>.png, trace/<person>.zip, agent.log.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, wholeNumber } from '../server/args.mjs';
import { NAME, ROOT, setting, usageError } from '../server/config.mjs';
import { describeFolder, readSettings, SETTINGS, writeSettings } from '../server/folder.mjs';
import { chooseScenarios, peopleOf, readFeaturesApp, readRepoApp, stepText } from './scenarios.mjs';
import { fill, RUNNER, verdict, verdictJson } from './verdict.mjs';
import { allowOf, checkoutState, commandLine, defaultModel, harnessCheck, harnessOf, login, runAgent } from './agent.mjs';
import { MCP_CLI, peopleBrowsers } from './browser.mjs';
import { blockedBy, chooseEnvironment, ENV_FILE, findEnvironments, guardScenarios, withTokens } from '../server/environments.mjs';
import { parseDotenv, readSecrets, redactFile, redactions, redactTree, secretFiles, SECRET } from '../server/secrets.mjs';

export const DEFAULT_PARALLEL = 3;
const CAPABILITIES = ['read', 'write', 'shell'];

export const RUN_HELP = `  Plays scenarios of the feature files against the running app and leaves a run of each, kept by verdict.
  Run it where you would run verdict view: in the repository, or in the folder of an app.md. That app.md
  says how to play (where, the people: a table of \`logins\`, how to set a scene up).
  Which scenarios is said by where they are, as a path from the folder you are in:
  (nothing)               every scenario
  <folder>                every scenario of the feature files in that folder and below it
  <file>.feature          that file's scenarios
  <file>.feature:<line>   the one scenario that line is in
  --to-play           of those, only the ones with no run of their steps as they are (new or changed), and
                      the ones a sync asked to play again (\`verdict status\` lists them)
  --tag <tag>         only the scenarios with this tag (core, @open, …); may be given more than once
  --env <name>        the environment to play on, from ${ENV_FILE} in the features folder or above it: its
                      tokens ({{app}}, {{api}}…) fill app.md and the steps, and its guard decides which
                      scenarios may run, whether --confirm is needed and which origins the browsers may not
                      reach. Default: the one remembered in ./${SETTINGS}, else the file's "default".
  --confirm <name>    needed when the environment's guard says "confirm": its name, typed again
  --url <address>     where the app is running ({{app}}). Without ${ENV_FILE} it is remembered in
                      ./${SETTINGS}; with it, it overrides the environment's app for this run only.
  --parallel <n>      how many testers run at a time (default ${DEFAULT_PARALLEL})
  --model <model>     the model the testers run on (default: VERDICT_MODEL, else ${defaultModel({ DOTENV: 'off' })})
  --video             record a video of each person's browser too (the trace is always recorded)
  --headed            show each person's browser in a window while the tester plays (headless by default)
  --dry-run           print each tester's filled brief and exact command, check what is needed, run nothing
  One headless agent per scenario, with a browser per person of app.md, each recording a trace. A run is
  result.json (a verdict, and per step: pass, fail or not-played, a note, the time), steps/<n>.png (a frame
  per step), trace/<person>.zip (Playwright's trace) and agent.log. A scenario played again with the same
  steps replaces its run; after its steps changed, the earlier run is kept beside the new one.`;

/** The brief of one scenario. `out`: where it saves, relative to the features folder. */
export function briefFor(s, { url, app, out, browsers, code = '', tokens = { app: url }, env = '' }) {
  const t = (text) => withTokens(text, tokens, s.file, env);
  let n = 0;
  const line = (step, background) => `${String(++n).padStart(2, '0')}. ${stepText(step)}${background ? '   (background)' : ''}`;
  const steps = [
    ...(s.background.length ? ['Background:', ...s.background.map((st) => line(st, true)), ''] : []),
    `Scenario: ${s.name}`,
    ...s.steps.map((st) => line(st, false)),
  ].join('\n');
  return fill(path.join(RUNNER, 'briefs', 'features.md'), {
    id: s.id, url, out, file: s.file,
    code: code ? `- The build's code, to read (never to change): \`${code}\`` : '',
    tags: s.tags.length ? s.tags.map((t) => '@' + t).join(' ') : 'no tags',
    browsers: browsers.people.map(({ person, server }) => `  - ${person}: the tools of \`${server}\``).join('\n'),
    app: app.trim() || 'Nothing more was written about the app: the steps say what is needed.',
    feature: t([s.featureName, s.featureText].filter(Boolean).join('\n')),
    rule: s.rule ? t(`Rule: ${s.rule}\n${s.ruleText}`) : '',
    steps: t(steps),
  });
}

const stepCount = (s) => s.background.length + s.steps.length;

async function answers(url) {
  try { await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'manual' }); return true; } catch { return false; }
}

/** The trace files a browser left under its own folder: [{ dir, name }] for each <name>.trace. */
function tracesIn(dir) {
  const found = [];
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isDirectory()) walk(path.join(d, e.name));
      else if (e.name.endsWith('.trace')) found.push({ dir: d, name: e.name.slice(0, -'.trace'.length) });
    }
  };
  walk(dir);
  return found;
}

const MARK = { pass: '✓', fail: '✗', 'not-played': '○' };

/**
 * Writes each step's verdict into the trace: the group the tester opened for step 08, "08 · …", becomes
 * "✓ 08 · …" (✗ failed, ○ not played), so the trace viewer's action list says it too. The trace is JSON lines;
 * only the titles of those groups change.
 * @param {string} file a .trace file
 * @param {Array<{ n, status }>} steps what result.json says of the steps
 */
export function markTrace(file, steps) {
  const status = new Map(steps.map((s) => [Number(s.n), s.status]));
  const text = fs.readFileSync(file, 'utf8');
  const marked = text.replace(/"title":"(\d{2}) ·/g, (all, nn) => {
    const mark = MARK[status.get(Number(nn))];
    return mark ? `"title":"${mark} ${nn} ·` : all;
  });
  if (marked !== text) fs.writeFileSync(file, marked);
}

/** What a person does in a browser: the only actions a clean trace keeps (and the step groups around them). */
const PERSON_ACTIONS = new Set([
  'goto', 'reload', 'goBack', 'goForward', 'close',
  'click', 'dblclick', 'tap', 'hover', 'dragAndDrop',
  'fill', 'type', 'press', 'check', 'uncheck', 'setChecked', 'selectOption', 'setInputFiles',
  'keyboardPress', 'keyboardType', 'keyboardInsertText', 'mouseClick', 'mouseWheel',
]);

/**
 * A trace with only what a person does, inside the step groups: the tester's looking (screenshots, snapshots,
 * reads, waits), the MCP server's bookkeeping (title, console, errors) and the guard's aborted requests go.
 * Every kept action keeps its snapshots. VERDICT_TRACE=full keeps everything. Returns [kept, dropped].
 */
export function cleanTrace(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const drop = new Set();
  let kept = 0;
  for (const l of lines) {
    if (!l.includes('"type":"before"')) continue;
    let e; try { e = JSON.parse(l); } catch { continue; }
    if (e.type !== 'before') continue;
    if (e.class === 'Tracing' || PERSON_ACTIONS.has(e.method)) kept++; else drop.add(e.callId);
  }
  if (!drop.size) return [kept, 0];
  const out = lines.filter((l) => {
    const m = /"callId":"([^"]+)"/.exec(l);
    if (!m || !drop.has(m[1])) return true;
    return /"type":"frame-snapshot"/.test(l);   // a snapshot is harmless on its own
  });
  fs.writeFileSync(file, out.join('\n'));
  return [kept, drop.size];
}

/** After a tester: each person's trace at trace/<person>.zip (the form Playwright's trace viewer opens), their
 *  video, when one was recorded, at video/<person>.webm, the browsers' own files gone. */
function tidy(out, people, scrub = []) {
  // the values of the secrets out of everything the browsers left, before it is kept
  if (scrub.length) for (const { person } of people) redactTree(path.join(out, '.tmp', person), scrub);
  if (scrub.length) for (const f of ['result.json', 'agent.log']) if (fs.existsSync(path.join(out, f))) redactFile(path.join(out, f), scrub);
  // the pictures out of the log: each screenshot a browser returned is in it as base64, and the frames are kept as files
  const log = path.join(out, 'agent.log');
  if (fs.existsSync(log)) fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace(/"[A-Za-z0-9+/=]{2000,}"/g, '""'));
  for (const { person } of people) {
    const dir = path.join(out, 'video', person);
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.webm')).map((f) => path.join(dir, f)); } catch { continue; }
    files.sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
    files.forEach((f, i) => fs.renameSync(f, path.join(out, 'video', `${person}${i ? `-${i + 1}` : ''}.webm`)));
    fs.rmSync(dir, { recursive: true, force: true });
  }
  for (const { person } of people) {
    const traces = tracesIn(path.join(out, '.tmp', person));
    let steps = [];
    try { steps = JSON.parse(fs.readFileSync(path.join(out, 'result.json'), 'utf8')).steps ?? []; } catch { /* no verdicts to write */ }
    traces.forEach(({ dir, name }, i) => {
      if (steps.length) markTrace(path.join(dir, `${name}.trace`), steps);
      if (setting('VERDICT_TRACE') !== 'full') cleanTrace(path.join(dir, `${name}.trace`));
      fs.mkdirSync(path.join(out, 'trace'), { recursive: true });
      const zip = path.join(out, 'trace', `${person}${i ? `-${i + 1}` : ''}.zip`);
      // the trace, its network log, and the folders it points into (resources/, screencast/ — its film strip)
      const others = new Set(traces.filter((t) => t.dir === dir && t.name !== name).flatMap((t) => [`${t.name}.trace`, `${t.name}.network`]));
      const parts = fs.readdirSync(dir).filter((f) => !others.has(f));
      spawnSync('zip', ['-q', '-r', zip, ...parts], { cwd: dir });
    });
  }
  fs.rmSync(path.join(out, '.tmp'), { recursive: true, force: true });
}

/** What a tester left: its verdict and how many steps it says passed, or why there is none. */
function outcome(out) {
  let r;
  try { r = JSON.parse(fs.readFileSync(path.join(out, 'result.json'), 'utf8')); } catch { return { verdict: 'none', steps: [], frames: 0, traces: 0 }; }
  const steps = Array.isArray(r.steps) ? r.steps : [];
  const traces = fs.existsSync(path.join(out, 'trace')) ? fs.readdirSync(path.join(out, 'trace')).filter((f) => f.endsWith('.zip')).length : 0;
  const frames = fs.existsSync(path.join(out, 'steps')) ? fs.readdirSync(path.join(out, 'steps')).filter((f) => f.endsWith('.png')).length : 0;
  return { verdict: ['pass', 'fail', 'blocked'].includes(r.verdict) ? r.verdict : 'none', steps, frames, traces };
}

/** Adds what verdict knows (the environment) to a tester's result.json, when there is one. */
function stamp(file, facts) {
  try { const r = JSON.parse(fs.readFileSync(file, 'utf8')); fs.writeFileSync(file, JSON.stringify({ ...r, ...facts }, null, 2) + '\n'); } catch { /* no result: nothing to add to */ }
}

/** @returns {Promise<number>} the exit code */
export async function run(args, cwd = process.cwd()) {
  const spec = { '--url': true, '--env': true, '--confirm': true, '--parallel': true, '--model': true, '--dry-run': false, '--tag': true, '--video': false, '--headed': false, '--to-play': false };
  // --tag may be given more than once
  const tags = [];
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--tag') { if (args[i + 1] === undefined) throw usageError('--tag needs a value'); tags.push(args[++i]); } else rest.push(args[i]);
  }
  const { options, rest: picks } = parseArgs(rest, spec);
  const project = verdictJson(['scenarios'], cwd);
  const dir = project.features;
  const folder = describeFolder(dir);
  const dryRun = !!options['dry-run'];
  const parallel = options.parallel === undefined ? DEFAULT_PARALLEL : wholeNumber(options.parallel, '--parallel', 1, 16);
  const model = options.model || defaultModel();

  const all = project.scenarios;
  if (!all.length) throw usageError(`the feature files in ${dir} have no scenarios`);
  const { chosen: picked, unknown } = chooseScenarios(all, dir, cwd, picks, tags);
  if (unknown.length) throw usageError(`${unknown.map((u) => `"${u}"`).join(', ')}: no feature file, folder of feature files or scenario there. Name a path: a folder, <file>.feature, or <file>.feature:<line>`);
  if (!picked.length) throw usageError(`no scenario has the tag${tags.length > 1 ? 's' : ''} ${tags.join(', ')}`);
  const chosen = options['to-play'] ? picked.filter((s) => s.state !== 'played' || s.replay) : picked;
  if (!chosen.length) { console.log(`${NAME}: nothing to play: every scenario there has a run of its steps as they are`); return 0; }

  // where: an environment of .verdict/environments.json, when the repo has one; else --url, remembered
  const envs = findEnvironments(dir);
  if (options.env !== undefined && !envs) throw usageError(`--env needs ${ENV_FILE} in ${dir} or a folder above it`);
  if (options.confirm !== undefined && !envs) throw usageError(`--confirm is for an environment of ${ENV_FILE}`);
  const settings = readSettings(dir);
  const env = envs ? chooseEnvironment(envs, options.env ?? settings.env) : null;
  const remembered = env ? '' : settings.url;
  const url = (options.url ?? env?.tokens.app ?? remembered ?? '').replace(/\/+$/, '');
  if (!url) throw usageError(env ? `the environment "${env.name}" has no tokens.app in ${envs.file}: add it, or --url <address>` : `where is the app running? Nothing is remembered in ${path.join(dir, SETTINGS)} yet: add --url <address>`);
  if (!/^https?:\/\/[^\s/]+/.test(url)) throw usageError(`--url takes an address like http://localhost:8065, not "${url}"`);
  const tokens = { ...(env?.tokens ?? {}), app: url };

  // the guard, enforced here and in the browsers, not left to the tester
  let toPlay = chosen;
  if (env) {
    const why = blockedBy(env.guard, url);
    if (why) throw usageError(`the guard of "${env.name}" does not let the browsers open ${url}: ${why}`);
    if (env.guard.confirm && options.confirm !== env.name && !dryRun) throw usageError(`"${env.name}" is guarded: add --confirm ${env.name} to play on it`);
    const { run, held } = guardScenarios(env.guard, env.name, chosen);
    for (const h of held) console.error(`${NAME}: held back: ${h.id} (${h.why})`);
    if (!run.length) throw usageError(`the guard of "${env.name}" holds back every chosen scenario`);
    toPlay = run;
  }
  // remembered only once the guard let the run through
  if (!dryRun && (env ? env.name !== settings.env : url !== remembered)) {
    writeSettings(dir, env ? { env: env.name } : { url });
    console.error(`${NAME}: remembered in ${path.relative(cwd, path.join(dir, SETTINGS)) || SETTINGS}: ${env ? `the environment ${env.name}` : url}`);
  }

  const envNote = env ? [
    `This run plays on the environment **${env.name}**. Its addresses:`,
    ...Object.entries(tokens).map(([k, v]) => `- ${k}: ${v}`),
    ...(env.guard.block.length ? [`The browsers cannot reach ${env.guard.block.join(', ')}: a request there fails on purpose; say so in the step's note, never look for a way round it.`] : []),
    ...(env.guard.allow.length ? [`The browsers can reach only ${env.guard.allow.join(', ')}.`] : []),
    ...(env.notes ? ['', env.notes] : []),
  ].join('\n') : '';
  // the secrets: their names go to the tester, their values only to the proxy in front of the browsers
  const files = env ? secretFiles(envs.file, env.name) : [];
  // .verdict/.env.harness: the harness's own settings (LangSmith's, …), all handed to it, none offered to the tester
  const harnessFile = envs?.file ? path.join(path.dirname(envs.file), '.env.harness') : '';
  const harnessVars = harnessFile && fs.existsSync(harnessFile) ? parseDotenv(fs.readFileSync(harnessFile, 'utf8')) : {};
  const secretValues = readSecrets(files);
  const names = Object.keys(secretValues);
  const hc = env?.httpCredentials;
  const used = [hc?.username, hc?.password].filter(Boolean).flatMap((v) => [...v.matchAll(SECRET)].map((m) => m[1]));
  const missing = used.filter((k) => !(k in secretValues));
  if (missing.length) console.error(`${NAME}: no basic-auth login for the browser: ${missing.map((k) => '$' + k + '$').join(', ')} not in .verdict/.env${env ? ` or .verdict/.env.${env.name}` : ''}`);
  const hcGiven = hc && !missing.length ? hc : null;
  const pairs = hcGiven ? [[/\$([A-Z0-9_]+)\$/.exec(hc.username)?.[1], /\$([A-Z0-9_]+)\$/.exec(hc.password)?.[1]]].filter(([u, p]) => u && p) : [];
  const secrets = names.length ? { files, pairs } : null;
  const scrub = names.length ? redactions(secretValues, pairs) : [];
  const secretNote = names.length ? [
    `Secrets you can use, by name only: ${names.map((k) => '`$' + k + '$`').join(', ')}. Type the name itself, with its $ signs, where the value goes (a field, an address): the browser gets the value, you never do. A value the page shows back reaches you as its name (two names with the same value come back as the one you used last, so a page may show another name than you typed: that is not a mistake, do not retype it). Write the name exactly so, never escaped, split or joined from parts. Never try to learn a value, and never read .verdict/.env files.`,
    ...(hcGiven ? [`The browser logs in by itself where a site asks for basic auth${hc.origin ? ` (${withTokens(hc.origin, tokens, ENV_FILE, env.name)})` : ''}: just open the address.`] : []),
  ].join('\n') : '';
  const app = [envNote, secretNote, withTokens(readRepoApp(dir), tokens, '.verdict/app.md', env?.name), withTokens(readFeaturesApp(dir), tokens, 'app.md', env?.name)].filter((x) => x.trim()).join('\n\n');
  // the build's code, when the run has it: the tester may read it (where the build keeps a deadline), never change it
  const checkout = folder.runDir && fs.existsSync(path.join(folder.runDir, 'checkout', '.git')) ? path.join(folder.runDir, 'checkout') : null;
  const people = peopleOf(app);
  const who = login();
  const harness = harnessOf();
  const needs = (s) => [...new Set([s.featureText, ...s.background.map(stepText), ...s.steps.map(stepText)].join('\n').matchAll(SECRET))].map((m) => m[1]);
  const lacking = toPlay.map((s) => ({ s, gone: [...new Set(needs(s))].filter((k) => !(k in secretValues)) })).filter((x) => x.gone.length);
  for (const { s, gone } of lacking) console.error(`${NAME}: held back: ${s.id} (needs ${gone.map((k) => '$' + k + '$').join(', ')}: put ${gone.length > 1 ? 'them' : 'it'} in .verdict/.env${env ? `.${env.name}` : ''})`);
  toPlay = toPlay.filter((s) => !lacking.some((x) => x.s === s));
  if (!toPlay.length) throw usageError('every chosen scenario needs a secret that is not there (see "held back" above)');
  const network = env ? { blockedOrigins: env.guard.block, allowedOrigins: env.guard.allow } : null;
  // a run's folder: verdict gives it (stamped with the scenario's checksum and the commit); a dry run begins none
  const planned = (s) => path.join(project.root, project.runs.where, s.checksum);
  const testers = toPlay.map((s) => {
    const out = dryRun ? planned(s) : verdict(['runs', 'begin', s.id], dir).trim();
    const browsers = peopleBrowsers(out, people, process.env, { video: !!options.video, headed: !!options.headed, network, secrets, images: env?.images ?? '', httpCredentials: hcGiven ? { ...hcGiven, ...(hcGiven.origin ? { origin: withTokens(hc.origin, tokens, ENV_FILE, env.name) } : {}) } : null });
    return { s, out, browsers, log: path.join(out, 'agent.log'), brief: briefFor(s, { url, app, out: path.relative(dir, out), browsers, code: checkout ? path.relative(dir, checkout) : '', tokens, env: env?.name ?? '' }) };
  });
  // with LangSmith tracing on (VERDICT_LANGSMITH_AGENT), each tester's trace says what it played and where
  const agentOf = (t, mcp) => ({ harness, model, mcp, allow: allowOf(t.browsers.tools, CAPABILITIES), dirs: [t.out, ...(checkout ? [checkout] : [])], settings: harnessVars, trace: { verdict_scenario: t.s.id, verdict_environment: env?.name ?? '', verdict_app: url } });
  const checks = [
    ['the app answers', await answers(url), url],
    harnessCheck(harness, { ...harnessVars, ...process.env }),
    ['the browser (Playwright MCP) installed', fs.existsSync(MCP_CLI), `${MCP_CLI} — run npm install in ${ROOT}`],
  ];
  const ok = checks.every(([, good]) => good);

  if (dryRun) {
    console.log(`# ${NAME} run --dry-run: no tester is run, nothing is written.`);
    console.log(`\nFeatures: ${dir}\n${env ? `Environment: ${env.name} (${envs.file})${env.guard.confirm && options.confirm !== env.name ? ' — guarded: a real run needs --confirm ' + env.name : ''}\n` : ''}App: ${url}\nPeople: ${people.length ? people.join(', ') : 'none named in app.md: one browser'}`);
    console.log(`Testers: ${testers.length}, ${Math.min(parallel, testers.length)} at a time, on ${model}`);
    console.log(`Login: ${who ? `${who.name} from ${who.from}, on a profile of its own` : `as \`${harness.name}\` is logged in on this machine (no token in .env or the environment)`}`);
    for (const t of testers) {
      console.log(`\n## ${t.s.id} — ${stepCount(t.s)} steps${t.s.tags.length ? ` — ${t.s.tags.map((x) => '@' + x).join(' ')}` : ''}`);
      console.log(`\n### The brief\n\n${t.brief.trimEnd()}`);
      console.log(`\n### The command\n\n${commandLine({ ...agentOf(t, '<the browsers config below, in a file>'), cwd: dir, who, log: path.relative(dir, t.log) })}`);
      console.log(`\n### The browsers (${t.browsers.from})\n\n${JSON.stringify(t.browsers.config, null, 2)}`);
      if (t.browsers.playwright) for (const { person } of t.browsers.people) console.log(`\n${person}'s Playwright config:\n${JSON.stringify(t.browsers.playwright(person), null, 2)}`);
    }
    console.log('\n## The preconditions\n');
  }
  for (const [what, good, detail] of checks) if (dryRun || !good) (dryRun ? console.log : console.error)(`${good ? 'ok     ' : 'MISSING'}  ${what}: ${detail}`);
  if (!ok) { console.error(`${NAME}: not everything the testers need is there (see MISSING above)`); return 1; }
  if (dryRun) return 0;

  // the commit the app's code is at, when the feature files are in a repository: said with the run, for people
  const head = spawnSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const commitNow = head.status === 0 ? { commit: head.stdout.trim() } : {};
  const before = checkout ? checkoutState(checkout) : null;
  const children = new Set();
  // stopped (Ctrl+C, or the viewer's Stop): the agents end, their browsers close, and what they had begun is
  // dropped, so nothing half-played is kept or shown as still playing
  const stop = () => {
    for (const c of children) c.kill();
    for (const t of testers) { try { t.browsers.done(); } catch { /* not opened */ } if (path.basename(t.out).startsWith('.new-')) fs.rmSync(t.out, { recursive: true, force: true }); }
    console.error(`${NAME}: stopped; nothing of what was playing is kept`);
    process.exit(130);
  };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  console.error(`▸ ${testers.length} ${testers.length === 1 ? 'scenario' : 'scenarios'} on ${model}, ${Math.min(parallel, testers.length)} at a time; a scenario takes some minutes. What each tester says goes to its run's agent.log (${project.runs.where}/)`);

  const results = [];
  const queue = [...testers];
  const worker = async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      const started = Date.now();
      console.error(`▸ ${t.s.id}: started`);
      let code;
      try {
        fs.mkdirSync(path.join(t.out, 'steps'), { recursive: true });
        code = await runAgent({ ...agentOf(t, t.browsers.file()), cwd: dir, brief: t.brief, log: t.log, who, children });
      } catch (e) { code = `"${e.message}"`; } finally { t.browsers.done(); }
      tidy(t.out, t.browsers.people, scrub);
      stamp(path.join(t.out, 'result.json'), { ...(env ? { env: env.name } : {}), url, ...commitNow });
      const o = outcome(t.out);
      const passed = o.steps.filter((x) => x.status === 'pass').length;
      const minutes = ((Date.now() - started) / 60000).toFixed(1);
      // a tester that ended without a result: the last thing it said is usually why (a limit, a login)
      // the log's last line: plain text, or a harness's last JSON event (Claude Code's result) with its text
      const why = o.verdict === 'none' ? (() => { try { const last = fs.readFileSync(t.log, 'utf8').trim().split('\n').pop(); let text = last; try { const e = JSON.parse(last); text = typeof e.result === 'string' ? e.result : last; } catch {} return text.slice(0, 200); } catch { return ''; } })() : '';
      console.log(`${t.s.id}: ${o.verdict === 'none' ? 'no result.json' : o.verdict} — ${passed} of ${stepCount(t.s)} steps passed, ${o.frames} frames, ${o.traces} ${o.traces === 1 ? 'trace' : 'traces'} (${minutes} min${code ? `; ${harness.name} ended with ${code}, see agent.log of its run` : ''})${why ? `\n  ${why}` : ''}`);
      // the run takes its place in verdict's store (one without a result.json is dropped; its log is said above)
      try { verdict(['runs', 'commit', t.out], dir); } catch (e) { console.error(`${NAME}: ${t.s.id}: the run was not kept: ${e.message}`); }
      results.push({ s: t.s, verdict: o.verdict });
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, testers.length) }, worker));
  process.off('SIGINT', stop); process.off('SIGTERM', stop);

  const tally = (list) => ['pass', 'fail', 'blocked', 'none'].map((v) => [v, list.filter((r) => r.verdict === v).length]).filter(([, n]) => n).map(([v, n]) => `${n} ${v === 'none' ? 'without a result' : v}`).join(', ');
  console.log(`${results.length} ${results.length === 1 ? 'scenario' : 'scenarios'}: ${tally(results)}`);
  for (const tag of ['core', 'open']) {
    const some = results.filter((r) => r.s.tags.includes(tag));
    if (some.length && some.length < results.length) console.log(`  @${tag}: ${tally(some)}`);
  }
  if (before && checkoutState(checkout) !== before) console.error(`▸ the run's checkout changed meanwhile — look at git status in ${checkout}`);
  return results.every((r) => r.verdict === 'pass') ? 0 : 1;
}
