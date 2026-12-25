// The shapes the app works with, as the local server gives them (server/pictures.mjs, server/notes/model.mjs).

/** Which picture of a state a note's pin is on: the part photographed, the whole window, or the reference beside it. */
export type Picture = 'built' | 'window' | 'reference';

/** A note on a picture: the same fields whether it is kept in a file or in the table. */
export interface Note {
  id: string;
  /** Who wrote it (NOTES_REVIEWER): a plain string, no login. Only this reviewer may change or remove the note. */
  reviewer: string;
  run: string;
  env: string | null;
  task: string | null;
  agent: string | null;
  model: string | null;
  /** The screenshot id. */
  screen: string;
  state: string;
  picture: Picture;
  /** The pin, in percent of the picture's width and height. */
  x: number;
  y: number;
  /** The reviewer's own words, exactly as typed. */
  note: string;
  created_at?: string;
  updated_at?: string;
}

export type NewNote = Pick<Note, 'screen' | 'state' | 'picture' | 'x' | 'y' | 'note'>;
export type NotePatch = Partial<Pick<Note, 'picture' | 'x' | 'y' | 'note'>>;

/** GET /api/config: who is reviewing, and where the notes are kept. */
export interface Config {
  reviewer: string;
  notes: 'file' | 'supabase';
  /** Where the feature notes are kept, when in a file: notes.json, or .verdict/notes.json at a repository's root. */
  notesFile?: string;
  /** What the server shows: the pictures of a folder (view ui) or the code of a run (view code). */
  view: 'ui' | 'code' | 'features' | 'all';
  /** What this server shows: one of them, or (view all) every one the run has. */
  views: { ui: boolean; code: boolean; features: boolean };
}

export interface ScreenState {
  state: string;
  /** What index.md's States section says of it. */
  line: string;
  /** Addresses of the pictures, or null where there is none. */
  actual: string | null;
  window: string | null;
  reference: string | null;
  /** A reference this one replaced is kept, and can be put back. */
  previous: boolean;
  /** What the photographer said of this state (result.json). */
  note: string;
  /** The photographer listed the state, with or without a picture. */
  tried: boolean;
}

export interface Screen {
  /** The screenshot id: the folder's name. */
  id: string;
  /** It has been photographed. */
  pictures: boolean;
  /** Why its index.md is refused, when it is. */
  problem: string | null;
  taken: string | null;
  states: ScreenState[];
}

/** GET /api/ui: the folder the viewer was started in. */
export interface Folder {
  /** What the tool is called: shown in the header and in the commands the app names. */
  name: string;
  folder: string;
  dir: string;
  /** The run the folder belongs to, where in it the folder is ('' when it is the run, or there is none), and what its run.json says. */
  run: string;
  within: string;
  facts: Record<'env' | 'task' | 'agent' | 'model', string | null>;
  url: string;
  screens: Screen[];
}
