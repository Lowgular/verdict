// A run as it is kept: what the viewer shows and no more. The same cut the shared store makes of a run
// (remote-store.mjs), made of the run's own folder: each trace with only what the player reads (no page
// files, no DOM snapshots, one frame a step), the tester's log without the pictures in it, and nothing left
// over from playing. result.json, the step frames and the tester's small notes stay as they are.
import fs from 'node:fs';
import path from 'node:path';
import { slimLog, slimTrace } from '../trace.mjs';

function sizeOf(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) n += sizeOf(f);
    else if (e.isFile()) n += fs.statSync(f).size;
  }
  return n;
}

/**
 * @param {string} dir  the run's folder
 * @param {{ video?: boolean, dry?: boolean }} [o]  video: keep its video/ (a film is there only when it was
 *   asked for); dry: change nothing, say what it would come to
 * @returns {{ before: number, after: number }} bytes
 */
export function slimRun(dir, { video = true, dry = false } = {}) {
  const before = sizeOf(dir);
  let saved = 0;
  const put = (file, bytes) => {
    const was = fs.statSync(file).size;
    if (bytes.length >= was) return;   // slim already
    saved += was - bytes.length;
    if (dry) return;
    fs.writeFileSync(file + '.slim', bytes);
    fs.renameSync(file + '.slim', file);
  };
  const drop = (sub) => {
    const f = path.join(dir, sub);
    if (!fs.existsSync(f)) return;
    saved += sizeOf(f);
    if (!dry) fs.rmSync(f, { recursive: true, force: true });
  };
  let traces = [];
  try { traces = fs.readdirSync(path.join(dir, 'trace')).filter((f) => f.endsWith('.zip')); } catch { /* no trace */ }
  for (const t of traces) {
    const file = path.join(dir, 'trace', t);
    try { put(file, slimTrace(file)); } catch { /* not a trace the player reads: left as it is */ }
  }
  const log = path.join(dir, 'agent.log');
  if (fs.existsSync(log)) put(log, Buffer.from(slimLog(fs.readFileSync(log, 'utf8'))));
  drop('.tmp');
  if (!video) drop('video');
  return { before, after: before - saved };
}
