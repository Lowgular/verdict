// Secrets: logins and passwords a run needs and the tester must never see. A repo keeps them beside its
// environments, in .verdict/.env (every environment) and .verdict/.env.<environment> (one), both kept out of
// git. The tester is told only their names and writes $NAME$ where one goes (a field, a URL); verdict's proxy
// in front of the browser (artifacts/mcp-secrets.mjs) puts the value in on the way to the browser and takes
// every value out again, as $NAME$, on the way back. The trace is scrubbed the same way before it is kept.
import fs from 'node:fs';
import path from 'node:path';

export const SECRET = /\$([A-Z][A-Z0-9_]*)\$/g;

/** KEY=VALUE lines (# comments, optional quotes, optional "export "). */
export function parseDotenv(text) {
  const out = {};
  for (const raw of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
    if (!m || raw.trim().startsWith('#')) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (v) out[m[1]] = v;
  }
  return out;
}

/** The secret files of an environment, beside its environments.json: the ones that exist, shared first. */
export function secretFiles(envFile, envName) {
  const dir = path.dirname(envFile);
  return ['.env', ...(envName ? [`.env.${envName}`] : [])].map((f) => path.join(dir, f)).filter((f) => fs.existsSync(f));
}

/** The values of those files, a later file winning. */
export function readSecrets(files) {
  return Object.assign({}, ...files.map((f) => parseDotenv(fs.readFileSync(f, 'utf8'))));
}

/** $NAME$ also written with escaped signs (\\$NAME\\$, as in code): the value goes in their place all the same. */
const SECRET_LOOSE = /\\?\$([A-Z][A-Z0-9_]*)\\?\$/g;

/** $NAME$ replaced by its value; a name with no value is left as it is. */
export function reveal(text, secrets) {
  return text.replace(SECRET_LOOSE, (all, k) => (k in secrets ? secrets[k] : all));
}

/** The secrets with these names first: a value two names share comes back as the one used last. */
export function preferring(secrets, names) {
  return Object.fromEntries([...names.filter((k) => k in secrets).map((k) => [k, secrets[k]]), ...Object.entries(secrets).filter(([k]) => !names.includes(k))]);
}

/**
 * Every form a value can take in what comes back (as typed, URL-encoded, JSON-escaped, and user:password in
 * base64 for each pair of a login), longest first, each with the $NAME$ it becomes.
 */
export function redactions(secrets, pairs = []) {
  const list = [];
  const add = (value, token) => { if (value && value.length >= 3 && !list.some(([v]) => v === value)) list.push([value, token]); };
  for (const [k, v] of Object.entries(secrets)) {
    add(v, `$${k}$`);
    add(encodeURIComponent(v), `$${k}$`);
    add(JSON.stringify(v).slice(1, -1), `$${k}$`);
  }
  for (const [u, p] of pairs) {
    if (secrets[u] && secrets[p]) add(Buffer.from(`${secrets[u]}:${secrets[p]}`).toString('base64'), `$${u}:${p}$`);
  }
  return list.sort((a, b) => b[0].length - a[0].length);
}

/** Text with every form of every value replaced by its $NAME$. */
export function redact(text, list) {
  let out = text;
  for (const [v, token] of list) out = out.split(v).join(token);
  return out;
}

/** The same, in a file's bytes (a trace, a network log, a resource): rewritten only when something was found. */
export function redactFile(file, list) {
  const buf = fs.readFileSync(file);
  let out = buf;
  for (const [v, token] of list) {
    const needle = Buffer.from(v);
    if (out.indexOf(needle) === -1) continue;
    const parts = [];
    let at = 0;
    for (let i = out.indexOf(needle); i !== -1; i = out.indexOf(needle, at)) { parts.push(out.subarray(at, i), Buffer.from(token)); at = i + needle.length; }
    parts.push(out.subarray(at));
    out = Buffer.concat(parts);
  }
  if (out !== buf) fs.writeFileSync(file, out);
  return out !== buf;
}

/** Every file under a folder, scrubbed; how many were changed. */
export function redactTree(dir, list) {
  if (!list.length || !fs.existsSync(dir)) return 0;
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) n += redactTree(p, list);
    else if (e.isFile() && redactFile(p, list)) n++;
  }
  return n;
}
