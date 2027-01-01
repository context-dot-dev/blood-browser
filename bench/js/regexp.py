"""Nanoseconds per operation of each row of regexp.js, for any number of Blood benches and node.

    blood build jsbench.main -o /tmp/new
    taskset -c 4-7 python3 bench/js/regexp.py base=/tmp/old same=/tmp/old new=/tmp/new

The first binary is the reference of the ratios; list it twice for an A/A control. Every round runs
every engine once for each row, in rotating order, in a process of its own; a cell is the median of
all samples. One evaluation runs a row's pattern over each of its four subjects ITERATIONS times.
All engines must compute the same checksum. A last table counts user instructions and cycles per
operation of the Blood binaries with `perf stat` (an evaluation of N iterations minus one of none):
instructions repeat to well under 1% where time on a shared host moves by 10%. --no-instructions skips it. --rows 3,17 picks rows, --out saves the table as JSON.
"""
import argparse
import json
import statistics
import subprocess
import tempfile
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('binaries', nargs='+')
parser.add_argument('--iterations', type=int, default=5000)
parser.add_argument('--samples', type=int, default=3)
parser.add_argument('--rounds', type=int, default=5)
parser.add_argument('--rows')
parser.add_argument('--no-instructions', action='store_true')
parser.add_argument('--out')
args = parser.parse_args()

setup = Path(__file__).with_suffix('.js')
NODE = """
const fs = require('fs'), vm = require('vm');
vm.runInThisContext(fs.readFileSync(process.argv[1], 'utf8'));
const row = new vm.Script(fs.readFileSync(process.argv[2], 'utf8'));
for (let i = 0; i < +process.argv[3]; i++) {
    const start = process.hrtime.bigint();
    const checksum = row.runInThisContext();
    console.log(Number(process.hrtime.bigint() - start), checksum);
}
"""
names = json.loads(subprocess.check_output(['node', '-p', setup.read_text() + '\nJSON.stringify(names)']))
rows = [int(x) for x in args.rows.split(',')] if args.rows else range(len(names))
engines = {}
for k, item in enumerate(args.binaries):
    label, _, path = item.rpartition('=')
    engines[label or f'blood{k}'] = [path]
engines['jitless'] = ['node', '--jitless']
engines['node'] = ['node']
labels = list(engines)
times = {(i, e): [] for i in rows for e in labels}
sums = {}


def sample(row, label, path):
    if engines[label][0] == 'node':
        command = [*engines[label], '-e', NODE, setup, path, str(args.samples)]
    else:
        command = [*engines[label], str(args.samples), path, setup]
    for line in subprocess.check_output(command, text=True).splitlines():
        if engines[label][0] == 'node':
            ns, result = line.split()
        else:
            _, ns, _, result = line.split('\t')
            result = json.loads(result)
        assert sums.setdefault(row, result) == result, (names[row], label, result, sums[row])
        times[row, label].append(int(ns) / (args.iterations * 4))


def counted(label, path):
    command = ['perf', 'stat', '-x,', '-e', 'instructions:u,cycles:u', '--', *engines[label], '1', path, setup]
    done = subprocess.run(command, capture_output=True, text=True)
    lines = done.stderr.splitlines()
    # jsbench ends with 0 when the script throws, and says so with two zeros for times.
    if done.returncode or '\t0\t0\t' in done.stdout or done.stdout.count('\t') != 3:
        raise SystemExit(f'{label} ended with {done.returncode}\n{done.stdout[-300:]}{done.stderr[-500:]}')
    assert answers.setdefault(str(path), done.stdout.split('\t')[3]) == done.stdout.split('\t')[3], (label, path)
    return [int(next(l for l in lines if name in l).split(',')[0]) for name in ('instructions', 'cycles')]


def per_operation(label, path, none):
    # The least of three, since cycles only ever get more.
    full, empty = ([min(x) for x in zip(*(counted(label, p) for _ in range(3)))] for p in (path, none))
    return [(a - b) / (args.iterations * 16) for a, b in zip(full, empty)]


counts, answers = {}, {}
with tempfile.TemporaryDirectory() as tmp:
    for n in range(args.rounds):
        for i in rows:
            path = Path(tmp) / f'{i}.js'
            path.write_text(f'run({i}, {args.iterations})')
            k = (n + i) % len(labels)
            for label in labels[k:] + labels[:k]:
                sample(i, label, path)
    if not args.no_instructions:
        none = Path(tmp) / 'none.js'
        many = Path(tmp) / 'many.js'
        for i in rows:
            # Enough to stand out from the start of the process.
            answers.clear()
            many.write_text(f'run({i}, {args.iterations * 4})')
            none.write_text(f'run({i}, 0)')
            counts[names[i]] = {e: per_operation(e, many, none) for e in labels[:-2]}

table = {names[i]: {e: statistics.median(times[i, e]) for e in labels} for i in rows}
means = {e: statistics.geometric_mean(r[e] for r in table.values()) for e in labels}
first = labels[0]
blood = labels[1:-2]
print('ns/op'.ljust(22), *(e.rjust(9) for e in labels), *(f'{e}/{first}'.rjust(12) for e in blood),
      f'{labels[-3]}/jitless'.rjust(12))
for name, r in [*table.items(), ('geometric mean', means)]:
    print(name.ljust(22), *(f'{r[e]:9.1f}' for e in labels), *(f'{r[e] / r[first]:12.2f}' for e in blood),
          f'{r[labels[-3]] / r["jitless"]:12.2f}')
for k, what in enumerate(['instructions/op', 'cycles/op'] if counts else []):
    print()
    print(what.ljust(22), *(e.rjust(9) for e in labels[:-2]), *(f'{e}/{first}'.rjust(12) for e in blood))
    total = {e: [statistics.geometric_mean(r[e][j] for r in counts.values()) for j in range(2)] for e in labels[:-2]}
    for name, r in [*counts.items(), ('geometric mean', total)]:
        print(name.ljust(22), *(f'{r[e][k]:9.0f}' for e in r), *(f'{r[e][k] / r[first][k]:12.3f}' for e in blood))
if args.out:
    Path(args.out).write_text(json.dumps({'rows': table, 'instructions and cycles': counts, 'means': means, 'checksums': {names[i]: sums[i] for i in rows}}, indent=1))
