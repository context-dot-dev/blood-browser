# Tools for the work on regular expressions

`../regexp.py` is the benchmark. These say where its instructions go. They need perf that may count
(`sudo sysctl kernel.perf_event_paranoid=1`) and jsbench binaries (`blood build jsbench.main -o FILE`).

- `ops.py OLD,NEW 'STATEMENT' ...`: instructions per operation of any statement, in seconds.
- `starts.sh BIN`, then `calls.py BIN 'STATEMENT' [FUNCTION DEPTH]`: exact instructions by function, from callgrind.
- `profile.py BIN PERFDATA`: samples by function for a stripped browser.
- `kernels.py N KERNELS LABEL=BROWSER...`: instructions and cycles of a tiergap kernel in the browser.
- `flow.sh APPDIR RUNS LABEL=BROWSER...`: the same for the reporter's application.
- `test262.py run PROBE REPORT` and `compare OLD NEW`: the sample, and whether two binaries fail the same tests.
- `trunk.py CHECKOUT`: this branch's sources on the trunk of the compiler tiers.

Each ends with an error and without numbers when what it measures fails; `tools_test.py` checks that.

Behaviour is checked in `tests/regexp`: `run.sh matrix`, `run.sh fuzz 42 100000` and `methods.mjs`.
