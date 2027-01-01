# verdict

**See a project's feature files and how each scenario went when a tester played it; pin notes on what you see,
and hand them to whoever fixes it.**

verdict is a viewer and a place for notes. It plays nothing, writes no scenario and reads no git: a tester does
all of that (its own tool, [`e2e-tester`](../e2e-tester)) and leaves its runs through `verdict runs`. Every
scenario is in one of three states, worked out from the runs that are there:

- **new**: never played;
- **changed**: played, but with other steps. Its run is still shown, with the steps that differ;
- **played**: it has a run of its steps as they are, with a verdict.

New and changed scenarios are **to play**.

## Install

Node 20 or newer. There is no package on a registry: install from a clone.

```sh
git clone <this repository> && cd verdict
npm install
npm run build     # builds the app that `verdict view` serves
npm link          # puts the `verdict` command on your PATH
```

`npm test` runs the tests (no browser, no model, no network).

## A day with it

```sh
git pull
e2e-tester status         # 4 commits of code since the last sync; 2 scenarios to play
e2e-tester sync           # the tester edits the feature files to match the code, and says what it did
verdict view              # the scenarios now new or changed, and the report of the sync
git commit -am "Sync the feature files"
e2e-tester run            # plays only what is to play
verdict view              # the runs; pin notes, say what is wrong, accept or reject them
verdict notes export      # the accepted notes, as a brief for a coding agent or a ticket
```

## `verdict view [--port <n>]`

Run it in a project (or in a folder of feature files). It serves `http://127.0.0.1:4310/`.

- **Every feature file** (left): the files and their folders, each scenario under its file with its run's
  verdict; a new one is marked **N**, a changed one **C**. Three filters: *To play*, *Played today* (a run of
  the last 24 hours: what there is to look at) and the scenarios with open notes.
- **A file whole**: the button on a file's row shows it as it is, each scenario with its state and verdict; a
  click on a scenario opens it.
- **The player** (middle): a scenario's steps, each with what the tester saw; the picture of the step you are
  on; `← →` from step to step; a step's chevron unfolds what the tester said and did there (its actions are
  listed, not walked: a step is the smallest place); the film, the requests and the console are folded until
  asked for. For a changed scenario a line says so, with the
  steps that are gone and the ones that are new.
- **Last sync** (under the tree): the report the tester left of its last sync, as it wrote it: what it did to
  which scenario and why, what is to play again, and what was merged, with the tickets the messages name.
