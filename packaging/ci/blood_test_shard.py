#!/usr/bin/env python3
"""Shard the pinned Blood compiler's workspace test run by declared test name."""

import argparse
from collections import Counter
import hashlib
import json
import os
import subprocess
import sys


def blood_json(*args):
    result = subprocess.run(["blood", *args, "--json"], stdout=subprocess.PIPE, check=False)
    if result.returncode:
        # Keep the compiler's diagnostics (including failed tests' output).
        sys.stderr.buffer.write(result.stdout)
        raise SystemExit(result.returncode)
    return json.loads(result.stdout)


# These suites compile more of the browser than parser and utility tests.
# Keep them on the wider lanes without making the lighter lanes pay for the
# same native dependency closure. Paths only choose a lane, never eligibility.
BROWSER_PATHS = ("pkg/app/", "pkg/engine/web/", "pkg/paint/", "tests/apps/", "tests/sites/")


def split(names, count):
    if len(names) < count:
        raise ValueError(f"cannot fill {count} test shards from {len(names)} tests")
    return [names[i * len(names) // count : (i + 1) * len(names) // count] for i in range(count)]


def plan(rows, heavy_count, light_count):
    # Keep nearby files together so related tests share native compilation.
    rows = sorted(rows, key=lambda row: (row["file"], row["name"]))
    names = [row["name"] for row in rows]
    if not all(names) or len(names) != len(set(names)):
        raise ValueError("expected distinct, nonempty Blood test names")
    heavy, light = [], []
    for row in rows:
        pool = heavy if row["file"].startswith(BROWSER_PATHS) else light
        pool.append(row["name"])
    lanes = split(heavy, heavy_count)
    # pkg/app sorts first and brings its own native compilation batch. Avoid
    # starting a web test batch on that lane too when the boundary is close.
    # Limit the transfer to 10% of lane 2 and leave all later cuts unchanged.
    app_count = sum(row["file"].startswith("pkg/app/") for row in rows)
    transfer = len(lanes[0]) - app_count
    if heavy_count > 1 and app_count and 0 < transfer <= len(lanes[1]) // 10:
        lanes[1] = lanes[0][app_count:] + lanes[1]
        lanes[0] = lanes[0][:app_count]
    # Avoid compiling another web test batch on the paint-heavy last
    # runner. Only move a contiguous prefix to existing web-only lanes.
    if heavy_count == 5:
        web = {row["name"] for row in rows if row["file"].startswith("pkg/engine/web/")}
        middle = lanes[1:4]
        last = lanes[4]
        cut = next((i for i, name in enumerate(last) if name not in web), len(last))
        if (0 < cut <= len(last) // 2 and web.isdisjoint(last[cut:])
                and all(name in web for lane in middle for name in lane)):
            balanced = split(sum(middle, []) + last[:cut], 3)
            if all(len(new) * 5 <= len(old) * 6 for old, new in zip(middle, balanced)):
                lanes[1:4] = balanced
                lanes[4] = last[cut:]
    return lanes + split(light, light_count)


def shard_index(label, heavy_count, light_count):
    pool, _, index = label.partition("-")
    if pool not in ("heavy", "light") or not index.isascii() or not index.isdecimal():
        raise ValueError(f"invalid shard name {label!r}")
    count = heavy_count if pool == "heavy" else light_count
    if index.startswith("0") or not 1 <= int(index) <= count:
        raise ValueError(f"shard {label!r} is outside 1..{count}")
    return int(index) - 1 + (0 if pool == "heavy" else heavy_count)


def publish_plan(label, shards):
    # Publish only after verifying the compiler receipt. Hash the entire
    # partition, not just this runner's slice or the flattened inventory.
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        digest = hashlib.sha256(json.dumps(shards, separators=(",", ":")).encode()).hexdigest()
        with open(output, "a", encoding="utf-8") as stream:
            print(f"{label.replace('-', '_')}={digest}", file=stream)


def verify(report, names, *, listing, allowed_exclusions=None):
    # The unfiltered listing is the independent coverage check: map must not
    # omit any name that the original --all-reaching invocation would select.
    # For shard runs, verify that Blood actually picked and ran its assignment.
    actual = Counter(row["name"] for row in report["choices"])
    actual.update(row["name"] for row in report["exclusions"])
    expected = Counter(names)
    if actual != expected:
        raise ValueError(
            f"Blood test selection mismatch: missing {list((expected - actual).elements())[:10]}, "
            f"extra {list((actual - expected).elements())[:10]}"
        )
    if allowed_exclusions is not None:
        excluded = Counter(row["name"] for row in report["exclusions"])
        if excluded != Counter(allowed_exclusions):
            raise ValueError(f"unexpected platform exclusions: {list(excluded)[:10]}")
    picked = len(report["choices"])
    if (
        report["listing"] is not listing
        or not report["ok"]
        or report["exit_code"] != 0
        or report["failed"]
        or report["refused"]
        or report["skipped"] != len(report["exclusions"])
        or (report["listed"] != picked if listing else
            (report["picked"], report["executed"], report["passed"], report["cached"])
            != (picked, picked, picked, 0))
    ):
        raise ValueError("Blood did not report a complete, successful test selection")
    print(f"{'Listed' if listing else 'Passed'} {picked} tests ({report['skipped']} platform exclusions)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--heavy-count", type=int, required=True)
    parser.add_argument("--light-count", type=int, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--inventory", action="store_true")
    mode.add_argument("--shard", help="pool and index, for example heavy-1")
    args = parser.parse_args()
    if min(args.heavy_count, args.light_count) < 1:
        parser.error("each pool needs at least one shard")

    shards = plan(
        blood_json("map", "--kind", "test", "--all", "--limit", "100000"),
        args.heavy_count,
        args.light_count,
    )
    # The Linux matrix expects every name to run. Check both the inventory
    # and shards so a test cannot silently move into platform exclusions.
    exclusions = () if sys.platform == "linux" else None
    if args.inventory:
        verify(blood_json("test", "--all-reaching", "--list"), sum(shards, []),
               listing=True, allowed_exclusions=exclusions)
    else:
        names = shards[shard_index(args.shard, args.heavy_count, args.light_count)]
        filters = [arg for name in names for arg in ("-k", name)]
        verify(blood_json("test", "--all-reaching", "--exact", *filters), names,
               listing=False, allowed_exclusions=exclusions)
    publish_plan("inventory" if args.inventory else args.shard, shards)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError) as error:
        sys.exit(f"Blood test shard: {error}")
