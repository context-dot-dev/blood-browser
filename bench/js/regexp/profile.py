"""Share of samples by function start in a stripped binary. Samples of this kind of host skid by many instructions, so
trust it for large functions only and use calls.py for the rest.

    bench/js/regexp/starts.sh BIN
    perf record -q -e instructions:u -c 1000003 -o FILE -- BIN ...
    python3 bench/js/regexp/profile.py BIN FILE [rows]
"""
import bisect
import collections
import os
import re
import subprocess
import sys

B, P = sys.argv[1:3]
functions = [tuple(int(x, 16) for x in l.split()) for l in open(B + '.fde')]
starts = [f[0] for f in functions]
headers = subprocess.run(['readelf', '-lW', B], stdout=subprocess.PIPE, text=True, check=True).stdout
segments = [[int(x, 16) for x in m] for m in re.findall(r'LOAD\s+0x([0-9a-f]+) 0x([0-9a-f]+) 0x[0-9a-f]+ 0x([0-9a-f]+)', headers)]
script = subprocess.run(['perf', 'script', '-i', P, '-F', 'ip,dso', '--show-mmap-events'], stdout=subprocess.PIPE, text=True, check=True).stdout
base, hits, n = None, collections.Counter(), 0
for line in script.splitlines():
    m = re.search(r'MMAP2? .*\[0x([0-9a-f]+)\(0x[0-9a-f]+\) @ (0x)?([0-9a-f]+).*x[ps] (\S+)', line)
    if m:
        if m[4].endswith(os.path.basename(B)):
            base = int(m[1], 16) - int(m[3], 16)
        continue
    p = line.split()
    if not p or not re.fullmatch('[0-9a-f]+', p[0]):
        continue
    n += 1
    if os.path.basename(B) not in line or base is None:
        hits[' '.join(p[1:])] += 1
        continue
    x = int(p[0], 16) - base
    for offset, address, size in segments:
        if offset <= x < offset + size:
            x = x - offset + address
            break
    i = bisect.bisect_right(starts, x) - 1
    hits[f'{starts[i]:x} size {functions[i][1] - starts[i]}'] += 1
if base is None or not n:
    raise SystemExit(f'{P} has no samples of {B}')
print('samples', n)
for k, c in hits.most_common(int(sys.argv[3]) if len(sys.argv) > 3 else 40):
    print(f'{100 * c / n:5.2f}% {k}')
