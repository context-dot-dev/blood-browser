# Blood Browser for Windows

Extract the archive and open **BloodBrowser.exe**. Choose ARM64 for Windows on Arm, or x64 for 64-bit Intel and AMD PCs with AVX2. The window, tab workers, JavaScript VM and page renderer are in one native executable. No extra runtime or local server is required.

This is an experimental desktop build. Use trusted pages only. Blood is pre-alpha, has not had a security audit and does not provide a browser sandbox. Avoid sensitive accounts and secrets. See the repository's [security guidance](https://github.com/context-dot-dev/blood-browser/blob/main/SECURITY.md).

## Browse

Enter an HTTP or HTTPS URL or a hostname. Search terms go to DuckDuckGo. You can also pass a URL on the command line. The home button shows the local new-tab page. Forward returns to the open page. The menu lists every tab, including tabs outside the visible strip.

| Shortcut | Action |
| --- | --- |
| Ctrl+L or F6 | Focus the address bar |
| Ctrl+T / Ctrl+W | Open / close a tab |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab |
| Ctrl+1 through Ctrl+8, Ctrl+9 | Switch to a tab, or the last tab |
| Ctrl+Shift+T | Reopen the last closed address |
| Alt+Left / Alt+Right | Back / forward |
| Alt+Home | Show the start page |
| Ctrl+R or F5 | Reload |
| Ctrl+Plus / Ctrl+Minus / Ctrl+0 | Zoom in, zoom out, reset |

Tabs have separate in-memory sessions. Closing a tab discards its state. A reopened address starts a fresh page. The desktop UI currently handles primary clicks, keyboard entry, paste, hover and vertical wheel scrolling. It has no persistent profile, download manager, file picker, popup UI or media playback. Some websites have layout and compatibility problems. The project tracks these in [Support](https://github.com/context-dot-dev/blood-browser/blob/main/docs/SUPPORT.md).

## Build from the repository root

Use Windows 11, 64-bit Python 3.11 or newer and Git for Windows. Allow substantial RAM and pagefile space for the Blood compiler. The build downloads the pinned Blood 0.0.21 and LLVM-MinGW tools into `out`, checks their archive hashes, and fetches the dependencies in `package.lock`. The compiler runs as an x64 build tool on both hosts.

```powershell
python apps/windows/build.py --arch both
```

Use `--arch arm64` or `--arch x64` for a single target. The outputs are `out/BloodBrowser-<arch>.exe` and a ZIP containing the same executable with notices. Use `--link-only` for window-only changes after a build. Rebuild normally after changing Blood code.

For an offline check, run the executable with `--check-desktop`. It creates a hidden window, paints two local documents, checks typing and JavaScript, switches tabs and checks the address bar and retained page state. A zero exit code means the checks passed. PowerShell normally returns immediately for GUI programs, so wait for the process explicitly.

```powershell
$check = Start-Process -FilePath .\out\BloodBrowser-arm64.exe -ArgumentList '--check-desktop' -WindowStyle Hidden -Wait -PassThru
if ($check.ExitCode -ne 0) { throw "Desktop check failed at step $($check.ExitCode)" }
```

## Measure on Windows

Run the local benchmark from the repository root after both executables have been built:

```powershell
python apps/windows/benchmark_local.py --rounds 10 --pages 100 --check-rounds 10
```

It serves one fixed page on loopback, measures worker startup to first render and sequential warm navigations, and repeats the hidden desktop check. It reports executable size and the worker's peak working set when `psutil` is installed. On Windows on Arm, the x64 results are under Windows emulation. This is a local desktop workload and is not directly comparable to the Linux headless results in the main benchmark table.

For a browser-agent style comparison with native ARM64 Chrome, run:

```powershell
python apps/windows/benchmark_agents.py --rounds 3 --tasks 50
```

The benchmark requires the Python `psutil` and `playwright` packages and native ARM64 Google Chrome. The run makes 150 warm visits to unique loopback URLs per browser. Each task navigates, captures the page, clicks a button, captures again and verifies the title. The report includes cold start, task and operation throughput, latency, browser-tree CPU, sampled working set and private bytes, process count and thread count. It excludes AI model inference. Chrome uses Playwright over CDP; Blood uses its tab-worker pipe, so task throughput includes different automation bridges. Chrome memory covers its full process tree; Blood memory covers the tab worker and excludes the desktop shell. The raw sample report is in [benchmark-results](benchmark-results/agent-run-windows-arm64.json).

### Sample run

One run on Windows 11 ARM64, Snapdragon X Plus X1P42100, 8 logical processors; native headless Chrome 159.0.8154.113. The local task loop above ran for three rounds of 50 warm tasks per browser. This snapshot used Blood binaries built at `bca333e`, before the branch was rebased onto the newer upstream JavaScript/JIT changes; rerun the command to measure a build from the current source.

| Browser | Tasks/s (range) | Latency median / p95 | CPU seconds / 50 tasks | Peak working set / private bytes | Peak processes / threads |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chrome ARM64 | 4.58 (4.56–4.59) | 219 / 235 ms | 6.27 | 722 / 402 MiB | 11 / 215 |
| Blood ARM64 | 208.46 (203.31–211.37) | 4.74 / 5.45 ms | 0.203 | 27.7 / 15.4 MiB | 1 / 7 |
| Blood x64 under emulation | 106.10 (102.51–109.28) | 9.49 / 9.82 ms | 0.438 | 34.4 / 25.0 MiB | 1 / 8 |

These figures describe one synthetic, loopback-only task loop, not general web performance. Chrome includes its full process tree; Blood includes its tab worker and omits the desktop shell. The differing automation bridges are part of task time, so the throughput rows do not isolate rendering-engine speed.

The desktop entry point is `pkg/desktop/main.blood`. It dispatches the window, private tab workers and the Windows system certificate helper. The window in `apps/windows/browser.cpp` starts the same executable for each live tab and uses inherited anonymous pipes. One background thread per tab transfers commands and rendered frames. The worker keeps a Blood `web.Page` alive, pumps pending events and paints through the project's rasterizer. Win32 displays the returned pixels. A separate process limits the effect of a crash, with no security isolation guarantee.
