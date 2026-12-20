// The shapes of the code view, as the local server gives them (server/code/*.mjs, server/notes/model.mjs CODE).

export type Status = 'A' | 'M' | 'D';

/** GET /api/code: the run, what its code is compared with, every path and the changed ones. */
export interface CodeInfo {
  name: string;
  run: string;
  dir: string;
  checkout: string;
  facts: Record<'env' | 'task' | 'agent' | 'model', string | null>;
  base: string;
  sha: string;
  paths: string[];
  changed: { path: string; status: Status }[];
}

/** GET /api/code/file: both texts of a path (null where that side has none, or it is not shown: skip says why). */
export interface CodeFile {
  path: string;
  status: Status | null;
  original: string | null;
  modified: string | null;
  skip: string | null;
}

export type Side = 'modified' | 'original';

/** Where a note points: a syntax node (kind) or plain lines (kind null), 1-based as the editor counts. */
export interface Pointer {
  kind: string | null;
  from_line: number;
  from_char: number;
  to_line: number;
  to_char: number;
  snippet: string;
}

/** POST /api/code/point: the node a selection means, and the larger ones around it, nearest first. */
export interface Pointed {
  pointer: Pointer;
  wider: Pointer[];
}

/** An open code note: free text on a pointer. The same fields in code_notes and in <run>/code/notes.json. */
export interface CodeNote extends Pointer {
  id: string;
  reviewer: string;
  run: string;
  env: string | null;
  task: string | null;
  agent: string | null;
  model: string | null;
  path: string;
  side: Side;
  note: string;
  created_at?: string;
  updated_at?: string;
}

export type NewCodeNote = Pointer & { path: string; side: Side; note: string };

export const samePlace = (a: Pointer, b: Pointer) =>
  a.from_line === b.from_line && a.from_char === b.from_char && a.to_line === b.to_line && a.to_char === b.to_char;

/** "a/b/c.go" -> "/a/b/c.go", each part encoded: the address of a file in the code view. */
export const fileUrl = (path: string) => '/' + path.split('/').map(encodeURIComponent).join('/');

/** A file one import away from the change: the changed files it imports (uses), and those that import it (usedBy). */
export interface Related { path: string; uses: string[]; usedBy: string[] }
/** GET /api/code/related */
export interface RelatedInfo { ready: boolean; related?: Related[]; many?: { path: string; importers: number }[]; error?: string }
