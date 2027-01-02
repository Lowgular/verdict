# verdict

**See a project's feature files and how each scenario went when an agent played it in a real browser; pin notes
on what you see, and hand them to whoever fixes it.**

verdict is two things, kept apart in the code and on the command line:

| | | |
| --- | --- | --- |
| **The viewer** | `verdict view`, `status`, `scenarios`, `runs`, `notes` | Shows the feature files, the runs and the notes. Starts no agent, needs no model. `server/`, `src/` |
| **The runner** | `verdict run` | An agent plays scenarios in real browsers and leaves a run of each. Needs a coding agent (Claude Code by default). `runner/` |

The viewer's Run buttons start the runner as its own process; the runner hands its runs to the viewer's side
through `verdict runs begin` and `runs commit`, so a run is always kept under what the viewer looks for.
Neither writes a scenario or reads git to decide anything: writing scenarios and keeping them in step with
the code is another tool's ([`e2e-tester`](../e2e-tester): its `spec` and `sync`).

Every scenario is in one of three states, worked out from the runs that are there:

- **new**: never played;
- **changed**: played, but with other steps. Its run is still shown, with the steps that differ;
- **played**: it has a run of its steps as they are, with a verdict.

New and changed scenarios are **to play**.

## Install

Node 20 or newer. There is no package on a registry: install from a clone, or as a project's own dependency.

In a project, pinned to a commit so everyone who pulls it has the same verdict (the app is built as it installs):

```sh
npm install --save-dev github:Lowgular/verdict#<commit>
npx verdict view      # in the project, or in a folder of feature files
```

From a clone:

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
verdict run --to-play     # plays only what is to play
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
- **Run**: the runner plays scenarios, and the list shows them playing until their runs are there.
  - In the list's title: **Run all**; its chevron, Run all headed.
  - On a folder's or a feature file's row (hover): ▶ runs every scenario in it, as `verdict run <path>` does;
    the window icon beside it runs them headed.
  - Above the player: **Run** plays the open scenario; its chevron, Run headed.

  Headless is the default; headed shows each person's browser in a window on this screen. More than three
  scenarios are asked about first. What the agents say goes to the terminal `verdict view` runs in.

## The runner: `verdict run`

```sh
verdict run                               # every scenario
verdict run features/admin                # every scenario of the feature files in a folder
verdict run features/login.feature        # one file's scenarios
verdict run features/login.feature:12     # the one scenario that line is in
verdict run features/login.feature --headed      # with the browsers in windows on this screen
verdict run --parallel 5                  # five scenarios at a time (default 3)
verdict run --to-play                     # only new and changed scenarios
```
Plays scenarios of the feature files against the running app and leaves a run of each. Run it where you would
run `verdict view`: in the repository, or in the folder of an `app.md`. Which scenarios is said by where
they are, as a path from the folder you are in: nothing is every scenario, a folder every scenario of the
feature files in it and below it, a feature file its scenarios, `<file>.feature:<line>` the one scenario that
line is in. `--to-play` keeps, of those, the ones with no run of their steps as they are and the ones a sync
asked to play again (`verdict status` lists them). The feature files are the golden behaviour;
`app.md` beside them says how to play them: where, the people (a table whose first column is `` `login` ``)
and how to set a scene up.

