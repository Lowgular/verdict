// A note on a picture, as the app, the API and both stores see it: one flat object with the columns of the
// table `ui_notes` (supabase/schema.sql), whichever store keeps it.
//
//   id, reviewer                    whose note
//   run, env, task, agent, model    which pictures: the output folder's name, and what run.json said of them
//   screen, state, picture          which picture: the screenshot id, the state, and built | window | reference
//   x, y                            where on it, in percent of its width and height
//   note                            the reviewer's words, exactly as typed
//   created_at, updated_at
//
// The rules both stores share are here: what a client may send, and whose note is whose.

export class NotesError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const PICTURES = ['built', 'window', 'reference'];
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const words = (v) => { if (typeof v !== 'string' || !v.trim()) throw new NotesError(400, 'A note needs its words'); return v; };
const name = (v, what) => { if (typeof v !== 'string' || !v || /[\/\\\0]/.test(v)) throw new NotesError(400, `A note needs ${what}`); return v; };
const picture = (v) => { if (!PICTURES.includes(v)) throw new NotesError(400, `A note is on a picture: ${PICTURES.join(', ')}`); return v; };
/** A percent of the picture, to two places (what the table keeps). */
export const percent = (v, what) => {
  const n = Number(v);
  if (v == null || v === '' || !Number.isFinite(n) || n < 0 || n > 100) throw new NotesError(400, `A note needs ${what}: a percent of the picture, 0 to 100`);
  return Math.round(n * 100) / 100;
};

/** What a client sent to create a note, checked: where it is and its words. Whose it is and when are the store's to set. */
export function cleanNew(input) {
  if (!isObject(input)) throw new NotesError(400, 'Expected a note: a JSON object');
  return {
    screen: name(input.screen, 'a screen: the screenshot id'), state: name(input.state, 'a state'),
    picture: picture(input.picture ?? 'built'), x: percent(input.x, 'x'), y: percent(input.y, 'y'), note: words(input.note),
  };
}

/** What a client sent to change a note: its words, and where its pin is on the pictures of its state. */
export function cleanPatch(input) {
  if (!isObject(input)) throw new NotesError(400, 'Expected the fields to change: a JSON object');
  const patch = {};
  if ('note' in input) patch.note = words(input.note);
  if ('picture' in input) patch.picture = picture(input.picture);
  if ('x' in input) patch.x = percent(input.x, 'x');
  if ('y' in input) patch.y = percent(input.y, 'y');
  return patch;
}

/** A reviewer changes and removes only their own notes. */
export function mustBeMine(note, reviewer) {
  if (note.reviewer !== reviewer) throw new NotesError(403, `This note is ${note.reviewer}'s: only its reviewer can change or remove it`);
}

/** What makes two notes the same note, for `notes push` and `notes pull`: who, where, and the words. */
export const sameNote = (n) => [n.reviewer, n.screen, n.state, n.picture, Math.round(Number(n.x) * 100) / 100, Math.round(Number(n.y) * 100) / 100, n.note].join('\u0000');

/** numeric columns come back as numbers or as text, depending on the server: a note has numbers */
const uiFromRow = (row) => ({ ...row, x: Number(row.x), y: Number(row.y) });

/** A note on a picture (the `ui` view): the table, and how what a client sends is checked. */
export const UI = { table: 'ui_notes', cleanNew, cleanPatch, fromRow: uiFromRow };

// ---- a note on the code (the `code` view): the table `code_notes` ----
//
//   id, reviewer, run, env, task, agent, model    as a note on a picture
//   path        the file, relative to the checkout's root ("server/channels/app/todo_list.go")
//   side        modified (the agent's code) | original (the code before it)
//   kind        the syntax node the pointer was snapped to ("function_declaration", "jsx_element"), null for plain lines
//   from_line, from_char, to_line, to_char      the pointer: where the node starts and ends, 1-based as in the editor
//   snippet     the node's text when the note was made (cut at 4000 characters), so the note keeps its sense if the code moves
//   note        the reviewer's words, exactly as typed

export const SIDES = ['modified', 'original'];
const SNIPPET = 4000;
const position = (v, what) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new NotesError(400, `A note needs ${what}: a whole number from 1`);
  return n;
};
const filePath = (v) => {
  if (typeof v !== 'string' || !v || v.startsWith('/') || v.includes('\0') || v.includes('\\') || v.split('/').some((s) => !s || s === '.' || s === '..')) {
    throw new NotesError(400, 'A note needs a path: the file, relative to the checkout');
  }
  return v;
};

export function cleanNewCode(input) {
  if (!isObject(input)) throw new NotesError(400, 'Expected a note: a JSON object');
  const side = input.side ?? 'modified';
  if (!SIDES.includes(side)) throw new NotesError(400, `A note is on a side: ${SIDES.join(', ')}`);
  const c = {
    path: filePath(input.path), side,
    kind: typeof input.kind === 'string' && input.kind ? input.kind.slice(0, 80) : null,
    from_line: position(input.from_line, 'from_line'), from_char: position(input.from_char, 'from_char'),
    to_line: position(input.to_line, 'to_line'), to_char: position(input.to_char, 'to_char'),
    snippet: typeof input.snippet === 'string' ? input.snippet.slice(0, SNIPPET) : '',
    note: words(input.note),
  };
  if (c.to_line < c.from_line || (c.to_line === c.from_line && c.to_char < c.from_char)) throw new NotesError(400, 'A note\'s pointer ends before it starts');
  return c;
}

