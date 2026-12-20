// The shapes the app works with. The notes format is the one written to <run>/notes.json; README.md is its spec.

/** What every note has, whatever it is on. Fields this app does not know are kept as they are. */
export interface Note {
  id: string;
  /** 'ui' | 'feature' | 'code' today; a type this app does not know is listed and left alone. */
  type: string;
  /** What the note is on, as a path inside the run folder. */
  artifact: string;
  /** The reviewer's own words, exactly as typed. */
  note: string;
  created?: string;
  /** When it was last changed, if it was. */
  updated?: string;
  /** The body of work the run belongs to (NOTES_PROJECT). Implied in a notes.json, always there in the API. */
  project?: string;
  /** Who wrote it (NOTES_REVIEWER): a plain string, no login. Only this reviewer may change or remove the note. */
  reviewer?: string;
  /** Reserved for a later stage: the axial code the note is grouped under. Empty (null) for now. */
  code?: string | null;
  /** Reserved for a later stage. Empty (null) for now. */
  polarity?: 'good' | 'bad' | 'nit' | 'improvement' | null;
  /** Who proposed the note: 'human' now; later 'judge'. */
  source?: string;
  /** Reserved for a later stage: the id and version of the judge that proposed it. Empty (null) for now. */
  judge?: string | null;
  /** Reserved for a later stage: 'proposed' | 'approved' | 'rejected', a reviewer's ruling on a judge's note. Empty (null) for now. */
  status?: string | null;
  [field: string]: unknown;
}

/** On a picture: a point, in percent of the picture's width and height. */
export interface UiNote extends Note {
  type: 'ui';
  x: number;
  y: number;
}

/** On a step of a played scenario; person and time when it is on a moment of a person's video. */
export interface FeatureNote extends Note {
  type: 'feature';
  scenario: string;
  /** Index of the step in the scenario's steps, from 0. */
  step?: number;
  person?: string;
  /** Second in that person's video. */
  time?: number;
}

export interface CodeRange {
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

/** On a range of a file of the run's change; lines and columns from 1, as Monaco counts them. */
export interface CodeNote extends Note {
  type: 'code';
  path: string;
  side: 'original' | 'modified';
  range: CodeRange;
}

/** A new note as the app hands it to the store: the store gives it its id, created, project and reviewer. */
export type NewNote = { type: string; artifact: string; note: string } & Record<string, unknown>;

/** What the app is told about its session (GET /api/config). */
export interface AppConfig {
  /** What the tool is called (package.json "name"): shown in the header and in the commands the app names. */
  name: string;
  project: string;
  reviewer: string;
  notesBackend: 'file' | 'supabase';
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const isUiNote = (n: Note): n is UiNote => n.type === 'ui' && typeof n.artifact === 'string';
export const isFeatureNote = (n: Note): n is FeatureNote => n.type === 'feature' && typeof n['scenario'] === 'string';
export const isCodeNote = (n: Note): n is CodeNote => {
  const r = n['range'] as CodeRange | undefined;
  return n.type === 'code' && typeof n['path'] === 'string' && (n['side'] === 'original' || n['side'] === 'modified')
    && !!r && num(r.startLine) && num(r.startColumn) && num(r.endLine) && num(r.endColumn);
};

export const FEATURE_ARTIFACT = 'features-report/results.json';
export const CODE_ARTIFACT = 'checkout';

// ---- what the store gives ----

export interface NoteCounts { total: number; ui: number; feature: number; code: number; other: number }

export interface RunSummary {
  id: string;
  /** run.json as it is: env, task, agent, model, started, … */
  run: Record<string, unknown>;
  has: { screens: boolean; scenarios: boolean; code: boolean };
  notes: NoteCounts;
  notesError: string | null;
}

export interface ScreenState {
  /** <screen>__<state>, the picture's name without .png */
  id: string;
  state: string;
  /** Paths inside the run folder, or null when there is no such picture. */
  built: string | null;
  window: string | null;
  baseline: string | null;
  /** What the photographer said of this state (capture.json). */
  note: string;
  /** The photographer listed the state, with or without a picture. */
  tried: boolean;
  /** What the state is and how it is reached (ui-review/states.json), when that says so. */
  recipe: Recipe | null;
}
export interface Recipe { what: string; as: string; given: string[]; do: string[]; capture: string }
export interface Screen { id: string; states: ScreenState[] }

export type StepStatus = 'pass' | 'fail' | 'not-run';
export interface Step {
  text: string;
  status: StepStatus;
  note: string;
  how: string;
  /** Per person: the second their video is at when the step starts (before the video's lead-in is added). */
  t: Record<string, number>;
  screenshots: string[];
}
export interface Video { person: string; file: string; seconds: number | null; duration: number | null }
export interface Scenario {
  id: string;
  feature: string;
  rule: string;
  scenario: string;
  main: string | null;
  note: string;
  seconds: number | null;
  steps: Step[];
  videos: Video[];
  screenshots: string[];
}

export interface RunManifest {
  id: string;
  /** Where the run folder is on this machine: named in the command that makes an artifact. */
  dir: string;
  run: Record<string, unknown>;
  screens: Screen[];
  scenarios: Scenario[];
  /** checkout: the run has a checkout folder; patch: what `generate code` wrote (code/change.patch), if it did. */
  code: { available: boolean; reason: string | null; checkout: boolean; patch: { files: number; bytes: number } | null };
}

export type FileStatus = 'added' | 'modified' | 'deleted';
export interface CodeDiff {
  original: Record<string, string>;
  modified: Record<string, string>;
  files: { path: string; status: FileStatus }[];
  skipped: { path: string; status: FileStatus; reason: string }[];
  start: string;
  head: string | null;
  commits: number;
}
