// The launcher of a generator's agent: Claude Code, headless, briefed by a file of briefs/ with its
// placeholders filled, started in the folder above the run so the brief's paths are short. What it says goes
// to <out>/agent.log. The run's checkout is checked afterwards to be as it was.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { dotEnv, NAME, ROOT } from '../server/config.mjs';

export const DEFAULT_MODEL = 'claude-fable-5-2';
const TOOLS = 'Bash Read Write Edit Glob Grep';
const LOGINS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'];

export const usageError = (message) => Object.assign(new Error(message), { usage: true });

/** Splits a command's arguments into the values of its options and what is left. `spec`: { '--out': true (takes a value) | false (a switch) }. */
export function parseArgs(args, spec) {
  const options = {}, rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!(a in spec)) { if (a.startsWith('--')) throw usageError(`no option ${a}`); rest.push(a); continue; }
    if (!spec[a]) { options[a.slice(2)] = true; continue; }
    if (args[i + 1] === undefined) throw usageError(`${a} needs a value`);
    options[a.slice(2)] = args[++i];
  }
  return { options, rest };
}

/** The run folder of a generate command, resolved; an error a person can act on when it is not one. */
export function runFolder(given) {
  if (!given) throw usageError('generate takes a kind and one run folder');
  let dir;
  try { dir = fs.realpathSync(path.resolve(given)); } catch { throw usageError(`no run folder ${given}`); }
  if (!fs.statSync(dir).isDirectory()) throw usageError(`${given} is not a folder`);
  return dir;
}

/** `--out <name>`: a folder name inside the run, not a path. */
export function outName(name) {
  if (name === undefined) return '';
  if (!name || name.startsWith('.') || /[\/\\\0]/.test(name)) throw usageError('--out takes a folder name (it is made inside the run folder), not a path');
  return name;
}

/** A brief with its {{placeholders}} filled. */
export function fill(file, values) {
  let text = fs.readFileSync(file, 'utf8');
  for (const [k, v] of Object.entries(values)) text = text.replaceAll(`{{${k}}}`, v);
  const left = /\{\{(\w+)\}\}/.exec(text);
  if (left) throw new Error(`${path.basename(file)}: nothing was given for {{${left[1]}}}`);
  return text;
}

/** The folder of the playwright this tool installed (its own node_modules), or null. */
export function playwrightDir() {
  try { return path.dirname(createRequire(import.meta.url).resolve('playwright/package.json')); } catch { return null; }
}

function onPath(name, env = process.env) {
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, name);
    try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file; } catch { /* not here */ }
  }
  return null;
}

/** The checkout as git sees it now: a hash of `git status --porcelain` and `git diff`. */
export function checkoutState(checkout) {
  const run = (args) => spawnSync('git', args, { cwd: checkout, encoding: 'buffer', maxBuffer: 1 << 30 }).stdout ?? Buffer.alloc(0);
  return createHash('sha1').update(run(['status', '--porcelain'])).update(run(['diff'])).digest('hex');
}

/** The login the agent runs with: a token of .env or the environment, else whatever `claude` has on this machine. */
function login(env = process.env) {
  const file = dotEnv(env);
  for (const k of LOGINS) {
    const v = env[k] || file[k];
    if (v) return { name: k, value: v, from: env[k] ? 'the environment' : '.env' };
  }
  return null;
}

const quote = (s) => (/^[A-Za-z0-9_\/.:=@%+-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

/**
 * Runs the agent, or with `dryRun` says what it would run.
 * @param {{ kind: string, run: string, out: string, brief: string, model?: string, dryRun?: boolean, checks?: [string, boolean, string][] }} o
 *   run: the run folder; out: where the agent saves, inside it; brief: the filled brief; checks: more
 *   preconditions, as [what, ok, detail].
 * @returns {Promise<boolean>} false when a precondition is not met (nothing was run)
 */
export async function runAgent({ kind, run, out, brief, model = process.env.EVAL_MODEL || DEFAULT_MODEL, dryRun = false, checks = [] }) {
  const cwd = path.dirname(run);
  const checkout = path.join(run, 'checkout');
  const playwright = playwrightDir();
  const claude = onPath('claude');
  const who = login();
  const all = [
    ['the run folder', true, run],
    ['its checkout, a git repository', fs.existsSync(path.join(checkout, '.git')), checkout],
    ['TASK.md, the ask the agent reads', fs.existsSync(path.join(run, 'TASK.md')), path.join(run, 'TASK.md')],
    ...checks,
    ['playwright, installed with this tool', !!playwright, playwright ?? `not in ${path.join(ROOT, 'node_modules')}: run npm install there`],
    ['claude on PATH', !!claude, claude ?? 'not found: install Claude Code'],
  ];
  const ok = all.every(([, good]) => good);
  const args = ['-p', brief, '--model', model, '--allowedTools', TOOLS];
  const say = (line) => console.error(line);

  if (dryRun || !ok) {
    if (dryRun) {
      console.log(`# ${NAME} generate ${kind} --dry-run: nothing is run, nothing is written.\n`);
      console.log('## The brief\n');
      console.log(brief.trimEnd() + '\n');
      console.log('## The command\n');
      console.log(`cd ${quote(cwd)}`);
      const env = [`PLAYWRIGHT=${quote(playwright ?? '<missing>')}`, ...(who ? ['CLAUDE_CONFIG_DIR=<a temporary folder>', `${who.name}=<from ${who.from}>`] : [])];
      console.log(`${env.join(' ')} \\\n  claude -p "<the brief above>" --model ${quote(model)} --allowedTools ${quote(TOOLS)} < /dev/null | tee ${quote(path.join(path.relative(cwd, out), 'agent.log'))}`);
      console.log(`\nLogin: ${who ? `${who.name} from ${who.from}, on a profile of its own` : 'as `claude` is logged in on this machine (no token in .env or the environment)'}`);
      console.log('\n## The preconditions\n');
    }
    for (const [what, good, detail] of all) (dryRun ? console.log : say)(`${good ? 'ok     ' : 'MISSING'}  ${what}: ${detail}`);
    if (!ok) say(`${NAME}: not everything the generator needs is there (see MISSING above)`);
    return ok;
  }

  fs.mkdirSync(out, { recursive: true });
  const before = checkoutState(checkout);
  const profile = who ? fs.mkdtempSync(path.join(os.tmpdir(), `${NAME}-claude-`)) : null;
  const env = { ...process.env, PLAYWRIGHT: playwright, ...(who ? { CLAUDE_CONFIG_DIR: profile, [who.name]: who.value } : {}) };
  say(`▸ ${kind}: ${path.basename(run)}, by ${model} — this takes from a quarter of an hour to an hour; what it says goes to ${path.join(out, 'agent.log')}`);
  const log = fs.createWriteStream(path.join(out, 'agent.log'));
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(claude, args, { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] });
      child.stdout.on('data', (chunk) => { process.stdout.write(chunk); log.write(chunk); });
      child.on('error', reject);
      child.on('close', (code) => { if (code) say(`▸ ${kind}: claude ended with ${code}`); resolve(); });
    });
  } finally {
    await new Promise((done) => log.end(done));
    if (profile) fs.rmSync(profile, { recursive: true, force: true });
  }
  if (checkoutState(checkout) !== before) say(`▸ ${kind}: the run's checkout changed meanwhile — look at git status in ${checkout}`);
  return true;
}
