#!/bin/sh
# The harness for Claude Code: runs one agent, headless, the way verdict asks every harness to.
#
# What verdict gives every harness, in the environment (the contract; see harness/README.md):
#   VERDICT_PROMPT_FILE   the brief, a file
#   VERDICT_MODEL         the model
#   VERDICT_MCP_CONFIG    the browser: an MCP config file ({"mcpServers": {…}})
#   VERDICT_ALLOW         what the agent may do, space-separated: read write shell mcp:<server>…
#   VERDICT_ADD_DIRS      more folders it may read, separated by ":" (may be empty)
#   VERDICT_LOGIN         optional: the name of a login variable set beside it (CLAUDE_CODE_OAUTH_TOKEN,
#                         ANTHROPIC_API_KEY); with one, the agent runs on a profile of its own
#   VERDICT_LOGIN_FROM    optional: where that login came from, only to say so
#   VERDICT_DRY=1         print the command as a person would type it (never a secret), run nothing
#   VERDICT_LANGSMITH_AGENT, VERDICT_LANGSMITH_PROJECT  optional: trace the agent to LangSmith (see below)
#   VERDICT_LANGSMITH_API_KEY, VERDICT_LANGSMITH_ENDPOINT  with tracing: the person's key (a secret), the server
#   VERDICT_TRACE_METADATA  optional: what the agent does, a JSON object, for its trace
# It is started in the folder the agent works in; what it prints is the agent's log, its exit code the agent's.
# The log is Claude Code's stream-json, written as the agent works: a JSON event per line (each message, each tool
# call and its result), the last one the result, with any permission the agent was denied.
#
#   claude.sh check       prints "<what is needed>\t<where, or how to get it>"; exit 0 when it is there
set -u

# LangSmith tracing, when VERDICT_LANGSMITH_AGENT (or, in a project-based workspace, VERDICT_LANGSMITH_PROJECT) is
# set: LangSmith's Claude Code plugin, loaded for this agent only, so your own Claude Code sessions are not traced.
# Its copy comes from `claude plugin marketplace add langchain-ai/langsmith-claude-code-plugins` (it installs nothing),
# or VERDICT_LANGSMITH_PLUGIN. The key is VERDICT_LANGSMITH_API_KEY, else a `langsmith auth login` on the machine;
# the server VERDICT_LANGSMITH_ENDPOINT (https://eu.api.smith.langchain.com for EU accounts), else LangSmith's US one.
langsmith_plugin=${VERDICT_LANGSMITH_PLUGIN:-${CLAUDE_CONFIG_DIR:-${HOME:-}/.claude}/plugins/marketplaces/langsmith-claude-code-plugins/plugins/langsmith-tracing}
tracing=${VERDICT_LANGSMITH_AGENT:-${VERDICT_LANGSMITH_PROJECT:-}}
trace_to=CC_LANGSMITH_PROJECT
[ -n "${VERDICT_LANGSMITH_AGENT:-}" ] && trace_to=LANGSMITH_AGENT_ID

if [ "${1:-}" = check ]; then
  if ! p=$(command -v claude 2>/dev/null); then printf 'claude on PATH\tnot found: install Claude Code\n'; exit 1; fi
  if [ -n "$tracing" ] && [ ! -d "$langsmith_plugin" ]; then
    printf "LangSmith's tracing plugin\tnot in %s: claude plugin marketplace add langchain-ai/langsmith-claude-code-plugins\n" "$langsmith_plugin"; exit 1
  fi
  if [ -n "$tracing" ] && [ -z "${VERDICT_LANGSMITH_API_KEY:-}" ] && [ ! -f "${HOME:-}/.langsmith/config.json" ]; then
    printf 'a LangSmith key\tnone: set VERDICT_LANGSMITH_API_KEY (or run langsmith auth login)\n'; exit 1
  fi
  printf 'claude on PATH\t%s%s\n' "$p" "${tracing:+, traced to LangSmith ($trace_to=$tracing)}"; exit 0
fi

# a word as a shell needs it: as it is when it is plain, else in single quotes
q() {
  case $1 in
    '' | *[!A-Za-z0-9_/.:=@%+,-]*) printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")" ;;
    *) printf '%s' "$1" ;;
  esac
}

