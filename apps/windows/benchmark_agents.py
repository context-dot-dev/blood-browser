#!/usr/bin/env python3
"""Compare a small browser-agent interaction loop on Windows."""

from __future__ import annotations

import json
import os
import platform
import statistics
import subprocess
import sys
import tempfile
import time
from http.server import ThreadingHTTPServer
from pathlib import Path

import psutil
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from benchmark_local import PageHandler, REQUEST, REPLY, WIDTH, HEIGHT, DPI, read_exact


CHROME = Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe")
CLICK_X = 32
CLICK_Y = 32


class QuietLoopbackServer(ThreadingHTTPServer):
    def handle_error(self, request, client_address) -> None:
        error = sys.exc_info()[1]
        if isinstance(error, (ConnectionResetError, ConnectionAbortedError, BrokenPipeError)):
            return
        super().handle_error(request, client_address)


def percentile(values: list[float], quantile: float) -> float:
    ordered = sorted(values)
    if len(ordered) == 1:
        return ordered[0]
    at = (len(ordered) - 1) * quantile
    low = int(at)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (at - low)


def process_tree_stats(pid: int) -> tuple[float, int, int, int, int]:
    """Return cumulative CPU, tree RSS/private bytes, process count and threads."""
    try:
        root = psutil.Process(pid)
        processes = [root, *root.children(recursive=True)]
    except (psutil.NoSuchProcess, psutil.AccessDenied):
        return 0.0, 0, 0, 0, 0
    cpu = 0.0
    rss = 0
    private = 0
    alive = 0
    threads = 0
    for process in processes:
        try:
            cpu_times = process.cpu_times()
            memory = process.memory_info()
            cpu += cpu_times.user + cpu_times.system
            rss += memory.rss
            private += int(getattr(memory, "private", 0))
            alive += 1
            threads += process.num_threads()
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    return cpu, rss, private, alive, threads


def read_blood_reply(process: subprocess.Popen) -> tuple[str, str]:
    width, height, _flags, url_size, title_size, error_size = REPLY.unpack(
        read_exact(process.stdout, REPLY.size)
    )
    response_url = read_exact(process.stdout, url_size).decode("utf-8", "replace")
    title = read_exact(process.stdout, title_size).decode("utf-8", "replace")
    error = read_exact(process.stdout, error_size).decode("utf-8", "replace")
    if width and height:
        read_exact(process.stdout, width * height * 4)
    if error:
        raise RuntimeError(f"Blood page error: {error}")
    if (width, height) != (WIDTH, HEIGHT):
        raise RuntimeError(f"Blood rendered {width}x{height}, expected {WIDTH}x{HEIGHT}")
    return response_url, title


def blood_command(process: subprocess.Popen, op: int, url: str = "") -> tuple[str, str]:
    payload = url.encode("utf-8")
    process.stdin.write(REQUEST.pack(op, WIDTH, HEIGHT, DPI, CLICK_X, CLICK_Y, 0, len(payload)))
    process.stdin.write(payload)
    process.stdin.flush()
    return read_blood_reply(process)


def blood_task(process: subprocess.Popen, url: str) -> None:
    response_url, title = blood_command(process, 1, url)
    if response_url != url or title != "Blood local benchmark":
        raise RuntimeError(f"unexpected Blood navigation result: {response_url!r}, {title!r}")
    _response_url, title = blood_command(process, 2)
    if title != "Agent task complete":
        raise RuntimeError(f"Blood click did not update the page title: {title!r}")


def chrome_task(page, url: str) -> None:
    page.goto(url, wait_until="domcontentloaded")
    page.screenshot()
    page.get_by_role("button", name="run").click()
    page.wait_for_function("document.title === 'Agent task complete'")
    page.screenshot()


