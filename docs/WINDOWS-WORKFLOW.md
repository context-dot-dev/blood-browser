# Windows workflow: native CLI + WSL CDP servers

This page is for Windows machines that need both the page commands and
Playwright/Puppeteer over CDP. The native Windows CLI (`install.ps1`) covers
HTML, text, Markdown, links, metadata, tables, `eval`, screenshots and PDFs.
`serve`, `serve --cdp`, `serve --webdriver`, `mcp`, `run` and `agent` are
disabled in the native Windows build; they run from the Linux binary inside
WSL 2 and Windows clients connect to `127.0.0.1` as usual. See
[WINDOWS.md](WINDOWS.md) for the underlying platform notes.

## Install

From an x64 PowerShell prompt in a checkout of this repository:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File packaging\windows\workflow\install-workflow.ps1
```

The script installs:

1. the native Windows CLI with `install.ps1 -AddToPath` (into
   `%LOCALAPPDATA%\Programs\Blood Browser`), and
2. the Linux binary in the default WSL 2 distribution via `install.sh`
   (`/usr/local/bin/blood-browser`), and
3. the WSL helper `/usr/local/bin/blood-cdp` used by the launchers.

Use `-Distro <name>` for a non-default WSL distribution, or `-SkipNative` /
`-SkipWsl` to install one half. Verify with `blood-browser doctor`,
`blood-browser html example.com`, and
`wsl.exe --exec /usr/local/bin/blood-browser version`.

`blood-browser` is added to the user PATH by `install.ps1`; open a new shell
(or use the full path) afterwards. On Windows the update notifier is already
disabled in the binary, and the launchers set
`BLOOD_BROWSER_NO_UPDATE_NOTIFIER=1` for the WSL side.

## Launchers

Copy `packaging\windows\workflow\*.ps1`, `*.cmd` and `blood-cdp.sh` into a
folder on PATH (the installer puts the helper in WSL). The scripts use only
`wsl.exe` and the helper, so they work from any directory.

```powershell
# Start a CDP server on 127.0.0.1:9222 (cold WSL boot can take 10-40 s)
powershell -NoProfile -ExecutionPolicy Bypass -File start-cdp.ps1 -Port 9222

# Check ports 9222-9227
powershell -NoProfile -ExecutionPolicy Bypass -File status-cdp.ps1

# Stop one port or all of them
powershell -NoProfile -ExecutionPolicy Bypass -File stop-cdp.ps1 -Port 9222
powershell -NoProfile -ExecutionPolicy Bypass -File stop-cdp.ps1 -All
```

`start-cdp.ps1` accepts `-Shared`, `-NoFirstPage`, `-UserDataDir`,
`-PageMemoryMb` and `-ExtraArgs`; they are passed through to
`blood-browser serve --cdp` (`--shared`, `--no-first-page`,
`--user-data-dir`, `--page-memory-mb`, etc.). The helper keeps logs in
`/var/log/blood-cdp/cdp-<port>.log` and pid files in `/run/blood-cdp` inside
WSL; `wsl.exe --exec /usr/local/bin/blood-cdp log 9222` prints the log.

Two wrappers make the two halves explicit:

- `blood.cmd ...` runs the native Windows CLI (`html`, `eval`, `screenshot`, ...).
- `blood-wsl.cmd ...` runs the Linux binary in WSL (`serve --cdp`, `mcp`, `run`, ...).

When calling the native CLI from Git Bash, pass Windows paths (`C:/...`); it
does not understand `/c/...` MSYS paths for `-o`.

## Playwright over CDP

Start the server, then connect from Node on Windows:

```js
import { chromium } from 'playwright-core';

