#!/usr/bin/env node
// A stdio MCP proxy in front of a browser's MCP server, so a tester can use a secret it never sees:
//
//   node mcp-secrets.mjs --secrets <file>[,<file>…] [--pairs USER:PASS,…] -- <command> <args…>
//
// - The server's --config file, when it has $NAME$ in it (a login for basic auth), is filled into a private
//   copy the server reads instead; the copy is removed when the server ends.
// - Calls to the server's tools get $NAME$ replaced by the value in their arguments.
// - Everything the server sends back has every value (typed, URL-encoded, JSON-escaped, base64 of a login)
//   replaced by $NAME$ again, so a value never reaches the tester, not even read back from the page.
// The values are read here from the files; the tester's config names only the files.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { readSecrets, redact, redactions, reveal, preferring } from '../server/secrets.mjs';

const argv = process.argv.slice(2);
const cut = argv.indexOf('--');
if (cut === -1 || cut === argv.length - 1) { process.stderr.write('mcp-secrets: usage: --secrets <files> [--pairs U:P,…] -- <command> <args…>\n'); process.exit(2); }
const own = argv.slice(0, cut);
let [command, ...args] = argv.slice(cut + 1);
const opt = (name) => { const i = own.indexOf(name); return i === -1 ? '' : own[i + 1] ?? ''; };
const secrets = readSecrets(opt('--secrets').split(',').filter(Boolean));
const pairs = opt('--pairs').split(',').filter(Boolean).map((p) => p.split(':'));
let list = redactions(secrets, pairs);
// --log <file>: each tool call that used a secret, by name only (and any $NAME$ left unknown), for after the run
const logFile = opt('--log');
const note = (line) => { if (logFile) try { fs.appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`); } catch { /* no log */ } };

// a config with $NAME$ in it: a private, filled copy
let tmp = null;
const ci = args.indexOf('--config');
if (ci !== -1 && args[ci + 1]) {
  const text = fs.readFileSync(args[ci + 1], 'utf8');
  const filled = reveal(text, secrets);
  if (filled !== text) {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verdict-secrets-'));
    const file = path.join(tmp, path.basename(args[ci + 1]));
    fs.writeFileSync(file, filled, { mode: 0o600 });
    args = [...args.slice(0, ci + 1), file, ...args.slice(ci + 2)];
  }
}
const cleanup = () => { if (tmp) { fs.rmSync(tmp, { recursive: true, force: true }); tmp = null; } };

/** Strings of a value mapped by fn, images (base64 data) left alone. */
function mapStrings(v, fn) {
  if (typeof v === 'string') return fn(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn));
  if (v && typeof v === 'object') {
    if (v.type === 'image' && typeof v.data === 'string') return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mapStrings(x, fn)]));
  }
  return v;
}

const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });

// tester → server: the values put into tool calls
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let out = line;
  try {
    const msg = JSON.parse(line);
    if (msg && msg.method === 'tools/call' && msg.params?.arguments) {
      const used = new Set(), unknown = new Set();
      mapStrings(msg.params.arguments, (s) => { for (const m of s.matchAll(/\\?\$([A-Z][A-Z0-9_]*)\\?\$/g)) (m[1] in secrets ? used : unknown).add(m[1]); return s; });
      if (used.size || unknown.size) note(`${msg.params.name}: filled ${[...used].map((k) => '$' + k + '$').join(' ') || 'nothing'}${unknown.size ? `; not known: ${[...unknown].map((k) => '$' + k + '$').join(' ')}` : ''}`);
      msg.params.arguments = mapStrings(msg.params.arguments, (s) => reveal(s, secrets));
      // two names with one value: what comes back names the one just used, not the other
      if (used.size) list = redactions(preferring(secrets, [...used]), pairs);
      out = JSON.stringify(msg);
    }
  } catch { /* not JSON: passed as it is */ }
  child.stdin.write(out + '\n');
});
process.stdin.on('end', () => child.stdin.end());

// server → tester: every value taken out again
readline.createInterface({ input: child.stdout }).on('line', (line) => {
  let out;
  try { out = JSON.stringify(mapStrings(JSON.parse(line), (s) => redact(s, list))); } catch { out = redact(line, list); }
  process.stdout.write(out + '\n');
});
readline.createInterface({ input: child.stderr }).on('line', (line) => process.stderr.write(redact(line, list) + '\n'));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code, signal) => { cleanup(); process.exit(code ?? (signal ? 1 : 0)); });