- One headless Claude Code agent per scenario, three at a time (`--parallel <n>` for another number), each with **a browser per
  person** of `app.md` — Playwright's MCP server (pinned), isolated, each recording its own
  trace — so "keith.ryan, in another browser, sees nothing of it" is played in keith.ryan's own session, in his
  own trace. Each step is a group in that trace. `--video` records a video of each browser too; `--headed` shows
  each browser in a window while it plays (the viewer's Run has it under its chevron: Run headed).
- `--tag core` (or `@open`, any tag) keeps the scenarios with it. `--dry-run` prints each agent's brief, command
  and browsers, and plays nothing.
- Each scenario leaves a run, in the folder verdict gives it (`.verdict/runs/<checksum>/`):

```
result.json          the verdict (pass, fail, blocked), a summary, and per step: pass, fail or not-played,
                     what the page showed, who it was about, how (page, api, db), its frame and its time
steps/<n>.png        a frame per step, of the window of the person the step is about
trace/<person>.zip   each person's Playwright trace: every action, the page before and after, a group per step
video/<person>.webm  with --video: each person's browser, from first page to close
agent.log            what the tester said
```

The browsers open at 1280 × 720; `VERDICT_VIEWPORT=1920x1080` (in the project's `.env`) gives another size. A frame is a
picture of that window, so its size decides how big the pictures are and how readable when shown small.

The tester judges what a step means, not its wording, when `app.md` says the build may word things its own
way; it changes nothing in the app, and writes to its database only where `app.md` says (backdating).


### Environments and their guard

A repo that plays on more than one place (local, local against staging's API, staging, prod) keeps them in
`.verdict/environments.json`, found in the features folder or any folder above it. `app.md` and the feature
files then never name a host: they use tokens, `{{app}}`, `{{api}}`, `{{mailhog}}`… (`{{ name() }}` for a value the
environment works out, such as a payment code: for now the token's fixed value), filled from the
environment the run plays on. A token the environment does not have stops the run before it starts.
`.verdict/app.md`, beside `environments.json`, says what every scenario of the repository needs on every environment;
a run reads it before the page's own `app.md`, and a change to it puts every result out of date.

A step can use a value from earlier in the scenario by referring back: to the step it came from (`the courier from
step "I choose the cheapest courier"`), or to its label and page (`the "Numer zamówienia" from "Potwierdzenie
zamówienia"`); no step saves it, and the tester uses exactly that value. In a check's table a quoted value must
appear exactly as written; an unquoted one matches by meaning (2 kg is 2,00 kg).

```json
{
  "default": "staging",
  "environments": {
    "staging": {
      "tokens": { "app": "https://staging-epaka.pl", "api": "https://api.staging-epaka.pl/v1" },
      "notes": "Test data only; what a run creates stays.",
      "guard": { "block": ["https://www.epaka.pl"], "skip": ["tester"] }
    },
    "prod": {
      "tokens": { "app": "https://www.epaka.pl" },
      "guard": { "only": ["readonly"], "confirm": true, "block": ["https://*.staging-epaka.pl"] }
    }
  }
}
```

The guard is enforced by verdict, not asked of the tester:

- `skip`: scenarios with one of these tags do not run there; `only`: only scenarios with one of these run.
  Held-back scenarios are listed, and a run where every scenario is held back stops.
- `confirm`: a real run needs `--confirm <name>`, the environment's name typed again.
- `block` / `allow`: origins (`https://host`, `https://*.host`) the browsers may not request / the only
  ones they may; given to Playwright's MCP server, which fails such requests. The app's own address must pass
  it, so `--url https://www.epaka.pl` on staging stops at once. It keeps a run from wandering into the wrong
  place; it is not a security boundary (the tester's shell is not behind it).

`--env` picks the environment (remembered in `./verdict.json` once a run is let through), else the
remembered one, else `default`. `--url` overrides `{{app}}` for one run. Each `result.json` gets the
environment's name and address.

### Secrets: logins the tester uses but never sees

Logins and passwords go in `.verdict/.env` (every environment) and `.verdict/.env.<environment>` (one), beside
`environments.json` and kept out of git. The tester is told only their names and writes `$NAME$` where a
value goes, in a step (`When the staff logs in as "$ACP_LOGIN$" with "$ACP_PASSWORD$"`) or an address.

- verdict starts the browser behind its own proxy (`runner/mcp-secrets.mjs`): `$NAME$` in a tool call
  becomes the value on the way to the browser, and every form of every value (as typed, URL-encoded,
  JSON-escaped, a basic-auth header) becomes `$NAME$` again in everything that comes back. A page that shows
  a password back shows the tester `$PANEL_PASSWORD$`.
- A site behind basic auth: `"browser": { "httpCredentials": { "origin": "{{mailhog}}", "username":
  "$MAILHOG_USER$", "password": "$MAILHOG_PASSWORD$" } }` in the environment; the proxy fills the browser's
  config, the tester just opens the address.
- The trace, `result.json` and `agent.log` are scrubbed the same way before they are kept.
- Pictures cannot be scrubbed, so with secrets the frames are saved but not sent to the tester; an
  environment where the tester must see the page sets `"browser": { "images": "allow" }`.
- A scenario whose steps name a secret the environment does not have is held back, saying which and where
  to put it.

It keeps values out of the tester's context and out of the evidence; it is not a sandbox: the tester's shell
can read files, which its brief forbids for `.verdict/.env*`.

### The agent is a setting

The coding agent the runner's agents run on is a harness: one POSIX shell script of [`runner/harness/`](runner/harness/README.md), so
verdict is tied to none of them and a harness needs no Node.js.

| | |
| --- | --- |
| `VERDICT_HARNESS` unset | `runner/harness/claude.sh`: Claude Code, headless (`claude -p`) |
| `VERDICT_HARNESS=<name>` | `runner/harness/<name>.sh` |
| `VERDICT_HARNESS=<path>` | a script of your own that keeps [the contract](runner/harness/README.md) |

Its traces can go to LangSmith, set per person in `.verdict/.env.harness` beside `environments.json` (kept out of
git: verdict hands every variable in it to the harness and offers none to the tester), or in the environment:

| | |
| --- | --- |
| `VERDICT_LANGSMITH_AGENT=<agent>` | switches tracing on: the LangSmith agent the traces go to (the team's, the same for everyone) |
| `VERDICT_LANGSMITH_PROJECT=<project>` | instead, in a project-based workspace |
| `VERDICT_LANGSMITH_API_KEY=<key>` | the person's own key (else `LANGSMITH_API_KEY`, else a `langsmith auth login` on the machine) |
| `VERDICT_LANGSMITH_ENDPOINT=<url>` | the server, for EU accounts `https://eu.api.smith.langchain.com` (else `LANGSMITH_ENDPOINT`, else US) |

`runner/harness/claude.sh` then loads LangSmith's Claude Code plugin for the agents only, so the person's own Claude Code
sessions stay untraced, and each tester's trace carries its scenario, environment and app as metadata. Once per
machine: `claude plugin marketplace add langchain-ai/langsmith-claude-code-plugins` (a copy of the plugin; it installs
nothing); a run says so when it is missing.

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
| `RUNS_STORE=file` (the default) | `<project>/.verdict/runs/<checksum>/`; `RUNS_DIR` for another folder. This machine only, unless the project commits it: a run is kept slim (about 1 to 2 MB: the result, the step frames, each trace with what the player reads and no page files or DOM snapshots, the log without its pictures), so a project can keep its runs in git for everyone who pulls it. `RUNS_KEEP=all` keeps a run whole; `verdict runs slim` cuts the runs already there. |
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

## For another tool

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

the viewer
server/features.mjs  the feature files read (a small Gherkin reader) and a scenario's checksum
server/status.mjs    the project: each scenario's state and run, the last sync's report; the commands
server/runs/         where the runs are kept: the interface, the file adapter, the shared one (Supabase Storage)
server/runs/slim.mjs a kept run cut to what the viewer shows: slim traces, a log without its pictures
server/notes/        where the notes are kept: the file and Supabase adapters; export.mjs the brief
server/server.mjs    the local server of the viewer; its play endpoint starts the runner as a process
server/code/         view code: the snapshots and the node picker
src/                 the app (Angular): src/app/features/ the scenarios, src/app/ui/, src/app/code/

the runner
runner/run.mjs          verdict run: an agent per scenario, its browsers, the run handed to the viewer's side
runner/verdict.mjs      the only way the runner reaches the viewer's side: verdict's own commands
runner/agent.mjs        starts an agent on a harness; runner/harness/ the harnesses, each one shell script
runner/browser.mjs      a browser per person (Playwright's MCP server), each recording a trace
runner/mcp-secrets.mjs  the proxy that keeps logins out of the agent's sight
runner/briefs/          what the agent is told: features.md
server/environments.mjs, server/secrets.mjs   the project's .verdict/environments.json and .env.<environment>

supabase/schema.sql  the tables of the supabase adapter
test/                npm test (runner.test.mjs: the runner, with a stand-in for the agent)
later/               see below
```

`artifacts/`, `briefs/`, `harness/` and `examples/` at the top are from before the runner had its own folder:
nothing uses them, and they are to be deleted.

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
