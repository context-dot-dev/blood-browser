#!/bin/sh
# Starts Blood Browser in a container.
#   no arguments          browser control on port 9222: CDP, WebDriver and WebDriver BiDi
#   api [OPTIONS]         the HTTP rendering API on port 9222
#   anything else         that command: screenshot, markdown, doctor, mcp ...
set -eu
case "${1:-cdp}" in
  cdp|api) mode=${1:-cdp}; [ $# -eq 0 ] || shift;;
  -*) mode=cdp;;
  *) exec blood-browser "$@";;
esac
if [ -n "${BLOOD_BROWSER_TOKEN_FILE:-}" ]; then BLOOD_BROWSER_TOKEN=$(cat "$BLOOD_BROWSER_TOKEN_FILE"); fi
if [ -z "${BLOOD_BROWSER_TOKEN:-}" ]; then
  # A port that others can reach needs a token. Make one up rather than refuse to start.
  BLOOD_BROWSER_TOKEN=$(tr -d - < /proc/sys/kernel/random/uuid)
  echo "No BLOOD_BROWSER_TOKEN given. Token for this run: $BLOOD_BROWSER_TOKEN" >&2
  if [ "$mode" = cdp ]; then echo "Connect to ws://127.0.0.1:9222/?token=$BLOOD_BROWSER_TOKEN (with the port you published)" >&2; fi
fi
export BLOOD_BROWSER_TOKEN
if [ "$mode" = api ]; then exec blood-browser serve --host 0.0.0.0 --port 9222 "$@"; fi
exec blood-browser serve --cdp --webdriver --host=0.0.0.0 --port=9222 "$@"
