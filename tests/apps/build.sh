#!/bin/bash
set -eu
cd "$(dirname "$0")"
export BB_LAB=$(realpath -m "${BB_LAB:-$HOME/.cache/bb-lab}")
if [[ ${1:-} != --reuse ]]; then
  ../corpus/apps/build.sh
fi
mkdir -p "$BB_LAB/script-build"
cp package*.json build.mjs cases.mjs "$BB_LAB/script-build/"
cd "$BB_LAB/script-build"
if [[ ${1:-} != --reuse ]]; then
  timeout 600 npm ci --no-fund --no-audit --ignore-scripts --legacy-peer-deps
fi
export PARCEL_WORKERS=2 PARCEL_MAX_CONCURRENT_CALLS=2
timeout 240 node build.mjs
