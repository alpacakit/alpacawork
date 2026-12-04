#!/bin/sh
# The server supplies the CLI from the release that owns this Run.
if [ -n "${ALPACAWORK_RUN_CLI:-}" ]; then
  exec "$(dirname "$0")/node" "$ALPACAWORK_RUN_CLI" "$@"
fi
echo "For terminal use, install the alpacawork CLI as described in the installation guide." >&2
exit 1
