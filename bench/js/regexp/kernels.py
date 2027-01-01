"""User instructions and cycles of one call of a tiergap kernel in the real browser: a page load that prepares the kernel
and calls it N times minus one that only prepares it. Needs the fixtures of bench/js/tiergap/README.md.

    python3 bench/js/regexp/kernels.py 10 search_regex,search_includes,search_loop main=/tmp/main/bin/blood-browser new=...
"""
import functools
import http.server
import re
import subprocess
import sys
import threading
from pathlib import Path

root = Path(__file__).resolve().parents[1]
n, kernels, browsers = int(sys.argv[1]), sys.argv[2].split(','), [x.split('=', 1) for x in sys.argv[3:]]
scripts = ['fixtures/' + x for x in ('richards.js', 'deltablue.js', 'react.js', 'react-dom.js')] + ['tiergap/kernels.js']
html = ('<!doctype html><meta charset="utf-8"><body><div id="app"></div>' + ''.join(f'<script src="/{x}"></script>' for x in scripts) + '</body>').encode()


class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path != '/':
            return super().do_GET()
        self.send_response(200)
        self.send_header('content-type', 'text/html')
        self.end_headers()
        self.wfile.write(html)

    def log_message(self, *args):
        pass


server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Handler, directory=str(root)))
threading.Thread(target=server.serve_forever, daemon=True).start()


def run(browser, kernel, times):
    script = f"__tg.prepare('{kernel}');" + (f"String(__tg.once('{kernel}',{times})[1])" if times else "'0'")
    done = subprocess.run(['perf', 'stat', '-x,', '-e', 'instructions:u,cycles:u', '--', browser, 'eval', f'http://127.0.0.1:{server.server_port}/',
                           '--wait-until', 'load', '--script', script], capture_output=True, text=True)
    counts = [l.split(',')[0] for l in done.stderr.splitlines() if ',instructions' in l or ',cycles' in l]
    # perf counts a page that failed to load or a script that threw as well as any other.
    answer = done.stdout.strip().strip('"')
    if done.returncode or len(counts) != 2 or not all(c.isdigit() for c in counts) or not re.fullmatch(r'-?\d+', answer):
        raise SystemExit(f'{browser}: {kernel} {times} times ended with {done.returncode}\n{done.stdout[-300:]}{done.stderr[-500:]}')
    return [int(c) for c in counts], answer


for kernel in kernels:
    sums, rows = set(), []
    for label, browser in browsers:
        full, empty = [run(browser, kernel, n) for _ in range(3)], [run(browser, kernel, 0) for _ in range(3)]
        sums |= {x for _, x in full}
        rows.append([(min(x[0][i] for x in full) - min(x[0][i] for x in empty)) / n / 1e6 for i in (0, 1)])
    if len(sums) != 1:
        raise SystemExit(f'{kernel}: the browsers compute {sorted(sums)}')
    print(kernel, *(f'| {l}: {r[0]:.2f} M instructions {r[1]:.1f} M cycles ({r[0] / rows[0][0]:.3f}, {r[1] / rows[0][1]:.3f})' for (l, _), r in zip(browsers, rows)),
          '| checksum', *sums, flush=True)
