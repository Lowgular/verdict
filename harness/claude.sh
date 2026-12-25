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
# It is started in the folder the agent works in; what it prints is the agent's log, its exit code the agent's.
#
#   claude.sh check       prints "<what is needed>\t<where, or how to get it>"; exit 0 when it is there
set -u

if [ "${1:-}" = check ]; then
  if p=$(command -v claude 2>/dev/null); then printf 'claude on PATH\t%s\n' "$p"; exit 0; fi
  printf 'claude on PATH\tnot found: install Claude Code\n'; exit 1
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

set -- --model "$VERDICT_MODEL" --mcp-config "$VERDICT_MCP_CONFIG" --strict-mcp-config --allowedTools "$tools"
old_ifs=$IFS; IFS=:
for d in ${VERDICT_ADD_DIRS:-}; do [ -n "$d" ] && set -- "$@" --add-dir "$d"; done
IFS=$old_ifs

if [ "${VERDICT_DRY:-}" = 1 ]; then
  [ -n "${VERDICT_LOGIN:-}" ] && printf 'CLAUDE_CONFIG_DIR=<a temporary folder> %s=<from %s> \\\n  ' "$VERDICT_LOGIN" "${VERDICT_LOGIN_FROM:-the environment}"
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