def sample_memory(pid: int, current: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    _cpu, rss, private, count, threads = process_tree_stats(pid)
    return max(current[0], rss), max(current[1], private), max(current[2], count), max(current[3], threads)


def execute_round(
    name: str,
    base_url: str,
    round_index: int,
    tasks: int,
    chrome_path: Path | None = None,
    playwright=None,
    worker_path: Path | None = None,
) -> dict:
    profile = tempfile.TemporaryDirectory(prefix="blood-agent-bench-") if chrome_path else None
    process = None
    browser = None
    page = None
    process_pid = None
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        launch_started = time.perf_counter()
        if chrome_path:
            process = subprocess.Popen(
                [
                    str(chrome_path),
                    "--headless=new",
                    "--remote-debugging-port=0",
                    "--remote-debugging-address=127.0.0.1",
                    f"--user-data-dir={profile.name}",
                    "--no-first-run",
                    "--no-default-browser-check",
                    "--disable-background-networking",
                    "--disable-component-update",
                    "--disable-extensions",
                    "--disable-sync",
                    "--disable-default-apps",
                    "about:blank",
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=creationflags,
            )
            process_pid = process.pid
            port_file = Path(profile.name) / "DevToolsActivePort"
            deadline = time.perf_counter() + 20
            while not port_file.exists():
                if process.poll() is not None:
                    raise RuntimeError(f"Chrome exited during startup with {process.returncode}")
                if time.perf_counter() >= deadline:
                    raise RuntimeError("Chrome did not publish its local DevTools port")
                time.sleep(0.01)
            port = int(port_file.read_text(encoding="ascii").splitlines()[0])
            browser = playwright.chromium.connect_over_cdp(f"http://127.0.0.1:{port}")
            context = browser.contexts[0]
            page = context.pages[0] if context.pages else context.new_page()
            page.set_viewport_size({"width": WIDTH, "height": HEIGHT})
            version = browser.version
        else:
            if worker_path is None:
                raise RuntimeError("Blood worker path is missing")
            process = subprocess.Popen(
                [str(worker_path), "__desktop_tab"],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                bufsize=0,
                creationflags=creationflags,
            )
            process_pid = process.pid
            version = name

        first_url = f"{base_url}/agent/{round_index}/first"
        first_task_started = time.perf_counter()
        if chrome_path:
            chrome_task(page, first_url)
        else:
            blood_task(process, first_url)
        first_task_ms = (time.perf_counter() - first_task_started) * 1000
        startup_to_first_task_ms = (time.perf_counter() - launch_started) * 1000

        initial = process_tree_stats(process_pid)
        peak = (initial[1], initial[2], initial[3], initial[4])
        latencies = []
        warm_start_cpu = initial[0]
        for task_index in range(tasks):
            url = f"{base_url}/agent/{round_index}/{task_index}"
            started = time.perf_counter()
            if chrome_path:
                chrome_task(page, url)
            else:
                blood_task(process, url)
            latencies.append((time.perf_counter() - started) * 1000)
            peak = sample_memory(process_pid, peak)
        final = process_tree_stats(process_pid)
        warm_cpu_seconds = max(0.0, final[0] - warm_start_cpu)
        task_wall_seconds = sum(latencies) / 1000
        return {
            "browser_version": version,
            "cold_start_to_first_task_ms": startup_to_first_task_ms,
            "first_task_action_ms": first_task_ms,
            "startup_browser_cpu_seconds": initial[0],
            "warm_tasks": tasks,
            "warm_task_wall_seconds": task_wall_seconds,
            "warm_tasks_per_second": tasks / task_wall_seconds,
            "warm_task_latency_ms_median": statistics.median(latencies),
            "warm_task_latency_ms_p95": percentile(latencies, 0.95),
            "warm_browser_cpu_seconds": warm_cpu_seconds,
            "warm_browser_cpu_percent_one_core": (warm_cpu_seconds / task_wall_seconds * 100) if task_wall_seconds else 0,
            "warm_browser_cpu_percent_machine": (warm_cpu_seconds / task_wall_seconds * 100 / (os.cpu_count() or 1)) if task_wall_seconds else 0,
            "peak_sampled_tree_working_set_mib": peak[0] / (1024 * 1024),
            "peak_sampled_tree_private_mib": peak[1] / (1024 * 1024),
            "peak_sampled_process_count": peak[2],
            "peak_sampled_thread_count": peak[3],
        }
    finally:
        if browser:
            try:
                browser.close()
            except Exception:
                pass
        if process:
            if process.poll() is None:
                process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=5)
        if profile:
            profile.cleanup()


def median_field(rounds: list[dict], field: str) -> float:
    return statistics.median(float(row[field]) for row in rounds)


def summarize(name: str, rounds: list[dict], executable_mib: float, version: str) -> dict:
    rates = [float(row["warm_tasks_per_second"]) for row in rounds]
    return {
        "version": version,
        "executable_mib": executable_mib,
        "rounds": rounds,
        "agent_tasks_total": sum(int(row["warm_tasks"]) for row in rounds),
        "pages_navigated_total": sum(int(row["warm_tasks"]) + 1 for row in rounds),
        "startup_browser_cpu_seconds_median": round(median_field(rounds, "startup_browser_cpu_seconds"), 4),
        "cold_start_to_first_task_ms_median": round(median_field(rounds, "cold_start_to_first_task_ms"), 3),
        "first_task_action_ms_median": round(median_field(rounds, "first_task_action_ms"), 3),
        "warm_tasks_per_second_median": round(statistics.median(rates), 3),
        "warm_tasks_per_second_range": [round(min(rates), 3), round(max(rates), 3)],
        "warm_pages_per_second_median": round(statistics.median(rates), 3),
        "warm_operations_per_second_median": round(statistics.median(rates) * 5, 3),
        "warm_task_latency_ms_median": round(median_field(rounds, "warm_task_latency_ms_median"), 3),
        "warm_task_latency_ms_p95_median": round(median_field(rounds, "warm_task_latency_ms_p95"), 3),
        "warm_browser_cpu_seconds_median": round(median_field(rounds, "warm_browser_cpu_seconds"), 4),
        "warm_browser_cpu_percent_one_core_median": round(median_field(rounds, "warm_browser_cpu_percent_one_core"), 2),
        "warm_browser_cpu_percent_machine_median": round(median_field(rounds, "warm_browser_cpu_percent_machine"), 2),
        "peak_sampled_tree_working_set_mib_median": round(median_field(rounds, "peak_sampled_tree_working_set_mib"), 3),
        "peak_sampled_tree_working_set_mib_max": round(max(float(row["peak_sampled_tree_working_set_mib"]) for row in rounds), 3),
        "peak_sampled_tree_private_mib_median": round(median_field(rounds, "peak_sampled_tree_private_mib"), 3),
        "peak_sampled_tree_process_count": max(int(row["peak_sampled_process_count"]) for row in rounds),
        "peak_sampled_tree_thread_count": max(int(row["peak_sampled_thread_count"]) for row in rounds),
    }


def main() -> int:
    import argparse
    import threading

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--tasks", type=int, default=50)
    parser.add_argument("--arch", choices=("both", "arm64", "x64"), default="both")
    args = parser.parse_args()
    if args.rounds < 1 or args.tasks < 1:
        parser.error("rounds and task count must be positive")

    root = Path(__file__).resolve().parents[2]
    blood_paths = {
        "Blood ARM64": root / "out" / "BloodBrowser-arm64.exe",
        "Blood x64 (emulated)": root / "out" / "BloodBrowser-x64.exe",
    }
    if args.arch != "both":
        selected = "Blood ARM64" if args.arch == "arm64" else "Blood x64 (emulated)"
        blood_paths = {selected: blood_paths[selected]}
    for path in blood_paths.values():
        if not path.is_file():
            parser.error(f"missing executable: {path}")
    if not CHROME.is_file():
        parser.error(f"native Google Chrome not found at {CHROME}")

    server = QuietLoopbackServer(("127.0.0.1", 0), PageHandler)
    server.daemon_threads = True
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()
    base_url = f"http://127.0.0.1:{server.server_port}"
    report = {
        "machine": {
            "os": "Windows 11 ARM64",
            "processor": "Snapdragon X Plus X1P42100 (8 logical processors)",
        },
        "workload": {
            "description": "Navigate to a fixed loopback page, click its run button, and verify its title changed.",
            "warm_tasks_per_round": args.tasks,
            "rounds": args.rounds,
            "warm_task_total_per_browser": args.rounds * args.tasks,
            "page_navigations_including_cold_first_task": args.rounds * (args.tasks + 1),
            "operations_per_task": 5,
            "viewport": f"{WIDTH}x{HEIGHT} at {DPI} DPI for Blood; same CSS viewport for Chrome",
            "network": "loopback only; no remote page requests",
            "cpu_scope": "browser process tree only; does not include Python or Playwright client CPU",
            "memory_scope": "sampled sum of process-tree working set and private bytes after each task",
            "thread_scope": "sampled sum of live threads across the measured process tree",
            "agent_speed_scope": "local browser action loop; excludes AI model inference and agent think time",
        },
        "browsers": {},
    }

    try:
        with sync_playwright() as playwright:
            chrome_rounds = [
                execute_round("Google Chrome ARM64", base_url, i, args.tasks, CHROME, playwright)
                for i in range(args.rounds)
            ]
            report["browsers"]["Google Chrome ARM64"] = summarize(
                "Google Chrome ARM64",
                chrome_rounds,
                CHROME.stat().st_size / (1024 * 1024),
                chrome_rounds[0]["browser_version"],
            )

        for label, executable in blood_paths.items():
            rounds = [
                execute_round(label, base_url, i, args.tasks, worker_path=executable)
                for i in range(args.rounds)
            ]
            report["browsers"][label] = summarize(
                label, rounds, executable.stat().st_size / (1024 * 1024), label
            )
    finally:
        server.shutdown()
        server.server_close()
        server_thread.join(timeout=2)

    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
