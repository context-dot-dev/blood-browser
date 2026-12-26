#!/usr/bin/env bash
# Usage: smoke-wine.sh PATH/TO/blood-browser.exe. Native PE execution under Wine is a portability smoke only.
set -euo pipefail
exe=${1:?exe}; winecmd=${WINE:=wine}; work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
run() { WINEDEBUG=-all "$winecmd" "$exe" "$@"; }
version=$(run version); case "$version" in 'blood-browser '[0-9]*.[0-9]*.[0-9]*) ;; *) echo "bad version: $version" >&2; exit 1;; esac
test "$(run text --html '<h1>Hello Windows</h1>')" = 'Hello Windows'
test "$(run eval --html '<title>A</title><script>document.title += "B"</script>' --script document.title)" = '"AB"'
run screenshot --html '<h1>Shot</h1>' -o "Z:${work//\//\\}\\shot.png"
test "$(head -c 8 "$work/shot.png" | xxd -p)" = 89504e470d0a1a0a
run pdf --html '<h1>PDF</h1>' -o "Z:${work//\//\\}\\out.pdf"
test "$(head -c 5 "$work/out.pdf")" = '%PDF-'
run html https://example.com >"$work/example.html"; grep -q '<title>Example Domain</title>' "$work/example.html"
multi=$(run text -j 2 data:text/html,one data:text/html,two)
printf '%s\n' "$multi" | sed -n '1p' | grep -q '"content":"one"'
printf '%s\n' "$multi" | sed -n '2p' | grep -q '"content":"two"'
set +e
run serve >"$work/serve.out" 2>"$work/serve.err"; serve_rc=$?
run html https://expired.badssl.com >"$work/tls.out" 2>"$work/tls.err"; tls_rc=$?
set -e
test "$serve_rc" -ne 0; grep -qi 'not available' "$work/serve.err"
test "$tls_rc" -ne 0; grep -Eqi 'certificate|TLS|trust' "$work/tls.err"
