"""The tools next to this must end with an error, and without a number that looks like a measurement, when what they measure
fails. They run here against programs that fail in every way seen so far; perf and valgrind are stand-ins that count
whatever they are given, as the real ones do. Needs node and binutils. TOOLS=DIR tests the tools of another checkout.

    python3 bench/js/regexp/tools_test.py
"""
import os
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path

TOOLS = Path(os.environ.get('TOOLS', Path(__file__).parent)).resolve()
PERF = r'''#!/usr/bin/env python3
import os, subprocess, sys
a = sys.argv[1:]
k = a.index('--')
status = subprocess.run(a[k + 1:]).returncode
# More for the runs that do something: how each tool says so.
work = ' '.join(a) + ''.join(open(x).read() for x in a[k + 1:] if x.endswith('op.js'))
n = 5_000_000_000 if any(x in work for x in ('once(', 'i<20000', 'many.js')) else 1_000_000_000
counts = os.environ.get('COUNTS', f'{n},,instructions:u,9,100.00,,\n{2 * n},,cycles:u,9,100.00,,\n')
open(a[a.index('-o') + 1], 'w').write(counts) if '-o' in a[:k] else sys.stderr.write(counts)
sys.exit(status)
'''
VALGRIND = r'''#!/usr/bin/env python3
import subprocess, sys
a = sys.argv[1:]
k = next(i for i, x in enumerate(a) if not x.startswith('-'))
out = next(x.split('=', 1)[1] for x in a[:k] if x.startswith('--callgrind-out-file='))
open(out, 'w').write(f"ob={a[k]}\n0x10 1 100\ncalls=1 0x30\n0x14 1 50\n")
sys.exit(subprocess.run(a[k:]).returncode)
'''
# What jsbench prints for a script: realm, time, time of collections, answer. A script that throws has no times, and the
# program still ends with 0.
GOOD = r'printf "1\t5\t0\t\"7\"\n"'
THROWS = r'printf "1\t0\t0\t\"Error: no\"\n"'


