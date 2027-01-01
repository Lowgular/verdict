// Whether a scenario's result still says something about the code: each run leaves a fingerprint in its
// result.json (the commit, the scenario's words, and every file it covers, each by a hash of its content), and
// the scenario is compared with it now. A scenario is unplayed (no result), fresh (nothing it covers changed),
// or stale (its words, its app.md or a covered file changed since: play it again). A result with no scenario
// any more is an orphan. What a scenario covers: the page around its e2e/ folder (the folder holding e2e/),
// and the globs of a "Covers:" line in its app.md (relative to app.md, or to the repository with a leading /).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readRepoApp, stepText } from './features.mjs';

const sha = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);
const git = (cwd, ...args) => { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); return r.status === 0 ? r.stdout : null; };

/** The repository a folder is in (its top), or null. */
const tops = new Map();
export function repoOf(dir) {
  if (!tops.has(dir)) tops.set(dir, (git(dir, 'rev-parse', '--show-toplevel') ?? '').trim() || null);
  return tops.get(dir);
}

// the repository's files (tracked, and new ones not ignored), read again at most every few seconds
const listed = new Map();
function filesOf(top) {
  const was = listed.get(top);
  if (was && Date.now() - was.at < 3000) return was.files;
  const files = (git(top, 'ls-files', '-co', '--exclude-standard', '-z') ?? '').split('\0').filter(Boolean);
  listed.set(top, { at: Date.now(), files });
  return files;
}

// a file's hash, kept while its size and time stay
const hashes = new Map();
function hashOf(file) {
  let st; try { st = fs.statSync(file); } catch { return null; }
  const key = `${st.mtimeMs}:${st.size}`;
  const was = hashes.get(file);
  if (was?.key === key) return was.hash;
  let hash; try { hash = sha(fs.readFileSync(file)); } catch { return null; }
  hashes.set(file, { key, hash });
  return hash;
}

/** The nearest app.md above a feature file, up to the features folder: its folder and its words. */
export function appOf(featureFile, featuresDir) {
  for (let d = path.dirname(featureFile); ; d = path.dirname(d)) {
    const f = path.join(d, 'app.md');
    if (fs.existsSync(f)) return { dir: d, text: fs.readFileSync(f, 'utf8') };
    if (d === featuresDir || d === path.dirname(d) || !d.startsWith(featuresDir)) return { dir: path.dirname(featureFile), text: '' };
  }
}

/**
 * What a scenario covers, as globs relative to the repository: the page around its e2e/ folder (without e2e/
 * itself: the scenario's own words are hashed apart) and the Covers: line of its app.md.
 */
export function coversOf(featureFile, featuresDir) {
  const top = repoOf(path.dirname(featureFile));
  if (!top) return { top: null, globs: [], skip: [] };
  const rel = (p) => path.relative(top, p).split(path.sep).join('/');
  const globs = [], skip = [];
  const dir = path.dirname(featureFile);
  if (path.basename(dir) === 'e2e') { globs.push(`${rel(path.dirname(dir))}/**`); skip.push(`${rel(dir)}/**`); }
  const app = appOf(featureFile, featuresDir);
  const line = /^\s*Covers:\s*(.+)$/im.exec(app.text);
  if (line) for (const g of line[1].split(',').map((x) => x.trim().replace(/^`|`$/g, '')).filter(Boolean)) {
    globs.push(g.startsWith('/') ? g.slice(1) : rel(path.resolve(app.dir, g)) + (g.endsWith('/') ? '**' : ''));
  }
  return { top, globs: [...new Set(globs)], skip };
}

/** Every covered file now, with its hash: { "packages/ui/src/x.ts": "ab12…" }. */
function coveredFiles(cov) {
  const out = {};
  if (!cov.top || !cov.globs.length) return out;
  for (const f of filesOf(cov.top)) {
    if (!cov.globs.some((g) => path.matchesGlob(f, g)) || cov.skip.some((g) => path.matchesGlob(f, g))) continue;
    const h = hashOf(path.join(cov.top, f));
    if (h) out[f] = h;
  }
  return out;
}

/** The hash of what a scenario says: its feature's description, Background, steps and tags, and its app.md. */
export function textOf(s, featuresDir) {
  const app = appOf(path.join(featuresDir, s.file), featuresDir);
  return sha([s.featureText ?? '', ...(s.background ?? []).map(stepText), '--', s.name, ...(s.steps ?? []).map(stepText), (s.tags ?? []).join(' '), '--', app.text, readRepoApp(featuresDir)].join('\n'));
}

/** The fingerprint a run leaves in result.json: taken when it starts, so it is the code that was played. */
export function fingerprintOf(s, featuresDir) {
  const cov = coversOf(path.join(featuresDir, s.file), featuresDir);
  const files = coveredFiles(cov);
  const commit = cov.top ? (git(cov.top, 'rev-parse', 'HEAD') ?? '').trim() || null : null;
  const changed = cov.top && Object.keys(files).length ? (git(cov.top, 'status', '--porcelain', '-z', '--', ...Object.keys(files).slice(0, 2000)) ?? '') : '';
  return { commit, dirty: !!changed.trim(), text: textOf(s, featuresDir), covers: cov.globs, files };
}

/**
 * A scenario's state now: { state: 'unplayed' | 'fresh' | 'stale', reasons: [], changed: [files] }.
 * @param result its result.json, or null
 */
