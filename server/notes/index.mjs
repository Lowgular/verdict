// Where the notes are kept: on pictures (ui_notes) or on the code (code_notes). One interface, two adapters; everything else knows only the interface.
//
// NotesStore, of the folder a command is run in:
//   kind                 'file' | 'supabase'
//   list()               -> Note[]   every reviewer's notes on this folder's pictures
//   create(note)         -> Note     a new note of the configured reviewer; the store gives id and the dates
//   update(id, patch)    -> Note     its words, or where its pin is; only its own reviewer may (403 otherwise)
//   remove(id)           -> void     the same rule
// Errors are NotesError with an HTTP status (400, 403, 404, 409, 502). Note is the flat object of model.mjs.
//
// Which adapter: NOTES_STORE in .env (config.mjs).
import { FileNotesStore } from './file-store.mjs';
import { SupabaseNotesStore } from './supabase-store.mjs';

export { NotesError } from './model.mjs';

/**
 * @param {{ notesStore: string, reviewer: string, supabaseUrl: string, supabaseKey: string }} config
 * @param {{ dir: string, run: string, facts: object }} folder  the current folder (folder.mjs)
 * @param {{ model?: object, file?: string }} [o]  model: UI (notes on pictures, the default) or CODE (notes on the
 *   code: the table code_notes); file: where the file adapter keeps them, when not <dir>/notes.json
 */
export function createNotesStore(config, folder, { model, file } = {}) {
  const of = { run: folder.run, facts: folder.facts, reviewer: config.reviewer, model };
  return config.notesStore === 'supabase'
    ? new SupabaseNotesStore({ url: config.supabaseUrl, key: config.supabaseKey, ...of })
    : new FileNotesStore({ dir: folder.dir, file, ...of });
}
