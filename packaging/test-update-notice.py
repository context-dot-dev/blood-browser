#!/usr/bin/env python3
"""Offline PTY regression test for the daily update notice; standard library only."""
import errno
import gzip
import hashlib
import platform
import os
import pathlib
import pty
import select
import subprocess
import sys
import tempfile
import time

if len(sys.argv) != 2:
    raise SystemExit("usage: test-update-notice.py BINARY")

binary = pathlib.Path(sys.argv[1]).resolve()
tag = "v9999.0.0"

with tempfile.TemporaryDirectory() as temporary:
    root = pathlib.Path(temporary)
    fake = root / "fake"
    fake.mkdir()
    fake_curl = fake / "curl"
    asset = {
        ("Linux", "x86_64"): "blood-browser-linux-x64.gz",
        ("Linux", "aarch64"): "blood-browser-linux-arm64.gz",
        ("Darwin", "arm64"): "blood-browser-macos-arm64.gz",
    }[platform.system(), platform.machine()]
    releases = root / "releases"
    releases.mkdir()
    latest = root / "latest"
    latest.mkdir()
    for folder, data in [(latest, binary.read_bytes()), (releases, b"#!/bin/sh\necho blood-browser 9999.0.0\n")]:
        payload = gzip.compress(data, compresslevel=1)
        (folder / asset).write_bytes(payload)
        (folder / "SHA256SUMS").write_text(hashlib.sha256(payload).hexdigest() + "  " + asset + "\n")
    log = root / "requests"
    fake_curl.write_text(r'''#!/bin/sh
set -eu
out=
while test $# -gt 1; do
    if test "$1" = -o; then out=$2; shift; fi
    shift
done
echo "$1" >>"$HOME/requests"
case "$1" in
  */releases/latest) echo "${RESPONSE:-}" ;;
  */latest/download/*|*/download/v0.1.1/*) cp "$HOME/latest/${1##*/}" "$out" ;;
  */download/v9999.0.0/*)
    cp "$HOME/releases/${1##*/}" "$out"
    if test -n "${CORRUPT:-}"; then echo bad >>"$out"; fi ;;
  *) exit 91 ;;
esac
''')
    fake_curl.chmod(0o755)
    env = dict(os.environ, HOME=str(root), PATH=str(fake) + ":" + os.environ["PATH"],
               RESPONSE='{"tag_name":"v9999.0.0"}')
    env.pop("CI", None)
    env.pop("BLOOD_BROWSER_NO_UPDATE_NOTIFIER", None)

    def setup(name, *options):
        prefix = root / name
        subprocess.run(["sh", pathlib.Path(__file__).resolve().parents[1] / "install.sh",
                        "--prefix", prefix, *options], env=env, check=True, stdout=subprocess.DEVNULL)
        return prefix, prefix / "bin" / "blood-browser"

    def run(destination, cache, answer, expect_prompt=True):
        environment = dict(env, XDG_CACHE_HOME=str(cache), TERM="xterm")
        child, fd = pty.fork()
        if child == 0:
            os.execve(str(destination), [str(destination), "text", "--html", "<p>ok</p>"], environment)
        output = b""
        sent = False
        eof = False
        deadline = time.monotonic() + 8
        try:
            while time.monotonic() < deadline:
                if expect_prompt and not sent and b"Update now?" in output:
                    os.write(fd, b"\x04" if answer is None else answer)
                    sent = True
                ready, _, _ = select.select([fd], [], [], 0.1)
                if ready:
                    try:
                        chunk = os.read(fd, 8192)
                    except OSError as error:
                        if error.errno != errno.EIO:
                            raise
                        eof = True
                        break
                    if not chunk:
                        eof = True
                        break
                    output += chunk
                    continue
            if expect_prompt and not sent:
                raise AssertionError("no prompt: " + repr(output))
            if not eof:
                raise AssertionError("PTY did not reach EOF before deadline")
        finally:
            done, _ = os.waitpid(child, os.WNOHANG)
            if not done:
                os.kill(child, 9)
                os.waitpid(child, 0)
            os.close(fd)
        return output.decode(errors="replace")

    prefix, destination = setup("prefix with spaces")
    output = run(destination, root / "cache-enter", b"\n")
    assert "Updated to" not in output, output
    assert destination.read_bytes() == binary.read_bytes()
    prefix, destination = setup("prefix ' & $shell")
    output = run(destination, root / "cache-yes", b"yes\n")
    assert f"Updated to {tag}" in output, output
    assert subprocess.check_output([destination, "version"], text=True).strip() == "blood-browser 9999.0.0"

    _, destination = setup("prefix no")
    no_cache = root / "cache-no"
    output = run(destination, no_cache, b"n\n")
    assert tag in output and "Updated to" not in output, output
    output = run(destination, no_cache, None, expect_prompt=False)
    assert "Update now?" not in output, output

    _, destination = setup("prefix eof")
    output = run(destination, root / "cache-eof", None)
    assert "Updated to" not in output, output


    def quiet(destination, *args, **changes):
        return subprocess.run([destination, *args], env=dict(env, **changes), input=b"",
                              capture_output=True, timeout=10, check=True)

    def wait_for(predicate):
        deadline = time.monotonic() + 8
        while not predicate():
            assert time.monotonic() < deadline, log.read_text()
            time.sleep(0.05)

    text = ["text", "--html", "<p>ok</p>"]
    for opts in [(), ("--update-mode", "off"), ("--version", "v0.1.1", "--update-mode", "auto"),
                 ("--from", str(latest), "--update-mode", "auto")]:
        _, exe = setup("disabled", *opts)
        log.write_text("")
        assert b"ok" in quiet(exe, *text).stdout
        assert not log.read_text(), opts

    _, exe = setup("automatic", "--update-mode", "auto")
    _, exe = setup("automatic")  # manual latest reinstall preserves auto
    log.write_text("")
    quiet(exe, "version")
    quiet(exe, "--help")
    quiet(exe, *text, CI="1")
    quiet(exe, *text, BLOOD_BROWSER_NO_UPDATE_NOTIFIER="1")
    assert not log.read_text()
    result = quiet(exe, "mcp")
    assert not result.stdout and b"Update" not in result.stderr, result
    receipt = exe.with_name(".blood-browser-installer")
    wait_for(lambda: receipt.read_text().strip() == "auto " + hashlib.sha256(
        b"#!/bin/sh\necho blood-browser 9999.0.0\n").hexdigest())
    assert quiet(exe, "version").stdout == b"blood-browser 9999.0.0\n"

    _, exe = setup("bad", "--update-mode", "auto")
    log.write_text("")
    children = [subprocess.Popen([exe, *text], env=dict(env, CORRUPT="1"),
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(3)]
    for child in children:
        stdout, stderr = child.communicate(timeout=10)
        assert not child.returncode and b"ok" in stdout and b"Update" not in stderr
    wait_for(lambda: len(log.read_text().splitlines()) >= 3 and not list(exe.parent.glob(".blood-update.*")))
    assert len(log.read_text().splitlines()) == 3, log.read_text()
    assert exe.read_bytes() == binary.read_bytes()
    quiet(exe, *text)
    assert len(log.read_text().splitlines()) == 3

    for response in ['{"tag_name":"v0.0.0"}', '{"tag_name":"v9999.0.0-beta"}',
                     '{"tag_name":"v9999.0.0","prerelease":true}', 'not JSON']:
        exe.with_name(".blood-browser-installer.check").unlink()
        log.write_text("")
        quiet(exe, *text, RESPONSE=response)
        assert len(log.read_text().splitlines()) == 1
        assert exe.read_bytes() == binary.read_bytes()

    _, exe = setup("rollback", "--update-mode", "auto")
    fake_mv = fake / "mv"
    fake_mv.write_text('#!/bin/sh\ncase "$2" in */receipt) exit 1 ;; esac\nexec /bin/mv "$@"\n')
    fake_mv.chmod(0o755)
    log.write_text("")
    quiet(exe, *text)
    wait_for(lambda: len(log.read_text().splitlines()) >= 3 and not list(exe.parent.glob(".blood-update.*")))
    assert exe.read_bytes() == binary.read_bytes()
    fake_mv.unlink()

    _, exe = setup("tampered", "--update-mode", "auto")
    exe.with_name(".blood-browser-installer").write_text("auto " + "0" * 64 + "\n")
    log.write_text("")
    quiet(exe, *text)
    assert exe.read_bytes() == binary.read_bytes() and not log.read_text()

print("ok: installer, consent, daily updates, MCP, checksums and ownership")
