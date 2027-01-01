// A person's Playwright trace (trace/<person>.zip), read for the features view's player: the steps (the groups
// the tester opened, "✓ 08 · …"), the actions in each, the film the browser recorded, its requests and its
// console. Only what the player shows: no page snapshots (Playwright's own viewer renders those).

import fs from 'node:fs';
import zlib from 'node:zlib';

/** The entries of a zip (its central directory): name → where its bytes are. No zip64: traces stay small. */
function entries(buf) {
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('not a zip');
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const map = new Map();
  for (let k = 0; k < count && buf.readUInt32LE(at) === 0x02014b50; k++) {
    const method = buf.readUInt16LE(at + 10), csize = buf.readUInt32LE(at + 20), size = buf.readUInt32LE(at + 24);
    const nlen = buf.readUInt16LE(at + 28), xlen = buf.readUInt16LE(at + 30), clen = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nlen);
    if (!name.endsWith('/')) map.set(name, { method, csize, size, local });
    at += 46 + nlen + xlen + clen;
  }
  return map;
}

function bytesOf(buf, e) {
  const nlen = buf.readUInt16LE(e.local + 26), xlen = buf.readUInt16LE(e.local + 28);
  const data = buf.subarray(e.local + 30 + nlen + xlen, e.local + 30 + nlen + xlen + e.csize);
  return e.method === 0 ? Buffer.from(data) : zlib.inflateRawSync(data);
}

// the last few zips read, by file and time: the player asks for many frames of the same one
const cache = new Map();
function open(file) {
  const stat = fs.statSync(file);
  const key = `${file}:${stat.mtimeMs}:${stat.size}`;
  let z = cache.get(key);
  if (!z) {
    const buf = fs.readFileSync(file);
    z = { buf, map: entries(buf), model: null };
    cache.set(key, z);
    while (cache.size > 6) cache.delete(cache.keys().next().value);
  }
  return z;
}

/** One file of the trace (a film frame, a resource), or null when the zip has no such entry. */
export function traceEntry(file, name) {
  const z = open(file);
  const e = z.map.get(name);
  return e ? bytesOf(z.buf, e) : null;
}

const GROUP = /^(?:([✓✗○])\s*)?(\d{2}) · ([\s\S]*)$/;
const quote = (s, max = 80) => { const t = String(s ?? ''); return `"${t.length > max ? t.slice(0, max) + '…' : t}"`; };

/** A selector as a person reads it: internal:role=button[name="Zaloguj"i] → button "Zaloguj". */
export function readable(sel) {
  if (!sel) return '';
  return String(sel).split(' >> ').map((p) => {
    let m;
    if ((m = /^internal:role=([\w-]+)(?:\[name=(".*?")[is]?\])?/.exec(p))) return m[2] ? `${m[1]} ${m[2]}` : m[1];
    if ((m = /^internal:(label|text|testid|attr)=(.*?)[is]?$/.exec(p))) return `${m[1]} ${m[2].replace(/^\[data-testid=/, '').replace(/\]$/, '')}`;
    if ((m = /^internal:has-text=(.*?)[is]?$/.exec(p))) return `has text ${m[1]}`;
    if (/^nth=/.test(p)) return `#${Number(p.slice(4)) + 1}`;
    return p;
  }).join(' › ');
}

const VERBS = {
  goto: 'Navigate', reload: 'Reload', goBack: 'Back', goForward: 'Forward', close: 'Close',
  click: 'Click', dblclick: 'Double-click', tap: 'Tap', hover: 'Hover', dragAndDrop: 'Drag',
  fill: 'Fill', type: 'Type', press: 'Press', check: 'Check', uncheck: 'Uncheck', setChecked: 'Check',
  selectOption: 'Select', setInputFiles: 'Upload', keyboardPress: 'Press', keyboardType: 'Type',
  keyboardInsertText: 'Type', mouseClick: 'Click', mouseWheel: 'Scroll',
};

/** What an action did, in a person's words: Fill "02-222" into label "Nadawca kod pocztowy". */
export function describe(method, params = {}) {
  const verb = VERBS[method] ?? method.replace(/^./, (c) => c.toUpperCase());
  const target = readable(params.selector);
  if (method === 'goto') return `${verb} ${params.url ?? ''}`;
  if (method === 'fill' || method === 'type' || method === 'keyboardType' || method === 'keyboardInsertText') return `${verb} ${quote(params.value ?? params.text)}${target ? ` into ${target}` : ''}`;
  if (method === 'press' || method === 'keyboardPress') return `${verb} ${params.key ?? ''}${target ? ` in ${target}` : ''}`;
  if (method === 'selectOption') {
    const o = (params.options ?? []).map((x) => x.label ?? x.value ?? x.valueOrLabel).filter(Boolean);
    return `${verb} ${o.map((x) => quote(x)).join(', ')}${target ? ` in ${target}` : ''}`;
  }
  if (method === 'mouseWheel') return `${verb} ${params.deltaY ?? 0}px`;
  return target ? `${verb} ${target}` : verb;
}

