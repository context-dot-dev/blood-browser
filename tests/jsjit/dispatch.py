"""Linux x64: python3 tests/jsjit/dispatch.py BIN (strace and setarch required)."""
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile

binary = str(Path(sys.argv[1]).resolve())
message = 'blood-browser: baseline execution unavailable'
base = dict(os.environ, BLOOD_JS_JIT='0')


def mcp(command, env):
    with subprocess.Popen([*command, 'mcp', '--tools', 'evaluate'], env=env, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0) as child:
        def request(method, seq=None, **params):
            obj = dict(jsonrpc='2.0', method=method, params=params)
            if seq is not None:
                obj['id'] = seq
            child.stdin.write(json.dumps(obj).encode() + b'\n')
            if seq is not None:
                assert select.select([child.stdout], [], [], 10)[0], method
                response = json.loads(child.stdout.readline())
                assert response['id'] == seq, response
                return response['result']

        try:
            request('initialize', 1, protocolVersion='2025-11-25', capabilities={},
                    clientInfo={'name': 'dispatch', 'version': '1'})
            request('notifications/initialized')
            result = request('tools/call', 2, name='evaluate',
                             arguments={'expression': "document.title='ready'; document.title"})
            assert not result.get('isError') and 'ready' in result['content'][0]['text'], result
            child.stdin.close()
            assert child.wait(timeout=10) == 0
            assert message.encode() not in child.stderr.read()
        finally:
            if child.poll() is None:
                child.kill()


def check(prefix, env, verify):
    command = [*prefix, binary]
    for args in [['--version'], ['--help'], ['doctor'], ['reference'], ['serve', '--help'],
                 ['eval', '--help'], ['html', '--no-js', '--html', '<p>static']]:
        plain = subprocess.run([binary, *args], env=base, capture_output=True, timeout=15)
        result = subprocess.run([*command, *args], env=env, capture_output=True, timeout=15)
        verify()
        assert result.returncode == plain.returncode and message.encode() not in result.stderr, (args, result)
        if args[0] != 'doctor':  # includes the process's RSS
            assert plain.stdout == result.stdout, args
    for args in [['eval', '--html', '<body>', '--script', '1+1'],
                 ['eval', '--no-js', '--html', '<body>', '--script', '1+1'],
                 ['text', '--html', '<script>document.title=1</script>']]:
        result = subprocess.run([*command, *args], env=env, text=True, capture_output=True, timeout=15)
        verify()
        assert result.returncode == 4 and message in result.stderr and not result.stdout, result
    mcp(command, env)
    verify()


with tempfile.TemporaryDirectory() as tmp:
    log = Path(tmp)/'trace'
    trace = ['strace', '-o', log, '-e', 'mprotect']
    for mode in ['baseline', 'profile']:
        env = dict(base, BLOOD_JS_JIT=mode)
        # Exercise the actual uname_arch check while retaining an x64 executable.
        check(['setarch', 'linux32'], env, lambda: None)
        subprocess.run([*trace, binary, 'eval', '--html', '<body>', '--script', '1+1'],
                       env=env, check=True, stdout=subprocess.DEVNULL)
        calls = [l for l in log.read_text().splitlines() if l.startswith('mprotect(')]
        probe = next(i for i, line in enumerate(calls, 1) if 'PROT_EXEC' in line)

        def injected():
            assert any('PROT_EXEC' in l and 'INJECTED' in l for l in log.read_text().splitlines())

        check([*trace, '-e', f'inject=mprotect:error=EPERM:when={probe}'], env, injected)
        print(mode, 'platform and mapping refusal passed')
