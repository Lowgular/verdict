// generate code <run folder>: <run>/code/change.patch — everything the run changed since the tag `start`,
// committed or not, untracked files included — and files.txt, which lists them. By git, in a moment, no agent.
// It works on an index of its own (GIT_INDEX_FILE), so the checkout's index and working tree are not touched.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NAME } from '../server/config.mjs';
import { checkoutState, usageError } from './agent.mjs';

function git(checkout, args, env = {}) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', ...args], {
    cwd: checkout, encoding: 'buffer', maxBuffer: 1 << 30,
    // the checkout is the repository, or there is none: never the one a parent folder happens to be in
    env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(checkout), GIT_TERMINAL_PROMPT: '0', ...env },
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr.toString().trim() || r.status}`);
  return r.stdout;
}

/** @returns {number} the exit code */
export function generateCode({ run, out, dryRun = false }) {
  const checkout = path.join(run, 'checkout');
  if (!fs.existsSync(path.join(checkout, '.git'))) throw usageError(`${run} has no checkout that is a git repository`);
  // where the run began: the tag `start`; an older run may have only `baseline`
  let base = null;
  for (const tag of ['start', 'baseline']) {
    try { git(checkout, ['rev-parse', '-q', '--verify', `refs/tags/${tag}^{commit}`]); base = tag; break; } catch { /* not this one */ }
  }
  if (!base) throw usageError(`${checkout} has no tag "start" to compare with`);
  if (dryRun) {
    console.log(`# ${NAME} generate code --dry-run: nothing is run, nothing is written.\n`);
    console.log(`cd ${checkout}\nGIT_INDEX_FILE=<a temporary file> git read-tree ${base}\nGIT_INDEX_FILE=… git add -A\nGIT_INDEX_FILE=… git diff --cached --binary ${base} > ${path.join(out, 'change.patch')}\nGIT_INDEX_FILE=… git diff --cached --name-status ${base} > ${path.join(out, 'files.txt')}`);
    return 0;
  }
  const before = checkoutState(checkout);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `${NAME}-index-`));
  const own = { GIT_INDEX_FILE: path.join(tmp, 'index') };
  let patch, files;
  try {
    // an index of its own: the tree of `base`, then the working tree as it is, untracked files included
    git(checkout, ['read-tree', base], own);
    git(checkout, ['add', '-A'], own);
    patch = git(checkout, ['diff', '--cached', '--binary', base], own);
    files = git(checkout, ['diff', '--cached', '--name-status', base], own);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'change.patch'), patch);
  fs.writeFileSync(path.join(out, 'files.txt'), files);
  const count = files.toString().split('\n').filter(Boolean).length;
  const size = patch.length > 1 << 20 ? `${(patch.length / (1 << 20)).toFixed(1)}M` : `${Math.max(1, Math.round(patch.length / 1024))}K`;
  console.error(`▸ code: ${path.join(out, 'change.patch')} — ${count} files since ${base}, ${size}`);
  if (checkoutState(checkout) !== before) console.error(`▸ code: the run's checkout changed meanwhile — look at git status in ${checkout}`);
  return 0;
}
