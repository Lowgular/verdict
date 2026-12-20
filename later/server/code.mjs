// A run's change to the code: the tree at the tag `start` against the working tree of <run>/checkout, committed or
// not, with the untracked files git would not ignore. Read with git's plumbing only (rev-parse, diff-index,
// ls-files, cat-file) and plain file reads: nothing here writes to the checkout, not even its index.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const MAX_FILE = 500 * 1024;          // a file larger than this is listed as skipped
const MAX_FILES = 3000;               // and so is everything past this many files
const MAX_TOTAL = 48 * 1024 * 1024;   // or past this much text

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

/** null when the code can be shown, otherwise why not. */
export async function codeAvailable(checkout) {
  if (!fs.existsSync(path.join(checkout, '.git'))) return 'This run has no checkout that is a git repository.';
  try { await git(checkout, ['rev-parse', '-q', '--verify', 'refs/tags/start^{commit}']); } catch { return 'The checkout has no tag "start" to compare with.'; }
  return null;
}

/** What `generate code` wrote, if it did: { files: <how many files.txt lists>, bytes: <of change.patch> }, else null. */
export async function readPatch(dir) {
  try {
    const st = await fsp.stat(path.join(dir, 'code', 'change.patch'));
    const list = await fsp.readFile(path.join(dir, 'code', 'files.txt'), 'utf8').catch(() => '');
    return { files: list.split('\n').filter(Boolean).length, bytes: st.size };
  } catch { return null; }
}

const isBinary = (buf) => buf.subarray(0, 8000).includes(0);
const split0 = (buf) => buf.toString('utf8').split('\0').filter((s) => s.length);

export async function readCode(checkout) {
  const start = (await git(checkout, ['rev-parse', '-q', '--verify', 'refs/tags/start^{commit}'])).toString().trim();
  const head = (await git(checkout, ['rev-parse', '-q', '--verify', 'HEAD']).catch(() => Buffer.from(''))).toString().trim();
  const commits = head ? Number((await git(checkout, ['rev-list', '--count', `${start}..${head}`]).catch(() => Buffer.from('0'))).toString().trim()) : 0;

  // What differs: tracked files whose working copy is not what `start` has, and untracked files that are not ignored.
  const diff = split0(await git(checkout, ['diff-index', '-z', '--name-status', '--no-renames', start, '--']));
  const paths = new Set();
  for (let i = 0; i + 1 < diff.length; i += 2) paths.add(diff[i + 1]);
  for (const p of split0(await git(checkout, ['ls-files', '-z', '--others', '--exclude-standard']))) paths.add(p);
  const all = [...paths].filter((p) => !p.includes('\n')).sort();

  // The side of `start`: which of them it has, of what kind and size; then the text of those small enough.
  const check = (await git(checkout, ['cat-file', '--batch-check'], all.map((p) => `${start}:${p}\n`).join(''))).toString('utf8').split('\n');
  const before = new Map();   // path -> { size } | { skip: reason }
  all.forEach((p, i) => {
    const m = /^([0-9a-f]+) (\w+) (\d+)$/.exec(check[i] ?? '');
    if (!m) return;                                   // "… missing": `start` does not have it
    if (m[2] !== 'blob') before.set(p, { skip: 'not a file' });
    else if (Number(m[3]) > MAX_FILE) before.set(p, { skip: 'too large' });
    else before.set(p, { oid: m[1] });
  });
  const wanted = all.filter((p) => before.get(p)?.oid);
  if (wanted.length) {
    const buf = await git(checkout, ['cat-file', '--batch'], wanted.map((p) => `${before.get(p).oid}\n`).join(''));
    let at = 0;
    for (const p of wanted) {
      const nl = buf.indexOf(10, at);
      const m = /^[0-9a-f]+ \w+ (\d+)$/.exec(buf.toString('utf8', at, nl));
      if (nl < 0 || !m) throw new Error('git cat-file: unexpected output');
      const size = Number(m[1]);
      const content = buf.subarray(nl + 1, nl + 1 + size);
      at = nl + 1 + size + 1;
      before.set(p, isBinary(content) ? { skip: 'binary' } : { text: content.toString('utf8') });
    }
  }

  const original = {}, modified = {}, files = [], skipped = [];
  let total = 0;
  for (const p of all) {
    const a = before.get(p);
    let b;   // the working tree's side
    try {
      const st = await fsp.lstat(path.join(checkout, p));
      if (st.isSymbolicLink()) b = { skip: 'a link' };
      else if (!st.isFile()) b = { skip: 'not a file' };
      else if (st.size > MAX_FILE) b = { skip: 'too large' };
      else {
        const content = await fsp.readFile(path.join(checkout, p));
        b = isBinary(content) ? { skip: 'binary' } : { text: content.toString('utf8') };
      }
    } catch { b = undefined; }
    if (!a && !b) continue;
    const status = !a ? 'added' : !b ? 'deleted' : 'modified';
    const skip = a?.skip ?? b?.skip;
    if (skip) { skipped.push({ path: p, status, reason: skip }); continue; }
    if (a && b && a.text === b.text) continue;       // the same after all (touched, or changed and changed back)
    const size = (a?.text.length ?? 0) + (b?.text.length ?? 0);
    if (files.length >= MAX_FILES || total + size > MAX_TOTAL) { skipped.push({ path: p, status, reason: 'too many files' }); continue; }
    total += size;
    if (a) original[p] = a.text;
    if (b) modified[p] = b.text;
    files.push({ path: p, status });
  }
  return { original, modified, files, skipped, start, head: head || null, commits };
}
