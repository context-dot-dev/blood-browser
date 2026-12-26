#!/bin/sh
# Fixed wrapper for depth.mjs: arguments are the stack limit, executable, then its argv.
stack=$1
shift
ulimit -s "$stack" 2>/dev/null || exit $?
exec "$@"
