// The features folder: the golden behaviour of an app, as Gherkin feature files, and an app.md that says how
// to play them against the running app (who the people are, where, how to set a scene up). Every scenario of
// every *.feature file is one artifact: a tester plays it in a browser per person and leaves, beside the
// feature files, <feature>/<scenario>/ with a frame per step, a video per person and result.json.
//
// The reader is a small Gherkin reader, enough for feature files as people write them: Feature, its
// description, Background, Rule with its description, tags, Scenario (and Scenario Outline with its Examples,
// kept as text), steps with their doc strings and tables.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const STEP = /^(Given|When|Then|And|But|\*)\s/;
const isName = (s) => /^[a-z0-9][a-z0-9-]*$/.test(s);

/** "A draft is private until it is published" -> "a-draft-is-private-until-it-is-published" */
export const slug = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'scenario';

/**
 * One feature file.
 * @returns {{ name, description, background: Step[], scenarios: Scenario[] }}
 *   Step: { keyword, text, kind: 'given'|'when'|'then', line, extra: string }   (extra: its doc string or table)
 *   Scenario: { name, tags, rule, ruleText, steps: Step[], line }
 */
export function parseFeature(text) {
  const lines = text.split(/\r?\n/);
  const feature = { name: '', description: '', background: [], scenarios: [] };
  let tags = [], rule = null, ruleTags = [], featureTags = [], target = null, mode = 'none', kind = 'given', doc = null;
  let last = null;
  const describe = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i], line = raw.trim();
    // a doc string: everything up to its closing fence belongs to the step before it
    if (doc !== null) {
      if (line === doc) { doc = null; if (last) last.extra += raw.replace(/^\s*/, '') + '\n'; continue; }
      if (last) last.extra += raw + '\n';
      continue;
    }
    if (line === '"""' || line === '```') { doc = line; if (last) last.extra += line + '\n'; continue; }
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('@')) { tags.push(...line.split(/\s+/).filter((t) => t.startsWith('@')).map((t) => t.slice(1))); continue; }
    const head = /^(Feature|Background|Rule|Scenario Outline|Scenario Template|Scenario|Example|Examples|Scenarios):\s*(.*)$/.exec(line);
    if (head) {
      const [, key, name] = head;
      if (key === 'Feature') { feature.name = name; featureTags = tags; mode = 'feature'; }
      else if (key === 'Background') { mode = 'background'; target = null; }
      else if (key === 'Rule') { rule = { name, text: [] }; ruleTags = tags; mode = 'rule'; target = null; }
      else if (key === 'Examples' || key === 'Scenarios') { mode = 'examples'; if (target) target.examples = (target.examples ?? '') + line + '\n'; }
      else {
        target = { name, tags: [...featureTags, ...ruleTags, ...tags], rule: rule?.name ?? '', ruleText: rule ? rule.text.join('\n') : '', steps: [], line: i + 1 };
        feature.scenarios.push(target);
        mode = 'scenario'; kind = 'given';
      }
      tags = [];
      last = null;
      continue;
    }
    const step = STEP.exec(line);
    if (step && (mode === 'background' || mode === 'scenario')) {
      const kw = step[1];
      if (kw === 'Given') kind = 'given'; else if (kw === 'When') kind = 'when'; else if (kw === 'Then') kind = 'then';
      last = { keyword: kw, text: line, kind, line: i + 1, extra: '' };
      (mode === 'background' ? feature.background : target.steps).push(last);
      continue;
    }
    if (line.startsWith('|')) {
      if (mode === 'examples' && target) target.examples += line + '\n';
      else if (last) last.extra += line + '\n';
      continue;
    }
    // free text: a step written over more than one line, or the description of the feature or of a rule
    if ((mode === 'background' || mode === 'scenario') && last) last.text += ' ' + line;
    else if (mode === 'feature') describe.push(line);
    else if (mode === 'rule') rule.text.push(line);
  }
  feature.description = describe.join('\n');
  return feature;
}

