#!/bin/sh
# Build the app with an isolated renderer double, not a feature flag in the shipped engine.
set -eu
cd "$(dirname "$0")/../.."
out=$(realpath "${1:?output path required}")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# Copy only source files in workspace member directories. Do not descend
# into test installations, generated output directories or dependency trees.
cp workspace.blood package.lock "$work/"
# pkg/engine also owns its js and web subdirectories.
members=$(sed -nE '/members: \[/,/\]/s/^[[:space:]]*"([^"]+)".*/\1/p' workspace.blood)
for member in $members pkg/engine/js pkg/engine/web; do
    mkdir -p "$work/$member"
    cp "$member"/*.blood "$work/$member/"
done
cp pkg/jsjit/kernel.c pkg/jsjit/process.c "$work/pkg/jsjit/"
cp tests/service/renderer.blood "$work/pkg/app/render.blood"
# Keep the shared helpers used by the CLI and CDP, not the renderer entry points.
sed -n '/^priv const NATIVE_DEPTH:/,$p' pkg/app/render.blood >> "$work/pkg/app/render.blood"
cd "$work"
timeout 120 blood pkg fetch
timeout 300 blood build app.main -o "$out"
