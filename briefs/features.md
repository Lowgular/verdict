# Play one scenario of an app's feature files, and leave the evidence

You are given an app that is running, one scenario of its feature files, and a browser for each person in it.
Play the scenario step by step, as the people it names would, and record what happened at each step, so a
person can see — step by step, frame by frame, action by action in a trace — whether the app does what the
scenario says. You
test; you do not fix the app or change it.

## What you are given

- The app: {{url}}
- The scenario: `{{id}}`, in `{{file}}` ({{tags}}). Its steps are below, under "The scenario".
- A browser for each person, its own session and its own trace:
{{browsers}}
  "In another browser" in a step means that person's browser. Use only the browser of the person a step
  is about; a step that names nobody is about the person last named ("I" is who "I am logged in as").
{{code}}
- Where to save: `{{out}}/` (inside the folder you are started in; it is there already, with a log
  file that is not yours: leave it).

## Rules

- **Play the steps in order.** Background steps first, then the scenario's. Given steps set the scene, through
  the page or the app's API, whichever is quicker; When steps are done on the page, as that person would, unless
  the step says to ask the server directly; Then steps are checked on the page of the person named.
- **A step passes when the app does what it says.** Judge what the step means, not its exact words, when "About
  the app" says the build may word things its own way; say what the page showed when it differs. A step you
  could not check is `not-played`, with why.
- **After a step fails, go on** while the next steps still make sense; the ones that no longer can are
  `not-played`.
- **Do not make it look better than it is.** Record what you saw. Change nothing in the app's code; do not stop
  or restart the app; write into its database only where "About the app" says so.
- **Each window is 1920 × 1080**, normal zoom.

## The evidence

- **Trace.** Right after a person's browser first opens a page, call that browser's start-tracing tool; before
  you close it, its stop-tracing tool. The trace keeps every action you take there, with the page before and
  after it, for a person to step through.
- **Each step is a group in the trace.** Right before you play a step, in the browser of the person the step is
  about, run this with that browser's run-code tool (`browser_run_code_unsafe`), the step's number and its words
  in it:
  `async (page) => { await page.context().tracing.group('08 · And keith.ryan, in another browser, sees nothing of it'); }`
  and right after the step (after its frame), close it:
  `async (page) => { await page.context().tracing.groupEnd(); }`
  So everything done for the step sits under it in the trace. Open the person's browser and start its tracing
  before the group of their first step. A step done only through the API or the database has no group.
- **A frame per step.** Right after each step, take a picture of the window of the person the step is about
  and save it as `{{out}}/steps/<n>.png`, n being the step's number below, two digits (`01.png`). For a
  setup step done only through the API, take a picture of the page that shows its effect if there is one, or
  none. Run `date -u +%Y-%m-%dT%H:%M:%S.%3NZ` right after the step and keep it as the step's `at`.
- Save each picture by whatever means your browser offers; if it saved it somewhere else, move it to exactly
  that path with a shell command.
- **At the end, stop each browser's tracing, then close every browser you opened** (its close tool), so its
  trace is written.

## What to save

`{{out}}/result.json`:

```json
{
  "id": "{{id}}",
  "feature": "{{file}}",
  "scenario": "<the scenario's name>",
  "tags": [<its tags>],
  "url": "{{url}}",
  "started": "<ISO time>", "finished": "<ISO time>",
  "verdict": "pass | fail | blocked",
  "summary": "<two or three sentences: what the app did, where it differed from the scenario>",
  "steps": [
    { "n": 1, "text": "<the step as written>", "background": true|false, "person": "<who it is about>",
      "status": "pass | fail | not-played", "note": "<what the page showed; why it failed or was not played>",
      "how": "page | api | db", "frame": "steps/01.png" or null, "at": "<ISO time>" }
  ]
}
```

`verdict` is `pass` when every step passed, `fail` when one failed, `blocked` when the scenario could not be
played as far as its first Then (the app did not answer, a scene could not be set).

Before you finish, look at every frame: it shows the step it is named for. Then say, in a few lines, the
verdict, the steps that failed and why, and anything you saw that the scenario does not ask about but looks
broken.

## About the app

{{app}}

## The scenario

Feature: {{feature}}

{{rule}}

{{steps}}
