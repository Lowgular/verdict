# verdict

**Review any change to an app the way you would, and keep your review so it can become a judge.**
It is not an eval runner and it does not run agents on tasks: it sits between *something was built* and
*someone scores it*, whoever built it — a person, an agent, or a person driving an agent.

This first slice is the UI. You describe the states worth looking at; `verdict` photographs the running app
in each of them, shows you the pictures — beside a reference when you have one — and keeps the notes you pin
on them.

![The viewer: a state's reference and actual pictures side by side, what the state is, and three notes pinned on the pictures](docs/screens/1-screens-1440.png)

| | |
| --- | --- |
| ![The whole window](docs/screens/3-window-1440.png) | ![All notes](docs/screens/6-all-notes-1440.png) |
| **Whole window** — the same moment, uncropped, under its reference. | **All notes** — every note of the folder; a row leads to its picture. |
| ![No reference](docs/screens/4-alone-1440.png) | ![Not made yet](docs/screens/5-not-made-1440.png) |
| **No reference** — the actual picture alone, full width. | **Not made yet** — a screenshot that has only its prompt, with the command that makes it. |

## Install

Node 20 or newer and, to make pictures, [Claude Code](https://claude.com/claude-code) on your `PATH`.
There is no package on a registry: install from a clone.

```sh
git clone <this repository> && cd verdict
npm install
npm run build     # builds the app that `verdict view ui` serves
npm link          # puts the `verdict` command on your PATH
```

After that `verdict` works from any directory. `npm test` runs the tests (no browser, no model, no network).

## Use

Everything happens in one folder: the **prompts folder**. It holds what to photograph, and the pictures go
into it, beside the prompts. A worked example, with the one in this repository:

```sh
cp -R examples/prompts-mattermost-todo ~/review/todo-ui    # or write your own: see "The prompts folder"
cd ~/review/todo-ui

verdict artifacts ui --url http://localhost:8065 --dry-run # what each agent would be told and run; nothing runs
verdict artifacts ui --url http://localhost:8065           # one agent per screenshot folder, three at a time
verdict view ui                                            # http://127.0.0.1:4310/
```

Each folder ends with a line, and the run with a total — here from taking one folder,
`verdict artifacts ui list-draft`:

```
list-draft: 2 of 2 states (1.8 min)
1 screenshot: 2 of 2 states photographed
```

The address is remembered in `./verdict.json`, so later it is just `verdict artifacts ui`, or
`verdict artifacts ui list-owner` to take one folder again. Taking a folder again replaces its `actual/`.

### `verdict artifacts ui [--url <address>] [<screenshot id>…]`

Makes the pictures. `verdict` does not need the app's code, only the address it answers at.

| | |
| --- | --- |
| `<screenshot id>…` | only these folders (default: every folder here that has an `index.md`) |
| `--url <address>` | where the app is running; remembered in `./verdict.json` |
| `--parallel <n>` | how many agents run at a time (default 3) |
| `--model <model>` | the model the agents run on (default: `VERDICT_MODEL`, else `claude-opus-5-5`) |
| `--dry-run` | print each agent's filled brief and exact command, check what is needed, run nothing |

One headless Claude Code agent per screenshot folder, told what [`briefs/ui.md`](briefs/ui.md) says: follow
the steps in order as the person they name, put the UI in each state and take its picture at 1920 × 1080, do
not make a state look better than it is — when a state cannot be reached, save the whole window under its
name and say why — and change nothing in the app. Each agent has a browser of its own, so agents running
side by side do not share a page. Afterwards `verdict` checks that every expected picture is there and prints
a line per folder. When the folder is inside a run that has a `checkout/`, that checkout is checked to be as
it was.

The agents log in with `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` (the `.env` of the folder you run it in, or the
environment) on a temporary profile; with neither, as `claude` is logged in on your machine.

### `verdict artifacts features [--env <name> | --url <address>] [<feature | scenario>…] [--tag <tag>]`

Plays the scenarios of the feature files against the running app and leaves the evidence. The features
folder is the one you are in when it has `*.feature` files, else its `tests/features/` or `features/` — so
it works from a run's root too. The feature files are the golden behaviour; `app.md` beside them says how to
play them: where, the people (a table whose first column is `` `login` ``) and how to set a scene up.

- One headless Claude Code tester per scenario, a few at a time (`--parallel`), each with **a browser per
  person** of `app.md` — Playwright's MCP server (verdict's own, pinned), isolated, each recording its own
  trace — so "keith.ryan, in another browser, sees nothing of it" is played in keith.ryan's own session, in his
  own trace. Each step is a group in that trace. `--video` records a video of each browser too; `--headed` shows
  each browser in a window while it plays (the viewer's Run has it under its chevron: Run headed).
- `list` plays a feature's scenarios; `list/a-draft` the scenario whose name starts so; `--tag core` (or
  `@open`, any tag) the scenarios with it. `--dry-run` prints each tester's brief, command and browsers.
- Each scenario leaves `<feature>/<scenario>/`:

```
result.json          the verdict (pass, fail, blocked), a summary, and per step: pass, fail or not-played,
                     what the page showed, who it was about, how (page, api, db), its frame and its time
steps/<n>.png        a frame per step, of the window of the person the step is about
trace/<person>.zip   each person's Playwright trace: every action, the page before and after, a group per step
video/<person>.webm  with --video: each person's browser, from first page to close
agent.log            what the tester said
```

The tester judges what a step means, not its wording, when `app.md` says the build may word things its own
way; it changes nothing in the app, and writes to its database only where `app.md` says (backdating).


#### Environments and their guard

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

#### Secrets: logins the tester uses but never sees

Logins and passwords go in `.verdict/.env` (every environment) and `.verdict/.env.<environment>` (one), beside
`environments.json` and kept out of git. The tester is told only their names and writes `$NAME$` where a
value goes, in a step (`When the staff logs in as "$ACP_LOGIN$" with "$ACP_PASSWORD$"`) or an address.

- verdict starts the browser behind its own proxy (`artifacts/mcp-secrets.mjs`): `$NAME$` in a tool call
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
### What a change needs: `verdict features sync`

The daily loop: `verdict features sync` reads the change since the last sync (`--from <ref>`, `--to <ref>` for
another range; the end of the last one is kept in `.verdict/last-sync`) and the feature files, and one agent
proposes, like test coverage for behaviour a person sees: a scenario to **add** where nothing covers a new
behaviour (written out, in the style of its file), an **edit** where the app now does otherwise, a **removal**
where a behaviour is gone, and the scenarios that **cover** the change as they are. It changes nothing in the
repo; the proposals go to `.verdict/sync/<time>/proposals.md`. Take what you agree with into the feature files,
then `verdict artifacts features --pending` plays only those (a new or edited scenario is not played or stale)
and the viewer shows them.

### `verdict view features [--port <n>]`

The feature review, in the same editor layout as `view code`. Run it in the features folder, anywhere above it
with a `tests/features`, or at a repository's root: then every `.feature` under it is listed (each page's
`e2e/` folder, say; `node_modules`, `dist`, `build` and the like are skipped), folder chains joined in one row as
VS Code's compact folders, each scenario with the run its tester left next to its feature file. Notes taken there
go to `.verdict/notes.json`.

