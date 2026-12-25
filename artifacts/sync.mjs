// features sync [--from <ref>] [--to <ref>]: the scenarios against a change to the code. One agent reads the
// change and the feature files, and proposes, like test coverage for behaviour: the scenarios to add, to edit,
// to remove, and the ones that cover the change as they are (to play again). It changes nothing in the repo.
// Without --from, the change is everything since the last sync (remembered in .verdict/last-sync); without --to,
// up to the working tree, uncommitted and new files included.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from '../server/args.mjs';
import { NAME, ROOT, usageError } from '../server/config.mjs';
import { featureFiles, readScenarios, resolveFeaturesDir, stepText } from '../server/features.mjs';
import { appOf, coversOf, repoOf, statusOf } from '../server/status.mjs';
import { defaultModel, harnessCheck, harnessOf, login, runAgent } from './agent.mjs';
import { fill } from './ui.mjs';

export const FEATURES_SYNC_HELP = `  Reads a change to the code and the feature files, and proposes what the scenarios need: a scenario to add
  for a behaviour nothing covers, an edit where the app now does otherwise, a removal where a behaviour is
  gone, and the scenarios that cover the change as they are (play them again). Changes nothing in the repo:
  the proposals go to .verdict/sync/<time>/ (proposals.json, proposals.md), and the end of the run says them.
  --from <ref>      where the change starts: a commit, a branch, a tag, HEAD~3 (default: where the last
                    sync ended, kept in .verdict/last-sync; the first time, only what is not committed)
  --to <ref>        where it ends (default: the working tree, uncommitted and new files included)
  --model <model>   the model of the agent (default: VERDICT_MODEL, else ${defaultModel({ DOTENV: 'off' })})
  --dry-run         print the change and the brief, run nothing`;

