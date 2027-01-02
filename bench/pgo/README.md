# The fastest release build

    bench/pgo/build.sh OUT              # two builds, one after the other; writes OUT and OUT.profdata
    bench/pgo/build.sh OUT PROFILE      # only the second build, with an earlier profile

ThinLTO lets small functions of one package be inlined in another. Blood
0.0.21 emits real calls for them otherwise, even with `@inline(always)`:
1,162 call sites of eight one-line accessors in the plain release build,
12 of them in the interpreter's dispatch loop. The profile then says which
paths are hot. `train.mjs` collects it on public material only: 500 pages of
the generated corpus, React, Vue, jQuery and lodash mounted under a generated
stylesheet of 3,000 rules with forced reads, `tests/bench/rows.html`, and the
JavaScript kernels. It fails when one of its own pages reports an error. No
recordings take part.

An old profile stays useful: functions are matched by name, and those that
changed since are compiled without it (Blood prints how many). Make a new one
after large changes, or when that list has hot functions. The profile has to
be collected with ThinLTO too: one from a plain instrumented build was
rejected for the hottest functions and brought nothing.

Measured at b5835864 against main 1ba69338, user-mode hardware counters:

| | instructions | cycles |
|---|---:|---:|
| 25 JavaScript kernels in the browser, geometric mean, code alone | 0.86 | 0.88 |
| the same, with this build (measured one commit earlier) | 0.80 | 0.70 |
| 22 script-heavy recorded pages, sum of medians, code alone | 1.01 | 0.93 |
| the same, with this build (runs of 2) | 0.98 | 0.87 to 0.93 |

The machine must not run anything else meanwhile: the peak is 13 to 14 GB, so
never two builds at once on 16 GB. Plain builds take 2 to 4 minutes on an idle
eight-core VM, these 4 to 7 each. They are for speed measurements. Use the
plain build to develop, and compare two builds only when both were made the
same way.

## What the releases use

ThinLTO without the profile: `BLOOD_LTO=thin ./install.sh build`, which is what
`.github/workflows/programs.yml` runs for the Linux programs and
`pr-tests.yml` for the program its integration tests drive. It needs no
training run and no fixtures, and it is where most of the gain is. Measured on
main e620d273, both programs built by `./install.sh build` with eight compiler
threads against the glibc 2.28 sysroot (Clang and lld 18.1.3), on a 16-core
AMD EPYC VM, user mode:

| | plain | ThinLTO | |
|---|---:|---:|---:|
| A React application under Playwright, boot and a form, one launch: instructions | 20.88 G | 19.15 G | 0.92 |
| the same: cycles | 9.86 G | 8.46 G | 0.86 |
| the same: wall time, sum of the medians of 26 steps, 9 launches | 2,896 ms | 2,535 ms | 0.88 |
| The 518 public pages of `train.mjs`, seven at a time: instructions | 53.7 G | 49.9 G | 0.93 |
| the same: cycles, three runs each, alternating | 32.0 to 33.0 G | 29.8 to 30.5 G | 0.93 |
| Peak memory of the build | 21.7 GB | 22.2 GB | |
| Program size | 28.8 MB | 31.7 MB | 1.10 |
| Build step of the release workflow, linux-x64 (`jog-max-8vcpu`) | 2 min 33 s | 4 min 37 s | |
| the same, linux-arm64 (`ubuntu-24.04-arm`) | 12 min 5 s | 19 min 29 s | |
| Build step of the pull-request tests | 1 min 10 s to 2 min 22 s | 2 min 56 s | |

The application is the one of issue #75 (its `bench.mjs`, with a step timer
around each Playwright action). The build steps are one run of each workflow
with ThinLTO against the runs before it on other commits, so they say what to
expect and no more. The profile on top of ThinLTO took another 3%
of that application's instructions and none of its cycles when both were
measured on a later tree, so the releases do without it. macOS and the Windows
cross-build are not measured and are built as before.
