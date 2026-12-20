// Where notes are kept. One interface, two backends; the rest of the server knows only the interface.
//
// NotesStore:
//   kind                      'file' | 'supabase'
//   list(run)                 -> Note[]    the project's notes on that run, every reviewer's
//   create(run, note)         -> Note      a new note of the configured reviewer; the store gives id and created
//   update(run, id, patch)    -> Note      changes fields of one note; only its own reviewer may (403 otherwise)
//   remove(run, id)           -> void      the same rule
//   counts(runs)              -> Map<run, { counts: { total, ui, feature, code, other }, error }>
// Errors are NotesError with an HTTP status (400, 403, 404, 409, 502).
// Note is the flat JSON object of README.md, always with `project` and `reviewer`.
import { FileNotesStore } from './file-store.mjs';
import { SupabaseNotesStore } from './supabase-store.mjs';

export { NotesError } from './model.mjs';

export function createNotesStore(config, runsDir) {
  if (config.notesBackend === 'supabase') {
    // the notes on pictures go to Supabase; the notes on scenarios and code stay in the run's notes.json
    const files = new FileNotesStore({ runsDir, project: config.project, reviewer: config.reviewer });
    return new SupabaseNotesStore({ url: config.supabaseUrl, key: config.supabaseKey, project: config.project, reviewer: config.reviewer, runsDir, files });
  }
  return new FileNotesStore({ runsDir, project: config.project, reviewer: config.reviewer });
}
