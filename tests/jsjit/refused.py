"""Linux x64 with strace: python3 tests/jsjit/refused.py /path/to/jsbench /path/to/jsprobe /path/to/blood-browser"""
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def refused(directory, *args):
    # Fail the permission probe, not the loader's read-only protections.
    # Discover its ordinal rather than assuming a particular libc/build.
    log = directory/'trace'
    trace = ['strace', '-o', log, '-e', 'mprotect']
    env = dict(os.environ, BLOOD_JS_JIT='baseline')
    subprocess.run([*trace, *args], env=env, check=True, stdout=subprocess.DEVNULL)
    calls = [l for l in log.read_text().splitlines() if l.startswith('mprotect(')]
    probe = next(i for i, line in enumerate(calls, 1) if 'PROT_EXEC' in line)
    result = subprocess.run([*trace, '-e', f'inject=mprotect:error=EPERM:when={probe}', *args],
                            env=env, text=True, capture_output=True)
    assert any('PROT_EXEC' in l and 'INJECTED' in l for l in log.read_text().splitlines())
    assert result.returncode == 4 and not result.stdout and 'unavailable' in result.stderr, result


with tempfile.TemporaryDirectory() as tmp:
    directory = Path(tmp)
    script = directory/'case.js'
    script.write_text('()=>42')
    for command in ['baseline', 'native']:
        refused(directory, sys.argv[1], command, script, '2')
    manifest = directory/'manifest'
    manifest.write_text(f'{script}\tstrict\t\t\t0\n')
    refused(directory, sys.argv[2], manifest)
    refused(directory, sys.argv[3], 'eval', '--html', '<body>', '--script', '1+1')
