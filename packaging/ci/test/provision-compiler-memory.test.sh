#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd); script="$root/packaging/ci/provision-compiler-memory.sh"
run_case() {
  local name=$1 expected=$2 scenario=$3 mem=$4 after=$5 disk=$6 tmp bin out status
  tmp=$(mktemp -d); bin="$tmp/bin"; mkdir "$bin" "$tmp/temp"
  printf 'MemTotal: %s kB\nSwapTotal: 0 kB\n' "$mem" >"$tmp/meminfo"
  printf 'MemTotal: %s kB\nSwapTotal: 0 kB\n' "$after" >"$tmp/after"
  cat >"$bin/sudo" <<'SH'
#!/usr/bin/env bash
echo "$*" >>"$LOG"
case "$1" in
  mktemp) echo "$RUNNER_TEMP/blood-swap.mock";;
  fallocate) [[ "$SCENARIO" != fallocate_fail* && "$SCENARIO" != dd_fail ]];;
  dd) [[ "$SCENARIO" != dd_fail ]];;
  chmod|mkswap|rm) exit 0;;
  swapon) n=$(grep -c '^swapon ' "$LOG"); if [[ "$SCENARIO" == swapon_fail || ( "$SCENARIO" == swapon_once_fail && $n -eq 1 ) ]]; then exit 1; fi; cp "$AFTER_MEMINFO" "$MEMINFO";;
  *) exit 1;;
esac
SH
  cat >"$bin/free" <<'SH'
#!/usr/bin/env bash
exit 0
SH
  cat >"$bin/df" <<'SH'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nmock 100 1 %s 1%% /tmp\n' "$DF_KB"
SH
  cat >"$bin/awk" <<'SH'
#!/usr/bin/env bash
exec /usr/bin/awk "${@/\/proc\/meminfo/$MEMINFO}"
SH
  chmod +x "$bin"/*
  out="$tmp/out"; set +e
  PATH="$bin:$PATH" RUNNER_TEMP="$tmp/temp" LOG="$tmp/log" SCENARIO="$scenario" MEMINFO="$tmp/meminfo" AFTER_MEMINFO="$tmp/after" DF_KB="$disk" "$script" >"$out" 2>&1
  status=$?; set -e; [[ $status == "$expected" ]] || { cat "$out"; exit 1; }
  case $name in
    exact_20) [[ ! -e $tmp/log ]];;
    nineteen_point_five) [[ -e $tmp/log ]];;
    swapon_then_dd) [[ $(grep -c '^swapon ' "$tmp/log") == 2 ]] && grep -q '^dd ' "$tmp/log";;
    dd_failure) [[ $(grep -c '^swapon ' "$tmp/log" || true) == 0 ]];;
  esac
  echo "ok: $name"; rm -rf "$tmp"
}
run_case exact_20 0 success 20971520 20971520 31457280
run_case nineteen_point_five 1 swapon_fail 20447232 20447232 31457280
run_case no_disk 1 success 16777216 16777216 1048576
run_case fallocate_success 0 success 16777216 20971520 31457280
run_case swapon_then_dd 0 swapon_once_fail 16777216 20971520 31457280
run_case both_swapon_fail 1 swapon_fail 16777216 16777216 31457280
run_case dd_failure 1 dd_fail 16777216 16777216 31457280
run_case insufficient_after 1 success 16777216 18874368 31457280
