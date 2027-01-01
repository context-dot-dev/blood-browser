"""Linux RSS diagnostics. Run with python3 tests/service/rss.py BINARY.
Requires util-linux and unprivileged user and mount namespaces.
"""
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time

binary = Path(sys.argv[1]).resolve()
host = "127.0.0.1"


def check(mode):
    with tempfile.TemporaryDirectory() as tmp, socket.socket() as sock:
        sock.bind((host, 0))
        port = sock.getsockname()[1]
        sock.close()
        cmd = [binary, "serve", "--host", host, "--port", str(port),
               "--workers", "1", "--memory-mb", "128"]
        if mode != "readable":
            # Keep worker launch functional without exposing the host procfs.
            root = Path(tmp)
            (root / "self").mkdir()
            (root / "self/exe").symlink_to(binary)
            script = """
                if [ "$2" = parent ]; then
                    mkdir "$1/$$"
                    echo '10 2 0' > "$1/$$/statm"
                fi
                mount --bind "$1" /proc
                shift 2
                exec "$@"
            """
            cmd = ["unshare", "-Ur", "-m", "--propagation", "private",
                   "sh", "-ec", script, "fixture", root, mode, *cmd]
        with subprocess.Popen(cmd, stderr=subprocess.PIPE, text=True,
                              env={"HOME": tmp, "PATH": os.defpath, "CI": "1"}) as p:
            try:
                deadline = time.monotonic() + 10
                while True:
                    try:
                        with socket.create_connection((host, port), timeout=1):
                            break
                    except ConnectionRefusedError:
                        assert p.poll() is None and time.monotonic() < deadline, mode
                        time.sleep(.02)
                for _ in range(2):
                    c = http.client.HTTPConnection(host, port, timeout=5)
                    try:
                        c.request("POST", "/v1/text", '{"html":"<p>ok</p>"}',
                                  {"Content-Type": "application/json"})
                        response = c.getresponse()
                        assert response.status == 200 and response.read().strip() == b"ok"
                    finally:
                        c.close()
            finally:
                p.terminate()
                try:
                    _, err = p.communicate(timeout=10)
                except subprocess.TimeoutExpired:
                    p.kill()
                    p.wait()
                    raise
        assert p.returncode == 0, (mode, p.returncode)
        events = [json.loads(line) for line in err.splitlines()]
        listening = next(i for i, e in enumerate(events) if e.get("event") == "listening")
        warnings = [i for i, e in enumerate(events) if e.get("event") == "warning"
                    and "--memory-mb" in e.get("reason", "")]
        assert len(warnings) == (0 if mode == "readable" else 1), (mode, warnings)
        if warnings:
            assert (warnings[0] < listening) == (mode == "missing"), mode
        print(mode, len(warnings), "warnings")


for case in ("readable", "missing", "parent"):
    check(case)
