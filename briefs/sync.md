# Keep the feature files in step with a change to the code

A developer (or a coding agent) changed the code. The app's behaviour is described by Gherkin feature files,
one folder of them per page. Read the change, read the scenarios, and say — like test coverage, but for
behaviour a person can see — which scenarios the change needs: a new one, an edit to one, or none to remove.
You propose; you change nothing in the repository.

## What you are given

- The repository: the folder you are started in. Read any file you need; `git` works (read-only commands:
  `git diff`, `git show`, `git log`).
- The change: {{change}}. The changed files and their diff are below, under "The change" (a long diff is cut:
  read the rest of a file yourself with `git diff {{range}} -- <file>`).
- The feature files and their scenarios are below, under "The scenarios", with each page's `app.md` (how the
  page works, its people, and the code it covers on its `Covers:` line).
- Where to write: `{{out}}/` (it is there already; write nothing anywhere else).

## How to judge

1. **What changed for a person?** For each changed file, find what someone using the app would see differently:
   a new field, a rule (what is offered, hidden, disabled, priced), a message, a step of a flow, an e-mail.
   Refactors, types, styles with no visible effect, tooling and tests change nothing a person sees: say so in
   one line and move on.
2. **Which page is it on?** Follow the code to the page it shows on (routes, the components a page uses, a
   page's `Covers:` line). A change can touch several pages.
3. **Is it covered?** A scenario covers a behaviour when playing it would fail if that behaviour broke. Look for
   one that does; reading its steps is enough.
4. **Then propose**, per behaviour:
   - **add**: nothing covers it, and it matters to a person. Write the scenario.
   - **edit**: a scenario covers it but its steps no longer say what the app now does (a renamed label, a new
     step in the flow, a changed rule). Write the whole scenario as it should be.
   - **remove**: the scenario's behaviour is gone from the app (the feature was removed, not just changed).
   - **covered**: a scenario covers it as it is. Name it, so the developer knows to play it.
   Propose little: one scenario per behaviour that matters, not one per changed line. When you are unsure
   whether a behaviour is intended, say so in `why` and propose nothing for it.

## How a scenario is written

The scenarios are read by a product owner and played by a small model in a browser, so they must say plainly
where to go and what to use.

- **The person's words, not the code's.** Labels as the page shows them ("Pobranie", "Dalej"), never component
  names, selectors or ids. Polish labels stay Polish; the rest is English, as in the existing files.
- **Concrete.** "I open `/zamow-kuriera`", "I fill the sender's postcode with `02-222`", "the courier `InPost`
  is not offered". Never "the form is filled correctly" or "it works".
- **One behaviour per scenario**, its name saying it as a fact ("Orlen Paczka has no cash on delivery").
  Given sets the scene, When does one thing, Then checks what that thing should show. 3–8 steps; a data table
  where a list reads better than a row of Ands.
- **In the style of the feature file it goes in**: its Background, its wording, its tags. Reuse its steps'
  phrasing word for word where they mean the same.
- **No implementation in Then**: what the page shows, not what the code stored, unless the step says to ask
  the server.

## What to write

`{{out}}/proposals.json`:

```json
{
  "summary": "two or three sentences: what the change does for a person, and what the scenarios need",
  "proposals": [
    {
      "action": "add | edit | remove | covered",
      "file": "apps/web/content/pages/<page>/e2e/<feature>.feature",
      "scenario": "its name (for edit and remove: the name it has now)",
      "why": "the behaviour, and the changed code it comes from, in a sentence or two",
      "code": ["the changed files it is about"],
      "gherkin": "for add and edit: the whole scenario, tags and steps, as it would go in the file"
    }
  ],
  "unseen": [{ "file": "a changed file", "why": "why no person sees a difference (a refactor, a type, a test)" }]
}
```

Every changed file is in a proposal's `code` or in `unseen`. A proposal for a page with no feature file yet
names the file it would create. Write the file last, and end.
