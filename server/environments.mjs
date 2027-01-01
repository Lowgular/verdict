// Environments: where a run plays and what it may do there. A repo keeps them in .verdict/environments.json,
// found in the features folder or any folder above it. Each environment gives the tokens ({{app}}, {{api}},
// {{mailhog}}…) that app.md and the feature files are written with, a note for the tester, and a guard that
// verdict enforces itself, not the tester: which scenarios may run there (by tag), whether a run needs
// --confirm <name>, and which origins the browsers may not reach (or the only ones they may).
//
// {
//   "default": "staging",
//   "environments": {
//     "staging": {
//       "tokens": { "app": "https://staging-epaka.pl", "api": "https://api.staging-epaka.pl/v1" },
//       "notes": "Test payments in the sandbox are allowed.",
//       "guard": { "block": ["https://www.epaka.pl"], "skip": ["tester"] }
//     },
//     "prod": {
//       "tokens": { "app": "https://www.epaka.pl" },
//       "guard": { "only": ["readonly"], "confirm": true }
//     }
//   }
// }
import fs from 'node:fs';
import path from 'node:path';
import { usageError } from './config.mjs';

export const ENV_FILE = path.join('.verdict', 'environments.json');
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** {{name}}, also {{ name }}; {{ name() }} is a value the environment works out (for now, the token's fixed value). */
const TOKEN = /\{\{\s*([A-Za-z][\w-]*)(\(\))?\s*\}\}/g;
const ORIGIN = /^https?:\/\/(\*\.)?[^\s/*]+$/;

/** The nearest .verdict/environments.json at or above `dir`: { file, doc }, or null. A broken one is an error. */
export function findEnvironments(dir) {
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    const file = path.join(at, ENV_FILE);
    if (fs.existsSync(file)) {
      let doc;
      try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw usageError(`${file} is not JSON: ${e.message}`); }
      if (!isObject(doc) || !isObject(doc.environments) || !Object.keys(doc.environments).length) {
        throw usageError(`${file} needs "environments": { "<name>": { "tokens": { "app": "<address>" } } }`);
      }
      return { file, doc };
    }
    if (path.dirname(at) === at) return null;
  }
}

const list = (v, what, file) => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x)) throw usageError(`${file}: ${what} is a list of strings`);
  return v;
};

/**
 * One environment, checked: { name, tokens, notes, guard: { only, skip, block, allow, confirm } }.
 * `name`: the one asked for; none, the file's "default"; with no default and one environment, that one.
 */
export function chooseEnvironment({ file, doc }, name) {
  const names = Object.keys(doc.environments);
  const pick = name || doc.default || (names.length === 1 ? names[0] : '');
  if (!pick) throw usageError(`which environment? ${file} has ${names.join(', ')} and no "default": add --env <name>`);
  const e = doc.environments[pick];
  if (!isObject(e)) throw usageError(`no environment "${pick}" in ${file} (there: ${names.join(', ')})`);
  const tokens = isObject(e.tokens) ? e.tokens : {};
  for (const [k, v] of Object.entries(tokens)) {
    if (!/^[A-Za-z][\w-]*$/.test(k) || typeof v !== 'string') throw usageError(`${file}: ${pick}.tokens.${k} must be a string, its name letters, digits, - or _`);
  }
  const g = isObject(e.guard) ? e.guard : {};
  const guard = {
    only: list(g.only, `${pick}.guard.only`, file).map((t) => t.replace(/^@/, '')),
    skip: list(g.skip, `${pick}.guard.skip`, file).map((t) => t.replace(/^@/, '')),
    block: list(g.block, `${pick}.guard.block`, file),
    allow: list(g.allow, `${pick}.guard.allow`, file),
    confirm: g.confirm === true,
  };
  for (const o of [...guard.block, ...guard.allow]) {
    if (!ORIGIN.test(o)) throw usageError(`${file}: "${o}" in ${pick}.guard is not an origin like https://example.com or https://*.example.com`);
  }
  // the browser's own login for a site behind basic auth: values as $NAME$ secrets, filled only by the proxy
  const hc = isObject(e.browser) && isObject(e.browser.httpCredentials) ? e.browser.httpCredentials : null;
  if (hc && (typeof hc.username !== 'string' || typeof hc.password !== 'string')) throw usageError(`${file}: ${pick}.browser.httpCredentials needs "username" and "password" ($NAME$ of .verdict/.env.${pick})`);
  const httpCredentials = hc ? { username: hc.username, password: hc.password, ...(typeof hc.origin === 'string' ? { origin: hc.origin } : {}) } : null;
  // with secrets, pictures of the page stay out of the tester's sight unless "images": "allow" (a page that shows a value)
  const images = isObject(e.browser) && ['allow', 'omit'].includes(e.browser.images) ? e.browser.images : '';
  return { name: pick, tokens: { ...tokens }, notes: typeof e.notes === 'string' ? e.notes.trim() : '', guard, httpCredentials, images };
}

/** Does an origin pattern (https://host or https://*.host) match the URL's origin? */
export function originMatches(pattern, url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  const m = /^(https?):\/\/(\*\.)?(.+)$/.exec(pattern);
  if (!m || `${m[1]}:` !== u.protocol) return false;
  const host = u.host;
  return m[2] ? host.endsWith('.' + m[3]) : host === m[3];
}

/** Why the browsers could not open `url` under this guard, or '' when they can. */
export function blockedBy(guard, url) {
  const b = guard.block.find((p) => originMatches(p, url));
  if (b) return `it is blocked (${b})`;
  if (guard.allow.length && !guard.allow.some((p) => originMatches(p, url))) return `it is not among the allowed origins (${guard.allow.join(', ')})`;
  return '';
}

/**
 * Scenarios the guard holds back: { run, held: [{ id, why }] }. Only: a scenario needs one of those tags.
 * Skip: a scenario with one of those tags does not run.
 */
export function guardScenarios(guard, envName, scenarios) {
  const run = [];
  const held = [];
  for (const s of scenarios) {
    const skip = guard.skip.find((t) => s.tags.includes(t));
    if (skip) { held.push({ id: s.id, why: `@${skip} does not run on ${envName}` }); continue; }
    if (guard.only.length && !guard.only.some((t) => s.tags.includes(t))) {
      held.push({ id: s.id, why: `only ${guard.only.map((t) => '@' + t).join(', ')} run on ${envName}` });
      continue;
    }
    run.push(s);
  }
  return { run, held };
}

/** Text with its {{tokens}} replaced, in one pass. A token the environment does not give is an error. */
export function withTokens(text, tokens, where, envName) {
  return text.replace(TOKEN, (all, k, call) => {
    if (!(k in tokens)) throw usageError(`${where} uses ${call ? `{{ ${k}() }}` : `{{${k}}}`}, but ${envName ? `the environment "${envName}" has no such token` : 'there is no such token'} (tokens: ${Object.keys(tokens).join(', ') || 'none'})`);
    return tokens[k];
  });
}

/** The {{tokens}} a text uses. */
export const tokensIn = (text) => [...new Set([...text.matchAll(TOKEN)].map((m) => m[1]))];
