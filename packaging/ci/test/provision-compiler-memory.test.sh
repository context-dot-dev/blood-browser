#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd); script="$root/packaging/ci/provision-compiler-memory.sh"
run_case() {
  local name=$1 expected=$2 scenario=$3 mem=$4 swap=$5 after=$6 after_swap=$7 disk=$8 tmp bin out status
  tmp=$(mktemp -d); bin="$tmp/bin"; mkdir "$bin" "$tmp/temp"
  printf 'MemTotal: %s kB\nSwapTotal: %s kB\n' "$mem" "$swap" >"$tmp/meminfo"
  printf 'MemTotal: %s kB\nSwapTotal: %s kB\n' "$after" "$after_swap" >"$tmp/after"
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
if [[ "$SCENARIO" == missing_mnt && "$2" == /mnt ]]; then exit 1; fi
if [[ "$SCENARIO" == prefer_mnt ]]; then
  [[ "$2" == / ]] && kb=9437184 || kb=31457280
else
  kb=$DF_KB
fi
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nmock 100 1 %s 1%% /tmp\n' "$kb"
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
    no_disk) [[ ! -e "$tmp/log" ]];;
    missing_mnt) grep -q '^mktemp /blood-swap' "$tmp/log";;
    prefer_mnt) grep -q '^mktemp /mnt/blood-swap' "$tmp/log";;
    swapon_then_dd)
      [[ $(grep -c '^swapon ' "$tmp/log") == 2 ]]
      [[ $(grep -c '^dd ' "$tmp/log") == 1 ]]
      ;;
    both_swapon_fail) [[ $(grep -c '^swapon ' "$tmp/log") == 2 ]];;
    dd_failure) [[ $(grep -c '^swapon ' "$tmp/log" || true) == 0 ]];;
  esac
  echo "ok: $name"; rm -rf "$tmp"
}
run_case exact_20 0 success 16777216 4194304 16777216 4194304 31457280
run_case nineteen_point_five 1 swapon_fail 20447232 0 20447232 0 31457280
run_case no_disk 1 success 16777216 0 16777216 0 1048576
run_case fallocate_success 0 missing_mnt 16777216 0 16777216 4194304 31457280
run_case prefer_mnt 0 prefer_mnt 16777216 0 16777216 4194304 31457280
run_case swapon_then_dd 0 swapon_once_fail 16777216 0 16777216 4194304 31457280
run_case both_swapon_fail 1 swapon_fail 16777216 0 16777216 0 31457280
run_case dd_failure 1 dd_fail 16777216 0 16777216 0 31457280
run_case insufficient_after 1 success 16777216 0 16777216 2097152 31457280
