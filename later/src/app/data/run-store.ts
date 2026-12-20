import { AppConfig, CodeDiff, NewNote, Note, RunManifest, RunSummary } from './model';

/**
 * The one door to the data. The app never reads or writes a run any other way, so another backend
 * (a hosted API, an object store, …) is another class with these methods, provided in app.config.ts.
 * Where the notes themselves are kept (files or Supabase) is the server's business, behind its own NotesStore.
 */
export abstract class RunStore {
  /** The project, the reviewer, and where the notes are kept. */
  abstract getConfig(): Promise<AppConfig>;
  abstract listRuns(): Promise<RunSummary[]>;
  abstract getRun(run: string): Promise<RunManifest>;
  /** The project's notes on the run, every reviewer's. */
  abstract listNotes(run: string): Promise<Note[]>;
  /** Adds a note of the current reviewer. */
  abstract createNote(run: string, note: NewNote): Promise<Note>;
  /** Changes fields of one note; refused unless it is the current reviewer's. */
  abstract updateNote(run: string, id: string, patch: Record<string, unknown>): Promise<Note>;
  /** Removes one note; refused unless it is the current reviewer's. */
  abstract deleteNote(run: string, id: string): Promise<void>;
  /** The run's change to the code: both sides of every changed text file. */
  abstract getCode(run: string): Promise<CodeDiff>;
  /** The address of a picture or video of the run, given its path inside the run folder. */
  abstract fileUrl(run: string, path: string): string;
}
