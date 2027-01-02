"""User instructions per call of the tiergap kernels, for comparing builds and modes.

    python3 bench/js/instructions.py main=/path/a off=/path/b on=/path/b:baseline keep=/path/b:baseline:exit=0 [--only vdom,json] [--kernels FILE]

A column is NAME=BINARY[:BLOOD_JS_JIT[:BLOOD_JS_TIER]]. A page prepares the
kernel, an expression from outside calls it, and perf counts the process tree:
once with 2 calls and once with more. The difference leaves the calls alone;
preparing the data can cost more than the kernel. Two runs of one binary agree
to about 0.2%, on hosts where time does not resolve 10%. Answers are compared.
FILE defines more kernels in the same way, as `F.name = () => { prepare; return () => answer }`.
Measure in the browser, not in jsbench: the compiler treats the same source
differently in a program of that size. Needs perf and
`sysctl kernel.perf_event_paranoid=1`.
"""
import concurrent.futures, math, os, re, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CALLS = dict(prop_mono=30, prop_poly=30, call_fn=20, call_method=30, closure=40, alloc=30, array_iter=80, array_hof=40,
             spread=10, try_catch=30, vdom=30, richards=20, deltablue=10, search_regex=6, search_includes=6, search_loop=6,
             strings=20, map_set=60, json=40, num_loop=20, num_dense=20)

SOURCE = [ROOT/'tiergap/kernels.js']

def page(name, directory):
    source = SOURCE[0].read_text().split('const K =')[0]
    fixture = ''
    if name in ('richards', 'deltablue'):
        fixture = ('function BenchmarkSuite(){} function Benchmark(){} function alert(m){throw Error(m)}\n' +
                   (ROOT/f'fixtures/{name}.js').read_text())
    path = Path(directory)/f'{name}.html'
    path.write_text(f'<title>x</title><script>{fixture}</script><script>window.__kernel=(()=>{{{source}\n'
                    f'return F.{name}()}})()</script>')
    return path

def count(column, path, calls):
    _, binary, mode, knobs = column
    script = f'(()=>{{let v;for(let i=0;i<{calls};i++)v=__kernel();return String(v)}})()'
    run = subprocess.run(['perf', 'stat', '-x,', '-e', 'instructions:u', binary, 'eval', path.as_uri(),
                          '--wait-until', 'load', '--script', script],
                         env=dict(os.environ, BLOOD_JS_JIT=mode, BLOOD_JS_TIER=knobs),
                         capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=120, check=True)
    lines = [l for l in run.stderr.splitlines() if ',instructions:u,' in l]
    if len(lines) != 1 or not run.stdout.strip():
        raise ValueError(f'{column[0]}: missing count or answer: {run.stderr[:200]}')
    return int(lines[0].split(',')[0]), run.stdout.strip()

def cell(column, name, path):
    few, warm = count(column, path, 2)
    many, answer = count(column, path, 2+CALLS[name])
    if many <= few:
        raise ValueError(f'{name} {column[0]}: no positive instruction delta')
    return (many-few)/CALLS[name], (warm, answer)

if __name__ == '__main__':
    args = sys.argv[1:]
    names = list(CALLS)
    if '--kernels' in args:
        at = args.index('--kernels'); SOURCE[0] = Path(args[at+1]); del args[at:at+2]
        names = re.findall(r'^F\.(\w+) =', SOURCE[0].read_text(), re.M)
        CALLS.update((n, CALLS.get(n, 20)) for n in names)
    if '--only' in args:
        at = args.index('--only'); names = args[at+1].split(','); del args[at:at+2]
    columns = []
    for arg in args:
        label, _, rest = arg.partition('=')
        parts = rest.split(':') + ['0', ''][len(rest.split(':'))-1:]
        columns.append((label, *parts[:3]))
    if not columns or not names or len(set(names)) != len(names) or len({c[0] for c in columns}) != len(columns):
        raise SystemExit('expected kernels and engine columns with unique names')
    with tempfile.TemporaryDirectory() as d, concurrent.futures.ThreadPoolExecutor(4) as pool:
        pages = {n: page(n, d) for n in names}
        cells = {(n, c[0]): pool.submit(cell, c, n, pages[n]) for n in names for c in columns}
        print('|Kernel|' + '|'.join(c[0] for c in columns) + '|\n|---|' + '---:|'*len(columns))
        sums = [0.0]*len(columns)
        for n in names:
            row = [cells[n, c[0]].result() for c in columns]
            if len({answer for _, answer in row}) != 1:
                raise SystemExit(f'{n}: answers differ: {row}')
            ratios = [r[0]/row[0][0] for r in row]
            sums = [s+math.log(r) for s, r in zip(sums, ratios)]
            print(f'|{n}|{row[0][0]/1e6:.2f}M|' + '|'.join(f'{r:.3f}' for r in ratios[1:]) + '|', flush=True)
        print('|geometric mean|1|' + '|'.join(f'{math.exp(s/len(names)):.4f}' for s in sums[1:]) + '|')
