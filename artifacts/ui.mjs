// artifacts ui [--url <address>] [<screenshot id>…]: makes the pictures.
// The folder the command is run in is the prompts folder. One agent with a browser per screenshot folder, a
// few at a time, each told what briefs/ui.md says. Its pictures go into that folder's own actual/.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, wholeNumber } from '../server/args.mjs';
import { NAME, ROOT, usageError } from '../server/config.mjs';
import { describeFolder, readSettings, SETTINGS, writeSettings } from '../server/folder.mjs';
import { readAppNotes, readPrompts } from '../server/prompts.mjs';
import { allowOf, checkoutState, commandLine, defaultModel, harnessCheck, harnessOf, login, onPath, runAgent } from './agent.mjs';
import { browserFor } from './browser.mjs';

export const DEFAULT_PARALLEL = 3;
/** What the agent may use besides its browser. */
const CAPABILITIES = ['read', 'write', 'shell'];

export const ARTIFACTS_UI_HELP = `  Makes the pictures. The folder you are in is the prompts folder: every sub-folder with an index.md is
  a screenshot (its name is the screenshot id), and app.md, when there is one, is about the app.
  <screenshot id>…    only these folders (default: all of them)
  --url <address>     where the app is running, e.g. http://localhost:8065. Remembered in ./${SETTINGS},
                      so the next call needs no option.
  --parallel <n>      how many agents run at a time (default ${DEFAULT_PARALLEL})
  --model <model>     the model the agents run on (default: VERDICT_MODEL, else ${defaultModel({ DOTENV: 'off' })})
  --dry-run           print each agent's filled brief and exact command, check what is needed, run nothing
  One headless Claude Code agent per screenshot folder, each with a browser of its own. It writes
  <screenshot id>/actual/<state>.png (the part), actual/window/<state>.png (the whole window),
  actual/result.json and actual/agent.log. Making a folder again replaces its actual/.
  The browser is a setting: VERDICT_BROWSER_MCP = an MCP config file; unset, Playwright's MCP server.
  So is the agent: VERDICT_HARNESS = a script of harness/ (default claude), or the path of your own.
  Login of the agents: CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY (.env of this tool, or the
  environment), used on a temporary profile; with neither, \`claude\` as it is logged in on this machine.`;

/** A brief with its {{placeholders}} filled, in one pass: what is put in is never read for placeholders. */
export function fill(file, values) {
  return fs.readFileSync(file, 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in values)) throw new Error(`${path.basename(file)}: nothing was given for {{${k}}}`);
    return values[k];
  });
}

/** The brief of one screenshot folder. `out`: where it saves, relative to the folder it is started in. */
export function briefFor(prompt, { url, app, out }) {
  const files = prompt.extra.length
    ? `- More about this screenshot, to read when the steps point to it:\n${prompt.extra.map((f) => `  - \`${path.join(prompt.id, f)}\``).join('\n')}`
    : '';
  return fill(path.join(ROOT, 'briefs', 'ui.md'), {
    id: prompt.id, url, out,
    states: prompt.states.map((s) => `\`${s.state}\``).join(', '),
    files,
    app: app.trim() || 'Nothing more was written about the app: the steps say what is needed.',
    index: prompt.index.trim(),
  });
}

async function answers(url) {
  try { await fetch(url, { signal: AbortSignal.timeout(8000), redirect: 'manual' }); return true; } catch { return false; }
}

/** Which of a folder's expected pictures are there. */
function count(out, states) {
  const missing = states.filter(({ state }) => !fs.existsSync(path.join(out, `${state}.png`))).map((s) => s.state);
  return { got: states.length - missing.length, missing };
}