/** A note on the code keeps its pointer: only its words change. */
export function cleanPatchCode(input) {
  if (!isObject(input)) throw new NotesError(400, 'Expected the fields to change: a JSON object');
  return 'note' in input ? { note: words(input.note) } : {};
}

export const CODE = { table: 'code_notes', cleanNew: cleanNewCode, cleanPatch: cleanPatchCode, fromRow: (row) => row };

// ---- a note on a scenario (the `features` view): the table `feature_notes` ----
//
//   id, reviewer, run, env, task, agent, model    as a note on a picture
//   scenario    the scenario's id: "<feature>/<scenario slug>" ("list/a-draft-is-private-until-it-is-published")
//   feature     its feature file ("list.feature")
//   step        the step's number as the tester numbered it (background first), null for the scenario as a whole
//   step_text   the step's words when the note was made, so the note keeps its sense if the file changes
//   person      whose browser (and trace) the note is about, or null
//   action      the trace's action that was selected when the note was made ("Click getByRole('button', …)"), or null
//   ordinal     that action's place inside its step's group (1 = the first), so two actions alike are told apart; or null
//   note        the reviewer's words, exactly as typed

const scenarioId = (v) => {
  if (typeof v !== 'string' || !v || v.startsWith('/') || v.includes('\0') || v.includes('\\') || v.split('/').some((s) => !s || s === '.' || s === '..')) {
    throw new NotesError(400, 'A note needs a scenario: its id, "<feature>/<scenario>"');
  }
  return v;
};
const shortText = (v, max) => (typeof v === 'string' && v.trim() ? v.slice(0, max) : null);

/** A pin on the step's picture: x and y in percent of it, both or neither. */
function pinOf(input) {
  if (input.x == null && input.y == null) return { x: null, y: null };
  const x = Number(input.x), y = Number(input.y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 100 || y < 0 || y > 100) throw new NotesError(400, 'A note\'s pin is x and y from 0 to 100, or none');
  return { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
}

//   target      what the note says is wrong: app (the app does the wrong thing), scenario (the feature file says
//               the wrong thing), tester (the tester played or judged it wrong), or null: not said
//   state       open, accepted (to be fixed), rejected (not to be), closed (fixed and seen to be)
//   checksum    of the scenario's steps when the note was made: a note belongs to those words
export const TARGETS = ['app', 'scenario', 'tester'];
export const STATES = ['open', 'accepted', 'rejected', 'closed'];
function judgedOf(input, fresh) {
  const out = {};
  if (fresh || 'target' in input) {
    if (input.target != null && input.target !== '' && !TARGETS.includes(input.target)) throw new NotesError(400, `A note's target is ${TARGETS.join(', ')}, or none`);
    out.target = input.target || null;
  }
  if (fresh || 'state' in input) {
    if (input.state != null && input.state !== '' && !STATES.includes(input.state)) throw new NotesError(400, `A note's state is ${STATES.join(', ')}`);
    out.state = input.state || 'open';
  }
  return out;
}

export function cleanNewFeature(input) {
  if (!isObject(input)) throw new NotesError(400, 'Expected a note: a JSON object');
  const step = input.step == null || input.step === '' ? null : Number(input.step);
  if (step !== null && (!Number.isInteger(step) || step < 1)) throw new NotesError(400, 'A note\'s step is a whole number from 1, or none');
  return {
    scenario: scenarioId(input.scenario),
    feature: shortText(input.feature, 300),
    step, step_text: step === null ? null : shortText(input.step_text, 2000),
    person: shortText(input.person, 120),
    action: shortText(input.action, 500),
    ordinal: input.ordinal == null || input.ordinal === '' ? null : (() => { const o = Number(input.ordinal); if (!Number.isInteger(o) || o < 1) throw new NotesError(400, 'A note\'s ordinal is a whole number from 1, or none'); return o; })(),
    ...pinOf(input),
    ...judgedOf(input, true),
    checksum: typeof input.checksum === 'string' && /^[a-f0-9]{8,40}$/.test(input.checksum) ? input.checksum : null,
    panel: input.panel == null || input.panel === '' ? null : (() => { const v = String(input.panel); if (!/^(network|console)(:all)?$/.test(v)) throw new NotesError(400, 'A note\'s panel is network or console (:all for the whole run), or none'); return v; })(),
    note: words(input.note),
  };
}

/** A note on a scenario keeps where it is: its words change, what it is about and what was decided of it. */
export function cleanPatchFeature(input) {
  if (!isObject(input)) throw new NotesError(400, 'Expected the fields to change: a JSON object');
  return { ...('note' in input ? { note: words(input.note) } : {}), ...judgedOf(input, false) };
}

export const FEATURES = { table: 'feature_notes', cleanNew: cleanNewFeature, cleanPatch: cleanPatchFeature, fromRow: (row) => row };
