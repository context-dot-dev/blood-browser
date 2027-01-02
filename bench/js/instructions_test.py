"""Run with python3 bench/js/instructions_test.py. Stand in for Linux perf."""
import json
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

    def test_node(self):
        tiergap = self.directory/'tiergap'
        tiergap.mkdir()
        for name in ['instructions.mjs', 'kernels.js']:
            (tiergap/name).write_bytes((ROOT/'tiergap'/name).read_bytes())
        fixtures = self.directory/'fixtures'
        fixtures.mkdir()
        for name in ['richards', 'deltablue', 'react', 'react-dom']:
            (fixtures/(name+'.js')).touch()

        def run(second):
            engines = self.directory/'engines.json'
            engines.write_text(json.dumps([dict(label='a', executablePath='good'),
                                           dict(label='b', executablePath=second)]))
            return self.invoke(['node', tiergap/'instructions.mjs', '--engines', engines])
        self.assertEqual(run('good').returncode, 0)
        failed = run('failed')
        self.assertNotIn('agree', failed.stdout)
        self.assertNotEqual(failed.returncode, 0)
        self.assertNotEqual(run('different').returncode, 0)


if __name__ == "__main__":
    unittest.main()