/** The text of one step, with what belongs to it. */
export const stepText = (s) => s.text + (s.extra ? '\n' + s.extra.replace(/\n$/, '').split('\n').map((l) => '    ' + l.trim()).join('\n') : '');

const featureFilesExist = (d) => { try { return fs.statSync(d).isDirectory() && featureFiles(d).length > 0; } catch { return false; } };

/**
 * The folder the feature files are in: the one given (or the current one) when it has *.feature files,
 * else its tests/features or features, else the folder itself when feature files lie anywhere under it (a
 * repository's root, with each page's e2e/ folder). null when none has.
 */
export function resolveFeaturesDir(from = process.cwd()) {
  const has = (d) => { try { return fs.readdirSync(d).some((f) => f.endsWith('.feature')); } catch { return false; } };
  for (const d of [from, path.join(from, 'tests', 'features'), path.join(from, 'features')]) if (has(d) || (d !== from && featureFilesExist(d))) return fs.realpathSync(d);
  return featureFilesExist(from) ? fs.realpathSync(from) : null;
}

/** Folders never searched for feature files: dependencies and what builds leave. */
const SKIP = new Set(['node_modules', 'dist', 'build', 'coverage', 'out', 'target', 'vendor', 'storybook-static']);

/** Whether a path (relative to the features folder) is one of its feature files: not under a skipped or hidden folder. */
export const isFeatureFile = (rel) => rel.endsWith('.feature') && !rel.split('/').some((p) => p.startsWith('.') || SKIP.has(p));

/** Where feature files are read from: the folder itself. Another source (a commit: git.mjs) has the same two functions. */
export const folderSource = (dir) => ({ files: () => featureFiles(dir), read: (file) => fs.readFileSync(path.join(dir, file), 'utf8') });

const squash = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
/**
 * The checksum of what a scenario says a person does and sees: the texts of its steps, Background first, in
 * order (each with its table or doc string), and its Examples. White space does not count, nor the scenario's
 * name, its tags, the feature's description or anything outside the scenario: a run belongs to these words,
 * and to nothing else. Given the step texts a tester wrote into result.json it yields the same.
 */
export function checksumOfTexts(texts, examples = '') {
  return crypto.createHash('sha1').update([...texts.map(squash), '--', squash(examples)].join('\n')).digest('hex').slice(0, 16);
}
export const checksumOf = (s) => checksumOfTexts([...(s.background ?? []), ...(s.steps ?? [])].map((x) => x.text + (x.extra ? '\n' + x.extra : '')), s.examples ?? '');

/** The nearest app.md above a feature file, up to the features folder: its folder and its words. */
export function appOf(featureFile, featuresDir) {
  for (let d = path.dirname(featureFile); ; d = path.dirname(d)) {
    const f = path.join(d, 'app.md');
    if (fs.existsSync(f)) return { dir: d, text: fs.readFileSync(f, 'utf8') };
    if (d === featuresDir || d === path.dirname(d) || !d.startsWith(featuresDir)) return { dir: path.dirname(featureFile), text: '' };
  }
}

/** Where to play a scenario from (the folder of its app.md) and its id there. */
export function playOf(s, featuresDir) {
  const app = appOf(path.join(featuresDir, s.file), featuresDir);
  const dir = path.relative(featuresDir, app.dir).split(path.sep).join('/');
  return { dir, id: dir ? s.id.slice(dir.length + 1) : s.id };
}

/** The feature files of a folder and of the folders in it, relative to it ("list.feature", "admin/roles.feature"). */
export function featureFiles(dir) {
  const out = [];
  const walk = (rel) => {
    let entries = [];
    try { entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || SKIP.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.name.endsWith('.feature')) out.push(r);
    }
  };
  walk('');
  return out;
}

