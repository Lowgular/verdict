// The shapes of the features view, as the local server gives them (server/server.mjs featuresApi).

export type Verdict = 'pass' | 'fail' | 'blocked';
export type StepStatus = 'pass' | 'fail' | 'not-played';

/** What a tester wrote of one step (result.json). */
export interface PlayedStep {
  n: number;
  text: string;
  background?: boolean;
  person?: string;
  status: StepStatus;
  note?: string;
  how?: string;
  frame?: string | null;
  at?: string;
}

export interface ScenarioResult {
  verdict: Verdict | null;
  summary: string;
  started: string | null;
  finished: string | null;
  steps: PlayedStep[];
  traceFiles: string[];
  /** Only when it was played with --video. */
  videoFiles: string[];
  taken: string;
}

export interface Scenario {
  /** "<feature>/<scenario slug>": the address of its evidence too */
  id: string;
  feature: string;
  file: string;
  name: string;
  tags: string[];
  rule: string;
  /** Its steps as the feature file has them, background first, numbered as the tester numbers them. */
  steps: { n: number; text: string; kind: string; background: boolean }[];
  /** When its tester started, while it plays. */
  playing: string | null;
  result: ScenarioResult | null;
  /** Whether its result still says something about the code: unplayed, fresh, or stale (and why). */
  status: { state: 'unplayed' | 'fresh' | 'stale'; reasons: string[]; changed: string[] };
  /** Where to play it from (its app.md's folder, relative to the features folder) and its id there. */
  play: { dir: string; id: string };
}
/** A result whose scenario is gone (removed, or renamed). */
export interface Orphan { id: string; scenario: string; verdict: string | null; finished: string | null }

export interface FeaturesInfo {
  name: string;
  run: string;
  facts: Record<'env' | 'task' | 'agent' | 'model', string | null>;
  dir: string;
  within: string;
  url: string;
  /** The feature files, relative to the folder. */
  files: string[];
  scenarios: Scenario[];
  orphans: Orphan[];
}

/** A note on a scenario: on the whole of it (step null) or one step, and the trace's action selected then. */
export interface FeatureNote {
  id: string;
  reviewer: string;
  run: string;
  env: string | null;
  task: string | null;
  agent: string | null;
  model: string | null;
  scenario: string;
  feature: string | null;
  step: number | null;
  step_text: string | null;
  person: string | null;
  action: string | null;
  /** The action's place inside its step's group, 1 = the first. */
  ordinal?: number | null;
  /** A pin on the step's picture, in percent of it. */
  x?: number | null;
  y?: number | null;
  /** The panel open when it was written: network or console, :all for the whole run. */
  panel?: string | null;
  note: string;
  created_at?: string;
  updated_at?: string;
}

export type NewFeatureNote = Pick<FeatureNote, 'scenario' | 'feature' | 'step' | 'step_text' | 'person' | 'action' | 'ordinal' | 'x' | 'y' | 'panel' | 'note'>;

/** One thing the tester asked its browser to do (a call of the Playwright MCP server). Times in ms since 1970. */
export interface TesterCall { title: string; code: string | null; start: number | null; end: number | null; error: string | null }
/** What the tester did, from its log (GET /api/features/calls); no steps when its log has no calls. */
export interface CallsModel { ms: number | null; steps: { n: number; ms: number | null; calls: TesterCall[] }[] }

/** A person's trace as the player shows it (GET /api/features/trace). Times in ms from the recording's start. */
export interface TraceAction { title: string; method: string; start: number; end: number; error: string | null; box: { x: number; y: number; width: number; height: number } | null }
export interface TraceStep { n: number | null; mark: string | null; title: string; start: number; end: number; actions: TraceAction[] }
export interface TraceFrame { t: number; src: string; w: number; h: number }
export interface TraceRequest { t: number | null; method: string; url: string; status: number; type: string; size: number; ms: number; failed: string | null }
export interface TraceConsole { t: number | null; type: string; text: string; where: string }
export interface TraceModel {
  /** When the recording started, ms since 1970; null when the trace does not say. */
  wall: number | null;
  viewport: { width: number; height: number }; duration: number;
  steps: TraceStep[]; loose: TraceAction[]; frames: TraceFrame[]; network: TraceRequest[]; console: TraceConsole[];
}
