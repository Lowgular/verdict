// What a tester asked its browsers to do, read from its agent.log for the features view: every call of the
// Playwright MCP server (a click, a snapshot, code it ran), under the step whose trace group was open, with how
// long it took. The trace keeps only what changed the page; this also has what the tester looked at. Read from
// Claude Code's stream-json; another harness's log gives no calls, and the view shows the trace's actions alone.
import fs from 'node:fs';

const TOOL = /^mcp__(.+?)__browser_(\w+)$/;
const GROUP_OPEN = /\.group\(\s*(['"`])(?:[✓✗○]\s*)?(\d{2}) · /g;
/** Opening and closing the trace, its groups and the browser: how the evidence is made, not the play. */
const BOOKKEEPING = new Set(['start_tracing', 'stop_tracing', 'close', 'start_video', 'stop_video']);
const EVIDENCE = /await\s+[\w.()]+\.(?:groupEnd\(\)|group\(\s*(['"`])(?:\\.|(?!\1)[\s\S])*\1\s*\))\s*;?/g;

const short = (s, max = 80) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > max ? t.slice(0, max) + '…' : t; };

/** What code does, by the page methods in it, in the order they first come. */
const DOES = [
  ['navigate', /\.(goto|reload|goBack)\(/], ['click', /\.(click|dblclick|tap)\(/], ['fill', /\.(fill|pressSequentially|type|insertText)\(/],
  ['press', /\.press\(/], ['check', /\.(check|uncheck|setChecked)\(/], ['select', /\.selectOption\(/], ['hover', /\.hover\(/],
  ['scroll', /\.(scrollIntoViewIfNeeded|wheel|scrollTo|scrollBy|scrollIntoView)\(/], ['wait', /\.waitFor\w*\(/],
  ['read', /\.(inputValue|innerText|textContent|allInnerTexts|allTextContents|getAttribute|isVisible|isChecked|isDisabled|isEnabled|count|ariaSnapshot|innerHTML|boundingBox|evaluate|evaluateAll|\$\$eval|\$eval)\(/],
  ['fake requests', /\.route\(/], ['take a picture', /\.screenshot\(/],
];
function codeDoes(code) {
  return DOES.map(([word, re]) => [code.search(re), word]).filter(([at]) => at >= 0).sort((a, b) => a[0] - b[0]).map(([, word]) => word).join(', ');
}

/** A call in a person's words: Click button "Zaloguj", Run code: click, wait, read. */
export function describeCall(tool, input = {}) {
  const target = input.element ?? input.target ?? input.ref ?? '';
  switch (tool) {
    case 'run_code_unsafe': case 'run_code': case 'evaluate': {
      const does = codeDoes(String(input.code ?? input.function ?? ''));
      return `Run code${does ? `: ${does}` : ''}`;
    }
    case 'navigate': return `Navigate ${short(input.url)}`;
    case 'snapshot': return `Read the page${target ? ` at ${short(target)}` : ''}`;
    case 'find': return `Find ${short(input.text ?? input.query ?? target)}`;
    case 'take_screenshot': return `Take a picture${input.filename ? ` ${String(input.filename).split('/').at(-1)}` : ''}`;
    case 'click': return `Click ${short(target)}`;
    case 'type': return `Type "${short(input.text)}" into ${short(target)}`;
    case 'fill_form': return `Fill ${short((input.fields ?? []).map((f) => f.element ?? f.name).filter(Boolean).join(', '))}`;
    case 'select_option': return `Select ${short((input.values ?? []).join(', '))} in ${short(target)}`;
    case 'press_key': return `Press ${short(input.key)}`;
    case 'wait_for': return `Wait ${input.text ? `for "${short(input.text)}"` : input.textGone ? `until "${short(input.textGone)}" is gone` : `${input.time ?? ''} s`}`;
    default: { const words = tool.replace(/_/g, ' '); return `${words[0].toUpperCase()}${words.slice(1)}${target ? ` ${short(target)}` : ''}`; }
  }
}

const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => c.text ?? '').join('\n') : '');
/** The first line of what went wrong, or null. Playwright MCP says it under "### Error". */
function errorOf(result) {
  const text = textOf(result.content);
  const said = /^### Error\n([^\n]+)/m.exec(text);
  if (said) return short(said[1], 300);
  return result.is_error ? short(text.split('\n')[0], 300) || 'failed' : null;
}

/** The calls of a log, in order: { server, tool, input, start, end, error }; times in ms since 1970, or null. */
function readCalls(text) {
  const calls = [], open = new Map(), times = [];
  for (const line of text.split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const at = Date.parse(e?.timestamp ?? '') || null;
    if (at) times.push(at);
    if (!Array.isArray(e?.message?.content)) continue;
    for (const c of e.message.content) {
      const m = c.type === 'tool_use' ? TOOL.exec(c.name ?? '') : null;
      if (m) {
        const call = { server: m[1], tool: m[2], input: c.input ?? {}, start: at, end: null, error: null };
        calls.push(call); open.set(c.id, call);
      } else if (c.type === 'tool_result' && open.has(c.tool_use_id)) {
        const call = open.get(c.tool_use_id);
        call.end = at; call.error = errorOf(c);
      }
    }
  }
  return { calls, ms: times.length > 1 ? Math.max(...times) - Math.min(...times) : null };
}

/**
 * Gives every call its step or steps (call.steps): the group open in the trace when it ran. What the tester looked at
 * before opening a group was for that step. A step's own picture (steps/08.png) is taken right after it, so it also
 * says which step the calls before it played, when the trace broke and no group could be opened.
 */
function giveSteps(calls) {
  const servers = new Map();
  for (const call of calls) {
    const here = servers.get(call.server) ?? { step: null, since: [] };   // since: the calls after the last picture or group
    servers.set(call.server, here);
    call.steps = [];
    if (BOOKKEEPING.has(call.tool)) continue;
    const code = String(call.input.code ?? '');
    const groups = [...code.matchAll(GROUP_OPEN)];
    const picture = Number(/steps\/(\d{2})\.png$/.exec(call.input.filename ?? '')?.[1] ?? NaN);
    const closes = code.lastIndexOf('.groupEnd(') > (groups.at(-1)?.index ?? -1);
    if (groups.length) {
      const opened = groups.map((m) => Number(m[2]));
      if (here.step === null) for (const c of here.since) c.steps = [opened[0]];
      const goesOn = here.step !== null && codeDoes(code.slice(0, groups[0].index)) !== '';
      call.steps = [...new Set(goesOn ? [here.step, ...opened] : opened)];
      here.step = closes ? null : opened.at(-1);
      here.since = [];
    } else if (closes && !codeDoes(code)) {
      if (here.step !== null) { call.steps = [here.step]; call.hidden = true; }
      here.step = null; here.since = [];
    } else {
      here.since.push(call);
      if (picture > (here.step ?? 0) && !calls.some((c) => c !== call && c.steps?.includes(picture))) {
        for (const c of here.since) c.steps = [picture];
        if (here.step !== null) here.step = picture;
        here.since = [];
      } else if (!Number.isNaN(picture)) { call.steps = [picture]; here.since = []; }
      else if (here.step !== null) call.steps = [here.step];
      if (closes) { here.step = null; here.since = []; }
    }
  }
}

/** How long a step took: from its first call to its last, once for each time it was played. Null when a call was shared with another step, or has no time. */
function stepTime(calls, n) {
  let sum = 0, from = null, to = null;
  for (const c of calls) {
    if (!c.steps.length) continue;
    if (!c.steps.includes(n)) { if (from !== null) sum += to - from; from = null; continue; }
    if (c.steps.length > 1 || c.start === null || c.end === null) return null;
    from ??= c.start; to = c.end;
  }
  return from === null ? sum : sum + to - from;
}

/**
 * What the tester did, step by step.
 * @returns {{ ms: number|null, steps: Array<{ n, ms: number|null, calls: Array<{ title, code: string|null, start, end, error }> }> }}
 *   ms of the whole: from the log's first word to its last; of a step: stepTime, the tester's thinking between its
 *   calls included.
 */
export function callsOf(text) {
  const { calls, ms } = readCalls(text);
  giveSteps(calls);
  const numbers = [...new Set(calls.flatMap((c) => c.steps))].sort((a, b) => a - b);
  return {
    ms,
    steps: numbers.map((n) => {
      const own = calls.filter((c) => c.steps.includes(n));
      return {
        n, ms: stepTime(calls.filter((c) => c.server === own[0].server), n),
        calls: own.filter((c) => !c.hidden).map((c) => {
          const code = c.input.code ?? c.input.function;
          return { title: describeCall(c.tool, c.input), code: typeof code === 'string' ? code.replace(EVIDENCE, '').trim() : null, start: c.start, end: c.end, error: c.error };
        }),
      };
    }),
  };
}

/** callsOf a scenario's agent.log; no calls when it left none. */
export function callsModel(file) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { /* no log */ }
  return callsOf(text);
}
