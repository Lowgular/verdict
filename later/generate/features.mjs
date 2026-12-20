// generate features <run folder>: an agent with a browser plays every scenario of the run's spec, on video,
// with a verdict per step, into <run>/features-report/. briefs/features.md is what the agent is told.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../server/config.mjs';
import { fill, playwrightDir, runAgent } from './agent.mjs';

const TRACES = '- Also keep a Playwright trace per person per scenario (context.tracing, screenshots and snapshots), as trace/<id>__<person>.zip, and list them in results.json as "traces".';

/** The folder of the checkout with the most .feature files (tracked or not, not ignored), relative to it; null when there is none. */
export function specFolder(checkout) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', 'ls-files', '-z', '-o', '-c', '--exclude-standard', '*.feature'], { cwd: checkout, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(checkout) } });
  const counts = new Map();
  for (const f of (r.stdout ?? '').split('\0')) {
    if (!f || f.split('/').includes('node_modules')) continue;
    counts.set(path.dirname(f), (counts.get(path.dirname(f)) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

const features = (dir) => { try { return fs.readdirSync(dir).filter((f) => f.endsWith('.feature')).length; } catch { return 0; } };

/** One line of what results.json holds; null when it cannot be read. */
export function summary(file) {
  let results;
  try { results = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  const all = Object.values(results).filter((r) => r && typeof r === 'object');
  const steps = all.flatMap((r) => (Array.isArray(r.steps) ? r.steps : [])).map((s) => s.status);
  const passed = all.filter((r) => Array.isArray(r.steps) && r.steps.every((s) => s.status === 'pass')).length;
  const n = (status) => steps.filter((s) => s === status).length;
  return `${passed} of ${all.length} scenarios passed; steps: ${n('pass')} passed, ${n('fail')} failed, ${n('not-run')} not run`;
}

/** @returns {Promise<number>} the exit code */
export async function generateFeatures({ run, out, spec: given, traces = false, model, dryRun = false }) {
  const above = path.dirname(run);
  const checkout = path.join(run, 'checkout');
  const rel = (file) => (path.relative(above, file).startsWith('..') ? file : path.relative(above, file));

  // --spec: a folder, as given or inside the checkout; otherwise the checkout's folder with the most .feature files
  let spec = null;
  if (given) spec = [path.resolve(given), path.join(checkout, given)].find((d) => features(d)) ?? path.resolve(given);
  else if (fs.existsSync(path.join(checkout, '.git'))) { const found = specFolder(checkout); if (found) spec = path.join(checkout, found); }
  const checks = [['the scenarios: a folder with .feature files', !!spec && features(spec) > 0,
    spec ? `${spec} (${features(spec)} .feature files)` : 'none found in the checkout: name the folder with --spec']];

  const brief = fill(path.join(ROOT, 'briefs', 'features.md'), {
    run: path.basename(run), out: rel(out),
    scenarios: `the .feature files in \`${spec ? rel(spec) : '<not found>'}/\`, the run's own copy of its spec`,
    playwright: playwrightDir() ?? '<playwright is not installed>',
    example: path.join(ROOT, 'examples', 'mattermost'),
    traces: traces ? TRACES : '',
  });
  if (!(await runAgent({ kind: 'features', run, out, brief, model, dryRun, checks }))) return 1;
  if (dryRun) return 0;

  const line = summary(path.join(out, 'results.json'));
  console.error(line ? `▸ features: ${line}` : `▸ features: no results.json — see ${path.join(out, 'agent.log')}`);
  return line ? 0 : 1;
}
