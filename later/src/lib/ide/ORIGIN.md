# Where this folder came from

This is the Monaco IDE library of the Lowgular monorepo, `libs/features/ide/academy/src/lib`
(import alias `@academy/features/ide`), copied at commit `435d255c` (2026-04-13) of that repository.
It is used here as it was written; the changes below are the least that this app needed.
Each one is marked in the code with "Adapted for this tool" or "Added for this tool".

- `utils.ts`, `readonly-project-explorer.component.ts`: the `@webcontainer/api` types and the two helpers that
  used them (`flattenFileSystemTree`, `buildTree`) are gone — nothing here boots a WebContainer.
  `resolveLanguageFromFile` knows more languages than ts, js and html.
- `model.ts`, `ts-utils.ts`, `editor.ui-service.ts`: `monaco-editor` is imported for its types only
  (`import type`). Monaco itself is loaded by its AMD loader from `/vs/loader.js` (now an absolute address).
- `readonly-project-explorer.component.ts`: a folder no longer lists, cut short, the siblings whose name begins
  with its own name (`todo/` and `todo_list.go`).
- `readonly-project-explorer.component.*`: folders open and close (they were always open): they start closed,
  `activate(path)` opens the ones on the way to the file, and a folder's row shows how many changed files it
  holds. A file's status is a letter (A, M, D) with its word as the title, in place of a coloured dot.
- `editor.ui-service.ts`:
  - highlight decorations are tracked per editor; one shared list lost one side's ids, so the highlight of a
    removed comment stayed. `clearHighlights()` is new, `resetHighlight(range, editor?)` can name the side.
  - a content widget's id holds the editor and the whole range, not the start line alone.
  - the mouse-up listeners of `registerSelectionListener` are kept and disposed when it is called again.
  - `createDiffModel` disposes the pair of models shown before.
  - `revealFirstDiff()` is new: a diff opens at its first change.
  - two `console.log` calls are gone.
- `diff-editor.component.ts/html`: new inputs `theme` and `renderMarkdown`, a `ready` signal, `focusRange()`, `revealFirstDiff()`;
  the Lowgular logo of the empty state is replaced by a line of text.
- `diff-editor-comments.directive.ts`: waits for `ready`, clears highlights for real when the comments change,
  and has a `buttonText` input.
- `index.ts`: also exports `editor.ui-service`.
- `ts-utils.ts`: a comment quoting a build log with a path on its author's machine is gone.

`editor.component.*` and `editor-comments.directive.ts` (the single, editable editor) are copied but not used yet.
The styles the library expects from its host (CSS variables, `.card`, `.chip`, `.bg-*` highlight classes, …)
are in `src/styles.css`, written for a light theme; the originals are the Lowgular bench app's
`src/styles/_variables.scss`, `_background.scss` and `_chips.scss`.
