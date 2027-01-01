// How a scenario is going while it is played: the steps its agent has judged so far (progress.jsonl, a line a
// step, as the runner's brief asks) and the step it is on (the last step it opened as a group in a browser's
// trace, read from its log; else the first step not judged yet).
import fs from 'node:fs';
import path from 'node:path';

const STATUS = new Set(['pass', 'fail', 'not-played']);
const seen = new Map();   // log file -> { size, step }: a log grows by megabytes, only what was added is read

function stepInLog(file) {
  let size = 0;
  try { size = fs.statSync(file).size; } catch { return 0; }
  const kept = seen.get(file) ?? { size: 0, step: 0 };
  if (size < kept.size) { kept.size = 0; kept.step = 0; }
  if (size > kept.size) {
    const from = Math.max(0, kept.size - 200);   // a call cut in two by the last reading is read whole
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - from);
      fs.readSync(fd, buf, 0, buf.length, from);
      for (const m of buf.toString('utf8').matchAll(/tracing\.group\(\\?['"`](\d{1,3}) ·/g)) kept.step = Number(m[1]);
    } finally { fs.closeSync(fd); }
    kept.size = size;
    seen.set(file, kept);
  }
  return kept.step;
}

/** { current, steps: [{ n, status }] } of a run's folder while it is played; `total`: how many steps the scenario has. */
export function progressOf(dir, total) {
  const judged = new Map();
  try {
    for (const line of fs.readFileSync(path.join(dir, 'progress.jsonl'), 'utf8').split('\n')) {
      try { const p = JSON.parse(line); if (Number.isInteger(p.n) && p.n >= 1 && p.n <= total && STATUS.has(p.status)) judged.set(p.n, p.status); } catch { /* a line half written */ }
    }
  } catch { /* nothing judged yet */ }
  const opened = stepInLog(path.join(dir, 'agent.log'));
  let current = opened && opened <= total && !judged.has(opened) ? opened : 0;
  if (!current) for (let n = 1; n <= total && !current; n++) if (!judged.has(n)) current = n;
  return { current: current || null, steps: [...judged].sort((a, b) => a[0] - b[0]).map(([n, status]) => ({ n, status })) };
}
