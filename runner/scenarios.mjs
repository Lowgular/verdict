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
 * Which scenarios a command means: none given is all; a feature's name (or its file) is its scenarios;
 * "<feature>/<slug>" or the start of a slug is one; @tag (or tag) given with --tag keeps those with the tag.
 */
export function chooseScenarios(all, picks = [], tags = []) {
  let chosen = all;
  if (picks.length) {
    const means = (s, p) => s.feature === p || s.file === p || s.id === p || s.id.startsWith(p.includes('/') ? p : `${s.feature}/${p}`);
    chosen = all.filter((s) => picks.some((p) => means(s, p)));
    const unknown = picks.filter((p) => !all.some((s) => means(s, p)));
    if (unknown.length) return { chosen: [], unknown };
  }
  const want = tags.map((t) => t.replace(/^@/, ''));
  if (want.length) chosen = chosen.filter((s) => want.some((t) => s.tags.includes(t)));
  return { chosen, unknown: [] };
}
