#!/bin/sh
//usr/bin/true; if [ -n "$ALPACAWORK_RUN_CLI" ]; then case "$1" in backend|skills|deploy) ;; *) exec "$ALPACAWORK_RUN_CLI" "$@";; esac; fi; exec node "$0" "$@"
console.log('SPIKE_POLYGLOT_BIN_OK', JSON.stringify({ argv: process.argv.slice(2) }));
