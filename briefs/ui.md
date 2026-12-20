# Photograph one part of an app's UI, a state at a time

You are given an app that is running, the steps that put one part of its UI into a few states, and a browser.
Follow the steps and take a picture of each state, so a person can review the UI picture by picture. You do
not judge the app, fix it or change it.

## What you are given

- The app: {{url}}
- A browser: the browser tools you have. They are the only way you look at the app.
- What to photograph: the screenshot `{{id}}`. Its steps are below, under "The steps".
- The pictures to take, one per state: {{states}}
- Where to save: `{{out}}/` (inside the folder you are started in; it is there already, with
  a log file that is not yours: leave it).
{{files}}

## Rules

- **Follow the steps in order, as the person they name.** Do what a step says on the page, the way that person
  would. Where the steps say to set up data another way (the app's API, a command), do that.
- **Put the UI in each state, then take its picture**, at the moment the steps say. One state, one picture.
- **The window is 1920 × 1080**, normal zoom. Make it that size before the first picture if it is not.
- **Before each picture** move the pointer off what is photographed — unless the state is about the pointer
  being there — and wait until nothing is loading or fading. Dismiss the app's own first-visit panels.
- **Do not make a state look better than it is.** When a state cannot be reached, save the whole window as it
  is under that state's name, and say why.
- **Change nothing in the app's code**, and do not stop or restart the app.

## What to save

```
{{out}}/<state>.png          the part the state says to photograph; the whole window when it says so, or names no part
{{out}}/window/<state>.png   the whole window at the same moment
{{out}}/result.json          {"id": "{{id}}", "taken": "<ISO time>", "url": "{{url}}",
                              "states": [{"state": "<state>", "captured": true|false, "note": "<what a reviewer should know, or empty>"}]}
```

Save each picture as a PNG file by whatever means your browser offers: a picture of one element for the
part, a picture of the viewport for the window. Then make sure the files are at exactly the paths above — if
the browser saved them somewhere else, move them there with a shell command. `captured` is false for a state
that could not be reached.

Before you finish, open every picture and check that it shows the state it is named for and is cut as the
state says; take it again when it is not. Then say, in a few lines: which states you photographed, which
differ from their description and why, and anything in a picture that looks broken.

## About the app

{{app}}

## The steps

{{index}}
