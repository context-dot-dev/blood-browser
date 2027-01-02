"""Linux x64 with perf: python3 tests/jsjit/tuning.py BIN."""
import os
import subprocess
import sys


def instructions(mode, text):
    env = dict(os.environ, BLOOD_JS_TIER=text)
    if mode is None:
        env.pop('BLOOD_JS_JIT', None)
    else:
        env['BLOOD_JS_JIT'] = mode
    run = subprocess.run(['perf', 'stat', '-x,', '-e', 'instructions:u', '--',
                          sys.argv[1], '--version'], env=env, text=True, capture_output=True, check=True)
    return int(next(line.split(',')[0] for line in run.stderr.splitlines() if ',instructions:u,' in line))


# Amplify the cost of splitting the tuning string, without running a page.
# Same environment size, either one word or 15000. Only baseline should parse.
def extra(mode):
    return instructions(mode, 'heat=64 '*15000) - instructions(mode, 'x'*120000)


on = extra('baseline')
assert on > 0
for mode in [None, '0']:
    off = extra(mode)
    assert off < on / 2, (mode, off, on)