/**
 * Every scenario of every feature file of a folder (and of its folders), with what its tester needs and where
 * its artifact goes.
 * @returns {Array<{ id, feature, file, featureName, featureText, background, name, tags, rule, ruleText, steps, line, dir }>}
 *   file: the feature file, relative to the folder; feature: that path without ".feature";
 *   id: "<feature>/<scenario slug>" (unique: a repeated name gets -2, -3); dir: <folder>/<id>;
 *   checksum: of its steps (checksumOf). source: where the files are read from (the folder, or a commit)
 */
export function readScenarios(dir, source = folderSource(dir)) {
  const out = [];
  for (const file of source.files()) {
    const feature = file.slice(0, -'.feature'.length).split('/').map((p) => (isName(p) ? p : slug(p))).join('/');
    let text; try { text = source.read(file); } catch { continue; }
    const parsed = parseFeature(text);
    const seen = new Map();
    for (const s of parsed.scenarios) {
      const base = slug(s.name);
      const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
      const id = `${feature}/${n > 1 ? `${base}-${n}` : base}`;
      const one = { id, feature, file, featureName: parsed.name, featureText: parsed.description, background: parsed.background, ...s, dir: path.join(dir, id) };
      out.push({ ...one, checksum: checksumOf(one) });
    }
  }
  return out;
}

/** app.md of the features folder: how to play scenarios against the app. '' when there is none. */
export const readFeaturesApp = (dir) => { try { return fs.readFileSync(path.join(dir, 'app.md'), 'utf8'); } catch { return ''; } };

/** The nearest .verdict/app.md at or above `dir`: what holds for every scenario of the repository, on every environment. '' when there is none. */
export function readRepoApp(dir) {
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    const f = path.join(at, '.verdict', 'app.md');
    if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8');
    if (path.dirname(at) === at) return '';
  }
}

/**
 * The people of app.md: the logins in the first column of its table, written as `login` — each gets a browser
 * of their own. [] when app.md names none.
 */
export function peopleOf(app) {
  // only the rows of a table whose first column is headed "Login": other tables (files, data) name no one
  const people = [];
  let inLogins = false;
  for (const raw of app.split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('|')) { inLogins = false; continue; }
    const first = line.split('|')[1]?.trim() ?? '';
    if (/^-+:?$|^:?-+:?$/.test(first)) continue;                       // the separator row
    if (!first.startsWith('`')) { inLogins = /^logins?$/i.test(first); continue; }
    const m = /^`([^`|]+)`$/.exec(first);
    if (inLogins && m && !people.includes(m[1])) people.push(m[1]);
  }
  return people;
}

/**
 * Whether a scenario's tag is the one asked for: "@PROJ-12" or "PROJ-12", any case; * stands for anything
 * ("PROJ-*": every tag of that project's tickets).
 */
export function tagMatcher(pattern) {
  const re = new RegExp('^' + String(pattern).trim().replace(/^@/, '').split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
  return (tag) => re.test(tag);
}

/**
 * Which scenarios a command means: none given is all; a feature's name is its scenarios; "<feature>/<slug>"
 * or the start of a slug is one; @tag (or tag) given with --tag keeps those with the tag.
 */
export function chooseScenarios(all, picks = [], tags = []) {
  let chosen = all;
  if (picks.length) {
    const unknown = [];
    chosen = all.filter((s) => picks.some((p) => s.feature === p || s.id === p || s.id.startsWith(p.includes('/') ? p : `${s.feature}/${p}`)));
    for (const p of picks) if (!all.some((s) => s.feature === p || s.id === p || s.id.startsWith(p.includes('/') ? p : `${s.feature}/${p}`))) unknown.push(p);
    if (unknown.length) return { chosen: [], unknown };
  }
  const want = tags.map(tagMatcher);
  if (want.length) chosen = chosen.filter((s) => want.some((is) => s.tags.some(is)));
  return { chosen, unknown: [] };
}