/**
 * The trace as the player shows it. Times are milliseconds from the start of the recording, which was at `wall`
 * (milliseconds since 1970).
 * steps: the tester's groups, each with its actions; loose: actions outside any group; frames: the film;
 * network and console: what the page asked for and said.
 */
export function traceModel(file) {
  const z = open(file);
  if (z.model) return z.model;
  const lines = (ext) => [...z.map.keys()].filter((n) => !n.includes('/') && n.endsWith(ext)).sort()
    .flatMap((n) => bytesOf(z.buf, z.map.get(n)).toString('utf8').split('\n'))
    .map((l) => { try { return l ? JSON.parse(l) : null; } catch { return null; } }).filter(Boolean);
  const events = lines('.trace');
  const opts = events.find((e) => e.type === 'context-options') ?? {};
  const zero = opts.monotonicTime ?? Math.min(...events.map((e) => e.startTime ?? e.time ?? e.timestamp ?? Infinity));
  const rel = (t) => (typeof t === 'number' ? Math.max(0, Math.round(t - zero)) : null);
  const calls = new Map();
  const frames = [], consoleLines = [];
  for (const e of events) {
    if (e.type === 'before') calls.set(e.callId, { id: e.callId, parent: e.parentId ?? null, title: e.title ?? null, cls: e.class, method: e.method, params: e.params ?? {}, start: rel(e.startTime), end: null, error: null, box: null });
    else if (e.type === 'input') { const c = calls.get(e.callId); if (c && e.box) c.box = e.box; }
    else if (e.type === 'after') { const c = calls.get(e.callId); if (c) { c.end = rel(e.endTime); if (e.error) c.error = String(e.error.message ?? e.error).split('\n')[0].slice(0, 300); } }
    else if (e.type === 'screencast-frame') frames.push({ t: rel(e.timestamp), src: e.file ?? (e.sha1 ? `resources/${e.sha1}` : null), w: e.width, h: e.height });
    else if (e.type === 'console') consoleLines.push({ t: rel(e.time), type: e.messageType ?? 'log', text: String(e.text ?? '').slice(0, 2000), where: e.location?.url ?? '' });
  }
  const steps = [], loose = [];
  const byGroup = new Map();
  for (const c of calls.values()) {
    if (c.cls === 'Tracing' && c.method === 'tracingGroup') {
      const m = GROUP.exec(c.title ?? '');
      const n = m ? Number(m[2]) : null;
      // a step played again, or its group opened twice, is still one step
      const again = n === null ? null : steps.find((s) => s.n === n);
      if (again) { again.end = again.end === null || c.end === null ? null : Math.max(again.end, c.end); byGroup.set(c.id, again); continue; }
      const s = { n, mark: m?.[1] ?? null, title: m ? m[3] : (c.title ?? ''), start: c.start, end: c.end, actions: [] };
      steps.push(s); byGroup.set(c.id, s);
    }
  }
  for (const c of calls.values()) {
    if (c.cls === 'Tracing') continue;
    const a = { title: describe(c.method, c.params), method: c.method, start: c.start, end: c.end ?? c.start, error: c.error, box: c.box };
    (byGroup.get(c.parent)?.actions ?? loose).push(a);
  }
  for (const s of steps) { s.actions.sort((a, b) => a.start - b.start); if (s.end === null) s.end = s.actions.at(-1)?.end ?? s.start; }
  const wall0 = opts.wallTime;
  const network = lines('.network').filter((e) => e.type === 'resource-snapshot' && e.snapshot).map((e) => {
    const s = e.snapshot, res = s.response ?? {};
    const started = Date.parse(s.startedDateTime);
    return {
      t: wall0 && Number.isFinite(started) ? Math.max(0, Math.round(started - wall0)) : null,
      method: s.request?.method ?? 'GET', url: s.request?.url ?? '', status: res.status ?? 0,
      type: (res.content?.mimeType ?? '').split(';')[0], size: res._transferSize > 0 ? res._transferSize : (res.content?.size ?? 0),
      ms: Math.round(s.time ?? 0), failed: res._failureText ?? null,
    };
  }).sort((a, b) => (a.t ?? 0) - (b.t ?? 0));
  frames.sort((a, b) => a.t - b.t);
  const last = Math.max(0, ...steps.map((s) => s.end ?? 0), ...frames.map((f) => f.t));
  z.model = {
    wall: opts.wallTime ?? null,
    viewport: opts.options?.viewport ?? { width: frames[0]?.w ?? 1280, height: frames[0]?.h ?? 720 },
    duration: last, steps: steps.sort((a, b) => a.start - b.start), loose, frames: frames.filter((f) => f.src), network, console: consoleLines,
  };
  return z.model;
}
