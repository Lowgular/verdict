// The scenarios, as verdict gives them (`verdict scenarios --json`): the tester reads no feature file itself, so
// a scenario's id, its steps and the checksum a run is kept under are verdict's, and cannot differ from the
// viewer's. What is here is only what a tester does with them: choosing, and reading app.md.
import fs from 'node:fs';
import path from 'node:path';

/** The text of one step, with what belongs to it. */
export const stepText = (s) => s.text + (s.extra ? '\n' + s.extra.replace(/\n$/, '').split('\n').map((l) => '    ' + l.trim()).join('\n') : '');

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
 * Which scenarios a command means, by where they are: nothing given is every scenario; a folder is every
 * scenario of the feature files in it and below it; a feature file is its scenarios; <file>.feature:<line> is
 * the scenario that line is in. Paths are read from the folder the command is run in. --tag keeps those with
 * the tag (@core or core). `unknown`: the paths that are no feature file, no folder, or hold no scenario.
 */
export function chooseScenarios(all, featuresDir, cwd = featuresDir, paths = [], tags = []) {
  let chosen = all;
  const unknown = [];
  if (paths.length) {
    const picked = new Set();
    for (const given of paths) {
      const m = /^(.*\.feature):(\d+)$/.exec(given);
      const abs = path.resolve(cwd, m ? m[1] : given);
      const rel = path.relative(featuresDir, abs).split(path.sep).join('/');
      let found = [];
      if (/\.feature$/.test(abs)) {
        found = all.filter((s) => s.file === rel);
        // a line: the scenario it is in, that is the last one starting at or above it
        if (m && found.length) { const at = found.filter((s) => s.line <= Number(m[2])).sort((x, y) => y.line - x.line)[0]; found = at ? [at] : []; }
      } else if (rel === '' || (featuresDir + path.sep).startsWith(abs + path.sep)) found = all;   // the features folder, or one above it
      else if (!rel.startsWith('..')) found = all.filter((s) => s.file.startsWith(rel + '/'));
      if (!found.length) unknown.push(given);
      for (const s of found) picked.add(s);
    }
    if (unknown.length) return { chosen: [], unknown };
    chosen = all.filter((s) => picked.has(s));
  }
  // a tag as it is written, any case; * stands for anything ("PROJ-*")
  const want = tags.map((t) => new RegExp('^' + t.trim().replace(/^@/, '').split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i'));
  if (want.length) chosen = chosen.filter((s) => want.some((re) => s.tags.some((t) => re.test(t))));
  return { chosen, unknown: [] };
}
