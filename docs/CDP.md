# DevTools protocol

`blood-browser --remote-debugging-port=9222` (or `serve --cdp --port 9222`) speaks enough of the Chrome DevTools Protocol for unmodified Puppeteer and Playwright.

```js
await puppeteer.connect({ browserURL: 'http://127.0.0.1:9222' })
await puppeteer.launch({ executablePath: '/path/to/blood-browser' })
await chromium.connectOverCDP('http://127.0.0.1:9222')
await chromium.launch({ executablePath: '/path/to/blood-browser' })
```

It connects by the bare `ws://` address, by HTTP discovery, by the full browser address, and by launch over a port or a pipe (`node tests/cdp/connect.mjs PATH` checks each). It listens on 127.0.0.1 unless `--host` says otherwise, and then it wants `--token` or `BLOOD_BROWSER_TOKEN`. It refuses browsers (`Origin`) and rebound host names. With `--remote-debugging-pipe` it opens no port, except when `--remote-debugging-port` is given too. Chrome's flags are accepted; the ones that mean something here are `--remote-debugging-port`, `--remote-debugging-pipe`, `--window-size`, `--user-agent`, `--lang`, `--proxy-server`, `--proxy-bypass-list`, `--ignore-certificate-errors`, `--user-data-dir` (`DevToolsActivePort`, and the default context's persistent cookies and `localStorage`), `--no-startup-window` and `--disable-frame-rate-limit`.

The default profile snapshot holds up to 4,096 nonempty localStorage origins and 64 MiB of JSON in total, including persistent cookies. If either limit is exceeded, the browser reports the error on stderr and leaves the previous snapshot intact. These limits are separate from each origin’s localStorage quota.

Pages get 60 frames a second, as on a screen. Tests that wait for frames, like Playwright before each click, can start the browser with `--disable-frame-rate-limit`: `requestAnimationFrame` callbacks, animations and observers then run up to 1000 times a second, each still in a whole frame with its own time stamp. Animations take as long as before. A page that animates all the time uses more CPU.

## DOM snapshots

`DOMSnapshot.captureSnapshot` takes a required `computedStyles` array. Pass
`[]` to skip CSS values. The command works without calling
`DOMSnapshot.enable`. Both `enable` and `disable` return an empty object.

```js
const { documents, strings } = await session.send('DOMSnapshot.captureSnapshot', {
  computedStyles: ['display', 'color'],
  includePaintOrder: true,
  includeDOMRects: true
})
```

The first document belongs to the target. Follow
`nodes.contentDocumentIndex` to child frames. Open and closed shadow trees
are flattened, including slot assignments. A live frame whose owner has
no matching slot still appears in `documents` without an owner row.
Its DOM is available and its layout has just a zero-sized document row.
All documents share the string table. A string index of `-1` means an
empty value, including an image with no current source. Document language
comes from Content-Language metadata.

Styles use the resolved values returned by `getComputedStyle`. Layout
bounds are in document coordinates. Paint order numbers a layer before
its children, including negative z-index layers. Boxes in the same
layer share an index.

Use `textBoxes.start` and `length` to slice the original text node's
`nodeValue` in UTF-16 code units. Ranges skip collapsed whitespace.
`layout.text` includes CSS case changes and can have a different length.
For example, an uppercase `ß` occupies one source unit even when it
renders as `SS`. If a line break splits an expansion, both fragments
refer to the same source character. Blood keeps `::first-letter` and
the rest of the text under one layout row with their original offsets.
Chromium can count the expanded glyphs in a box length and report the
first letter separately under a pseudo-element.

The experimental `includeBlendedBackgroundColors` and
`includeTextColorOpacities` options
estimate solid backgrounds and opacity along the box ancestry. They omit
overlapping siblings, images and filters. The pseudo-element and script
origin columns are empty. Snapshots can contain private form values.

## PDF headers and footers

`Page.printToPDF` ignores the HTML in `headerTemplate` and `footerTemplate`. With `displayHeaderFooter: true`, Blood Browser uses the document title and page numbers instead, if the margins are large enough.

For custom text and page counters, set `displayHeaderFooter` to `false` and use CSS margin boxes. This Puppeteer example leaves the header blank and prints `Page 1 of 1` at the bottom right:

```js
await page.setContent(`<!doctype html>
  <title>Doc Title</title>
  <style>
    @page {
      size: Letter;
      margin: .5in .5in .6in;
      @bottom-right {
        content: "Page " counter(page) " of " counter(pages);
        font-size: 9px;
      }
    }
  </style>
  <h1>Hello</h1>`);
const pdf = await page.pdf({
  format: 'Letter',
  displayHeaderFooter: false,
  preferCSSPageSize: true,
});
```

