#!/bin/sh
# Build the app with an isolated renderer double, not a feature flag in the shipped engine.
set -eu
cd "$(dirname "$0")/../.."
out=$(realpath "${1:?output path required}")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# Dependency resolution checks every member of the workspace.
cp -R workspace.blood package.lock pkg bench tests "$work/"
cp tests/service/renderer.blood "$work/pkg/app/render.blood"
# Keep the shared helpers used by the CLI and CDP, not the renderer entry points.
sed -n '/^priv const NATIVE_DEPTH:/,$p' pkg/app/render.blood >> "$work/pkg/app/render.blood"
cd "$work"
timeout 120 blood pkg fetch
timeout 300 blood build app.main -o "$out"
