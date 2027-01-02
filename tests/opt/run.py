"""Compare the SSA reference machine with interpretation, one fresh process per input."""
import re
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
BENCH = HERE.parents[1] / "bench/js"


def factories(tmp):
    source = (BENCH / "tiergap/kernels.js").read_text()
    for name in re.findall(r"^F\.(\w+) = ", source, re.M):
        if name.startswith("react_"):
            continue  # These need a browser, not a bare JS runtime.
        prefix = ""
        if name in ("richards", "deltablue"):
            prefix = "function BenchmarkSuite(){} function Benchmark(){} function alert(msg){}\n"
            prefix += (BENCH / "fixtures" / (name + ".js")).read_text() + "\n"
        path = tmp / (name + ".js")
        path.write_text(prefix + "(()=>{\n" + source + "\nreturn F." + name + "();})()")
        yield path


def main(binary):
    failures = []
    print("kernel checksum 3x(checks/generic/inlined/resume)")
    with tempfile.TemporaryDirectory() as tmp:
        cases = list(factories(Path(tmp))) + sorted((HERE / "programs").glob("*.js"))
        for path in cases:
            out = subprocess.run([binary, path], text=True, capture_output=True, timeout=150)
            if out.returncode:
                failures.append(path.stem)
                print(path.stem, "FAIL", out.returncode, out.stderr[:500], flush=True)
            else:
                print(path.stem, out.stdout.strip(), flush=True)
    if failures:
        raise SystemExit("Failed: " + ", ".join(failures))
    print(len(cases), "matched")


if __name__ == "__main__":
    main(sys.argv[1])