tools=
for a in ${VERDICT_ALLOW:-}; do
  case $a in
    read) t=Read ;; write) t=Write ;; shell) t=Bash ;;
    mcp:*) t="mcp__${a#mcp:}" ;;
    *) echo "claude.sh: unknown capability \"$a\"" >&2; exit 2 ;;
  esac
  tools="${tools:+$tools }$t"
done

set -- --model "$VERDICT_MODEL" --mcp-config "$VERDICT_MCP_CONFIG" --strict-mcp-config --allowedTools "$tools" --output-format stream-json --verbose
old_ifs=$IFS; IFS=:
for d in ${VERDICT_ADD_DIRS:-}; do [ -n "$d" ] && set -- "$@" --add-dir "$d"; done
IFS=$old_ifs
if [ -n "$tracing" ]; then
  set -- "$@" --plugin-dir "$langsmith_plugin"
  # the runs land in a project of that name (the plugin's default is "claude-code"); an agent's, also in its
  # production environment, which LangSmith wants named beside the agent
  TRACE_TO_LANGSMITH=true; CC_LANGSMITH_PROJECT=$tracing; export TRACE_TO_LANGSMITH CC_LANGSMITH_PROJECT
  if [ "$trace_to" = LANGSMITH_AGENT_ID ]; then LANGSMITH_AGENT_ID=$tracing; LANGSMITH_AGENT_ENVIRONMENT=production; export LANGSMITH_AGENT_ID LANGSMITH_AGENT_ENVIRONMENT; fi
  if [ -n "${VERDICT_TRACE_METADATA:-}" ]; then CC_LANGSMITH_METADATA=$VERDICT_TRACE_METADATA; export CC_LANGSMITH_METADATA; fi
  if [ -n "${VERDICT_LANGSMITH_API_KEY:-}" ]; then CC_LANGSMITH_API_KEY=$VERDICT_LANGSMITH_API_KEY; export CC_LANGSMITH_API_KEY; fi
  if [ -n "${VERDICT_LANGSMITH_ENDPOINT:-}" ]; then LANGSMITH_ENDPOINT=$VERDICT_LANGSMITH_ENDPOINT; export LANGSMITH_ENDPOINT; fi
fi

if [ "${VERDICT_DRY:-}" = 1 ]; then
  [ -n "${VERDICT_LOGIN:-}" ] && printf 'CLAUDE_CONFIG_DIR=<a temporary folder> %s=<from %s> \\\n  ' "$VERDICT_LOGIN" "${VERDICT_LOGIN_FROM:-the environment}"
  if [ -n "$tracing" ]; then
    printf 'TRACE_TO_LANGSMITH=true CC_LANGSMITH_PROJECT=%s' "$(q "$tracing")"
    [ "$trace_to" = LANGSMITH_AGENT_ID ] && printf ' LANGSMITH_AGENT_ID=%s LANGSMITH_AGENT_ENVIRONMENT=production' "$(q "$tracing")"
    [ -n "${VERDICT_TRACE_METADATA:-}" ] && printf ' CC_LANGSMITH_METADATA=%s' "$(q "$VERDICT_TRACE_METADATA")"
    [ -n "${VERDICT_LANGSMITH_API_KEY:-}" ] && printf ' CC_LANGSMITH_API_KEY=<the key>'
    [ -n "${VERDICT_LANGSMITH_ENDPOINT:-}" ] && printf ' LANGSMITH_ENDPOINT=%s' "$(q "$VERDICT_LANGSMITH_ENDPOINT")"
    printf ' \\\n  '
  fi
  printf 'claude -p "<the brief above>"'
  for w in "$@"; do printf ' %s' "$(q "$w")"; done
  printf ' < /dev/null\n'
  exit 0
fi

prompt=$(cat "$VERDICT_PROMPT_FILE") || exit 2
profile=
if [ -n "${VERDICT_LOGIN:-}" ]; then
  profile=$(mktemp -d "${TMPDIR:-/tmp}/verdict-claude-XXXXXX") || exit 2
  CLAUDE_CONFIG_DIR=$profile; export CLAUDE_CONFIG_DIR
fi
claude -p "$prompt" "$@" < /dev/null &
pid=$!
trap 'kill "$pid" 2>/dev/null' INT TERM
wait "$pid"; code=$?
[ -n "$profile" ] && rm -rf "$profile"
exit "$code"