const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const context = browser.contexts()[0];
const page = await context.newPage();
await page.goto('https://example.com/', { waitUntil: 'domcontentloaded' });
await page.fill('#name', 'Test');
const value = await page.inputValue('#name');
await page.screenshot({ path: 'shot.png' });
await page.close();
await browser.close();
```

The same script drives Chrome by replacing `connectOverCDP` with
`chromium.launch({ executablePath: ... })`. Pages load inside WSL, so
`127.0.0.1` in a page URL means WSL, not Windows; use a public URL, a
`data:` URL, or an address reachable from WSL.

## Measured on Windows 11 (8 cores, 32 GB RAM), 30 Dec 2026

Blood Browser 0.1.13 (native Windows CLI and WSL 2 Linux binary) against
Playwright-driven headless Chrome 159 on five real prospect contact pages.
Network latency and other load on the machine vary between runs; treat these
as indicative, not a lab benchmark.

| Platform | Blood DCL | Chrome DCL | Blood total (eval + screenshot) | Chrome total (launch + load + eval + screenshot) | Blood peak RSS | Chrome peak RSS | Form fields found |
|---|---:|---:|---:|---:|---:|---:|---|
| Contact Form 7 | 1.9 s | 5.3 s | 10.1 s | 27.3 s | 174 MB | 613 MB | 6 / 1 email |
| Elementor | 3.8 s | 6.8 s | 14.3 s | 14.8 s | 174 MB | 528 MB | 9 / 2 email |
| Houzez admin-ajax | 8.3 s | 12.2 s | 29.9 s | 35.8 s | 150 MB | 584 MB | 15 / 3 email |
| Next.js | 2.1 s | 14.8 s | 12.8 s | 44.8 s | 150 MB | 596 MB | 5 / 1 email |
| Wix | 1.7 s | 4.9 s | 5.3 s | 14.4 s | 99 MB | 456 MB | 6 / 1 email |

- Every page: the same form field counts were found by both engines and all
  screenshots succeeded.
- Blood CLI numbers are fresh-process calls (`html --wait-until
  domcontentloaded`, `eval`, `screenshot`), so "total" reloads the page three
  times; Chrome reuses one loaded page. Even so, Blood was faster overall on
  four of five pages and used 3-6x less memory.
- Over CDP (`serve --cdp` on WSL, driven by the same Playwright script),
  Blood DCL was 1.1-10.2 s, total 2.8-13.6 s, and the six idle servers plus
  six concurrent pages peaked at 271 MB RSS across all processes.

### 20-page crawl

20 recent contact URLs (`blood-browser html --urls-file`, `-j 8`):

| Run | Wall time | Pages saved | Peak RSS |
|---|---:|---:|---:|
| `blood-browser html` (default `settled`) | 101.9 s | 19/20 | 195 MB |
| `blood-browser html --wait-until load` | 91.4 s | 19/20 | 194 MB |
| `blood-browser links` (default `settled`) | 101.0 s | 19/20 | 197 MB |
| Playwright headless Chrome, one browser, 4 tabs | 47.2 s | 19/20 | 1193 MB |

The one failure in every run was a domain that no longer resolves
(`dns_failed` / `ERR_NAME_NOT_RESOLVED`), not a browser failure. On Windows
the CLI uses the system DNS resolver and a slow lookup can block its I/O
thread, so the native batch crawl was not faster than Chrome here even though
it used about 6x less memory. For parallel crawls where wall time matters,
prefer the WSL CDP server (Unix worker support) or run several native CLI
processes.

### Concurrency

Six `serve --cdp` instances on ports 9222-9227 started in 6.7 s once WSL was
warm. Six parallel Playwright sessions (each filling a form, clicking, reading
the confirmation and taking a screenshot on a local test page) completed in
0.6-1.1 s per round, 6/6 ok over three rounds. With six pages held open, the
WSL processes (six servers + page workers) peaked at 271 MB total RSS and
20 MB for a single process.

## Per-platform notes

- **WordPress Contact Form 7, Elementor, Houzez admin-ajax**: all fields and
  submit buttons appear in the DOM; screenshots and `eval` work. These are the
  safest candidates for Blood.
- **Next.js / React controlled forms**: fields are found, but React controlled
  inputs depend on real input events. Playwright-over-CDP sends them, so
  `fill()` works; re-test each new site before switching.
- **Wix**: fields are found in the DOM and screenshots work; Wix's JS-heavy
  hydration and CAPTCHA behavior are the same as in Chrome. Treat as
  experimental and keep Chrome as fallback.

## Recommended use

- **Research crawls, link/metadata extraction, prep verification, screenshots**:
  Blood Browser. Use the native CLI for single pages and the WSL CDP server
  for parallel work.
- **Send harnesses (fill -> click -> read confirmation)**: Blood over CDP
  works on the local harness pattern and on the five tested platforms, but
  because it has no Chrome extension/DevTools surface and a different JS
  engine, roll it out gradually: run a batch in Blood, verify the confirmation
  text, and fall back to Chrome when a site behaves differently.
- **Fallback to Chrome** when:
  - a site needs a headed browser, CAPTCHA solving, or manual interaction
    (Blood is headless only);
  - a page needs Chrome-only features (extensions, CDP domains Blood does not
    implement, downloads, PDF quirks);
  - the native CLI reports `dns_failed` or the page returns a different DOM
    than Chrome (compare form field counts first);
  - WSL is unavailable or cannot be started;
  - the script depends on Playwright features that fail over
    `connectOverCDP` (for example persistent contexts, service workers or
    browser extensions).

## Cold-start and PATH notes

- WSL 2 shuts down when the last Linux process exits; the next
  `start-cdp.ps1` or `wsl.exe` call pays a cold boot (tens of seconds on a
  busy machine). Keep one server running while a batch works, or start all
  needed ports in one call.
- The WSL distribution must have a working DNS resolver and CA roots for
  HTTPS pages. The official WSL install has both; a fresh `blood-browser
  doctor` inside WSL should show the trusted root count.
- The Windows binary and the WSL binary are both version 0.1.13 and report
  `Chrome/151.0.0.0` in `/json/version`; clients detect them as Chromium.
