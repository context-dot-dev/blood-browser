import os
import sys
import unittest
from tempfile import TemporaryDirectory
from unittest.mock import patch
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from blood_test_shard import main, plan, publish_plan, shard_index, verify


def receipt(*names, listing=False, excluded=()):
    return {
        "choices": [{"name": name} for name in names],
        "exclusions": [{"name": name} for name in excluded],
        "listing": listing,
        "ok": True,
        "exit_code": 0,
        "listed": len(names) if listing else 0,
        "picked": len(names),
        "executed": 0 if listing else len(names),
        "passed": 0 if listing else len(names),
        "cached": 0,
        "failed": 0,
        "refused": 0,
        "skipped": len(excluded),
    }


class ShardTest(unittest.TestCase):
    def test_exclusion_identity_is_checked_not_just_count(self):
        for listing in (True, False):
            with self.subTest(listing=listing), self.assertRaisesRegex(ValueError, "exclusions"):
                verify(receipt("a", listing=listing, excluded=("b",)),
                       ["a", "b"], listing=listing, allowed_exclusions=("a",))

    def test_linux_main_rejects_exclusions_in_listing_and_run(self):
        rows = [{"file": "pkg/app/a.blood", "name": "a"},
                {"file": "pkg/dom/b.blood", "name": "b"}]
        args = ["shard", "--heavy-count", "1", "--light-count", "1"]
        for mode, report in [
            (["--inventory"], receipt("b", listing=True, excluded=("a",))),
            (["--shard", "heavy-1"], receipt(excluded=("a",))),
        ]:
            with self.subTest(mode=mode), patch.object(sys, "platform", "linux"), \
                    patch.object(sys, "argv", args + mode), \
                    patch("blood_test_shard.blood_json", side_effect=[rows, report]), \
                    patch("blood_test_shard.publish_plan") as publish, \
                    self.assertRaisesRegex(ValueError, "exclusions"):
                main()
            publish.assert_not_called()

    def test_output_identifies_all_shards_and_boundaries(self):
        with TemporaryDirectory() as tmp:
            output = Path(tmp) / "outputs"
            with patch.dict(os.environ, GITHUB_OUTPUT=str(output)):
                publish_plan("inventory", [["a"], ["b", "c"]])
                publish_plan("heavy-1", [["a"], ["b", "c"]])
                publish_plan("light-1", [["a"], ["b"]])
                publish_plan("light-2", [["a", "b"], ["c"]])
            results = dict(line.split("=") for line in output.read_text().splitlines())
            self.assertRegex(results["inventory"], "^[0-9a-f]{64}$")
            self.assertEqual(results["inventory"], results["heavy_1"])
            self.assertNotEqual(results["inventory"], results["light_1"])
            self.assertNotEqual(results["inventory"], results["light_2"])

    def test_partition_is_deterministic_and_complete(self):
        rows = [{"file": "pkg/dom/suite.blood", "name": name} for name in ["B", "B with spaces", "-B"]]
        rows += [{"file": "pkg/app/suite.blood", "name": name} for name in ["a2", "a1"]]
        expected = [["a1"], ["a2"], ["-B", "B", "B with spaces"]]
        self.assertEqual(plan(rows, 2, 1), expected)
        self.assertEqual(plan(list(reversed(rows)), 2, 1), expected)

    def test_nearby_app_boundary_only_changes_first_two_lanes(self):
        app = [{"file": "pkg/app/a.blood", "name": f"a{i}"} for i in range(9)]
        web = [{"file": "pkg/engine/web/b.blood", "name": f"w{i:02}"} for i in range(21)]
        light = [{"file": "pkg/dom/c.blood", "name": "light"}]
        rows = web + light + app
        names = [row["name"] for row in app + web]
        self.assertEqual(plan(rows, 3, 1),
                         [names[:9], names[9:20], names[20:], ["light"]])
        self.assertEqual(plan(rows, 1, 1), [names, ["light"]])
        # Future web tests can move the balanced split too far from app.
        rows += [{"file": "pkg/engine/web/new.blood", "name": f"z{i}"} for i in range(3)]
        self.assertEqual([len(lane) for lane in plan(rows, 3, 1)], [11, 11, 11, 1])

    def test_web_prefix_moves_only_between_eligible_lanes(self):
        def rows(folder, count):
            return [{"file": f"pkg/{folder}/new.blood", "name": f"{folder}{i:02}"}
                    for i in range(count)]

        light = rows("css", 2)
        for app, web, paint, sizes in [
            (10, 34, 6, [10, 11, 11, 12, 6]),
            (11, 33, 6, [10] * 5),  # non-web test in lane 2
            (10, 36, 4, [10] * 5),  # too little left on lane 5
            (10, 30, 10, [10] * 5),  # no web prefix
            (10, 40, 0, [10] * 5),  # no non-web tail
            (4, 14, 2, [4] * 5),  # rounding would grow a lane by 25%
        ]:
            with self.subTest(app=app, web=web, paint=paint):
                heavy = rows("app", app) + rows("engine/web", web) + rows("paint", paint)
                lanes = plan(reversed(heavy + light), 5, 2)
                self.assertEqual(list(map(len, lanes)), sizes + [1, 1])
                self.assertEqual(sum(lanes, []), [row["name"] for row in heavy + light])

    def test_splits_heavy_and_light_pools_independently(self):
        rows = [{"file": "pkg/paint/suite.blood", "name": f"paint{i}"} for i in range(5)]
        rows += [{"file": "pkg/css/suite.blood", "name": f"css{i}"} for i in range(9)]
        self.assertEqual(
            plan(rows, 2, 1),
            [["paint0", "paint1"], ["paint2", "paint3", "paint4"], [f"css{i}" for i in range(9)]],
        )

    def test_rejects_empty_or_ambiguous_plan(self):
        with self.assertRaises(ValueError):
            plan([], 1, 1)
        with self.assertRaises(ValueError):
            plan([{"file": path, "name": "same"} for path in ["pkg/app/a.blood", "b"]], 1, 1)

    def test_shard_cannot_cross_pool_boundary(self):
        self.assertEqual(shard_index("heavy-5", 5, 2), 4)
        self.assertEqual(shard_index("light-1", 5, 2), 5)
        for label in ["heavy-01", "light-02", "heavy-6", "light-3", "heavy-0", "bogus-1"]:
            with self.subTest(label=label), self.assertRaises(ValueError):
                shard_index(label, 5, 2)

    def test_inventory_accepts_platform_exclusion(self):
        verify(receipt("a", listing=True, excluded=("b",)), ["a", "b"], listing=True)

    def test_inventory_rejects_omitted_tests(self):
        with self.assertRaisesRegex(ValueError, "extra"):
            verify(receipt("a", "b", listing=True), ["a"], listing=True)

    def test_run_rejects_wrong_selection_or_incomplete_execution(self):
        with self.assertRaisesRegex(ValueError, "selection mismatch"):
            verify(receipt("a", "a"), ["a", "b"], listing=False)
        for key, value in [("passed", 0), ("cached", 1), ("refused", 1)]:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "complete"):
                verify(receipt("a") | {key: value}, ["a"], listing=False)


if __name__ == "__main__":
    unittest.main()
