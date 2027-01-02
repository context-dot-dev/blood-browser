#!/usr/bin/env python3
"""Measure the Windows desktop build on this machine using local pages only."""

from __future__ import annotations

import argparse
import json
import math
import os
import platform
import statistics
import struct
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


REQUEST = struct.Struct("<4I3iI")
REPLY = struct.Struct("<6I")
WIDTH = 640
HEIGHT = 360
DPI = 96


def read_exact(stream, count: int) -> bytes:
    chunks = bytearray()
    while len(chunks) < count:
        part = stream.read(count - len(chunks))
        if not part:
            raise RuntimeError("desktop tab worker closed its output early")
        chunks.extend(part)
    return bytes(chunks)


def sample_peak_working_set(process: subprocess.Popen) -> int | None:
    try:
        import psutil  # Optional; the benchmark itself uses only the standard library.

        info = psutil.Process(process.pid).memory_info()
        peak = getattr(info, "peak_wset", None)
        return int(peak) if peak is not None else None
    except Exception:
        return None


def navigate(process: subprocess.Popen, url: str) -> tuple[int, str, str, int | None]:
    encoded = url.encode("utf-8")
    process.stdin.write(REQUEST.pack(1, WIDTH, HEIGHT, DPI, 0, 0, 0, len(encoded)))
    process.stdin.write(encoded)
    process.stdin.flush()

    width, height, _flags, url_size, title_size, error_size = REPLY.unpack(
        read_exact(process.stdout, REPLY.size)
    )
    response_url = read_exact(process.stdout, url_size).decode("utf-8", "replace")
    title = read_exact(process.stdout, title_size).decode("utf-8", "replace")
    error = read_exact(process.stdout, error_size).decode("utf-8", "replace")
    if width and height:
        read_exact(process.stdout, width * height * 4)
    if error:
        raise RuntimeError(f"navigation failed for {url}: {error}")
    if (width, height) != (WIDTH, HEIGHT):
        raise RuntimeError(f"expected a {WIDTH}x{HEIGHT} render, got {width}x{height}")
    if response_url != url:
        raise RuntimeError(f"worker reported unexpected URL: {response_url}")
    return width, title, response_url, sample_peak_working_set(process)


def run_round(executable: Path, base_url: str, pages: int, index: int) -> dict:
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    process = subprocess.Popen(
        [str(executable), "__desktop_tab"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        bufsize=0,
        creationflags=creationflags,
    )
    peak_bytes = 0
    try:
        first_start = time.perf_counter()
        first = navigate(process, f"{base_url}/page/{index}/first")
        first_render_ms = (time.perf_counter() - first_start) * 1000
        peak_bytes = max(peak_bytes, first[3] or 0)

        latencies_ms = []
        batch_start = time.perf_counter()
        for page_index in range(pages):
            started = time.perf_counter()
            result = navigate(process, f"{base_url}/page/{index}/{page_index}")
            latencies_ms.append((time.perf_counter() - started) * 1000)
            peak_bytes = max(peak_bytes, result[3] or 0)
        batch_seconds = time.perf_counter() - batch_start
        return {
            "first_render_ms": first_render_ms,
            "pages": pages,
            "batch_seconds": batch_seconds,
            "pages_per_second": pages / batch_seconds,
            "navigation_ms_median": statistics.median(latencies_ms),
            "navigation_ms_p95": percentile(latencies_ms, 0.95),
            "peak_working_set_mib": peak_bytes / (1024 * 1024) if peak_bytes else None,
        }
    finally:
        if process.stdin and not process.stdin.closed:
            process.stdin.close()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)


def percentile(values: list[float], quantile: float) -> float:
    ordered = sorted(values)
    if len(ordered) == 1:
        return ordered[0]
    at = (len(ordered) - 1) * quantile
    lo = math.floor(at)
    hi = math.ceil(at)
    return ordered[lo] + (ordered[hi] - ordered[lo]) * (at - lo)


class PageHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self) -> None:
        body = (
            "<!doctype html><meta charset=utf-8>"
            "<title>Blood local benchmark</title>"
            "<style>body{font:16px Arial;margin:32px;color:#18222d}"
            "main{max-width:48rem;padding:24px;background:#edf2f6}</style>"
            "<main><h1>Local navigation benchmark</h1>"
            "<p>Fixed HTML, CSS, JavaScript enabled, loopback only.</p>"
            "<button id=run style='position:fixed;left:24px;top:24px' "
            "onclick=\"this.textContent='done';document.title='Agent task complete'\">run</button>"
            "<script>document.documentElement.dataset.loaded='yes'</script></main>"
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, _format: str, *_args) -> None:
        pass