- **Notes** (right): click the picture to pin one. See [Notes](#notes).
- **Run**, when `VERDICT_TESTER` is set (a command, the scenario's id added to it: `VERDICT_TESTER="e2e-tester
  run"`): the tester plays the open scenario. Without it the viewer shows the command to play it.

## Runs, and when one is out of date

A run is what a tester left of one scenario: `result.json`, `steps/<n>.png`, `trace/<person>.zip`,
`video/<person>.webm`, `agent.log`. It is kept under **the checksum of the scenario's steps as they were
played**: the step texts, the Background's first, each with its table or doc string, and the Examples. White
space does not count, nor the scenario's name, its tags, the feature's description, `app.md` or the code.

So a run is out of date exactly when those steps change, and for no other reason:

| | |
| --- | --- |
| the steps are the same | the run is shown, always. |
| the steps changed | the run of the earlier steps is still shown, and said to be, with what differs; the scenario is to play. |
| the scenario was renamed | it keeps its run. |

A scenario played again with the same steps replaces its run; after its steps changed, the earlier run stays
beside the new one. That a scenario's steps still hold but the code behind them changed is not something a
checksum can know: the tester's sync says so (the `replay` list of `.verdict/synced.json`), and the scenario is
to play again.

Where the runs are kept is an adapter ([`server/runs/`](server/runs)), chosen in `.env`:

| | |
| --- | --- |
| `RUNS_STORE=file` (the default) | `<project>/.verdict/runs/<checksum>/`; `RUNS_DIR` for another folder. This machine only. Keep it out of git. |
| `RUNS_STORE=supabase` | that folder, and a bucket of a Supabase project everyone shares: `SUPABASE_URL`, `SUPABASE_SERVICE_KEY` (the notes adapter's), `RUNS_BUCKET` (default `verdict-runs`), `RUNS_PROJECT`, the folder the runs go under (default: the repository's name; a project below the repository's root adds its path, so two projects of one repository do not share runs). |

```
verdict runs                     what is there
verdict runs begin <scenario>    an empty folder for a tester to leave a run in, stamped with the checksum
verdict runs commit <folder>     that folder, finished, takes its place in the store; a shared store: it is sent
verdict runs adopt               moves runs left beside the feature files (<feature>/<scenario>/, as verdict did before) into the store
verdict runs push [--dry-run]    a shared store: sends the runs of this machine that are not there yet
verdict runs pull                a shared store: brings every file of the runs others left
```

**What is shared of a run** is what the viewer shows: `result.json`, `agent.log`, the step frames, and each
person's trace slimmed to what the player reads: its actions, requests and console, and of its screenshots one
a step (how the page was when the step ended). Out of a trace go the page's own files (its scripts, styles and
fonts), the DOM snapshots that point at them, and every other screenshot; videos are never shared. The trace
on the machine that played it stays whole. A slimmed trace opened in Playwright's own viewer has its actions
and no page snapshots. On the Mattermost runs this took a run from about 48 MB to under 2 MB.

With a shared store the viewer and the commands learn of the runs others left by themselves (the viewer once
a minute), and a run's files are brought when the scenario is opened. The service key gives full access to
the Supabase project: it is for people you trust with it.

Runs beside the feature files are read where they are until adopted, their checksum taken from the step texts
their tester wrote down.

## For a tester

```
verdict status [--json]                   which scenarios are to play; exit 1 when some are
verdict scenarios [--to-play] [--json]    every scenario with its steps, its checksum and its state
```

What verdict reads of a tester besides its runs, both in `<project>/.verdict/`: the `replay` list of
`synced.json`, and the newest `sync/<time>/report.json` (`at`, `from`, `to`, `summary`, `merged`, `changes`,
`replay`), shown as it is.

## Notes

A note on a scenario is pinned to a point of a step's picture, and says two more things:

- **what is wrong**: the *app* (the code is to change), the *scenario* (the feature file is to change) or the
  *tester* (it played or judged it wrong: nothing is to change, it is to be played again);
- **what was decided**: *open*, *accepted* (to be fixed), *rejected*, *closed*. An accepted note whose scenario
  was played again since is **to verify**: look whether the new run shows it fixed, then close it.

A note keeps the picture it was written on (`.verdict/note-pictures/`), so it still shows what it meant after
the scenario is played again. `verdict notes export [--state accepted|open|verify|all] [--json]`, or the export
button above the notes, writes them out as a brief: each with its scenario and line, its step, what the tester
saw there, the picture and the reviewer's words. The notes on scenarios are in `<project>/.verdict/notes.json`.

The notes on pictures (`view ui`) are older and simpler:

A note is one flat object, the same wherever it is kept:

```json
{
  "id": "nmxvncrkra042",
  "reviewer": "reviewer",
  "run": "channel-todo-list_demo",
  "env": "mattermost-browser", "task": "channel-todo-list-v2", "agent": "none", "model": "opus",
  "screen": "list-draft", "state": "filled", "picture": "built",
  "x": 89.82, "y": 87.77,
  "note": "Publish becomes primary once there are items. Clear.",
  "created_at": "2026-12-20T09:31:45.435Z",
  "updated_at": "2026-12-20T09:31:45.435Z"
}
```

`screen` is the screenshot id; `picture` says which picture the pin is on — `built` (the actual part),
`window` or `reference`; `x` and `y` are percent of that picture; `note` is the reviewer's words exactly as
typed. `run` is the name of the nearest folder at or above the prompts folder that has a `run.json` — so in
`<run>/tests/ui` it is the run's name — and `env`, `task`, `agent`, `model` are copied from that file. With
no `run.json`, `run` is the prompts folder's own name and the four are empty.

Where notes are kept is one interface with two adapters ([`server/notes/`](server/notes)), chosen in a
`.env` beside your prompts — the folder you run `verdict` in, or the nearest one above it, so one file can
serve every run of a project (copy [`.env.example`](.env.example) there; the environment wins over the file).
Keep it out of git: it holds a key.

| | |
| --- | --- |
| `NOTES_STORE=file` | `./notes.json` of the prompts folder: `{"notes": [ … ]}`. Written atomically, one note at a time; keys and fields it does not know are kept. |
| `NOTES_STORE=supabase` | the table `ui_notes` — run [`supabase/schema.sql`](supabase/schema.sql) once in your project. Needs `SUPABASE_URL` and `SUPABASE_SERVICE_KEY`. |
| unset | `supabase` when both of those are set, else `file` |
| `NOTES_REVIEWER=<name>` | whose notes they are; default `reviewer`. A plain string, no login. |

The service key is used by the local process and never reaches the browser: the app is told only the
reviewer and `supabase` or `file`. The table has row level security on and no policies, so nothing but that
key reads or writes it.

```sh
verdict notes push                  # ./notes.json -> ui_notes: adds what is not there yet; the file is never touched
verdict notes pull                  # the ui_notes rows of this run -> ./notes.json
verdict notes push --from <file>    # an older notes.json, whose notes name "ui-review/built/<screen>__<state>.png"
```

A note without a reviewer goes up as the configured one. `pull` makes the file a copy of the table's rows
and keeps, after them, the notes written here that were never pushed.

The Supabase adapter's automated tests run against a stand-in for Supabase's REST API
([`test/fake-postgrest.mjs`](test/fake-postgrest.mjs)) that models the table's columns and constraints: they
show that the requests are well formed and the mapping is right, not that a real project accepts them.

## Two older views

`verdict view ui` and `verdict view code` are from before verdict was a feature viewer. They still work;
the pictures `view ui` shows are made by `e2e-tester ui`.

### `verdict view ui [--port <n>]`

Serves the viewer on the folder you are in, at `http://127.0.0.1:4310/` (when the port is taken it says so:
choose another with `--port`), in the same editor layout as the code and the features.

- **Left**: the screenshots, each with its states under it, marked photographed, not photographed or not made
  yet, with their notes and whether they have a reference (`ref`).
- **Middle**: the state's line from `index.md` and what the photographer said; then the reference and the actual
  side by side, each as a browser window — *Make it the baseline* and *Undo* in their bars. The editor's
  actions: the pins (`M`), the whole window, `index.md`, the notes.
- **Notes** (right): click a picture to drop a pin and write. One pin per note. While a note is edited, a click
  on either picture moves its pin. `←` `→` change the screenshot, `↑` `↓` the state. The status bar's note count
  opens every note of the folder in a table.

A reviewer edits and removes only their own notes; another reviewer's are shown read-only, with their name.

### `verdict view code [--port <n>] [--checkout <folder>] [--base <ref>]`

The code review of a run, in VS Code's layout and colours (Dark+; the switch in the activity bar gives Light+,
and is remembered). Run it anywhere in a run (the nearest folder with a `run.json`). The code is
`<run>/checkout`, compared with its tag `start`, where the agent began; nothing is generated first, and nothing
is written into the checkout.

- **Explorer** (left): the changed files (git's colours and A / M / D); **Changed + 1**, the default — those
  and the files one import away: what imports a changed file (←) and what a changed file imports (→), the
  tooltip says which; or every file of the checkout (a file is read only when it is opened). Changed + 1 is
  found by searching the files, for any language: TypeScript and JavaScript by relative path, the tsconfig's
  `baseUrl` and `paths`, and the repository's own packages by name; SCSS and CSS by `@import`/`@use`; Go by
  package (from `go.mod`), counting only files that use what the change declares or touches (`app.NewThing`,
  `.Method(`), not every file of a package. It is worked out once, in the background, when the server starts; a filter finds a file by path; folders with one folder in them are one
  row; a file or folder with notes says how many.
- **Editor**: tabs, breadcrumbs, and the open file — a modified file as a diff (only the changes and a few
  lines around them; the editor actions show the whole file, or put the sides one under the other); an added
  or unchanged file alone.
- **Pointing**: click in the agent's code, or select some, and it snaps to the syntax node it means
  (Lowgular's scoring: every allowed node that overlaps scores |start Δ| + |end Δ|, the lowest wins). The
  **Notes** side bar (right) opens a new note on it at once, as a pin does on a picture: what the node is, a
  glimpse of it, and the box to write in. `⌥↑` takes the node around it and `⌥↓` comes back — in the editor
  or while writing, and what is typed stays; `⌘↵` saves; `Esc` lets go. Grammars (tree-sitter, `grammars/`):
  Go, TypeScript, TSX/JavaScript, HTML, CSS, and SCSS/Less read as CSS. Any other file, and any place a
  grammar cannot read, is pointed at by whole lines.
- **Notes**: an open-code note is free text on a node, nothing more. Every noted node is highlighted; the
  line above it says how many notes it has and shows or hides them; they open in a box under the node (edit,
  remove, another note on it). The eye in the editor actions opens every box. The side bar lists every note
  of the run by file; a click opens the file, the node and its box.
- The address is the open file and note: `/<path>?note=<id>`; anything else goes to the first changed file.

Notes go to the table `code_notes` (`supabase/schema.sql`), or to `<run>/code/notes.json` when the notes
are kept in files — the same `.env` settings as for pictures.

## Pictures from before

```sh
verdict import ui-review <an old ui-review folder>
```

copies `built/<screen>__<state>.png` and `built-window/…` into the screenshot folders here that have an
`index.md`, as `<screen>/actual/<state>.png` and `actual/window/<state>.png`. Pictures whose screen has no
folder here are listed as skipped; nothing old is changed or removed.

## What is where

```
bin/cli.mjs          the command
server/features.mjs  the feature files read (a small Gherkin reader) and a scenario's checksum
server/status.mjs    the project: each scenario's state and run, the last sync's report; the commands
server/runs/         where the runs are kept: the interface, the file adapter, the shared one (Supabase Storage)
server/notes/        where the notes are kept: the file and Supabase adapters; export.mjs the brief
server/server.mjs    the local server of the viewer
server/code/         view code: the snapshots and the node picker
src/                 the viewer (Angular): src/app/features/ the scenarios, src/app/ui/, src/app/code/
supabase/schema.sql  the tables of the supabase adapter
test/                npm test
later/               see below
```

## In `later/`

The first code review (a side-by-side diff with notes on line ranges, and the Monaco IDE library lifted from
Lowgular; `view code` replaces it), the feature
review (a spec's scenarios played in a browser on video, with a verdict per step), the runs list, and their
generators, briefs, example and tests. They worked, and they will return; they are kept in the repository
but are not built, tested or installed. See [`later/README.md`](later/README.md).

## Not built

- **Another shared place than Supabase** (an S3 bucket, OVH): `server/runs/supabase-objects.mjs` is the one file
  to write again; it is four functions.
- **A hosted viewer**, for people who only review: it binds to 127.0.0.1 and has no sign-in.
- **Judges**: a model that reviews a tester's run the way the notes say you do. The notes that say the
  *tester* was wrong are the data for it.
