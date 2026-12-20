# later

What is here worked, and is set aside while the first slice — the UI review — is made good: the code review
(`generate code`, the diff viewer and the Monaco IDE library it lifts, in `src/lib/ide`), the feature review
(`generate features`, the scenarios player with video), the runs list, their briefs, the worked Mattermost
example and their tests, with the README and the screenshots of that version in `docs/`. Nothing in this folder
is built, tested or installed (its dependencies — `monaco-editor`, `ngx-markdown`, `prismjs`, `@angular/cdk` — were
dropped from `package.json`), and it is written against the layout of that time (a runs folder, `ui-review/`,
one `notes.json` per run with typed notes; `server/config.mjs` has since changed under it), so each part will
need rewiring to the conventions of today when it returns.