## How it works

```
client ── WebSocket or pipe ── front process ── socket pair ── page process (one live group)
```

- **The front process** (`pkg/app/cdp_front.blood`, `cdp_target.blood`) answers `Browser`, `Target` and everything about cookies, and passes other messages on as they came. It holds each context's cookies and `localStorage` and gives changes to its other pages.
- **A page process** (`cdp_page.blood`) runs one browsing context group at a time. Commands arrive on the same channel as network events, so scripts, network and commands take turns on one thread. After each, `settle` tells clients what changed: requests, frames, contexts, console calls, then load states.
- **Traffic** is seen through `net.Tap`, which records requests and answers in order and can hold a request or its response (`Fetch`). [Synchronous waits](#what-differs-from-chrome) can release or fail held requests to keep a page moving.
- **Engine hooks** are in `pkg/engine/web/inspect.blood` (heaps, console, exceptions, bindings, dialogs) and `user_input.blood` (single steps of mouse, keys and touch).
- A page that traps or hangs takes nothing else with it. Its sessions get `Inspector.targetCrashed`, then detach. Closing the last target detaches the process immediately. An unresponsive process is killed, not reused.

## CDP page memory

If Playwright reports `RangeError: Page memory limit exceeded`, you can
give each CDP page a larger budget. For example, start the server with:

```sh
blood-browser serve --cdp --port 9222 --page-memory-mb=1536
```

Connect with `chromium.connectOverCDP('http://127.0.0.1:9222')` instead
of launching another browser. CDP launchers also accept this flag with
`--remote-debugging-port` or `--remote-debugging-pipe`, including via
Playwright's `args: ['--page-memory-mb=256']`.

The default is 768 MiB per page and the range is 256–1536 MiB. The
conservative 256 MiB floor leaves headroom above the runtime's 32 MiB
memory pressure hysteresis. Lower budgets are useful for small pages on
constrained hosts; memory-heavy pages may fail earlier with the same
`RangeError`. This is a per-page runtime budget, not a total browser memory
cap. Allow for all the pages open at once. The render pool's `--memory-mb`
setting does not change this limit.

## Page script budget

By default, a page script or timer callback can run for up to 5000 ms.
If a large bundle runs out of time before the page mounts, set
`--settle-ms` when starting the browser, for example:

```sh
blood-browser serve --cdp --settle-ms=12000
```

The same flag works with `--remote-debugging-port` and
`--remote-debugging-pipe`. The range is 1 to 3600000 ms. It is an
upper bound, not a delay. A larger value also lets runaway scripts
occupy the page for longer. It does not extend a client timeout or
guarantee that a terminated script can run its `finally` block.

## Page process lifetime

By default CDP and WebDriver may sequentially reuse an automation process.
Pass `--process-per-page` to the browser or driver (including `serve --cdp`,
`serve --webdriver` and launch via port or pipe) to disable both reuse and
the experimental fork launcher. Reachable popups still share the opener's
group. Multiple live groups never share a worker.

The pool holds at most two workers, including those still cleaning up.
At startup, before serving clients, the front launches one unused worker
alongside any initial target. It can accept its first open while it prepares
its offline HTML Window image. Each assignment gets its own private copy,
not a reset of the last client's realm. There is no synchronous wait for
warmup and no background replenishment of an expired spare. The opt-out
also skips this preparation.

The front waits on socket readiness, not a sleep: it may queue a new
target for up to 8 ms while the previous group cleans up, then starts
a fresh worker if needed. No new target state is sent to a retiring
process. A private, generation-specific acknowledgement is valid only
after the old page, input channels and network state are destroyed.
A process that misses the 200 ms cleanup deadline, crashes, returns
unexpected bytes, fails a command or request, hits a script limit or
fails the clean-baseline checks is discarded. So are processes after
64 pages, above 48 MiB idle RSS or above 96 MiB peak RSS. Unused workers
expire after 10 s; a drained private service or driver uses a short grace.
The OS may retain allocator pages; this is not a memory wipe. See the
[process decision](ARCHITECTURE.md#pages-popups-and-processes).

To stress reuse on Linux: `timeout 300 node tests/cdp/reuse.mjs BIN 256 17`.
The last two arguments are the number of fresh contexts and a deterministic
fuzz seed. This also checks alternating existing contexts on one PID,
replacement and the opt-out. For split headers, large commands and the
dialog-to-retirement write barrier run `python3 tests/cdp/page-wire.py BIN` on Linux.

### Long-lived pages

Blood keeps [DOM nodes](../pkg/dom/dom.blood) in an arena for the life of
the document. Replacing a table with `innerHTML` over and over can hit the
page memory limit even if the table stays the same size. Removing nodes
or dropping JavaScript references doesn't free their slots.

If batches are independent, give each one a fresh page. For example, with
a Playwright browser context called `context`:

```js
for (const batch of batches) {
  const page = await context.newPage()
  try {
    await processBatch(page, batch)
  } finally {
    await page.close()
  }
}
```

Closing the page discards its DOM and in-page JavaScript state. This
doesn't help a single batch that already exceeds the limit.

## Files

All in `pkg/app` unless a path is given.

| File | What |
|---|---|
| `cdp_cli` | Chrome's flags and `serve --cdp` |
| `cdp_front`, `cdp_ws`, `cdp_json` | Listener, HTTP discovery, WebSocket, pipe, frames between the processes |
| `cdp_session` | Attach, auto-attach, filters, holding new targets |
| `cdp_target` | Targets, contexts, `Browser`, `Target` |
| `cdp_storage`, `cdp_cookies` | What a context's pages share |
| `cdp_pool`, `cdp_cycle` | Worker handoff, lifetime and teardown |
| `cdp_page` | The page process: its loop and `settle` |
| `cdp_nav` | Navigation, history, load states |
| `cdp_frames` | Frames and worlds |
| `cdp_net` | `Network` |
| `cdp_fetch`, `cdp_download`, `cdp_upload` | `Fetch`, credentials, files in and out |
| `cdp_runtime`, `cdp_objects` | `Runtime` and remote objects |
| `cdp_axtree`, `cdp_heap`, `cdp_coverage`, `cdp_screencast` | The accessibility tree, heap queries and snapshots, coverage, screencasts |
| `cdp_dom`, `cdp_input`, `cdp_a11y`, `cdp_emulation`, `cdp_capture`, `cdp_commands` | The domains of those names; `Page` and the small domains in the last |
| `pkg/net/tap.blood` | The view of a page's traffic |
| `pkg/engine/web/inspect.blood`, `user_input.blood` | Hooks in the engine |

Rules that keep it whole: a command's function answers `Some(json)`, or `None` when the answer comes later through `Cdp.answer`. Events go out with `Cdp.emit`. Code that runs in a page's heap sits between `Page.open_heap` and `Page.close_heap`. A page process never writes files or opens sockets: it asks the front process with `Cdp.tell_front`.

## What differs from Chrome

- **Isolated worlds** have their own globals, built-ins and wrappers over the same document, as in Chrome ([how](../pkg/engine/web/dom_world.blood)). One is made when something first runs in it. At most 63 per frame. An object without a prototype passes between worlds as it is; everything else is translated or copied.
- `Fetch` can pause before sending and before delivery to a consumer. Read the
  body with `Fetch.getResponseBody` or `Fetch.takeResponseBodyAsStream` and
  sequential `IO.read`. After taking a stream, fulfill or fail the request.
  Unreleased responses have a shared 128 MiB body limit. Server Basic
  authentication includes fetch and XHR. Basic proxy challenges are
  separate from server auth. Redirect hops and generated OPTIONS requests
  can pause too; even a mocked preflight must pass CORS before the actual
  request is sent. Rule-based shaping delays delivery rather than limiting
  bandwidth on the socket itself.
- By default, if a synchronous wait in a script or layout goes 500 ms
  without an event, the browser sends all requests held before dispatch.
  Pass `--strict-request-interception` to `serve --cdp` or a CDP launcher
  (`--remote-debugging-pipe` or `--remote-debugging-port`) to fail those
  requests with `net::ERR_TIMED_OUT` without sending them. This includes
  requests whose `Fetch` patterns have yet to be checked. The switch does
  not enable interception or put a time limit on normal `Fetch` pauses.
- Navigating with `Page.navigate` to a download gives `net::ERR_ABORTED` and
  `isDownload:true`. Use `Browser.setDownloadBehavior` to accept, choose a
  directory and enable progress events. Only the front process creates
  files, exclusively, on completion; a canceled transfer leaves no new file.
- **Popups** with an opener are targets of their own in their opener's process, up to 20 to a process; others get a process each ([why](ARCHITECTURE.md#pages-popups-and-processes)). A popup can block on a synchronous dialog while its opener is still executing. The page then announces the target immediately, answers its initial frame-tree query and queues session settings. An auto-attached client that enables Page before releasing the target can answer the dialog. Heap commands wait until the dialog closes.
- **Workers** are targets: dedicated ones attach under the page's session or the worker's that made them, shared ones under the browser's. They accept `Runtime`, `Network`, `Fetch` and `Log`.
- `HeapProfiler.collectGarbage` collects the live frame heaps. `takeHeapSnapshot` writes objects and the properties between them, without closures' variables, strings or retained sizes. Any unknown method answers `-32601`, as in Chrome.
- **The accessibility tree** has Chrome's nodes, properties and ignored parts (`node tests/cdp/axtree.mjs PATH`). It leaves out the insides of media elements and of date and colour inputs.
- **Tracing** filters the categories reported by `Tracing.getCategories` with
  `categories` or `traceConfig.includedCategories` and `excludedCategories`.
  Screenshots require an explicit disabled-by-default category. Streamed JSON
  records the requested filters in `metadata["trace-config"]`, including
  patterns that matched no supported category.
- **Coverage** of scripts is by function. After setup, send `Profiler.enable` and `Profiler.startPreciseCoverage`. Call `Profiler.takePreciseCoverage` after each test on the same page. Each take starts a fresh interval for that session. A call to a previously compiled function counts again. Filter for ranges with `count: 1` and use the script URL and UTF-16 offsets to identify the source. Counts are boolean, even for repeated calls. Take the final result before `Profiler.stopPreciseCoverage`. Only scripts of live documents visible to the session are reported. `Profiler.getBestEffortCoverage` uses compilation over the script's lifetime and leaves intervals intact. Coverage of styles is by rule, with the conditions around used ones.
- **A page that crashes** stays a target until somebody closes it. Its commands fail with `Target crashed`. It can't be navigated back to life.
- **Files, frames and policies**: every `file:` address is an origin of its own for style sheets. Natives given a node of another frame run in that frame, but a node can't be moved from one frame's document to another's: that throws. The Content Security Policy is enforced ([how](../pkg/engine/web/csp.blood)) unless `Page.setBypassCSP` is on; reports aren't sent, and Trusted Types and `upgrade-insecure-requests` do nothing.
- **Virtual time** for a loaded page with mocked I/O: send `Emulation.setVirtualTimePolicy`
  with `{"policy":"pause"}`, then `{"policy":"advance","budget":299}` and
  `{"policy":"advance","budget":1}`. Each advance runs timers and frames through
  the inclusive boundary, emits `Emulation.virtualTimeBudgetExpired` to the caller
  and leaves the clock paused. Listen before sending the command. Budgets range
  from 1 ns to 600,000 ms. A two-second real-time watchdog fails a runaway
  advance without an expiry event. The clock belongs to the document. Network
  replies, workers, navigation and other policy options are outside this mode. A
  paused page refuses `window.open`: popup windows share the scheduler, and this
  avoids freezing unrelated windows without an independent clock.
- **Screenshots** in WebP are lossless; a `quality` below 100 only coarsens colours.
- **Refused with an error**: vision deficiencies, automatic dark mode, sensors, idle state, page scales other than 1, pausing in the debugger.
- **Missing**: targets for cross-site frames (they stay in the page's target), prerendering, DevTools windows, installed web apps, WebMCP, WebRTC, WebTransport.
- `Browser.getVersion` says `Chrome/151` because both libraries read a version there. The `User-Agent` stays the engine's own.

## Restrict network origins

Pass `--allow-origin=https://shop.example` at launch or with `serve --cdp`.
Repeat the flag for each HTTP, HTTPS, WS or WSS origin the pages may contact
(up to 128). The scheme, host and port must match, including on redirects.
For example, a page that opens a WebSocket also needs
`--allow-origin=wss://shop.example`. Omit the flag to leave origins unrestricted.

The same [origin rules as MCP](MCP.md#trust-boundaries-and-limits) apply.
The list applies to page traffic. It leaves access to private networks,
local files and the DevTools listener unchanged. To block specific methods
or resource types on an allowed origin, add [request rules](#blocking-requests-at-startup).

## Blocking requests at startup

Pass `--block-request=HOST,METHOD,TYPE` to `serve --cdp`, `serve --webdriver`
or a browser launched over a pipe or port. For example, `--block-request='shop.example,POST,fetch'`
blocks Fetch POST requests to `shop.example` and its subdomains. Fetch GET
requests and XMLHttpRequest POST requests still work. To block WebSockets
as well, add `--block-request='*,*,websocket'`.

Use `=` between the switch and the rule, as with `--host-resolver-rules`.
All three fields are required. Use `*` for any field. Names are case-insensitive.

- The host is a hostname or IP address without a scheme, port or path.
- Methods are `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` and `OPTIONS`.
  The wildcard also matches custom methods.
- Types are `document`, `frame`, `script`, `style`, `image`, `font`, `media`,
  `fetch`, `xhr`, `worker`, `websocket` and `other`.

A request is blocked when all three fields of any one rule match. The
browser checks each redirect with the new host and method, checks CORS
preflights as `OPTIONS` and treats WebSocket handshakes as `GET`. Up to
128 rules apply across contexts for the life of the process. By default
there are no rules. These filters grant no access to private addresses.

Run `node tests/cdp/block-request.mjs PATH` to compare the requests received
by local servers with and without the rules.

## Tests

`tests/cdp` holds scripts for Puppeteer, Playwright and the raw protocol. They state what Chrome does and run against both browsers.

```sh
cd tests/cdp && PUPPETEER_SKIP_DOWNLOAD=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci
node run.mjs --browser chrome                        # check the expectations
node popup-dialog.mjs ../../out/blood-browser
node frame-context.mjs ../../out/blood-browser
node joint-history.mjs ../../out/blood-browser
node history-cache.mjs ../../out/blood-browser
node run.mjs --browser ../../out/blood-browser --lib intercept  # response pauses, downloads, HAR, history
node connect.mjs ../../out/blood-browser             # every way to connect
node editing.mjs ../../out/blood-browser             # 84 editing cases recorded from Chrome
node axtree.mjs ../../out/blood-browser              # accessibility trees recorded from Chrome
node run.mjs --browser ../../out/blood-browser       # then ours; --how launch lets the library start it
node record.mjs --target http://127.0.0.1:9222 --out trace.jsonl   # see what a library sends
```

## Observe an action and explore a branch

These experimental commands extend CDP on a page session. Use one session
throughout. A checkpoint is optional.

```js
const c = await page.context().newCDPSession(page)
await c.send('Blood.checkpoint')
await c.send('Blood.begin')
await c.send('Blood.evaluate', {
  action: 1, expression: "document.querySelector('#load').click()"
})
await page.waitForSelector('#results li')
const { entries, truncated } = await c.send('Blood.end')
await c.send('Blood.restore')
await c.detach()
```

- `Blood.evaluate` tags a synchronous expression with an unsigned 32-bit
  action number greater than zero. Check the Runtime result for exceptions.
  Use ordinary page commands to wait for asynchronous effects. Pending
  promise reactions, timers and fetch/XHR callbacks carry execution context.
- `Blood.drain` consumes new entries. `Blood.end` drains and stops. Each
  batch holds up to 512 entries. Check `truncated` for dropped events,
  oversized values or exhausted string tracking. Treat captured URLs and
  DOM text as private. Detaching or replacing the document ends observation.
- Request entries carry `id`, `url`, `method` and `action`. Scripted DOM
  writes report `insert`, `remove`, `attribute`, `removeAttribute` or `text`,
  a document-local backend node number, related child number, target HTML ID
  when available, name and value. This is a mutation stream, not a screenshot
  diff. It doesn't include computed style or every native form state change.
- A write's `response` identifies execution ancestry. `valueResponse` identifies
  the request that supplied an unchanged string from fetch JSON or text
  through supported text setters. Equal literals do not count. Transformed
  values, single UTF-16 units and numeric conversions can lose provenance.
  Zero means unknown. Request IDs are decimal strings. Keep earlier batches
  to resolve references from later ones.
- `Blood.checkpoint` keeps one in-memory copy of a settled single document,
  including the JS heap, DOM, listeners and timers. `Blood.restore` can
  return to that point repeatedly. Finish observation before either command.
  A different document, new execution world, workers or pending external
  work can prevent restore. An IndexedDB commit, deletion or incoming database
  update invalidates the saved checkpoint. Take a new checkpoint after the
  change. Restore refuses while the viewport or emulated media differs from
  the checkpoint's. Detach to release the slot. Restore replaces the page's
  execution contexts and releases their remote objects, so use fresh
  locators and handles after restore. An error names what prevents a
  checkpoint. Network effects, cookies, persistent storage, elapsed time and
  changes on a server are outside the checkpoint. Never use restore to undo
  a transaction.

Run `node tests/cdp/observation.mjs BIN` and `node tests/cdp/checkpoint.mjs BIN`
with Playwright Core installed to print the evidence from local fixtures.
