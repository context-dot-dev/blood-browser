#!/bin/bash
# flow.sh APPDIR RUNS LABEL=BROWSER...: the reporter's flow (bench.mjs of scarabcoder/blood-browser-repo at 33db830, after
# `npm ci`), in G user instructions and cycles of the whole process tree. One warm-up run more than asked for. List a
# browser twice for an A/A control: instructions repeat to 0.1%, cycles to about 10%.
#   bench/js/regexp/flow.sh ~/reactapp 3 main=/tmp/main/bin/blood-browser new=/tmp/new/bin/blood-browser
# Says what went wrong and ends with 1, without any numbers, if the benchmark fails or a run has no counters.
set -u
[ $# -ge 3 ] || { sed -n '2,6s/^# //p' "$0" >&2; exit 2; }
app=$1 runs=$2; shift 2
dir=$(mktemp -d); trap 'rm -rf "$dir"' EXIT; list=()
fail() { echo "flow.sh: $*" >&2; cut -c 1-200 "$dir/errors" | head -n 12 >&2; exit 1; }
for x in "$@"; do
  l=${x%%=*}
  printf '#!/bin/bash\nexec perf stat -x, -e instructions:u,cycles:u -o %s/%s.$$ -- %s "$@"\n' "$dir" "$l" "${x#*=}" > "$dir/$l.sh"
  chmod +x "$dir/$l.sh"; list+=(--browser "$l=$dir/$l.sh")
done
: > "$dir/errors"
(cd "$app" && node bench.mjs "${list[@]}" --runs "$runs") > "$dir/table" 2> "$dir/errors" || fail "the benchmark failed"
# It goes on after a run that failed, and then there is one without a time.
grep -Eq 'failed|ERROR' "$dir/errors" && fail "a run failed"
rows=()
for x in "$@"; do
  l=${x%%=*}; row=; n=0
  for f in "$dir/$l".[0-9]*; do
    [ -s "$f" ] || fail "no counters for $l"
    row+=$(awk -F, '/instructions/ && $1 > 0 {i=$1/1e9} /cycles/ && $1 > 0 {c=$1/1e9} END {if (!i || !c) exit 1; printf "%.2f/%.2f ", i, c}' "$f") || fail "no counts for a run of $l: $(tr '\n' ' ' < "$f")"
    n=$((n + 1))
  done
  [ "$n" -ge "$((runs + 1))" ] || fail "$n runs of $l were counted, not $((runs + 1))"
  rows+=("$l: $row")
done
cat "$dir/table"
printf '%s\n' "${rows[@]}"