/** @returns {Promise<number>} the exit code */
export async function artifactsUi(args, cwd = process.cwd()) {
  const { options, rest: ids } = parseArgs(args, { '--url': true, '--parallel': true, '--model': true, '--dry-run': false });
  const folder = describeFolder(cwd);
  const dir = folder.dir;
  const dryRun = !!options['dry-run'];
  const parallel = options.parallel === undefined ? DEFAULT_PARALLEL : wholeNumber(options.parallel, '--parallel', 1, 16);
  const model = options.model || defaultModel();

  const all = readPrompts(dir);
  if (!all.length) throw usageError(`no screenshot folders in ${dir}: a folder counts when it has an index.md. Run this in the prompts folder.`);
  const unknown = ids.filter((id) => !all.some((p) => p.id === id));
  if (unknown.length) throw usageError(`no screenshot folder ${unknown.map((u) => `"${u}"`).join(', ')} here (there is: ${all.map((p) => p.id).join(', ')})`);
  const chosen = ids.length ? all.filter((p) => ids.includes(p.id)) : all;

  const remembered = readSettings(dir).url;
  const url = (options.url ?? remembered).replace(/\/+$/, '');
  if (!url) throw usageError(`where is the app running? Nothing is remembered in ./${SETTINGS} yet: add --url <address>`);
  if (!/^https?:\/\/[^\s/]+/.test(url)) throw usageError(`--url takes an address like http://localhost:8065, not "${url}"`);
  if (url !== remembered) {
    writeSettings(dir, { url });
    console.error(`${NAME}: remembered in ./${SETTINGS}: ${url}`);
  }

  const refused = chosen.filter((p) => p.error);
  if (refused.length) {
    for (const p of refused) console.error(`${NAME}: ${p.id} is refused: ${p.error}`);
    return 1;
  }

  const app = readAppNotes(dir);
  const who = login();
  const harness = harnessOf();
  const agents = chosen.map((prompt) => {
    const out = path.join(prompt.dir, 'actual');
    return { prompt, out, browser: browserFor(out), log: path.join(out, 'agent.log'), brief: briefFor(prompt, { url, app, out: path.join(prompt.id, 'actual') }) };
  });
  const agentOf = (a, mcp) => ({ harness, model, mcp, allow: allowOf(a.browser.tools, CAPABILITIES) });
  const usesNpx = agents.some((a) => Object.values(a.browser.config.mcpServers).some((s) => s.command === 'npx'));
  const checks = [
    ['the app answers', await answers(url), url],
    harnessCheck(harness),
    ...(usesNpx ? [['npx on PATH, to start the browser', !!onPath('npx'), onPath('npx') ?? 'not found: install Node.js']] : []),
  ];
  const ok = checks.every(([, good]) => good);

  if (dryRun) {
    console.log(`# ${NAME} artifacts ui --dry-run: no agent is run, no picture is written.`);
    console.log(`\nPrompts: ${dir}\nApp: ${url}\nAgents: ${agents.length}, ${Math.min(parallel, agents.length)} at a time, on ${model}`);
    console.log(`Login: ${who ? `${who.name} from ${who.from}, on a profile of its own` : `as \`${harness.name}\` is logged in on this machine (no token in .env or the environment)`}`);
    for (const a of agents) {
      console.log(`\n## ${a.prompt.id} — ${a.prompt.states.length} ${a.prompt.states.length === 1 ? 'state' : 'states'}: ${a.prompt.states.map((s) => s.state).join(', ')}`);
      console.log(`\n### The brief\n\n${a.brief.trimEnd()}`);
      console.log(`\n### The command\n\n${commandLine({ ...agentOf(a, '<the browser config below, in a file>'), cwd: dir, who, log: path.relative(dir, a.log) })}`);
      console.log(`\n### The browser (${a.browser.from})\n\n${JSON.stringify(a.browser.config, null, 2)}`);
    }
    console.log('\n## The preconditions\n');
  }
  for (const [what, good, detail] of checks) if (dryRun || !good) (dryRun ? console.log : console.error)(`${good ? 'ok     ' : 'MISSING'}  ${what}: ${detail}`);
  if (!ok) { console.error(`${NAME}: not everything the agents need is there (see MISSING above)`); return 1; }
  if (dryRun) return 0;

  // the code the pictures are of, when the run this folder belongs to has it: it must come out as it went in
  const checkout = folder.runDir && fs.existsSync(path.join(folder.runDir, 'checkout', '.git')) ? path.join(folder.runDir, 'checkout') : null;
  const before = checkout ? checkoutState(checkout) : null;
  const children = new Set();
  const stop = () => { for (const c of children) c.kill(); process.exit(130); };
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  console.error(`▸ ${agents.length} ${agents.length === 1 ? 'agent' : 'agents'} on ${model}, ${Math.min(parallel, agents.length)} at a time; a screenshot folder takes some minutes. What each says goes to <screenshot id>/actual/agent.log`);

  const results = [];
  const queue = [...agents];
  const worker = async () => {
    for (let a = queue.shift(); a; a = queue.shift()) {
      const started = Date.now();
      console.error(`▸ ${a.prompt.id}: started`);
      let code;
      try {
        fs.rmSync(a.out, { recursive: true, force: true });       // made again, a folder's pictures are replaced
        fs.mkdirSync(path.join(a.out, 'window'), { recursive: true });
        code = await runAgent({ ...agentOf(a, a.browser.file()), cwd: dir, brief: a.brief, log: a.log, who, children });
      } catch (e) { code = `"${e.message}"`; } finally { a.browser.done(); }
      const { got, missing } = count(a.out, a.prompt.states);
      const minutes = ((Date.now() - started) / 60000).toFixed(1);
      console.log(`${a.prompt.id}: ${got} of ${a.prompt.states.length} states${missing.length ? ` — missing: ${missing.join(', ')}` : ''} (${minutes} min${code ? `; ${harness.name} ended with ${code}, see ${path.relative(dir, a.log)}` : ''})`);
      results.push({ got, of: a.prompt.states.length });
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, agents.length) }, worker));
  process.off('SIGINT', stop); process.off('SIGTERM', stop);

  const got = results.reduce((n, r) => n + r.got, 0), of = results.reduce((n, r) => n + r.of, 0);
  console.log(`${results.length} ${results.length === 1 ? 'screenshot' : 'screenshots'}: ${got} of ${of} states photographed`);
  if (before && checkoutState(checkout) !== before) console.error(`▸ the run's checkout changed meanwhile — look at git status in ${checkout}`);
  return got === of ? 0 : 1;
}
