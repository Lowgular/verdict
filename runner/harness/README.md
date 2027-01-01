# Harnesses

A harness is the coding agent an agent of verdict runs on: Claude Code, Codex, OpenCode, … Each is one POSIX
shell script here, so verdict's agents do not depend on any one of them, and a harness needs no Node.js.

`VERDICT_HARNESS` chooses it: a name of this folder (`claude`, the default), or the path of a script of your own.

## The contract

verdict starts the script with `/bin/sh`, in the folder the agent works in. What it prints is the agent's log;
its exit code is the agent's.

| Variable | What it is |
| --- | --- |
| `VERDICT_PROMPT_FILE` | the brief, a file |
| `VERDICT_MODEL` | the model |
| `VERDICT_MCP_CONFIG` | the browser: an MCP config file (`{"mcpServers": {…}}`); every tool of every server in it is allowed |
| `VERDICT_ALLOW` | what the agent may do, space-separated: `read`, `write`, `shell`, and `mcp:<server>` for each server |
| `VERDICT_ADD_DIRS` | more folders the agent may read, separated by `:`; may be empty |
| `VERDICT_LOGIN` | optional: the name of a login variable set beside it (`CLAUDE_CODE_OAUTH_TOKEN`, …); with one, run on a profile of its own |
| `VERDICT_LOGIN_FROM` | optional: where that login came from, only to say so |
| `VERDICT_DRY=1` | print the command as a person would type it, run nothing; never print a secret |
| `VERDICT_LANGSMITH_AGENT` | optional: trace the agent to this LangSmith agent (`claude.sh`: with LangSmith's Claude Code plugin, for this agent only) |
| `VERDICT_LANGSMITH_PROJECT` | optional: the LangSmith project instead, in a project-based workspace |
| `VERDICT_LANGSMITH_API_KEY` | with tracing: the person's LangSmith key, a secret: never print it |
| `VERDICT_LANGSMITH_ENDPOINT` | with tracing, optional: the LangSmith server (`https://eu.api.smith.langchain.com` for EU accounts) |
| `VERDICT_TRACE_METADATA` | optional, with tracing: what the agent does, a JSON object (for a tester: its scenario, environment and app) |

verdict also hands it every variable of the repo's `.verdict/.env.harness`, the harness's own settings (such as
LangSmith's key); the environment wins over the file.

And one argument:

- `<script> check` prints one line, `<what is needed>\t<where it is, or how to get it>`, and exits 0 when it
  is there. verdict shows it with the other preconditions.

A harness maps the capabilities to its own names (for Claude Code: `Read`, `Write`, `Bash`, `mcp__<server>`)
and refuses one it does not know (exit 2). When it is stopped (`INT`, `TERM`), it stops its agent.

## Adding one

Copy `claude.sh`, keep the contract, and try it with `--dry-run` first:

```sh
VERDICT_HARNESS=codex verdict artifacts features --dry-run
```