const git = (cwd, ...args) => { const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }); return r.status === 0 ? r.stdout : null; };
// what is never a behaviour: evidence of runs, verdict's own folder, locks, builds
const NOISE = [/(^|\/)e2e\/[^/]+\/[^/]+\/(result\.json|agent\.log|steps\/|trace\/|video\/|secrets-)/, /(^|\/)\.verdict\//, /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$/, /(^|\/)(dist|build|coverage|node_modules)\//, /\.(png|jpe?g|webp|gif|zip|mp4|woff2?)$/i];
const PER_FILE = 300, ALL = 120_000;

/** The change: its range, its files (status and path) and its diff, the noise left out. */
export function changeOf(top, from, to) {
  const range = to ? `${from}..${to}` : from;                 // diff <from> = from there to the working tree
  const status = (git(top, 'diff', '--name-status', '-M', ...range.split(' ')) ?? '').trim().split('\n').filter(Boolean)
    .map((l) => { const [s, ...p] = l.split('\t'); return { status: s[0], file: p.at(-1), was: p.length > 1 ? p[0] : null }; });
  if (!to) for (const f of (git(top, 'ls-files', '--others', '--exclude-standard') ?? '').trim().split('\n').filter(Boolean)) status.push({ status: 'A', file: f, was: null, untracked: true });
  const files = status.filter((x) => !NOISE.some((re) => re.test(x.file)));
  let left = ALL;
  const diffs = files.map((x) => {
    let text = x.untracked ? (() => { try { return fs.readFileSync(path.join(top, x.file), 'utf8').split('\n').map((l) => '+' + l).join('\n'); } catch { return ''; } })()
      : git(top, 'diff', '-M', range, '--', ...(x.was ? [x.was, x.file] : [x.file])) ?? '';
    const lines = text.split('\n');
    if (lines.length > PER_FILE) text = lines.slice(0, PER_FILE).join('\n') + `\n… ${lines.length - PER_FILE} more lines: git diff ${range} -- ${x.file}`;
    if (text.length > left) text = left > 200 ? text.slice(0, left) + `\n… cut: git diff ${range} -- ${x.file}` : `(not shown: git diff ${range} -- ${x.file})`;
    left -= text.length;
    return { ...x, text };
  });
  return { range, files: diffs, noise: status.length - files.length };
}

/** The feature files and their scenarios, as the brief shows them, each page with its app.md and Covers:. */
function scenariosText(dir, top, scenarios) {
  const out = [];
  const byFile = new Map();
  for (const s of scenarios) { if (!byFile.has(s.file)) byFile.set(s.file, []); byFile.get(s.file).push(s); }
  const apps = new Set();
  for (const [file, list] of byFile) {
    const abs = path.join(dir, file);
    const app = appOf(abs, dir);
    const appFile = path.join(app.dir, 'app.md');
    if (app.text && !apps.has(appFile)) {
      apps.add(appFile);
      const cov = coversOf(abs, dir);
      out.push(`### ${path.relative(top, appFile)} (covers: ${cov.globs.join(', ') || 'nothing named'})\n\n${app.text.trim()}\n`);
    }
    out.push(`### ${path.relative(top, abs)}\n\n\`\`\`gherkin\n${fs.readFileSync(abs, 'utf8').trim()}\n\`\`\`\n`);
    const states = list.map((s) => { let r = null; try { r = JSON.parse(fs.readFileSync(path.join(s.dir, 'result.json'), 'utf8')); } catch { /* none */ } return `${s.name}: ${r ? r.verdict : 'not played'}`; });
    out.push(`Last results: ${states.join('; ')}\n`);
  }
  return out.join('\n');
}

const LAST = path.join('.verdict', 'last-sync');

export async function featuresSync(args, cwd = process.cwd()) {
  const { options } = parseArgs(args, { '--from': true, '--to': true, '--model': true, '--dry-run': false });
  const dir = resolveFeaturesDir(cwd) ?? cwd;
  const top = repoOf(dir);
  if (!top) throw usageError(`${dir} is not in a git repository: sync reads a change from git`);
  const lastFile = path.join(top, LAST);
  const remembered = fs.existsSync(lastFile) ? fs.readFileSync(lastFile, 'utf8').trim() : '';
  const from = options.from ?? (remembered || 'HEAD');
  const to = options.to ?? '';
  for (const ref of [from, to].filter(Boolean)) if (git(top, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`) === null) throw usageError(`no commit "${ref}" in ${top}`);
  const change = changeOf(top, from, to);
  const scenarios = featureFiles(dir).length ? readScenarios(dir) : [];
  const head = (git(top, 'rev-parse', to || 'HEAD') ?? '').trim();
  const fromSha = (git(top, 'rev-parse', '--short', from) ?? '').trim();
  const what = `${options.from ? '' : remembered ? 'since the last sync, ' : 'what is not committed, '}${from}${fromSha && fromSha !== from ? ` (${fromSha})` : ''} → ${to || 'the working tree'}`;

  // the state of the scenarios as they are, whatever the change
  const st = scenarios.map((s) => { let r = null; try { r = JSON.parse(fs.readFileSync(path.join(s.dir, 'result.json'), 'utf8')); } catch { /* none */ } return statusOf(s, r, dir).state; });
  const count = (k) => st.filter((x) => x === k).length;
  console.log(`# ${NAME} features sync — ${what}\n`);
  console.log(`Scenarios: ${scenarios.length} in ${featureFiles(dir).length} feature files — ${count('fresh')} fresh, ${count('stale')} stale, ${count('unplayed')} not played`);
  console.log(`The change: ${change.files.length} files${change.noise ? ` (and ${change.noise} left out: run evidence, locks, builds, pictures)` : ''}`);
  for (const f of change.files) console.log(`  ${f.status} ${f.was ? `${f.was} → ` : ''}${f.file}`);
  if (!change.files.length) { console.log('\nNothing changed that a scenario could be about.'); if (!options['dry-run'] && !to) remember(lastFile, head); return 0; }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outRel = path.join('.verdict', 'sync', stamp);
  const out = path.join(top, outRel);
  const brief = [
    fill(path.join(ROOT, 'briefs', 'sync.md'), { change: what, range: change.range, out: outRel }),
    '## The change\n',
    ...change.files.map((f) => `### ${f.status} ${f.was ? `${f.was} → ` : ''}${f.file}${f.untracked ? ' (new, not committed)' : ''}\n\n\`\`\`diff\n${f.text}\n\`\`\`\n`),
    '## The scenarios\n',
    scenarios.length ? scenariosText(dir, top, scenarios) : 'There are no feature files yet.',
  ].join('\n');

  const model = options.model ?? defaultModel();
  const harness = harnessOf();
  if (options['dry-run']) { console.log(`\n## The brief (${brief.length} characters, on ${model})\n\n${brief}`); return 0; }
  const [hw, hok, hdetail] = harnessCheck(harness);
  if (!hok) { console.error(`MISSING  ${hw}: ${hdetail}`); return 1; }

  fs.mkdirSync(out, { recursive: true });
  const mcp = path.join(out, 'mcp.json');
  fs.writeFileSync(mcp, JSON.stringify({ mcpServers: {} }));
  const before = git(top, 'status', '--porcelain');
  console.error(`\n▸ reading the change and ${scenarios.length} scenarios on ${model}; a few minutes. What the agent says goes to ${path.join(outRel, 'agent.log')}`);
  const code = await runAgent({ harness, cwd: top, brief, model, mcp, allow: ['read', 'write', 'shell'], dirs: [], log: path.join(out, 'agent.log'), who: login() });
  fs.rmSync(mcp, { force: true });
  const after = git(top, 'status', '--porcelain');
  const strayed = diffLines(before, after).filter((l) => !l.includes('.verdict/'));
  if (strayed.length) console.error(`▸ the agent changed files outside ${outRel} — look at them:\n${strayed.map((l) => '  ' + l).join('\n')}`);

  let p;
  try { p = JSON.parse(fs.readFileSync(path.join(out, 'proposals.json'), 'utf8')); } catch { console.error(`${NAME}: the agent left no proposals.json (it ended with ${code}); see ${path.join(outRel, 'agent.log')}`); return 1; }
  const md = report(p, what);
  fs.writeFileSync(path.join(out, 'proposals.md'), md);
  console.log('\n' + md);
  if (!to) remember(lastFile, head);
  console.log(`\nKept in ${path.join(outRel, 'proposals.md')}${to ? '' : `. The next sync starts at ${head.slice(0, 8)}`}.`);
  return 0;
}

function remember(file, sha) { if (!sha) return; fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, sha + '\n'); }
function diffLines(a, b) { const was = new Set((a ?? '').split('\n')); return (b ?? '').split('\n').filter((l) => l && !was.has(l)); }

/** The proposals as a person reads them. */
export function report(p, what) {
  const list = p.proposals ?? [];
  const by = (a) => list.filter((x) => x.action === a);
  const parts = [`## What the change means for the scenarios (${what})\n`, p.summary ?? '', ''];
  const sect = (title, a, body) => { const xs = by(a); if (!xs.length) return; parts.push(`### ${title} (${xs.length})\n`); for (const x of xs) parts.push(body(x)); };
  const code = (x) => (x.code ?? []).length ? `\n  code: ${x.code.join(', ')}` : '';
  sect('Add a scenario', 'add', (x) => `- **${x.scenario}** → \`${x.file}\`\n  ${x.why}${code(x)}\n\n\`\`\`gherkin\n${(x.gherkin ?? '').trim()}\n\`\`\`\n`);
  sect('Edit a scenario', 'edit', (x) => `- **${x.scenario}** in \`${x.file}\`\n  ${x.why}${code(x)}\n\n\`\`\`gherkin\n${(x.gherkin ?? '').trim()}\n\`\`\`\n`);
  sect('Remove a scenario', 'remove', (x) => `- **${x.scenario}** in \`${x.file}\`\n  ${x.why}${code(x)}\n`);
  sect('Covered as it is: play again', 'covered', (x) => `- **${x.scenario}** in \`${x.file}\`\n  ${x.why}${code(x)}\n`);
  if (!list.some((x) => x.action !== 'covered')) parts.push('No scenario to add, edit or remove.\n');
  if ((p.unseen ?? []).length) { parts.push(`### Nothing a person sees (${p.unseen.length} files)\n`); for (const u of p.unseen) parts.push(`- \`${u.file}\` — ${u.why}`); }
  return parts.join('\n').trimEnd();
}
