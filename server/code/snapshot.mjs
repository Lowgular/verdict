// A run's code as two snapshots of one checkout: the tree at a base (the tag `start`, where the agent began) and
// the working tree (what the agent left, committed or not, with the untracked files git would not ignore).
// Every path of both is listed; a file's two texts are read only when it is asked for. Read with git's plumbing
// only (rev-parse, ls-tree, diff-index, ls-files, hash-object without -w, cat-file) and plain file reads: nothing
// here writes to the checkout, not even its index.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const MAX_FILE = 1024 * 1024;   // a side larger than this is not shown

export class CodeError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function git(checkout, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off', ...args], {
      cwd: checkout,
      // the checkout is the repository, or there is none: never the one a parent folder happens to be in
      env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(checkout), GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out = []; let err = '';
    child.stdout.on('data', (c) => out.push(c));
    child.stderr.on('data', (c) => { err += c; });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`git ${args[0]}: ${err.trim() || code}`))));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

const split0 = (buf) => buf.toString('utf8').split('\0').filter((s) => s.length);
const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

/** Why a folder cannot be read as a checkout with that base, or null when it can. */
export async function checkoutProblem(checkout, base) {
  if (!fs.existsSync(path.join(checkout, '.git'))) return `${checkout} is not a git checkout`;
  try { await git(checkout, ['rev-parse', '-q', '--verify', `${base}^{commit}`]); } catch { return `the checkout has no "${base}" to compare with`; }
  return null;
}

/**
 * Opens the snapshots: lists every path, and which of them changed (A, M, D).
 * @returns {Promise<Snapshot>}
 */
export async function openSnapshot(checkout, base = 'start') {
  const why = await checkoutProblem(checkout, base);
  if (why) throw new CodeError(404, why);
  const sha = (await git(checkout, ['rev-parse', '-q', '--verify', `${base}^{commit}`])).toString().trim();

  // the base's tree: path -> blob id (links and submodules are listed but not shown)
  const before = new Map();
  for (const line of split0(await git(checkout, ['ls-tree', '-r', '-z', '--full-tree', sha]))) {
    const m = /^(\d+) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(line);
    if (m) before.set(m[4], { mode: m[1], type: m[2], oid: m[3] });
  }

  // what may differ: tracked files the working tree has otherwise, and untracked files that are not ignored
  const status = new Map();
  const diff = split0(await git(checkout, ['diff-index', '-z', '--name-status', '--no-renames', sha, '--']));
  for (let i = 0; i + 1 < diff.length; i += 2) status.set(diff[i + 1], diff[i][0]);
  for (const p of split0(await git(checkout, ['ls-files', '-z', '--others', '--exclude-standard']))) status.set(p, before.has(p) ? 'M' : 'A');

  // diff-index goes by the files' stat: a file touched but not changed is listed too. Its content says.
  const maybe = [...status].filter(([p, s]) => s === 'M' && before.get(p)?.type === 'blob' && fs.existsSync(path.join(checkout, p)));
  if (maybe.length) {
    const ids = (await git(checkout, ['hash-object', '--no-filters', '--stdin-paths'], maybe.map(([p]) => p).join('\n') + '\n')).toString().trim().split('\n');
    maybe.forEach(([p], i) => { if (ids[i] === before.get(p).oid) status.delete(p); });
  }

  const paths = [...new Set([...before.keys(), ...status.keys()])].filter((p) => !p.includes('\n')).sort();
  return new Snapshot(checkout, base, sha, before, status, paths);
}

export class Snapshot {
  constructor(checkout, base, sha, before, status, paths) {
    this.checkout = checkout; this.base = base; this.sha = sha;
    this.before = before; this.status = status; this.paths = paths;
    this.known = new Set(paths);
  }

  /** What the page lists: every path, and the changed ones with A, M or D. */
  tree() {
    return {
      base: this.base, sha: this.sha, paths: this.paths,
      changed: this.paths.filter((p) => this.status.has(p)).map((p) => ({ path: p, status: this.status.get(p) })),
    };
  }

  /** The working tree's text of a path, or { skip } — never through a link, never outside the checkout. */
  async #after(p) {
    const file = path.join(this.checkout, p);
    let st;
    try { st = await fsp.lstat(file); } catch { return null; }
    if (st.isSymbolicLink()) return { skip: 'a link' };
    if (!st.isFile()) return { skip: 'not a file' };
    if (st.size > MAX_FILE) return { skip: 'too large' };
    const real = await fsp.realpath(file);
    const rel = path.relative(await fsp.realpath(this.checkout), real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.split(path.sep)[0] === '.git') return { skip: 'not in the checkout' };
    const buf = await fsp.readFile(real);
    return isBinary(buf) ? { skip: 'binary' } : { text: buf.toString('utf8') };
  }

  async #beforeText(p) {
    const b = this.before.get(p);
    if (!b) return null;
    if (b.type !== 'blob' || b.mode === '120000') return { skip: b.type === 'commit' ? 'a submodule' : 'a link' };
    const size = Number((await git(this.checkout, ['cat-file', '-s', b.oid])).toString().trim());
    if (size > MAX_FILE) return { skip: 'too large' };
    const buf = await git(this.checkout, ['cat-file', 'blob', b.oid]);
    return isBinary(buf) ? { skip: 'binary' } : { text: buf.toString('utf8') };
  }

  /**
   * Both texts of one listed path.
   * @returns {Promise<{ path, status: 'A'|'M'|'D'|null, original: string|null, modified: string|null, skip: string|null }>}
   */
  async file(p) {
    if (!this.known.has(p)) throw new CodeError(404, 'No such file in this run');
    const status = this.status.get(p) ?? null;
    const a = await this.#beforeText(p);
    // an unchanged file is the same on both sides: read it once
    const b = status ? await this.#after(p) : a;
    const skip = a?.skip ?? b?.skip ?? null;
    return { path: p, status, original: skip ? null : a?.text ?? null, modified: skip ? null : b?.text ?? null, skip };
  }
}
