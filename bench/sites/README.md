# Page load of recorded sites

The recorder needs network access. A page is recorded once with
Playwright's Chromium. During replay HTTP requests are served from the HAR
or aborted, with service workers blocked. This is not a network sandbox. The pages are in `sites.json`, chosen by kind.

Recordings are other people's pages. The recorder rejects destinations
inside the checkout, including through symlinks.

```sh
# From the repository root with Node 22+. run.mjs and split.mjs need Linux perf.
mkdir -p /tmp/pw
(cd /tmp/pw && npm init -y && npm i playwright && npx playwright install chromium-headless-shell)
export PLAYWRIGHT=/tmp/pw      # where the scripts find it
node bench/sites/record.mjs --out /tmp/rec

# On Linux with perf and permission to read the counters:
node bench/sites/run.mjs --rec /tmp/rec --runs 5 --out /tmp/base.json \
  --browser main=/path/blood-browser --browser again=/path/blood-browser --browser chromium=chromium
```

`run.mjs` takes the browsers by turns, each run in a new process, after one
round that doesn't count. It prints medians: milliseconds to the load event and
to network idle; CPU time, instructions and cycles in user mode of the browser
with all its processes, from navigation to idle or the idle timeout (20 seconds
after load by default, `perf stat`); what
`Performance.getMetrics` says about script, layout and style; visible text and
elements; and the first page error from the last run. Page errors and missing
subresources are observations in the load benchmark. Geometry and edit
measurements reject failed script or stylesheet setup and extra main-document
navigations.

Each load median requires a finite value from every counted run. A dash
with `(available/total)` means it is unavailable. Even one idle timeout
makes the idle median unavailable. The report counts idle timeouts; the
JSON marks them with `idleTimedOut`. CPU and perf counters still describe
the measured interval, which ends at the timeout in these runs.

Blood builds **before #1190** (including b31fd763) counted style work around
geometry reads and could miss passes. Builds containing #1190 (c5da00da)
count individual passes, including motion and feedback. Do not compare these
style totals as if the accounting were unchanged.

Give one binary twice to estimate run-to-run variation on the same host.

## Where the cycles go

```sh
blood build app.main --symbols -o /tmp/named      # release builds have no names
node bench/sites/run.mjs --rec /tmp/rec --browser main=/tmp/named --profile /tmp/prof
node bench/sites/split.mjs /tmp/prof/*.data
```

Profiling records one load per site and browser, not a series. Split reports
the sample count and period-weighted percentages per profile, rejects empty
or unparsed samples and averages the top symbols over the indicated number
of profiles. Use
`--source DIR` with split.mjs if the profiled build used a different checkout.

## Is everything still laid out where it was?

```sh
node bench/sites/geometry.mjs --rec /tmp/rec --before /path/old --after /path/new
```

compares every rectangle of every element and line of text, and all scroll and
client sizes, after loading and after each of 40 seeded edits. It loads the
document that the page's scripts had made, without those scripts and animations, so
that both builds start with the same snapshot. Each trace walks open shadow
trees and accessible nested documents. Inaccessible or incomplete embedded
documents make comparison fail. Counts refer to initial trace rows and
complete sampled layouts, not internal engine passes. Nothing may differ. The optional
`--live` mode instead prints a diagnostic comparison of scripted loads without
edits, including a control; differences there are not a failing exit status.

## What one small change costs

```sh
node bench/sites/edits.mjs --rec /tmp/rec --browser main=/path/old --browser new=/path/new --browser chromium=chromium
```

changes one element at a time in the same documents (both tools create missing
snapshots), reads the height of the page after each and prints the median
in microseconds over the indicated number of four-edit batches. The whole-page column times showing
the body and reading its height after hiding it, not a cold navigation.
The tools measure results, not which blocks an engine recomputed or skipped.
Both tools replay resources from
the HAR at the snapshot's final document URL (`still.url`). They regenerate
older snapshots lacking this address with Playwright's Chromium.

Animated pages can run a different number of frames before they are idle.
Use the per-run layout counts in run.mjs’s `--out` file to compare similar runs.
