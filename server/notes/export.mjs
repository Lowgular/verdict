// The notes on the scenarios, written out for whoever fixes them (a coding agent, a ticket): each with the
// scenario and the step it is on, what the tester saw there, what the reviewer wrote and what was decided.
import path from 'node:path';
import { tagMatcher } from '../features.mjs';

const LABEL = { app: 'the app does the wrong thing', scenario: 'the feature file says the wrong thing', tester: 'the tester played or judged it wrong' };

/** A note is to be verified when it was accepted and its scenario has been played again since. */
export const toVerify = (n, run) => n.state === 'accepted' && !!run && (run.result.finished ?? run.taken ?? '') > (n.updated_at ?? n.created_at ?? '');

/**
 * @param {object[]} notes  the feature notes
 * @param {object} p  the project (status.mjs readProject)
 * @param {{ state?: string, pictureOf?: (id: string) => string | null, json?: boolean, tag?: string, by?: string }} [o]
 *   state: open | accepted | rejected | closed | verify | all
 *   tag: only the notes of the scenarios with this tag ("PROJ-12", "PROJ-*"): the brief of one change
 *   by: a section for each tag like this ("PROJ-*") in place of one for each file: a brief for each change
 */
export function exportNotes(notes, p, { state = 'accepted', pictureOf = () => null, json = false, tag = '', by = '' } = {}) {
  const only = tag ? tagMatcher(tag) : null;
  const group = by ? tagMatcher(by) : null;
  const byId = new Map(p.scenarios.map((s) => [s.id, s]));
  const rows = notes.map((n) => {
    const s = byId.get(n.scenario) ?? null;
    const played = (s?.status.state === 'played' ? s.run.result.steps : null)?.find((x) => Number(x.n) === n.step) ?? null;
    const verify = toVerify(n, s?.run);
    return {
      id: n.id, reviewer: n.reviewer, state: verify ? 'verify' : n.state ?? 'open', target: n.target ?? null, note: n.note,
      scenario: s?.name ?? n.scenario, scenario_id: n.scenario, tags: s?.tags ?? [], file: s ? [p.rel, s.file].filter(Boolean).join('/') : n.feature, line: s?.line ?? null,
      step: n.step, step_text: n.step_text, person: n.person, action: n.action,
      stale: !!(n.checksum && s && n.checksum !== s.checksum),
      tester: played ? { status: played.status, note: played.note ?? '' } : null, verdict: s?.run?.result.verdict ?? null,
      picture: pictureOf(n.id), pin: n.x != null && n.y != null ? { x: n.x, y: n.y } : null, created_at: n.created_at,
    };
  }).filter((r) => (state === 'all' || r.state === state) && (!only || r.tags.some(only)));
  if (json) return JSON.stringify(rows, null, 2);
  const ofTag = tag ? ` tagged @${tag.replace(/^@/, '')}` : '';
  if (!rows.length) return `No ${state === 'all' ? '' : state + ' '}notes${ofTag && ' on the scenarios' + ofTag}.`;
  const out = [
    `# ${rows.length} ${rows.length === 1 ? 'note' : 'notes'} from the review of the scenarios${ofTag}${state === 'all' ? '' : ` (${state})`}`,
    '',
    'Each note is a reviewer\'s, written while looking at a tester\'s run of a scenario. Fix what each says, where it says it is wrong:',
    '- **app**: the app does the wrong thing. Change the code; the scenario stays as it is.',
    '- **scenario**: the feature file says the wrong thing. Change the scenario; leave the code.',
    '- **tester**: the tester played or judged it wrong. Change nothing in the app or the scenario: the run is to be played again.',
    '',
  ];
  // a section for each feature file, or (by) for each tag: a note whose scenario has two of them is under both
  const sections = new Map();
  const under = (k, r) => { if (!sections.has(k)) sections.set(k, []); sections.get(k).push(r); };
  for (const r of rows) {
    if (!group) { under(r.file || 'no feature file', r); continue; }
    const tags = r.tags.filter(group);
    if (tags.length) for (const t of tags) under('@' + t, r); else under('', r);
  }
  const names = group ? [...sections.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).concat(sections.has('') ? [''] : []) : [...sections.keys()];
  for (const name of names) {
    out.push(`## ${name || `no tag like @${by.replace(/^@/, '')}`}`, '');
    for (const r of sections.get(name)) {
      out.push(`### ${r.scenario}${r.line ? ` (${r.file}:${r.line})` : ''}`);
      if (r.tags.length) out.push(`- Tags: ${r.tags.map((t) => '@' + t).join(' ')}`);
      out.push(`- What is wrong: **${r.target ?? 'not said'}**${r.target ? ` — ${LABEL[r.target]}` : ''}`);
      if (r.step !== null && r.step !== undefined) out.push(`- Step ${String(r.step).padStart(2, '0')}: ${(r.step_text ?? '').split('\n')[0]}`);
      if (r.action) out.push(`- At the action: ${r.action}`);
      if (r.tester) out.push(`- The tester there (${r.tester.status}): ${r.tester.note}`);
      if (r.verdict) out.push(`- The run's verdict: ${r.verdict}`);
      if (r.stale) out.push('- The scenario\'s steps have changed since this note was written.');
      if (r.picture) out.push(`- The picture it was written on: ${path.resolve(r.picture)}${r.pin ? ` (the point at ${r.pin.x}% across, ${r.pin.y}% down)` : ''}`);
      out.push('', `> ${r.note.split('\n').join('\n> ')}`, '', `— ${r.reviewer}, note ${r.id}`, '');
    }
  }
  return out.join('\n').trimEnd();
}
