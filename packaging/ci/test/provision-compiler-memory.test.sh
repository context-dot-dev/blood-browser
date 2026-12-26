#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
script="$root/packaging/ci/provision-compiler-memory.sh"
run_case() {
  local name=$1 expected=$2 scenario=$3 memory=$4 disk=$5 after=$6 tmp bin out status
  tmp=$(mktemp -d); bin="$tmp/bin"; mkdir "$bin" "$tmp/temp"
  for tool in free; do printf '#!/usr/bin/env bash\nexit 0\n' >"$bin/$tool"; chmod +x "$bin/$tool"; done
  cat >"$bin/sudo" <<'SH'
#!/usr/bin/env bash
exec "$@"
SH
  chmod +x "$bin/sudo"
  cat >"$bin/df" <<'SH'
#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nmock 100 1 %s 1%% /tmp\n' "$DF_KB"
SH
  chmod +x "$bin/df"
  for cmd in fallocate chmod mkswap swapon dd rm; do
    cat >"$bin/$cmd" <<SH
#!/usr/bin/env bash
echo "$cmd" >>"\$LOG"
case "$cmd" in
  rm) exit 0 ;;
  fallocate) [[ "\$SCENARIO" != fallocate_fail* ]] ;;
  swapon) [[ "\$SCENARIO" != swapon_fail* ]] ;;
  dd) [[ "\$SCENARIO" != *dd_fail ]] ;;
esac
SH
    chmod +x "$bin/$cmd"
  done
  out="$tmp/out"; set +e
  PATH="$bin:$PATH" RUNNER_TEMP="$tmp/temp" LOG="$tmp/log" SCENARIO="$scenario" \
    BLOOD_MEMORY_GIB="$memory" BLOOD_MEMORY_GIB_AFTER="$after" DF_KB="$disk" "$script" >"$out" 2>&1
  status=$?; set -e
  [[ $status -eq $expected ]] || { cat "$out"; echo "$name: expected $expected got $status"; exit 1; }
  case "$name" in
    existing_20_gib|no_disk) [[ ! -e "$tmp/log" ]] ;;
    dd_failure) ! grep -q '^swapon$' "$tmp/log" || { cat "$tmp/log"; exit 1; } ;;
    both_swapon_fail) [[ $(grep -c '^swapon$' "$tmp/log") -eq 2 ]] ;;
  esac
  echo "ok: $name"; rm -rf "$tmp"
}
run_case existing_20_gib 0 success 20 31457280 20
run_case no_disk 1 success 16 1048576 16
run_case fallocate_success 0 success 16 31457280 20
run_case fallocate_einval_dd_success 0 fallocate_fail_dd_success 16 31457280 20
run_case both_swapon_fail 1 swapon_fail 16 31457280 16
run_case dd_failure 1 fallocate_fail_dd_fail 16 31457280 16
