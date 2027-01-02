#!/usr/bin/env python3
"""Measure Blood 0.0.21 closure-walk headroom. Run ./install.sh toolchain first."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
TARGETS = ['web.hollow', 'web.WindowSeed.close', 'app.channel_events']
LIMIT = 4096


def padded(source, count):
    # Speculation is reachable from Host even for queries starting at Runtime
    # (which does not contain Page). No intervening Vec or tuple to count.
    marker = 'pub struct Speculation {'
    if source.count(marker) != 1:
        raise SystemExit('Speculation moved; update the type-graph probe')
    fields = ''.join(f'\n    priv room{i}: Visit{i} = Visit{i} {{}}' for i in range(count))
    leaves = ''.join(f'\npriv struct Visit{i} {{ value: u8 = 0 }}\n' for i in range(count))
    return source.replace(marker, marker + fields) + leaves


def measure(tree, floor, minimum_only):
    path = tree / 'pkg/engine/web/loader_preload.blood'
    source = path.read_text()

    def fits(count):
        path.write_text(padded(source, count))
        result = subprocess.run(
            ['blood', '--all-errors', '--no-color', 'check', *TARGETS], cwd=tree,
            env=dict(os.environ, BLOOD_NO_VERDICT_CACHE='1', BLOOD_QUERY_V2_COLD='1'),
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if result.returncode == 0:
            return True
        if not count or 'rejected second_class_closure' not in result.stdout:
            raise SystemExit(result.stdout or f'blood exited {result.returncode}')
        return False

    # CI can prove the lower bound in one check. For exact measurements
    # a previous count makes a good first guess; grow before bisecting.
    if fits(floor):
        if minimum_only:
            print(f'Type-graph room: at least {floor} visits left')
            return None
        lo, hi = floor, floor + 1
        while hi < LIMIT and fits(hi):
            lo, hi = hi, min(LIMIT, 2 * hi)
    else:
        fits(0)  # Don't mistake an unbuildable tree for zero room.
        lo, hi = 0, floor
    while lo + 1 < hi:
        k = (lo + hi) // 2
        if fits(k):
            lo = k
        else:
            hi = k
    return lo


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--floor', type=int, default=200)
    parser.add_argument('--minimum-only', action='store_true',
                        help='on success print only the verified lower bound (CI)')
    args = parser.parse_args()
    floor = args.floor
    if not 0 < floor < LIMIT:
        parser.error('floor must be between 1 and 4095')
    version = subprocess.check_output(['blood', '--version'], text=True)
    if not version.startswith('blood 0.0.21 '):
        raise SystemExit(f'Expected Blood 0.0.21, got {version}')
    with tempfile.TemporaryDirectory() as tmp:
        tree = Path(tmp)
        for name in ('workspace.blood', 'package.lock'):
            shutil.copy(ROOT / name, tree)
        for name in ('pkg', 'bench', 'tests', '.blood/pkgs'):
            shutil.copytree(ROOT / name, tree / name)
        room = measure(tree, floor, args.minimum_only)
        if room is None:
            return
    print(f'Type-graph room: {room} visits left ({LIMIT-room}/{LIMIT} used; floor {floor})')
    if room < floor:
        raise SystemExit('Not enough room for page/host state; consolidate collection types.')


if __name__ == '__main__':
    main()