export function statusOf(s, result, featuresDir) {
  if (!result) return { state: 'unplayed', reasons: [], changed: [] };
  const fp = result.fingerprint;
  if (!fp) return { state: 'stale', reasons: ['played before verdict kept a fingerprint of what it played'], changed: [] };
  const reasons = [];
  if (fp.text !== textOf(s, featuresDir)) reasons.push('the scenario or its app.md changed since this run');
  const cov = coversOf(path.join(featuresDir, s.file), featuresDir);
  if (cov.globs.join('\n') !== (fp.covers ?? []).join('\n')) reasons.push('what it covers changed (its Covers: line)');
  const now = coveredFiles(cov), then = fp.files ?? {};
  const changed = [...new Set([...Object.keys(now), ...Object.keys(then)])].filter((f) => now[f] !== then[f]).sort();
  if (changed.length) reasons.push(`${changed.length} ${changed.length === 1 ? 'file' : 'files'} it covers changed since this run`);
  return { state: reasons.length ? 'stale' : 'fresh', reasons, changed };
}

/** Results with no scenario any more (removed, or renamed): a result.json beside a feature file's folder that no
 *  scenario owns. Results sit at <folder of the feature>/<feature>/<scenario>/, so only those folders are looked in. */
export function orphansOf(featuresDir, scenarios, featureFiles) {
  const owned = new Set(scenarios.map((s) => s.id));
  const out = [];
  const seen = new Set();
  for (const file of featureFiles) {
    const folder = path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file);
    if (seen.has(folder)) continue;
    seen.add(folder);
    let feats = [];
    try { feats = fs.readdirSync(path.join(featuresDir, folder), { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')); } catch { continue; }
    for (const f of feats) {
      let runs = [];
      try { runs = fs.readdirSync(path.join(featuresDir, folder, f.name), { withFileTypes: true }).filter((e) => e.isDirectory()); } catch { continue; }
      for (const r of runs) {
        const id = [folder, f.name, r.name].filter(Boolean).join('/');
        const res = path.join(featuresDir, id, 'result.json');
        if (owned.has(id) || !fs.existsSync(res)) continue;
        let j = {}; try { j = JSON.parse(fs.readFileSync(res, 'utf8')); } catch { /* unreadable */ }
        out.push({ id, scenario: j.scenario ?? '', verdict: j.verdict ?? null, finished: j.finished ?? null });
      }
    }
  }
  return out;
}

/** Where to play a scenario from (the folder of its app.md) and its id there: `cd <dir> && verdict artifacts features <id>`. */
export function playOf(s, featuresDir) {
  const app = appOf(path.join(featuresDir, s.file), featuresDir);
  const dir = path.relative(featuresDir, app.dir).split(path.sep).join('/');
  return { dir, id: dir ? s.id.slice(dir.length + 1) : s.id };
}

/**
 * `verdict features status`: every scenario of the features folder (or of a repository's root) with its state,
 * and the results that lost their scenario. Exit 1 when something is to play or to clean up, so a hook or CI
 * can say the scenarios and the code are out of step.
 */
export async function featuresStatus(args, cwd = process.cwd()) {
  const { resolveFeaturesDir, readScenarios, featureFiles } = await import('./features.mjs');
  const dir = resolveFeaturesDir(cwd);
  if (!dir) { console.error(`no feature files in ${cwd} nor anywhere under it`); return 2; }
  const all = readScenarios(dir);
  const resultOf = (s) => { try { return JSON.parse(fs.readFileSync(path.join(s.dir, 'result.json'), 'utf8')); } catch { return null; } };
  const rows = all.map((s) => { const r = resultOf(s); return { s, r, st: statusOf(s, r, dir), play: playOf(s, dir) }; });
  const orphans = orphansOf(dir, all, featureFiles(dir));
  const verbose = args.includes('--files');
  const mark = (x) => x.st.state === 'unplayed' ? '○ not played' : x.st.state === 'stale' ? `⟳ stale (${x.r?.verdict ?? '?'})` : x.r?.verdict === 'pass' ? '✓ pass' : `✗ ${x.r?.verdict ?? '?'}`;
  for (const x of rows) {
    console.log(`${mark(x).padEnd(16)} ${x.s.id}`);
    if (x.st.state === 'stale') for (const why of x.st.reasons) console.log(`${''.padEnd(17)}· ${why}`);
    if (x.st.state === 'stale' && x.st.changed.length) for (const f of x.st.changed.slice(0, verbose ? 1e9 : 5)) console.log(`${''.padEnd(19)}${f}`);
    if (x.st.state === 'stale' && x.st.changed.length > 5 && !verbose) console.log(`${''.padEnd(19)}… ${x.st.changed.length - 5} more (--files)`);
  }
  for (const o of orphans) console.log(`${'⚠ orphan'.padEnd(16)} ${o.id} — no scenario has this result any more (removed or renamed): delete the folder`);
  const n = (k) => rows.filter((x) => x.st.state === k).length;
  console.log(`\n${rows.length} scenarios: ${n('fresh')} fresh, ${n('stale')} stale, ${n('unplayed')} not played${orphans.length ? `, ${orphans.length} orphaned ${orphans.length === 1 ? 'result' : 'results'}` : ''}`);
  const folders = [...new Set(rows.filter((x) => x.st.state !== 'fresh').map((x) => x.play.dir))];
  for (const f of folders) console.log(`  play them: ${f ? `cd ${f} && ` : ''}verdict artifacts features --pending`);
  return n('stale') || n('unplayed') || orphans.length ? 1 : 0;
}
