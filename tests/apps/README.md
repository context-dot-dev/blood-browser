# Script app gates

From the repository root with Node 24, Chrome and Blood on PATH:

```sh
tests/apps/build.sh
blood build tests/apps -o /tmp/probe
tests/apps/run.mjs chrome
tests/apps/run.mjs eval --bin /tmp/probe
tests/apps/run.mjs page --bin /tmp/probe
```

Everything generated lives under `$BB_LAB` (default ~/.cache/bb-lab). The
runner reuses the lab's server, Chrome driver, package lock, build and route
manifest for the 13 journal apps (26 route tests, **not** 26 new frameworks).
The expected ordered article text comes from the lab's deterministic fixture
data; it includes the body and, where rendered, the author. All comparisons
are exact textContent arrays in document order. No baselining from Blood.
The 66 additional cases live in cases.mjs and build.mjs. The build uses
`../corpus/apps/build.sh`, then a separate lock (including a compatible Lezer
for Parcel) so React 18, Vue 3, React Router 7 and Svelte 5 can coexist with the newer
versions. `build.sh --reuse` only regenerates these 66 with matching installed dependencies; it rejects a stale or missing lab before changing files and tells you to run without `--reuse`.
Use `--suite corpus` or `--suite extra` to run a subset. Also: `--filter REGEX`, `--jobs N`, `--shard 1/4`, `--out FILE`. Use `--table` to print per-framework results. Default report:
`$BB_LAB/script-MODE.json`. Nonzero exit on any failure.

Svelte legacy component API coverage uses Svelte 5 with `compatibility: { componentApi: 4 }`. The two legacy fixtures remain (`thermometer` and `receipt`), but the native Svelte 4 compiler is deliberately not installed because its unresolved advisories are outside this fixture suite.


* chrome: fresh offline browser context, WebGL disabled; wait for load, quiet
  network for 350 ms and frames. Fail on uncaught page exceptions or timeout.
* page: fresh Blood process + real loopback I/O per test; scripts enabled.
  Wait for load and 350 ms of tasks. Fail on any Host note (also catches
  resource errors), outstanding unhandled rejections, timeout or crash.
  Inspect the tree in Blood, not with another script, so a broken querySelector
  binding can't hide an otherwise successful render.
* eval: **diagnostic only**. Parse the shell offline, install web bindings,
  run a standalone bundle with eval_script, drain JS jobs, inspect the DOM.
  No event loop or network; fetch-dependent apps won't finish. Not for
  multi-file exports, module graphs or inline-only scripts.
