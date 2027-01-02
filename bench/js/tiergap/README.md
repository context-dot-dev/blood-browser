# Tier gap: ordinary JavaScript against Chrome's tiers

`kernels.js` is ordinary application code: property access, calls, closures, allocation, a virtual
DOM, Octane's Richards and DeltaBlue, a record search written three ways, string and collection
built-ins, real React 18, and two numeric loops. `tiergap.mjs` runs each kernel in a fresh page of
every engine, times it with `performance.now()` inside the page, and checks that all engines
compute the same checksums.

    npm ci --prefix tests/cdp
    (cd bench/js && python3 -c 'import run; run.fetch(True)')     # pinned fixtures, once
    cp bench/js/tiergap/engines.example.json /tmp/engines.json     # edit the paths
    taskset -c 4-11 node bench/js/tiergap/tiergap.mjs --engines /tmp/engines.json --ref chrome --out /tmp/tiergap.json

It prints the first call and the steady state of each kernel (milliseconds per call), and with
`--ref` the geometric mean of time relative to that engine for each group of kernels.
`chrome-jitless` is Chrome's interpreter alone; `chrome-sparkplug` adds only its baseline
compiler and `chrome-maglev` everything but its top tier. Blood's own counters come from
`Blood.getJitStats`.

Wall-clock time can't resolve small differences between two builds. `instructions.mjs` counts user
instructions per call with `perf`, which repeats to about 0.5%. Say which numbers are which.

## Rules

- This is a yardstick for the general execution path. A change counts only if it rests on a
  precondition any program can meet (the types and shapes seen at run time), never on the
  bytecode of a particular function or loop. Nothing in the engine may recognize these kernels.
- A change that speeds a kernel up must speed up the same computation written another way. The
  three `search_*` kernels are one such triple; write another variant when in doubt.
- Compare engines on one machine in one invocation. Single cells move by up to 30% between
  invocations; the geometric means are steadier.
- Keep the kernels free of state that survives a call, so every engine does the same work
  whatever its batch size.

First measurements (31 December 2026, main at 6d6fa35, Chrome 151, 16-vCPU EPYC): page code at
steady state took 22.9 times Chrome's time and 1.67 times `chrome-jitless`; the first call took
1.8 times Chrome's.
