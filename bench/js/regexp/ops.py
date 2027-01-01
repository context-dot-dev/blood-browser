"""User instructions per operation of JavaScript statements, one column per jsbench binary. Seconds, repeats to 0.1%.

    python3 bench/js/regexp/ops.py /tmp/old,/tmp/new 're.test(miss)' 're.test(hit)' 's.charCodeAt(0)'

Names come from setup.js. Each statement runs 20,000 times in a loop; the loop itself and one call of a
built-in that does next to nothing (charCodeAt) cost about 850 to 940, so compare with that.
"""
import subprocess
import sys
import tempfile
from pathlib import Path

setup = Path(__file__).with_name('setup.js')
N = 20000


def count(binary, file):
    run = subprocess.run(['perf', 'stat', '-x,', '-e', 'instructions:u', '--', binary, '1', file, setup],
                         capture_output=True, text=True)
    counts = [l.split(',')[0] for l in run.stderr.splitlines() if 'instructions' in l]
    # jsbench ends with 0 when the script throws, and says so with two zeros for times.
    if run.returncode or '\t0\t0\t' in run.stdout or run.stdout.count('\t') != 3 or len(counts) != 1 or not counts[0].isdigit():
        raise SystemExit(f'{binary} ended with {run.returncode}\n{run.stdout[-300:]}{run.stderr[-500:]}')
    return int(counts[0]), run.stdout.split('\t')[3]


with tempfile.TemporaryDirectory() as tmp:
    file = Path(tmp) / 'op.js'
    for body in sys.argv[2:]:
        row, answers = [], set()
        for binary in sys.argv[1].split(','):
            ends = []
            for n in (N, 0):
                file.write_text('(function(){let sum=0;for(let i=0;i<%d;i++){%s}return sum})()' % (n, body))
                ends.append(count(binary, file))
            answers.add(ends[0][1])
            row.append((ends[0][0] - ends[1][0]) / N)
        if len(answers) != 1:
            raise SystemExit(f'{body}: the binaries answer {sorted(answers)}')
        print(*(f'{x:8.0f}' for x in row), body, flush=True)
