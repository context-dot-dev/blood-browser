# Conformance

How Blood Browser does on public, upstream test suites. All numbers are from
one complete run of version 0.1.1. Nothing was retried or left out after the
fact, and no upstream test or expectation was changed. These are pass rates of
whole suites, not a feature-support score: don't combine them across suites.

## Language and web platform

| Suite | Passed / run | Rate |
|---|---:|---:|
| WPT testharness.js files | 15,151 / 21,686 | 69.9% |
| WPT reftests | 17,727 / 27,375 | 64.8% |
| WPT crash tests | 1,682 / 1,682 | 100% |
| test262, every variant | 99,224 / 103,970 | 95.4% |

web-platform-tests pinned at `38815ba225`, run with the suite's own manifest and
server (wptserve). A testharness.js file passes only if the harness reports OK
and every subtest passes; crashes, errors and timeouts stay in the denominator.
A reftest compares two renders by Blood Browser itself, never a screenshot
against Chrome. Not counted: files that need testdriver, tentative tests,
directories that `tests/lab/wpt.json` skips (each with its reason) and tests
that need an HTTP/3 server.

Chrome doesn't reach 100% on this selection either: on samples of a few hundred
files it passed about 85% of testharness.js files and 85% of reftests, because
some tests want features it lacks or a test driver's settings.

test262 pinned at `3bdf15a6e251c469fea90cc613486b84272785a7`, all six trees,
nothing skipped. Strict and non-strict variants count separately.

## Browser control

The clients' own test suites, each run once in full against Blood Browser and,
on the same machine just before it, against Chrome 151 as the control. The
denominator is the tests that Chrome passed; the numerator is those that both
passed.

| Suite | Both / Chrome | % |
|---|---:|---:|
| Playwright page, launch | 2608/2615 | 99.73 |
| Playwright page, over CDP | 2599/2606 | 99.73 |
| Playwright library, launch | 2557/2629 | 97.26 |
| Playwright library, over CDP | 2515/2596 | 96.88 |
| Playwright for Python, sync | 3785/3851 | 98.29 |
| Playwright for Python, async | 3894/3958 | 98.38 |
| Puppeteer, over CDP | 1570/1611 | 97.45 |
| Puppeteer, over our BiDi | 1277/1414 | 90.31 |
| Puppeteer, BiDi through Chromium's mapper | 1308/1414 | 92.50 |
| Selenium | 721/746 | 96.65 |
| Selenium, BiDi | 878/904 | 97.12 |
| WPT WebDriver classic | 3553/3658 | 97.13 |
| WPT WebDriver BiDi | 5901/5933 | 99.46 |
| WPT WebDriver interop | 24/24 | 100.00 |
| chromedp | 105/118 | 88.98 |

Every verdict of this run, by upstream test ID, is in
[tests/suites/history](../tests/suites/history).

## Reproduce

- **web-platform-tests**: `tests/run wpt --bin BIN`. See
  [tests/lab/README.md](../tests/lab/README.md) for selection, sharding and
  exclusions.
- **test262**: `tests/test262/full.sh OUT_DIR` with a fresh output directory.
  Known failures are grouped in [tests/test262/FAILURES.md](../tests/test262/FAILURES.md).
- **Browser control**: `tests/suites/run SUITE --browser BIN` runs one client
  suite against Chrome and then Blood Browser;
  [tests/suites/matrix.py](../tests/suites/matrix.py) runs them all. Setup,
  pinned client versions and sharding are in
  [tests/suites/README.md](../tests/suites/README.md). Use a disposable
  machine: these are third-party test programs.
