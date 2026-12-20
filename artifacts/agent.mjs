// The launcher of an agent: Claude Code, headless, given a brief, a browser (an MCP config) and a few tools.
// What it says goes to a log file. It knows nothing of screenshots: artifacts/ui.mjs does.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dotEnv, NAME, setting } from '../server/config.mjs';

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

/** The arguments of `claude` for one agent, without the brief. */
export function claudeArgs({ model, mcp, tools, dirs = [] }) {
  return ['--model', model, '--mcp-config', mcp, '--strict-mcp-config', '--allowedTools', tools.join(' '), ...dirs.flatMap((d) => ['--add-dir', d])];
}

/** The command as a person would type it, the brief and the token left out. */
export function commandLine({ cwd, who, args, log }) {
  const env = who ? `CLAUDE_CONFIG_DIR=<a temporary folder> ${who.name}=<from ${who.from}> \\\n  ` : '';
  return `cd ${quote(cwd)}\n${env}claude -p "<the brief above>" ${args.map(quote).join(' ')} < /dev/null > ${quote(log)}`;
}

/**
 * Runs one agent to its end. What it says goes to `log`.
 * @returns {Promise<number>} claude's exit code
 */
export async function runAgent({ claude, cwd, brief, args, log, who = login(), children }) {
  const profile = who ? fs.mkdtempSync(path.join(os.tmpdir(), `${NAME}-claude-`)) : null;
  const env = { ...process.env, ...(who ? { CLAUDE_CONFIG_DIR: profile, [who.name]: who.value } : {}) };
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const out = fs.createWriteStream(log);
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(claude, ['-p', brief, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
      children?.add(child);
      child.stdout.pipe(out, { end: false }); child.stderr.pipe(out, { end: false });
      child.on('error', reject);
      child.on('close', (code) => { children?.delete(child); resolve(code ?? 1); });
    });
  } finally {
    await new Promise((done) => out.end(done));
    if (profile) fs.rmSync(profile, { recursive: true, force: true });
  }
}