def median_of(rounds: list[dict], field: str):
    values = [row[field] for row in rounds if row[field] is not None]
    return round(statistics.median(values), 3) if values else None


def processor_name() -> str:
    if sys.platform == "win32":
        try:
            import winreg

            key = winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"HARDWARE\DESCRIPTION\System\CentralProcessor\0",
            )
            return str(winreg.QueryValueEx(key, "ProcessorNameString")[0]).strip()
        except OSError:
            pass
    return platform.processor()


def windows_product_name() -> str:
    if sys.platform == "win32":
        try:
            import winreg

            key = winreg.OpenKey(
                winreg.HKEY_LOCAL_MACHINE,
                r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
            )
            name = str(winreg.QueryValueEx(key, "ProductName")[0]).strip()
            try:
                build = int(winreg.QueryValueEx(key, "CurrentBuildNumber")[0])
            except (OSError, ValueError):
                build = 0
            if build >= 22000 and name.startswith("Windows 10"):
                name = "Windows 11" + name[len("Windows 10") :]
            return name
        except OSError:
            pass
    return platform.system()


def run_desktop_check(executable: Path, rounds: int) -> list[float]:
    elapsed = []
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    for _ in range(rounds):
        started = time.perf_counter()
        result = subprocess.run(
            [str(executable), "--check-desktop"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=creationflags,
            timeout=60,
        )
        if result.returncode:
            raise RuntimeError(f"{executable.name} --check-desktop exited {result.returncode}")
        elapsed.append((time.perf_counter() - started) * 1000)
    return elapsed


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--pages", type=int, default=20, help="warm local page navigations per round")
    parser.add_argument("--check-rounds", type=int, default=3)
    parser.add_argument("--arch", choices=("arm64", "x64", "both"), default="both")
    args = parser.parse_args()
    if args.rounds < 1 or args.pages < 1 or args.check_rounds < 1:
        parser.error("round counts and page count must be positive")

    root = Path(__file__).resolve().parents[2]
    arches = ("arm64", "x64") if args.arch == "both" else (args.arch,)
    executables = {arch: root / "out" / f"BloodBrowser-{arch}.exe" for arch in arches}
    for path in executables.values():
        if not path.is_file():
            parser.error(f"missing executable: {path}")

    server = ThreadingHTTPServer(("127.0.0.1", 0), PageHandler)
    server.daemon_threads = True
    import threading

    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    base_url = f"http://127.0.0.1:{server.server_port}"

    report = {
        "machine": {
            "os": windows_product_name(),
            "os_build": platform.platform(),
            "architecture": platform.machine(),
            "processor": processor_name(),
            "logical_processors": os.cpu_count(),
            "python": platform.python_version(),
        },
        "workload": {
            "source": "one fixed local HTTP/1.1 loopback page; scripts enabled; 640x360 at 96 DPI",
            "warm_pages_per_round": args.pages,
            "rounds_per_architecture": args.rounds,
            "desktop_check_rounds": args.check_rounds,
            "note": "x64 is measured under Windows ARM64 emulation when run on this ARM64 PC",
        },
        "builds": {},
    }
    try:
        for arch, executable in executables.items():
            rounds = [run_round(executable, base_url, args.pages, i) for i in range(args.rounds)]
            checks = run_desktop_check(executable, args.check_rounds)
            report["builds"][arch] = {
                "executable_mib": round(executable.stat().st_size / (1024 * 1024), 3),
                "desktop_check_ms_each": [round(value, 3) for value in checks],
                "desktop_check_ms_median": round(statistics.median(checks), 3),
                "first_render_ms_each": [round(row["first_render_ms"], 3) for row in rounds],
                "first_render_ms_median": median_of(rounds, "first_render_ms"),
                "warm_pages_per_second_each": [round(row["pages_per_second"], 3) for row in rounds],
                "warm_pages_per_second_median": median_of(rounds, "pages_per_second"),
                "warm_navigation_ms_median": median_of(rounds, "navigation_ms_median"),
                "warm_navigation_ms_p95_median": median_of(rounds, "navigation_ms_p95"),
                "sampled_peak_worker_working_set_mib_median": median_of(rounds, "peak_working_set_mib"),
                "rounds": rounds,
            }
    finally:
        server.shutdown()
        server.server_close()
        server_thread.join(timeout=2)

    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
