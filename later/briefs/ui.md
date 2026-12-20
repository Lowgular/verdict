# Photograph a run's UI, a state at a time

You are given a run: a checkout in which a coding agent built a feature. Photograph what it built in every
state worth looking at, so a person can review it picture by picture. You do not judge it, fix it or change it.

## What you are given

- The run: `{{run}}/` — the ask in `TASK.md`, the build in `checkout/` (its spec is usually under
  `checkout/specs/`), what the run is in `run.json` when there is one.
- The states to photograph: {{states}}
- Where to save: `{{out}}/`.
- Playwright, to drive a browser: `{{playwright}}` (require it by that path; the environment variable
  `PLAYWRIGHT` holds the same path). Use the Chromium that Playwright itself installed: do not name a
  browser's executable.
- A worked example of a script that did this job for another build: `{{example}}/capture.cjs` — take its
  method (separate logins, dismissing the product's own first-visit panels, cropping, moving the pointer
  away), not its selectors or routes: read this build's code.

## When no states are given

Write them first, into `{{out}}/states.json`, from the spec and the code: every screen or part the feature
adds, in each state a reviewer would want to see — empty, filled, each role that sees it differently, each
mode (editing, confirming), each condition the spec names (overdue, completed, long, none), and what is left
when something is removed. Aim for 15 to 30. The shape:

```json
{"states": [{"id": "list-owner__card", "screen": "list-owner", "state": "card", "what": "The owner's card, one item done",
  "as": "user-1", "given": ["a list … published by user-1 …", "… checked by keith.ryan"], "do": [], "capture": "card"}]}
```

`id` is `<screen>__<state>`, lowercase with dashes: a screen is one part of the UI, its states are that part
under different conditions. `capture` says what the picture is of: the part alone (name it: card, dialog,
menu, message) or `window`.

## Rules

- **Change nothing in the checkout.** Record `git status --short | wc -l` and a hash of `git diff` in it
  before and after; they must be equal.
- **The app.** Start it from the checkout the way the checkout says (`./dev.sh start` and `./dev.sh logs`, or
  `./serve.sh`); if it is already running, use it. Do not stop or restart anything else.
- **The window is 1920 × 1080**, normal zoom, device pixel ratio 1, the product's default light theme.
- **People.** The logins are in `TASK.md`. A separate browser session for each.
- **Each state gets data of its own**, made for it. Set up `given` any way that works — the page, or the
  build's own API read from its code — but do `do` on the page, as the person in `as`.
- **Time.** Where a state needs something set in the past or already expired, write those times where the
  build keeps them (read its code and schema), for that state's data only, and log every statement to
  `{{out}}/backdate.sql`. Nothing else of the build's data is written directly.
- **Before each picture** move the pointer off what is photographed and wait until nothing is loading or
  fading. Dismiss the product's own onboarding panels.
- **Do not make a state look better than it is.** If the build cannot reach a state, photograph the whole
  window as it is and say why.

## What to save, in `{{out}}/`

```
built/<id>.png           the part `capture` names, at real size
built-window/<id>.png    the whole 1920 × 1080 window at the same moment
states.json              the states photographed (yours, or a copy of the ones given)
capture.json             {"run", "address", "taken", "states": [{"id", "captured": true|false, "note"}]}
capture.cjs              the script you used, so the pictures can be taken again
```

Before you finish, open every picture and make sure it shows the state it is named for and is cropped as
`capture` says. Then say how many states you photographed, which differ from their description and why, and
anything that looks broken in a picture.
