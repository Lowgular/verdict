// The viewer's side, as the runner uses it: the scenarios with their checksums and states, and the folder a run
// is left in. The runner works none of this out itself: it asks verdict's own command (bin/cli.mjs scenarios,
// runs begin, runs commit), so a run is always kept under what the viewer will look for.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, usageError } from '../server/config.mjs';

/** The runner's own folder: its brief and its harnesses. */
export const RUNNER = path.dirname(fileURLToPath(import.meta.url));

/** Runs a verdict command in a folder: its output, or a usage error with what it said. */
export function verdict(args, cwd = process.cwd()) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'cli.mjs'), ...args], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  // status and scenarios end with 1 when something is to do: that is an answer, not a failure
  if (r.error || (r.status !== 0 && !(r.status === 1 && r.stdout.trim()))) {
    throw usageError(`${args.join(' ')}: ${(r.stderr || r.stdout || String(r.error ?? '')).trim().split('\n').filter((l) => !l.startsWith('Try:')).slice(0, 3).join(' ')}`);
  }
  return r.stdout;
}
export const verdictJson = (args, cwd) => JSON.parse(verdict([...args, '--json'], cwd));

/** A brief with its {{names}} filled; a name nothing was given for is an error, not a blank. */
export function fill(file, values) {
  return fs.readFileSync(file, 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => {
    if (!(k in values)) throw new Error(`${path.basename(file)}: nothing was given for {{${k}}}`);
    return values[k];
  });
}
