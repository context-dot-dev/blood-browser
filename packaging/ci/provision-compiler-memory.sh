#!/usr/bin/env bash
# Provision enough Linux memory for a compiler build. Kept separate so the CI
# workflow and its failure modes can be tested without mutating the host.
set -euo pipefail

minimum_gib=20
memory_gib() {
  awk '/^(MemTotal|SwapTotal):/ { n += $2 } END { print int(n / 1048576 + 0.5) }' /proc/meminfo
}
have_gib=${BLOOD_MEMORY_GIB:-$(memory_gib)}
if (( have_gib >= minimum_gib )); then
  free -h
  exit 0
fi

available_kb=$(df -Pk "${RUNNER_TEMP:-/tmp}" | awk 'NR == 2 { print $4 }')
size_gib=$(( available_kb / 1048576 - 8 ))
(( size_gib > 24 )) && size_gib=24
if (( size_gib < 2 )); then
  echo "::error::too little disk for compiler swap"
  exit 1
fi

file="${RUNNER_TEMP:-/tmp}/blood-swap"
retry_with_dd() {
  echo "::warning::fallocate swap failed; retrying with a fully allocated file"
  sudo rm -f "$file"
  sudo dd if=/dev/zero of="$file" bs=1M count=$(( size_gib * 1024 )) status=none || return
  sudo chmod 600 "$file" || return
  sudo mkswap "$file" >/dev/null || return
  sudo swapon "$file"
}

if ! sudo fallocate -l "${size_gib}G" "$file" || ! sudo chmod 600 "$file" || ! sudo mkswap "$file" >/dev/null || ! sudo swapon "$file"; then
  retry_with_dd
fi

free -h
have_gib=${BLOOD_MEMORY_GIB_AFTER:-${BLOOD_MEMORY_GIB:-$(memory_gib)}}
if (( have_gib < minimum_gib )); then
  echo "::error::memory and swap together are ${have_gib} GiB, below the ${minimum_gib} GiB required for this build"
  exit 1
fi
