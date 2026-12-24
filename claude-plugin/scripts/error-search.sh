#!/usr/bin/env sh
# Runs the error-search hook only when node is available; silent otherwise.
command -v node >/dev/null 2>&1 || exit 0
exec node "$(dirname "$0")/error-search.mjs"
