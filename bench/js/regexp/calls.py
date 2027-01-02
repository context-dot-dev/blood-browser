"""Exact instructions per operation in each function of a stripped jsbench binary, from callgrind. Needs valgrind, and
starts.sh BIN once. Functions are addresses: tell them apart by what calls them and by reading BIN.dis.

    bench/js/regexp/starts.sh /tmp/new
    python3 bench/js/regexp/calls.py /tmp/new 're.test(miss)'              # the 30 dearest with what they call, per operation
    python3 bench/js/regexp/calls.py /tmp/new 're.test(miss)' 7aa200 4     # the tree below one, four calls deep
"""
import bisect
import collections
import os
import subprocess
import sys
import tempfile
from pathlib import Path

B, body = sys.argv[1:3]
N = 2000
setup = Path(__file__).with_name('setup.js')
starts = [int(l.split()[0], 16) for l in open(B + '.fde')]
name = os.path.basename(B)


def place(x):
    # Position independent code is mapped at 0x400000 by valgrind.
    return x - 0x400000 if starts[-1] < x else x


def run(n, tmp):
    file, out = Path(tmp) / f'{n}.js', Path(tmp) / f'{n}.cg'
    file.write_text('(function(){let sum=0;for(let i=0;i<%d;i++){%s}return sum})()' % (n, body))
    done = subprocess.run(['valgrind', '--tool=callgrind', '--dump-instr=yes', '--compress-pos=no', '--compress-strings=no',
                    f'--callgrind-out-file={out}', B, '1', file, setup], capture_output=True, text=True)
    # jsbench ends with 0 when the script throws, and says so with two zeros for times.
    if done.returncode or '\t0\t0\t' in done.stdout or done.stdout.count('\t') != 3 or not out.exists():
        raise SystemExit(f'{B} ended with {done.returncode}\n{done.stdout[-300:]}{done.stderr[-500:]}')
    alone, edges = collections.Counter(), collections.defaultdict(lambda: [0, 0])
    obj = target_obj = ''
    call = None
    for line in open(out):
        if line.startswith('ob='):
            obj = line[3:].strip()
        elif line.startswith('cob='):
            target_obj = line[4:].strip()
        elif line.startswith('calls='):
            p = line[6:].split()
            call = int(p[0]), int(p[1], 16), target_obj or obj
            target_obj = ''
        elif line.startswith('0x'):
            p = line.split()
            own = obj.endswith(name)
            at = place(int(p[0], 16)) if own else 'ext'
            if call:
                edge = edges[at, place(call[1]) if call[2].endswith(name) else 'ext']
                edge[0] += call[0]
                edge[1] += int(p[2])
                call = None
            elif own:
                alone[at] += int(p[2])
    return alone, edges


with tempfile.TemporaryDirectory() as tmp:
    (a0, e0), (a1, e1) = run(10, tmp), run(N + 10, tmp)
alone = {k: (v - a0.get(k, 0)) / N for k, v in a1.items()}
edges = {k: ((v[0] - e0[k][0]) / N, (v[1] - e0[k][1]) / N) for k, v in e1.items()}
called = sorted({t for _, t in edges if t != 'ext'})


def owner(x):
    return 'ext' if x == 'ext' else called[max(0, bisect.bisect_right(called, x) - 1)]


own = collections.Counter()
below = collections.defaultdict(lambda: collections.defaultdict(lambda: [0, 0]))
total = collections.defaultdict(lambda: [0, 0])
for x, n in alone.items():
    own[owner(x)] += n
for (c, t), (n, i) in edges.items():
    if n < 0.01:
        continue
    for cell in (below[owner(c)][t], total[t]):
        cell[0] += n
        cell[1] += i
text = lambda f: f if f == 'ext' else f'{f:x}'
print('total', round(sum(alone.values())))


def show(f, n, i, depth, indent):
    print('  ' * indent + f'{text(f):10} calls {n:5.1f}  inclusive {i:6.0f}  self {own[f]:6.0f}')
    if depth:
        for t, (m, j) in sorted(below[f].items(), key=lambda x: -x[1][1]):
            if j >= 3:
                show(t, m, j, depth - 1, indent + 1)


if len(sys.argv) > 3:
    f = int(sys.argv[3], 16)
    show(f, *total[f], int(sys.argv[4]) if len(sys.argv) > 4 else 3, 0)
else:
    for f, (n, i) in sorted(total.items(), key=lambda x: -x[1][1])[:30]:
        print(f'{text(f):10} calls {n:5.1f}  inclusive {i:6.0f}  self {own[f]:6.0f}  calls',
              ' '.join(text(t) for t, _ in sorted(below[f].items(), key=lambda x: -x[1][1])[:6]))
