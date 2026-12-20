// generate ui <run folder>: an agent with a browser photographs every state of the UI the run built, into
// <run>/ui-review/. briefs/ui.md is what the agent is told.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from '../server/config.mjs';
import { fill, playwrightDir, runAgent } from './agent.mjs';

/** @returns {Promise<number>} the exit code */
export async function generateUi({ run, out, states: given, model, dryRun = false }) {
  const above = path.dirname(run);
  const rel = (file) => (path.relative(above, file).startsWith('..') ? file : path.relative(above, file));

  let states = given ? path.resolve(given) : path.join(run, 'ui-review', 'states.json');
  const checks = [];
  if (given) checks.push(['the states to photograph', fs.existsSync(states), states]);
  else if (!fs.existsSync(states)) states = null;
  const kept = path.join(out, 'states.json');
  const said = !states ? 'none are given: write them yourself, as the section below says.'
    : `\`${rel(states)}\` — photograph exactly these${states === kept ? '.' : `, and copy the file to \`${rel(kept)}\`.`}`;

  const brief = fill(path.join(ROOT, 'briefs', 'ui.md'), {
    run: path.basename(run), out: rel(out), states: said,
    playwright: playwrightDir() ?? '<playwright is not installed>',
    example: path.join(ROOT, 'examples', 'mattermost'),
  });
  if (!(await runAgent({ kind: 'ui', run, out, brief, model, dryRun, checks }))) return 1;
  if (dryRun) return 0;

  let pictures = 0, planned = null;
  try { pictures = fs.readdirSync(path.join(out, 'built')).filter((f) => f.toLowerCase().endsWith('.png')).length; } catch { /* none */ }
  try { planned = JSON.parse(fs.readFileSync(kept, 'utf8')).states.length; } catch { /* no states.json */ }
  console.error(`▸ ui: ${pictures}${planned != null ? ` of ${planned}` : ''} pictures in ${path.join(out, 'built')}`);
  return pictures ? 0 : 1;
}