- **Testing** (left, folded until the activity bar opens it), as VS Code's Testing view: the feature files (and
  their folders), each with its scenarios under it, every line marked passed, failed, blocked or not played.
- It is a report: it shows what `artifacts features` left, and plays nothing itself; it reads the folder again
  when the page comes back into view.
- **The player**: the scenario's verdict and its steps down the side, each read in full (a data table as a
  table), the one you are on with whose browser it was and what the tester saw; its picture as large as it fits
  (the frame the tester took, else the film's last frame of the step). `◀ ▶` (`← →`) go from step to step,
  switching to the right person's browser by themselves. Under each step is what the tester did there: how many
  browser calls (of the Playwright MCP server) and page actions, how long they took (the tester's thinking between
  them included) and how many failed; the whole run's time is beside the verdict. The step's **chevron** (`↓`)
  unfolds every call with its time, its error and the code it ran, and under it its page actions, walked one by one,
  as a debugger does, each shown by the film frame just after it with what it acted on outlined; folded again
  (`↑`, `Esc`). **Play** (`Space`) moves on every few seconds. The **film** (`T`, the clock at the top right) is a
  strip of frames on top, folded by default; a frame shows that moment. **Network** and **Console**, under the
  picture, are folded with their counts (and how many failed): the requests and messages of the step (or the
  action) you are on, or of the whole run. The calls and their times come from
  `agent.log` (Claude Code's; another harness's log leaves the trace's actions alone), the rest from the trace
  (`trace/<person>.zip`), both read on the server: no page snapshots are rendered; the link at the top right opens the whole trace in Playwright's own
  viewer for those. The address is the spot: `?person=&step=&action=`.
  An out-of-date run is hidden until you press **Show the last run**.
- **Notes** (right, `⌥⌘B` or the button at the top right): click the picture to pin a note to that point of
  the step, or of the action when stepped into; `+` writes one without a pin. A note remembers its person,
  step, action and point, shows its pin on the picture, and clicking it brings you back there. A step and a
  scenario with notes say how many. Notes go to the table `feature_notes` (`supabase/schema.sql`), or to the
  features folder's `notes.json`.

### `verdict view [--port <n>]`

The whole review of a run in one window, as an editor: the activity bar on the left switches between
**Explorer** (the code, as `view code`), **Testing** (the scenarios, as `view features`) and **UI** (the
screenshots, as `view ui`). Run it in a run's `tests` folder, or anywhere in the run: it finds the screenshot
folders (here, `./ui` or the run's `tests/ui`), the feature files (here, `tests/features` or `features`) and the
checkout with its tag `start`, and shows the ones there are. Each keeps its own notes (`ui_notes`, `code_notes`,
`feature_notes`). Addresses: `/code/<file>`, `/features/<feature>/<scenario>`, `/ui/<screenshot>/<state>`.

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

## The prompts folder

```
app.md                               optional: what every screenshot needs to know about the app
<screenshot id>/index.md             the steps, in order, and when to take which picture
<screenshot id>/baseline/<state>.png optional: a prepared picture of that state, shown as the reference
<screenshot id>/…                    anything else the agent may read (more notes, data)

<screenshot id>/actual/<state>.png          written by `verdict artifacts ui`: the part photographed
<screenshot id>/actual/window/<state>.png   the whole window at the same moment
<screenshot id>/actual/result.json          {"id", "taken", "url", "states": [{"state", "captured", "note"}]}
<screenshot id>/actual/agent.log            what the agent said
notes.json                           the notes, when they are kept in a file
verdict.json                         what was remembered: {"ui": {"url": "http://localhost:8065"}}
```

A **screenshot id** is the folder's name: lowercase letters, digits and dashes. A folder counts when it has
an `index.md`. One folder yields one picture per **state** — a screenshot is rarely one picture: the same
part of the UI is worth seeing empty and filled, hovered, expanded, as its owner and as somebody else.

`index.md` is free text for the agent — it is the prompt, and it is separate from any spec: it says how to
get the UI *into* a state, which a spec does not. One part of it is fixed, because `verdict` reads it: a
section headed `## States`, whose list items start with a state's name in backticks. Those names are the
pictures the folder is expected to yield; what follows the name is shown above the picture in the viewer.
A folder whose `index.md` has no such section is refused, with a message that says what to add.

```md
# The draft of a list

What the owner sees between `/todo <name>` and publishing: the card while it is still theirs alone.

## Steps

As **user-1**, in the channel "neque":

1. Send `/todo Release 2.0` in the channel. A draft card appears. → take `empty`.
2. Send `/todo Release 2.0` once more, for a second draft, and work on that one.
3. Add the items "Write release notes", "Update the changelog" and "Tag the release", in that order, and
   save them. Do not publish. → take `filled`.

## States

- `empty`: after step 1 — the draft just created, nothing in it yet. The card alone.
- `filled`: after step 3 — the draft with its three items, ready to publish. The card alone.
```

`app.md` is given to every agent: how to log in and as whom, where the feature is, which of the product's own
first-visit panels to close. [`examples/prompts-mattermost-todo/`](examples/prompts-mattermost-todo) is a
complete folder: `app.md` and two screenshots, each with its baselines.

## The browser is a setting

Nothing in a prompts folder, in the brief or in the viewer names a browser tool: an agent is given "a
browser" as an [MCP](https://modelcontextprotocol.io) config, and which one is yours to choose.

| | |
| --- | --- |
| `VERDICT_BROWSER_MCP` unset | Playwright's MCP server, written to a temporary config for each agent: `npx -y @playwright/mcp@latest --headless --isolated --viewport-size 1920,1080 --output-dir <that folder's actual/>` |
| `VERDICT_BROWSER_MCP=<file>` | your MCP config JSON file (`{"mcpServers": {…}}`), used as it is; the agent is allowed every tool of every server in it |

Besides its browser an agent may read, write and use a shell — to read the prompt's other files, write
`result.json`, and set up data when the steps say so.

## The agent is a setting too

The coding agent the agents run on is a harness: one POSIX shell script of [`harness/`](harness/README.md), so
verdict is tied to none of them and a harness needs no Node.js.

| | |
| --- | --- |
| `VERDICT_HARNESS` unset | `harness/claude.sh`: Claude Code, headless (`claude -p`) |
| `VERDICT_HARNESS=<name>` | `harness/<name>.sh` |
| `VERDICT_HARNESS=<path>` | a script of your own that keeps [the contract](harness/README.md) |

Its traces can go to LangSmith, set per person in `.verdict/.env.harness` beside `environments.json` (kept out of
git: verdict hands every variable in it to the harness and offers none to the tester), or in the environment:

| | |
| --- | --- |
| `VERDICT_LANGSMITH_AGENT=<agent>` | switches tracing on: the LangSmith agent the traces go to (the team's, the same for everyone) |
| `VERDICT_LANGSMITH_PROJECT=<project>` | instead, in a project-based workspace |
| `VERDICT_LANGSMITH_API_KEY=<key>` | the person's own key (else `LANGSMITH_API_KEY`, else a `langsmith auth login` on the machine) |
| `VERDICT_LANGSMITH_ENDPOINT=<url>` | the server, for EU accounts `https://eu.api.smith.langchain.com` (else `LANGSMITH_ENDPOINT`, else US) |

`harness/claude.sh` then loads LangSmith's Claude Code plugin for the agents only, so the person's own Claude Code
sessions stay untraced, and each tester's trace carries its scenario, environment and app as metadata. Once per
machine: `claude plugin marketplace add langchain-ai/langsmith-claude-code-plugins` (a copy of the plugin; it installs
nothing); a run says so when it is missing.

## Notes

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
artifacts/           artifacts ui and features: the agent launcher, the browser settings
briefs/               what an agent is told: ui.md (photograph), features.md (play a scenario)
server/              view ui and view code: the local server; the prompts-folder convention;
                     server/notes/ the two adapters; server/code/ the snapshots and the node picker;
                     server/features.mjs the feature files
grammars/            tree-sitter grammars (WASM, MIT) of Go, TypeScript, TSX, HTML and CSS
src/                 the viewer (Angular): src/app/ui/ the pictures, src/app/code/ the code
examples/            a complete prompts folder
supabase/schema.sql  the table of the supabase adapter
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

- **Codes** — grouping notes under named findings.
- **Rubrics** — what a good answer is, written down from those codes.
- **Judges** — a model that reviews the way the notes say you do, and the checking of its notes against yours.
- **Feature review** — in `later/`, to be brought back onto this slice's conventions.
- A comparison across runs: the viewer shows one folder.