class Tools(unittest.TestCase):
    def setUp(self):
        self.dir = Path(self.enterContext(tempfile.TemporaryDirectory()))
        (self.dir / 'bin').mkdir()
        self.program('bin/perf', PERF)
        self.program('bin/valgrind', VALGRIND)
        self.env = {**os.environ, 'PATH': f'{self.dir}/bin:{os.environ["PATH"]}'}

    def program(self, name, text):
        path = self.dir / name
        path.write_text(text if text.startswith('#!') else f'#!/bin/bash\n{text}\n')
        path.chmod(path.stat().st_mode | stat.S_IEXEC)
        return str(path)

    def tool(self, name, *args, **env):
        path = TOOLS / name
        command = ['bash', path] if path.suffix == '.sh' else ['python3', path]
        return subprocess.run([*command, *args], env={**self.env, **env}, capture_output=True, text=True, timeout=100)

    def fine(self, done, text):
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn(text, done.stdout)

    def refused(self, done):
        self.assertNotEqual(done.returncode, 0, 'ended as if it had measured:\n' + done.stdout)
        self.assertEqual(done.stdout, '')

    # The page's benchmark runs each browser, goes on after a run that failed, and leaves a dash for its time.
    def app(self, body):
        (self.dir / 'app').mkdir(exist_ok=True)
        (self.dir / 'app/bench.mjs').write_text('''import { spawnSync } from 'node:child_process';
const list = [], a = process.argv.slice(2); let runs = 0;
for (let i = 0; i < a.length; i++) if (a[i] === '--browser') list.push(a[++i].split('=')); else if (a[i] === '--runs') runs = +a[++i];
const go = () => { for (let r = 0; r <= runs; r++) for (const [l, path] of list) if (spawnSync(path, []).status) console.error(`run ${r} ${l}: failed`); };
''' + body)
        return str(self.dir / 'app')

    def test_flow(self):
        good, bad = self.program('good', 'exit 0'), self.program('bad', 'exit 1')
        table = "console.log('| a | 1 |');"
        app = self.app('go();' + table)
        self.fine(self.tool('flow.sh', app, '2', f'a={good}', f'b={good}'), 'b: 1.00/2.00 1.00/2.00 1.00/2.00')
        self.refused(self.tool('flow.sh', app, '2', f'a={good}', f'b={bad}'))
        self.refused(self.tool('flow.sh', app, '2', f'a={good}', COUNTS='<not counted>,,instructions:u\n<not counted>,,cycles:u\n'))
        self.refused(self.tool('flow.sh', self.app('go();' + table + 'process.exit(3)'), '2', f'a={good}'))
        self.refused(self.tool('flow.sh', self.app(table), '2', f'a={good}'))
        self.refused(self.tool('flow.sh', str(self.dir / 'nowhere'), '2', f'a={good}'))

    def test_kernels(self):
        good = self.program('good', 'echo 41')
        self.fine(self.tool('kernels.py', '2', 'search_regex', f'a={good}', f'b={good}'), 'search_regex')
        for body in ['echo 41; exit 1', 'echo "Error: page not loaded"', 'echo undefined', 'true']:
            self.refused(self.tool('kernels.py', '2', 'search_regex', f'a={good}', f'b={self.program("bad", body)}'))
        self.refused(self.tool('kernels.py', '2', 'search_regex', f'a={good}', f'b={self.program("other", "echo 42")}'))

    def test_ops(self):
        good = self.program('good', GOOD)
        self.fine(self.tool('ops.py', f'{good},{good}', 'x()'), 'x()')
        for body in [THROWS, GOOD + '; exit 3', 'true', GOOD.replace('7', '8')]:
            self.refused(self.tool('ops.py', f'{good},{self.program("bad", body)}', 'x()'))

    def test_calls(self):
        for name, body in [('good', GOOD), ('throws', THROWS), ('ends', GOOD + '; exit 3')]:
            path = self.program(name, body)
            Path(path + '.fde').write_text('10 20\n30 40')
            done = self.tool('calls.py', path, 'x()')
            self.fine(done, 'total') if name == 'good' else self.refused(done)

    def test_profile(self):
        self.program('bin/perf', 'exit 1')
        Path(self.program('good', GOOD) + '.fde').write_text('10 20\n30 40')
        self.refused(self.tool('profile.py', '/bin/true', str(self.dir / 'nothing')))
        self.refused(self.tool('profile.py', str(self.dir / 'good'), str(self.dir / 'nothing')))

    def test_starts(self):
        # A disassembler that fails half way.
        self.program('bin/objdump', "printf ' 10:\\tcall   20 <x>\\n 20:\\tret\\n'; exit 1")
        binary = self.program('good', GOOD)
        self.refused(self.tool('starts.sh', binary))
        self.assertFalse(Path(binary + '.dis').exists() or Path(binary + '.fde').exists(), 'a part is left to be taken for all')
        self.program('bin/objdump', "printf ' 10:\\tcall   20 <x>\\n 20:\\tret\\n'")
        self.fine(self.tool('starts.sh', binary), 'functions')

    def test_regexp(self):
        # Answers like node, but throws when it is counted.
        answer = '''if [[ $2 == *%s ]]; then ''' + THROWS + '''; else
node -e 'const fs=require("fs"),vm=require("vm");vm.runInThisContext(fs.readFileSync(process.argv[1],"utf8"));const v=vm.runInThisContext(fs.readFileSync(process.argv[2],"utf8"));for(let i=0;i<+process.argv[3];i++)console.log("1\\t5\\t0\\t"+JSON.stringify(String(v)))' "$3" "$2" "$1"
fi'''
        args = ['--rows', '0', '--rounds', '1', '--samples', '1', '--iterations', '10']
        good = self.program('good', answer % '/nothing')
        self.fine(self.tool('../regexp.py', f'a={good}', f'b={good}', *args), 'instructions/op')
        done = self.tool('../regexp.py', f'a={good}', f'b={self.program("bad", answer % "many.js")}', *args)
        self.refused(done)


if __name__ == '__main__':
    unittest.main()
