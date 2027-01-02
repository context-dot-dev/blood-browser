#!/bin/sh
# blood-browser CDP server helper (WSL side). Used by start-cdp.ps1 / stop-cdp.ps1.
# Environment overrides:
#   BLOOD_BROWSER_BIN  path to the Linux blood-browser binary (default /usr/local/bin/blood-browser)
#   BLOOD_CDP_LOG_DIR  directory for per-port logs (default /var/log/blood-cdp)
#   BLOOD_CDP_PID_DIR  directory for per-port pid files (default /run/blood-cdp)
set -eu
BIN=${BLOOD_BROWSER_BIN:-/usr/local/bin/blood-browser}
LOG_DIR=${BLOOD_CDP_LOG_DIR:-/var/log/blood-cdp}
PID_DIR=${BLOOD_CDP_PID_DIR:-/run/blood-cdp}
mkdir -p "$LOG_DIR" "$PID_DIR"
cmd=${1:-}; shift || true
case "$cmd" in
  start)
    port=${1:-9222}; shift || true
    if curl -fsS --max-time 1 "http://127.0.0.1:$port/json/version" >/dev/null 2>&1; then
      echo "already listening on 127.0.0.1:$port"; exit 0
    fi
    nohup setsid env BLOOD_BROWSER_NO_UPDATE_NOTIFIER=1 "$BIN" serve --cdp --port "$port" --host 127.0.0.1 "$@" >"$LOG_DIR/cdp-$port.log" 2>&1 &
    echo $! > "$PID_DIR/cdp-$port.pid"
    i=0
    while [ $i -lt 80 ]; do
      if curl -fsS --max-time 1 "http://127.0.0.1:$port/json/version" >/dev/null 2>&1; then
        echo "blood-browser CDP listening on 127.0.0.1:$port"; exit 0
      fi
      i=$((i+1)); sleep 0.25
    done
    echo "failed to start on port $port"; cat "$LOG_DIR/cdp-$port.log" 2>/dev/null; exit 1
    ;;
  stop)
    port=${1:-9222}
    pkill -f "[b]lood-browser serve --cdp --port $port" 2>/dev/null || true
    rm -f "$PID_DIR/cdp-$port.pid"
    echo "stopped blood-browser CDP on port $port"
    ;;
  stopall)
    pkill -f "[b]lood-browser serve --cdp" 2>/dev/null || true
    rm -f "$PID_DIR"/cdp-*.pid 2>/dev/null || true
    echo "stopped all blood-browser CDP servers"
    ;;
  log)
    port=${1:-9222}
    tail -n "${2:-40}" "$LOG_DIR/cdp-$port.log" 2>/dev/null || echo "no log for port $port"
    ;;
  *) echo "usage: blood-cdp start|stop|stopall|log [port] [extra args]" >&2; exit 2 ;;
esac
