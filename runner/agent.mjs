// The launcher of an agent: a harness (a shell script of harness/: Claude Code by default), headless, given a
// brief, a browser (an MCP config) and a few capabilities. What it says goes to a log file. It knows nothing of screenshots: artifacts/ui.mjs does.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dotEnv, NAME, ROOT, setting } from '../server/config.mjs';

export const DEFAULT_MODEL = 'claude-opus-5-5';
const LOGINS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'];

/** The model the agent runs on when --model does not say: VERDICT_MODEL, else the default. */
export const defaultModel = (env = process.env) => setting('VERDICT_MODEL', env) || DEFAULT_MODEL;

export function onPath(name, env = process.env) {
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, name);
    try { fs.accessSync(file, fs.constants.X_OK); if (fs.statSync(file).isFile()) return file; } catch { /* not here */ }
  }
  return null;
}

/** A git checkout as git sees it now: a hash of `git status --porcelain` and `git diff`. */
export function checkoutState(checkout) {
  const run = (args) => spawnSync('git', args, { cwd: checkout, encoding: 'buffer', maxBuffer: 1 << 30 }).stdout ?? Buffer.alloc(0);
  return createHash('sha1').update(run(['status', '--porcelain'])).update(run(['diff'])).digest('hex');
}

/** The login the agent runs with: a token of .env or the environment, else whatever `claude` has on this machine. */
export function login(env = process.env) {
  const file = dotEnv(env);
  for (const k of LOGINS) {
    const v = env[k] || file[k];
    if (v) return { name: k, value: v, from: env[k] ? 'the environment' : '.env' };
  }
  return null;
}

export const quote = (s) => (/^[A-Za-z0-9_\/.:=@%+,-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

/** The shell the harness scripts run in: POSIX sh, wherever PATH points. */
const SH = '/bin/sh';

/**
 * The harness an agent runs on: a shell script of harness/ (VERDICT_HARNESS names one, default claude), or a
 * script of one's own (VERDICT_HARNESS is then its path). The contract every harness keeps is in harness/README.md.
 */
export function harnessOf(env = process.env) {
  const name = setting('VERDICT_HARNESS', env) || 'claude';
  const script = name.includes('/') || name.endsWith('.sh') ? path.resolve(name) : path.join(ROOT, 'runner', 'harness', `${name}.sh`);
  return { name: path.basename(name, '.sh'), script };
}

/** Is what the harness needs there? [what, there, where — or how to get it], from `<harness> check`. */
export function harnessCheck(harness, env = process.env) {
  if (!fs.existsSync(harness.script)) return [`the harness ${harness.name}`, false, `${harness.script}: no such script`];
  const r = spawnSync(SH, [harness.script, 'check'], { env: { ...env, ...langsmithEnv(env, true) }, encoding: 'utf8' });
  const [what, detail = ''] = (r.stdout || r.stderr || '').trim().split('\t');
  return [what || `the harness ${harness.name}`, r.status === 0, detail];
}

/** What a harness may let its agent do, from the browser's MCP tools and the plain capabilities. */
export const allowOf = (mcpTools, capabilities) => [...mcpTools.map((t) => `mcp:${t.replace(/^mcp__/, '')}`), ...capabilities];

/**
 * LangSmith tracing, a setting of the harness, per person: the LangSmith agent (or project) the agents' traces go to
 * (none: no tracing), the person's key and the server (EU accounts need theirs). The key never goes to a dry run.
 */
const langsmithEnv = (env = process.env, dry = false) => {
  const agent = setting('VERDICT_LANGSMITH_AGENT', env);
  const project = setting('VERDICT_LANGSMITH_PROJECT', env);
  if (!agent && !project) return {};
  const key = setting('VERDICT_LANGSMITH_API_KEY', env) || setting('LANGSMITH_API_KEY', env);
  const endpoint = setting('VERDICT_LANGSMITH_ENDPOINT', env) || setting('LANGSMITH_ENDPOINT', env);
  return {
    ...(agent ? { VERDICT_LANGSMITH_AGENT: agent } : {}),
    ...(project ? { VERDICT_LANGSMITH_PROJECT: project } : {}),
    ...(key ? { VERDICT_LANGSMITH_API_KEY: dry ? '<the key>' : key } : {}),
    ...(endpoint ? { VERDICT_LANGSMITH_ENDPOINT: endpoint } : {}),
  };
};

function harnessEnv({ model, mcp, allow, dirs = [], who, prompt, dry, trace, settings = {} }) {
  const langsmith = langsmithEnv({ ...settings, ...process.env }, dry);
  return {
    ...settings,
    ...process.env,
    ...langsmith,
    ...(trace && Object.keys(langsmith).length ? { VERDICT_TRACE_METADATA: JSON.stringify(trace) } : {}),
    VERDICT_MODEL: model, VERDICT_MCP_CONFIG: mcp, VERDICT_ALLOW: allow.join(' '), VERDICT_ADD_DIRS: dirs.join(path.delimiter),
    ...(prompt ? { VERDICT_PROMPT_FILE: prompt } : {}),
    ...(who ? { VERDICT_LOGIN: who.name, VERDICT_LOGIN_FROM: who.from, ...(dry ? {} : { [who.name]: who.value }) } : {}),
    ...(dry ? { VERDICT_DRY: '1' } : {}),
  };
}

/** The command as a person would type it, as the harness prints it: the brief and the token left out. */
export function commandLine({ harness, cwd, who, model, mcp, allow, dirs, log, trace, settings }) {
  const r = spawnSync(SH, [harness.script], { cwd, env: harnessEnv({ model, mcp, allow, dirs, who, dry: true, trace, settings }), encoding: 'utf8' });
  const line = r.status === 0 ? r.stdout.trimEnd() : `${harness.script}: ${(r.stderr || '').trim() || `ended with ${r.status}`}`;
  return `cd ${quote(cwd)}\n${line} > ${quote(log)}`;
}

/**
 * Runs one agent to its end, on the harness: the brief goes in a file, what it says to `log`.
 * @returns {Promise<number>} the harness's exit code
 */
export async function runAgent({ harness, cwd, brief, model, mcp, allow, dirs, log, who = login(), children, trace, settings }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${NAME}-brief-`));
  const prompt = path.join(tmp, 'brief.md');
  fs.writeFileSync(prompt, brief);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const out = fs.createWriteStream(log);
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(SH, [harness.script], { cwd, env: harnessEnv({ model, mcp, allow, dirs, who, prompt, trace, settings }), stdio: ['ignore', 'pipe', 'pipe'] });
      children?.add(child);
      child.stdout.pipe(out, { end: false }); child.stderr.pipe(out, { end: false });
      child.on('error', reject);
      child.on('close', (code) => { children?.delete(child); resolve(code ?? 1); });
    });
  } finally {
    await new Promise((done) => out.end(done));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
