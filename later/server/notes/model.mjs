// The note as the app and the API see it: one flat JSON object (README.md is its spec), and the few rules both
// backends share.

export class NotesError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/** The fields that say where on the artifact a note is, by type. In Supabase they live in `target`. */
export const TARGET = {
  ui: ['x', 'y'],
  feature: ['scenario', 'step', 'person', 'time'],
  code: ['path', 'side', 'range'],
};

/** Fields the server sets itself; a client cannot give or change them. */
const OWNED = ['id', 'project', 'reviewer', 'created', 'updated'];

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** What a client sent to create a note, checked, without the fields that are the server's to set. */
export function cleanNew(input) {
  if (!isObject(input)) throw new NotesError(400, 'Expected a note: a JSON object');
  const { type, artifact, note } = input;
  if (typeof type !== 'string' || !type) throw new NotesError(400, 'A note needs a type');
  if (typeof artifact !== 'string' || !artifact) throw new NotesError(400, 'A note needs an artifact: a path inside the run folder');
  if (typeof note !== 'string' || !note.trim()) throw new NotesError(400, 'A note needs its words');
  const rest = { ...input };
  for (const k of [...OWNED, 'type', 'artifact', 'note', 'code', 'polarity', 'source', 'judge', 'status']) delete rest[k];
  return {
    type, artifact, where: rest, note,
    // reserved for the later stages; empty now, so those stages need no migration
    reserved: {
      code: input.code ?? null, polarity: input.polarity ?? null,
      source: typeof input.source === 'string' && input.source ? input.source : 'human',
      judge: input.judge ?? null, status: input.status ?? null,
    },
  };
}

/** What a client sent to change a note: any field but the server's own and the type. */
export function cleanPatch(input) {
  if (!isObject(input)) throw new NotesError(400, 'Expected the fields to change: a JSON object');
  const patch = { ...input };
  for (const k of [...OWNED, 'type']) delete patch[k];
  if ('note' in patch && (typeof patch.note !== 'string' || !patch.note.trim())) throw new NotesError(400, 'A note needs its words');
  if ('artifact' in patch && (typeof patch.artifact !== 'string' || !patch.artifact)) throw new NotesError(400, 'A note needs an artifact');
  return patch;
}

export function emptyCounts() {
  return { total: 0, ui: 0, feature: 0, code: 0, other: 0 };
}
export function count(counts, type) {
  counts.total++;
  if (type === 'ui' || type === 'feature' || type === 'code') counts[type]++; else counts.other++;
  return counts;
}
