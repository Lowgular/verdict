# verdict

**Review any code change the way you would, and turn your reviews into judges.**

`verdict` generates what a reviewer needs to see from a change — the diff, the UI in every state, the
scenarios played on video — lets the reviewer pin notes on it, and keeps those notes so they can become
codes, rubrics and judges.

It is not an eval runner and it does not run agents on tasks. It sits between *produced code* and *scoring*,
whoever wrote the code: a person, an agent, or a person driving an agent.

![Screens: a state of the UI, what it is and how it was reached, and a note pinned on the picture](docs/screens/2-screens.png)

| | |
| --- | --- |
| ![Scenarios](docs/screens/3-scenarios.png) | ![Code](docs/screens/4-code.png) |
| **Scenarios** — the spec's Gherkin with a verdict per step, beside the recording; a click on a step seeks the video. | **Code** — the change as a side-by-side diff; select a range, add a note. |
| ![Runs](docs/screens/1-runs.png) | ![All notes](docs/screens/5-all-notes.png) |
| **Runs** — every change in the folder, what each has, its notes. | **All notes** — every note on a run; a row leads to its place. |

## Install

Node 20 or newer, git, and — for two of the three generators — [Claude Code](https://claude.com/claude-code)
on your `PATH`. There is no package on a registry: install from a clone.

```sh
git clone <this repository> && cd verdict
npm install
npm run build                           # builds the app that `verdict view` serves
npm link                                # puts the `verdict` command on your PATH
npx playwright install chromium ffmpeg  # once: the browser the ui and features generators drive
```

After that `verdict` works from any directory. `npm test` runs the tests (no browser, no network, no agent).

## Use

```sh
verdict generate code     path/to/runs/my-run    # the diff, by git, in a moment
verdict generate ui       path/to/runs/my-run    # a picture of every state of the UI   (an agent, 15–60 min)
verdict generate features path/to/runs/my-run    # every scenario played on video        (an agent, 15–60 min)
verdict generate all      path/to/runs/my-run    # the three, in that order

verdict view path/to/runs                        # http://127.0.0.1:4310/
```

A *run* is one change to review: a folder with the code in `checkout/` and the ask in `TASK.md`
([the run folder](#the-run-folder)). A *runs folder* holds one folder per run.

### `verdict generate <kind> <run folder>`

| Kind | What it makes | How |
| --- | --- | --- |
| `code` | `code/change.patch` — everything changed since the tag `start`, committed or not, untracked files included — and `code/files.txt` | git, no agent. It works on an index of its own, so the checkout's index and working tree are not touched. |
| `ui` | `ui-review/` — `built/<screen>__<state>.png`, `built-window/`, `states.json`, `capture.json` | A headless Claude Code agent with a browser, briefed by [`briefs/ui.md`](briefs/ui.md): it reads the spec and the code, starts the build, and photographs every state worth looking at. |
| `features` | `features-report/` — `results.json`, `video/`, `screenshots/` | The same kind of agent, briefed by [`briefs/features.md`](briefs/features.md): it plays every Gherkin scenario of the run's spec in a browser, as a person would, and reports each step as passed, failed or not run. |

Options:

| | |
| --- | --- |
| `--out <name>` | Write under `<run>/<name>/` instead, to try a generator without replacing what is there. |
| `--dry-run` | Print the filled brief and the exact command, check what is needed (the run folder, its checkout, `TASK.md`, Playwright, `claude` on `PATH`), and run nothing. |
| `--model <model>` | `ui`, `features`: the model the agent runs on. Default: `EVAL_MODEL`, else `claude-fable-5-2`. |
| `--states <file>` | `ui`: the states to photograph. Default: `<run>/ui-review/states.json` if it is there; otherwise the agent writes its own from the run's spec. |
| `--spec <folder>` | `features`: where the `.feature` files are. Default: the folder of `<run>/checkout` with the most `.feature` files. |
| `--traces` | `features`: keep a Playwright trace per person per scenario too (heavy: about a gigabyte a run). |

The agents run `claude -p "<brief>" --model <model> --allowedTools "Bash Read Write Edit Glob Grep"` in the
folder above the run. What an agent says goes to `<folder>/agent.log`. They are told to change nothing in the
checkout, and the checkout is checked afterwards to be as it was (`git status` and `git diff`).

**Login of the agents.** If `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` is set — in this repository's
`.env` or in the environment — the agent runs with it on a temporary profile of its own (`CLAUDE_CONFIG_DIR`),
removed afterwards. With neither, it runs as `claude` is logged in on this machine.

[`examples/mattermost/`](examples/mattermost) holds the scripts two such agents wrote for one Mattermost build
(`capture.cjs` for `ui`; `play.cjs`, `lib.cjs`, `setup.cjs`, `durations.cjs` for `features`). The briefs point
the agents at them as a worked example of the method and of the output's shape — not something to run as it is.
The logins in them are the product's public sample data.

### `verdict view <runs folder>`

Serves the app on `http://127.0.0.1:4310/` (`--port N` or `PORT` for another port).

- **Runs** — the runs of the folder (env, task, agent, model, started, what each has, its notes), with a search.
- **Screens** — the run's pictures by screen and state, with what the state is and how it was reached when
  `ui-review/states.json` says, and a reference picture beside when there is one. Click a picture to drop a pin
  and write; to move a pin, edit the note and click again. `M` hides the markers, the arrow keys change screen
  and state, a switch shows the whole window.
- **Scenarios** — features → rules → scenarios as Gherkin with pass / fail / not-run marks, beside a player:
  a tab per person, a strip with a segment per step (click to seek), the current step highlighted while it
  plays, the reason and screenshot of a failed step. `+ note` on a step, or *Note at this moment* under the
  player, which keeps the person and the second.
- **Code** — the tree of changed files (folders closed except on the way to the open file; `A`, `M`, `D` beside
  each file) and a read-only side-by-side diff. Select a range on either side, or click a line, and press
  *Add note*. The diff is read from the checkout, not from the patch: a run with a patch and no checkout says so.
- **All notes** — every note on the run in one table; a row leads to its place.

A view with nothing to show says which command makes its artifact. The header shows the tool, the run's facts,
the project, the reviewer, and where notes are saved.

The server binds to 127.0.0.1 only and answers only requests whose `Host` is the loopback one. It never leaves
the runs folder, never serves a dot-file or dot-folder, and gives out only pictures and videos under `/files/`.
The only file it ever writes is `<run>/notes.json`, as a temp file renamed over the old one.

## Notes: in files, or in Supabase

Set these in the environment or in `.env` in this repository's root ([`.env.example`](.env.example) is the
template; the environment wins; `.env` is git-ignored):

- `NOTES_PROJECT` — a short id for the body of work the runs belong to. Default: the name of the folder above
  the runs folder.
- `NOTES_REVIEWER` — who is reviewing. Default: `reviewer`.

There is no login and no users table: the reviewer is this string. A reviewer edits and removes their own
notes; another reviewer's notes are shown with whose they are, read-only. That rule is a guard against
accidents, not a security boundary. A note that has no reviewer (written before reviewers existed) is shown as
the configured reviewer's, so it can be edited; it gets the field when it is.

**In files (the default).** Each run's notes are in `<run>/notes.json`.

**In Supabase**, so several reviewers on several machines write to one place:

1. Create a Supabase project and run [`supabase/schema.sql`](supabase/schema.sql) in its SQL editor. It creates
   one table, `notes`, with row level security on and **no policies**: only the service role key reads or
   writes it.
2. Put `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` (the `service_role` key) in `.env`, with `NOTES_REVIEWER`.
3. Start `verdict view`. It prints `notes in Supabase`, and the header says so.

The local server calls Supabase's REST API with that key; the key never reaches the browser. Treat it as a
password and never commit `.env`.

```sh
npm run notes:push -- path/to/runs   # every run's notes.json -> Supabase, under the configured project
npm run notes:pull -- path/to/runs   # the project's notes -> <run>/notes.json
```

`push` is idempotent and never updates a row; `pull` replaces a file's note of the same id and leaves every
other note of the file in place. Neither deletes a `notes.json`.

> The Supabase backend has been tested only against a small fake PostgREST (`test/fake-postgrest.mjs`),
> not against a real Supabase project.

## The run folder

This is the format `verdict` reads and writes — its contract with whatever produced the code.

```
<runs>/<run>/
  run.json            optional facts about the run                         you (or your harness)
  TASK.md             the ask: what was to be built; the agents read it    you
  checkout/           a git repository of the code; the tag `start`        you
                      marks where the change began
  code/               change.patch, files.txt                              verdict generate code
  ui-review/          built/<screen>__<state>.png, built-window/,          verdict generate ui
                      states.json, capture.json
  features-report/    results.json, video/, screenshots/                   verdict generate features
  notes.json          the reviewer's notes                                 verdict view
```

Every part is optional: a folder with any of them is a run, and a run without one simply has an empty view.

| Part | |
| --- | --- |
| `run.json` | An object with whatever describes the run. `env`, `task`, `agent`, `agent_version`, `model`, `started` are shown. |
| `TASK.md` | The ask, in words, with the logins of the people in the scenarios if the build has logins. The `ui` and `features` agents start from it. |
| `checkout/` | A git repository of its own (its own `.git`). `start` is a tag on the commit the change began from; the change is everything since, committed or not. (`generate code` falls back to a tag `baseline` when there is no `start`.) |
| `code/change.patch`, `code/files.txt` | The change as one binary-safe patch, and `git diff --name-status` of it. For other tools: the Code view reads the checkout. |
| `ui-review/built/<screen>__<state>.png` | The pictures: the part of the UI the state is about, at real size. Grouped by screen (before `__`) and state (after). |
| `ui-review/built-window/<id>.png` | The whole window at the same moment. |
| `ui-review/baseline/<id>.png` | Optional, yours: a reference picture, shown beside the run's. |
| `ui-review/states.json` | `{"states": [{"id", "screen", "state", "what", "as", "given": [], "do": [], "capture"}]}` — what each state is and how it is reached. Given with `--states`, or written by the agent. |
| `ui-review/capture.json` | `{"run", "address", "taken", "states": [{"id", "captured": true, "note"}]}` — the order of the states and what the photographer said of each. |
| `features-report/results.json` | The played scenarios, an object keyed by a short scenario id (below). `video/` and `screenshots/` hold the files it names. |

A scenario in `results.json`:

```json
"l1": {
  "feature": "list.feature", "rule": "…", "scenario": "A draft is private until it is published",
  "main": "user-1", "note": "",
  "steps": [{ "text": "Given I am logged in as user-1", "status": "pass", "note": "…", "how": "page",
              "t": { "user-1": 12.2, "keith.ryan": 12.2 }, "screenshot": ["screenshots/l1-step1.png"] }],
  "videos": [{ "person": "user-1", "file": "video/l1__user-1.webm", "seconds": 30.2, "duration": 30.32 }],
  "screenshots": ["screenshots/l1-draft.png"]
}
```

`status` is `pass`, `fail` or `not-run`. `t` is, per person, the second of the played scenario at which the
step starts; the video starts `duration − seconds` earlier, and the player adds that. The reader is lenient:
unknown keys are ignored, and an older shape (`title` for `scenario`, `steps` as an object keyed `"1"`, `"2"`,
…, no videos) is shown without a player.

## The notes format

One shape for every note, whatever it is on: a flat JSON object. This is the format of `notes.json`
(`{"notes": [ … ]}`, one file per run) and of the API.

```json
{
  "id": "nmxuoduhr",
  "type": "ui",
  "artifact": "ui-review/built/list-draft__empty.png",
  "x": 42.71, "y": 7.57,
  "note": "does not look good that we do both: the bar and the draft label",
  "created": "2026-12-20T08:00:00.000Z",
  "reviewer": "reviewer",
  "code": null, "polarity": null, "source": "human", "judge": null, "status": null
}
```

| Field | |
| --- | --- |
| `id` | Unique in the run. Given by the server. |
| `type` | `ui`, `feature` or `code`. |
| `artifact` | What the note is on, as a path inside the run folder. |
| `note` | The reviewer's literal words. Never reworded, never trimmed. |
| `created`, `updated` | ISO times; `updated` only once the note was changed. |
| `reviewer` | Who wrote it (`NOTES_REVIEWER`). Only this reviewer may change or remove the note. |
| `project` | The body of work the runs belong to (`NOTES_PROJECT`). Always in the API; **not written in `notes.json`**, where the file's place implies it. |
| `code` | Reserved: the axial code the note is grouped under. `null` now. |
| `polarity` | Reserved: `good`, `bad`, `nit` or `improvement`. `null` now. |
| `source` | `"human"` now; later `"judge"`. |
| `judge` | Reserved: the id and version of the judge that proposed the note. `null` now. |
| `status` | Reserved: `proposed`, `approved` or `rejected` — a reviewer's ruling on a judge's note. `null` now. |

Where on the artifact, by type:

| `type` | `artifact` | Fields |
| --- | --- | --- |
| `ui` | the picture, e.g. `ui-review/built/list-draft__empty.png` (or under `built-window/`, `baseline/`) | `x`, `y` — the point, in percent of the picture's width and height |
| `feature` | `features-report/results.json` | `scenario` — its id; `step` — index in its steps, **from 0**; optionally `person` and `time` — the second in that person's video |
| `code` | `checkout` | `path` — the file, relative to the checkout; `side` — `original` (at `start`) or `modified` (the working tree); `range` — `{startLine, startColumn, endLine, endColumn}`, from 1 |

Rules the tool keeps:

- A note of a type it does not know, and any field it does not know, survives every save untouched; so does an
  unknown top-level key of `notes.json`.
- Notes are changed one at a time by id, never as a whole list, so two reviewers, two tabs or another tool
  cannot overwrite each other.
- A `notes.json` that cannot be parsed is never written over.

### The API

| | |
| --- | --- |
| `GET /api/config` | `{name, project, reviewer, notesBackend: "file" \| "supabase"}` |
| `GET /api/runs` | the runs: `run.json`, what each has, note counts by type |
| `GET /api/runs/:run` | where the run is, its screens and states, its scenarios, whether there is code |
| `GET /api/runs/:run/code` | `{original, modified, files: [{path, status}], skipped, start, head, commits}` |
| `GET /api/runs/:run/notes` | `{notes: [ … ]}` — the project's notes on the run, every reviewer's |
| `POST /api/runs/:run/notes` | create one (the server sets `id`, `created`, `reviewer`, `project`) |
| `PATCH /api/runs/:run/notes/:id` | change fields of one — 403 unless it is the current reviewer's |
| `DELETE /api/runs/:run/notes/:id` | remove one — same rule |
| `GET /files/:run/…` | a picture or video of the run, with HTTP ranges |

## Where this is going

> **Not built.** Only the first step below exists today: generating the artifacts, and open notes on them.

1. **Open notes** — a reviewer says what they see, in their own words, pinned to the place. *(built)*
2. **Codes** — the notes are grouped under axial codes, with a polarity (good, bad, nit, improvement). The
   fields are in every note, empty.
3. **Rubrics** — the codes that keep coming back become criteria a change is scored on.
4. **Judges** — an LLM judge reads the same artifacts and proposes notes in this same format
   (`source: "judge"`, `status: "proposed"`); the reviewer approves or rejects each one.
5. **Measuring a judge against its reviewer** — those rulings say how far a judge can be trusted, per rubric.

And around it: a daily run on a branch (generate, judge, a short report of what changed for the worse), and
plugging into eval harnesses as their judgement step — the harness produces the code, `verdict` produces the
verdict.

Smaller things that are not built either: a scenario's Playwright traces are kept but not linked from the
player; a feature file's own description and background lines are not shown (only what `results.json` holds);
a code note is not re-anchored when the code under it changes; the Code view does not read a patch without its
checkout; the generators have run against one product (Mattermost) so far; there is no licence yet.

## How it is built, and what was lifted from where

- `bin/cli.mjs` — the command. The tool's name is in `package.json` (`name`, `bin`) and nowhere else in the
  code: the command and the app's header read it from there.
- `generate/` — the three generators, ported to Node from a shell script (`envs/artifacts.sh`) of the
  spec-driven-development benchmark this tool grew out of, with its briefs (`briefs/`) and the example scripts
  (`examples/mattermost/`).
- `server/` — a Node server without dependencies: `server.mjs` (HTTP), `runs.mjs` (reading a run folder),
  `code.mjs` (the diff, by git's plumbing only: nothing is written to the checkout), `notes/` (one `NotesStore`
  interface with a `file` and a `supabase` backend), `notes-sync.mjs` (push / pull).
- `src/` — an Angular 19 standalone app (signals, no NgRx, no CSS framework; `src/styles.css`). All data access
  goes through one interface, `RunStore` (`src/app/data/run-store.ts`).
- `src/lib/ide/` — the Monaco IDE library of the Lowgular monorepo (the IDE layout, the diff editor, the
  read-only project explorer, file tabs, the comments directives), lifted as it was.
  [`src/lib/ide/ORIGIN.md`](src/lib/ide/ORIGIN.md) says from which commit and lists every change made to it.
  Monaco itself is loaded through its AMD loader from `/vs`, copied from `node_modules/monaco-editor/min/vs` at
  build time.
- `npm run dev -- path/to/runs` — the API on 4310 and `ng serve` on http://127.0.0.1:4200/ with live reload.
