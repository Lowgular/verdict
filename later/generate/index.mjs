// generate <kind> <run folder> [options]: makes what a reviewer looks at, from a run's code.
import path from 'node:path';
import { DEFAULT_MODEL, outName, parseArgs, runFolder, usageError } from './agent.mjs';
import { generateCode } from './code.mjs';
import { generateFeatures } from './features.mjs';
import { generateUi } from './ui.mjs';

export const KINDS = ['code', 'ui', 'features'];

export const GENERATE_HELP = `  Makes what a reviewer looks at, from the code in <run folder>/checkout. <kind> is one of:
    code       <run>/code/change.patch — everything changed since the tag "start", committed or not,
               untracked files included — and files.txt. By git, in a moment; no agent. It uses an index
               of its own, so the checkout is not touched.
    ui         <run>/ui-review/ — a picture of every state of the UI: built/<screen>__<state>.png,
               built-window/, states.json, capture.json. A headless Claude Code agent with a browser.
    features   <run>/features-report/ — every Gherkin scenario of the run's spec played in a browser, on
               video, with a verdict per step: results.json, video/, screenshots/. The same kind of agent.
    all        the three, in that order.
  The two agents read <run>/TASK.md and <run>/checkout, start the build, and take from a quarter of an
  hour to an hour each; what they say goes to <folder>/agent.log. The checkout is checked afterwards to
  be as it was.
  --out <name>      write under <run>/<name>/ instead, to try without replacing what is there
  --dry-run         print the filled brief and the exact command, check what is needed, run nothing
  --model <model>   ui, features: the model the agent runs on (default: EVAL_MODEL, else ${DEFAULT_MODEL})
  --states <file>   ui: the states to photograph (default: <run>/ui-review/states.json if it is there;
                    otherwise the agent writes its own from the run's spec)
  --spec <folder>   features: where the .feature files are (default: the folder of <run>/checkout
                    with the most .feature files)
  --traces          features: keep a Playwright trace per person per scenario too (heavy)
  Login of the agents: CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY (.env of this tool, or the
  environment), used on a temporary profile; with neither, \`claude\` as it is logged in on this machine.`;

const FOLDER = { code: 'code', ui: 'ui-review', features: 'features-report' };
const ONLY = { '--states': ['ui'], '--spec': ['features'], '--traces': ['features'], '--model': ['ui', 'features'] };

/** @returns {Promise<number>} the exit code */
export async function generate(args) {
  const { options, rest } = parseArgs(args, { '--out': true, '--dry-run': false, '--model': true, '--states': true, '--spec': true, '--traces': false });
  const [kind, given, ...more] = rest;
  if (!kind || !(KINDS.includes(kind) || kind === 'all')) throw usageError(`generate takes a kind (${KINDS.join(', ')} or all) and one run folder`);
  if (more.length) throw usageError('generate takes one run folder');
  const kinds = kind === 'all' ? KINDS : [kind];
  for (const [option, of] of Object.entries(ONLY)) {
    if (option.slice(2) in options && !of.some((k) => kinds.includes(k))) throw usageError(`${option} is for generate ${of.join(' and ')}`);
  }
  const run = runFolder(given);
  const into = outName(options.out);
  const dryRun = !!options['dry-run'];
  let code = 0;
  for (const k of kinds) {
    const out = path.join(run, into, FOLDER[k]);
    const one = k === 'code' ? generateCode({ run, out, dryRun })
      : k === 'ui' ? await generateUi({ run, out, states: options.states, model: options.model, dryRun })
        : await generateFeatures({ run, out, spec: options.spec, traces: !!options.traces, model: options.model, dryRun });
    code = code || one;
  }
  return code;
}
