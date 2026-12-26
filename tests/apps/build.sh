#!/bin/bash
set -eu
cd "$(dirname "$0")"
export BB_LAB=$(realpath -m "${BB_LAB:-$HOME/.cache/bb-lab}")
reuse=${1:-}
if [[ $reuse != --reuse ]]; then
  ../corpus/apps/build.sh
fi
lab="$BB_LAB/script-build"
if [[ $reuse == --reuse ]]; then
  if [[ ! -f "$lab/package-lock.json" ]] || ! cmp -s package-lock.json "$lab/package-lock.json"; then
    echo "tests/apps/build.sh: --reuse requires a lab built with this package-lock.json; run without --reuse" >&2
    exit 2
  fi
  if [[ ! -d "$lab/node_modules" ]]; then
    echo "tests/apps/build.sh: --reuse requires installed dependencies; run without --reuse" >&2
    exit 2
  fi
else
  mkdir -p "$lab"
  cp package*.json build.mjs cases.mjs "$lab/"
fi
cd "$lab"
if [[ $reuse != --reuse ]]; then
  timeout 600 npm ci --no-fund --no-audit --ignore-scripts --legacy-peer-deps
fi
export PARCEL_WORKERS=2 PARCEL_MAX_CONCURRENT_CALLS=2
timeout 240 node build.mjs
