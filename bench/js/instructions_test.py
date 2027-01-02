"""Run with python3 bench/js/instructions_test.py. Stand in for Linux perf."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent


class Instructions(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)
        perf = self.directory/'perf'
        perf.write_text("""#!/bin/sh
case "$*" in *"i<2;"*|*" 0 ? "*) n=100;; *) n=5000;; esac
echo "$n,,instructions:u," >&2
case "$*" in *failed*) exit 6;; esac
case "$*" in *different*) answer=8;; *) answer=7;; esac
case "$*" in *--json*) echo "{\\"data\\":$answer}";; *) echo "$answer";; esac
""")
        perf.chmod(0o755)

    def invoke(self, args):
        return subprocess.run([*args, '--only', 'prop_mono'], text=True, capture_output=True,
                              env=dict(os.environ, PATH=str(self.directory)+os.pathsep+os.environ['PATH']))

    def test_python(self):
        def run(a, b):
            return self.invoke([sys.executable, '-O', ROOT/'instructions.py', 'a='+a, 'b='+b])
        self.assertEqual(run('good', 'good').returncode, 0)
        self.assertNotEqual(run('failed', 'failed').returncode, 0)
        self.assertNotEqual(run('good', 'different').returncode, 0)


if __name__ == "__main__":
    unittest.main()
