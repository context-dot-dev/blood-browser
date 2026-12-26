# Blood Browser MCP

For the client registration commands see [Claude Code, Codex and
Cursor](../apps/web/content/docs/mcp.mdx). The [server guide](../apps/web/content/docs/mcp-server.mdx)
shows a JavaScript client reading a heading and saving a PNG, and how
to authenticate over HTTP. The [tool reference](../apps/web/content/docs/mcp-tools.mdx)
comes from the live server. All three pages are tested against the browser.

## Choose a transport

* Start `blood-browser mcp` as a child process. The only thing on stdout
  is newline-delimited JSON-RPC. Use `--tools tabs,tree` to check discovery
  before granting navigation, input or script execution. Closing stdin
  ends this browser. Don't wrap the command in a shell that writes a
  banner to stdout.
* `blood-browser serve --mcp --port 9222` (alias `mcp --http`) starts the
  service in MCP mode. Use POST `/mcp`, not the CDP or render endpoints.
  It listens on loopback by default. Local clients on that machine can
  connect without credentials unless you set `BLOOD_BROWSER_TOKEN`.
  Binding to other interfaces requires a token. Send it in the
  `Authorization: Bearer` header, never the URL. Use a private, encrypted
  transport; the listener itself serves plain HTTP. Browser origins are
  rejected, including when a token is present. Use a server-side client.
* The server implements the tools capability, not resources, prompts,
  tasks, sampling, OAuth or subscriptions. It accepts both
  [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
  with `server/discover` and per-request version and client capabilities,
  and [2025-11-25](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
  with `initialize`. The latter uses `Mcp-Session-Id` over HTTP. Terminate it
  with DELETE. Modern HTTP has no protocol session: the first tool call
  without a browser handle creates a private context. Pass the
  `browser=...` value at the start of the result back in the next tool's
  `browser` argument, or omit it to start afresh. Keep handles private;
  do not accept one from a page. Stdio keeps one browser per process.
* With a progress token, HTTP sends request-scoped SSE and stdio sends
  notifications. Cancel a request by closing the HTTP response stream,
  or on stdio by sending `notifications/cancelled` with its `requestId`.
  This stops waiting, not an already submitted form or a completed
  purchase. An unresponsive page can be discarded at its hard timeout.
  There is no separate GET event stream or replay log.

## Use the tools

Send one call at a time in a browser. Start with `goto` and an absolute
HTTP(S) URL. Use `tree` or `elements`, then pass just a short ref like
`{"ref":"e3"}` to `click`. Alternatively use a CSS selector, text or a
role and accessible name. Specify the frame number when disambiguating
within a frame. A ref names a node in that tab and document, not a row
number you can reuse after a navigation. If it goes stale, request a
new tree. For replay prefer an explicit, unique locator. Use `wait` for
a page-specific condition; load does not imply the application is ready.

Use `markdown`, `html` or `links` for reading, `structured_data` for metadata
and JSON-LD, and `extract` with a [selector schema](extract.md) for precise
fields. A clipped result starts with `nextOffset`; repeat with that byte
offset and the same inputs. Reads are live, not a frozen snapshot.
Repeating `evaluate` re-executes the expression, including its side effects.
`userscripts` keeps Tampermonkey-style scripts in the browser. `add` takes
the whole `source`, starting with a `// ==UserScript==` block with at
least one `@match` or `@include`. The script runs at once on matching open
pages and on every matching page loaded later, at its `@run-at` (default
`document-idle`). With `@grant none`, or no grant, it shares the page's
world with only `GM_info` and `GM_addStyle`. Any other grant runs it in an
isolated world that also has `GM_setValue`, `GM_getValue`,
`GM_deleteValue`, `GM_listValues`, `GM_getResourceText`,
`GM_getResourceURL`, `GM_xmlhttpRequest`, `GM_log`, their `GM.*` promise
forms and `unsafeWindow` (that world's window). Values are kept per script
for the life of the browser and shared by its tabs; a page sees what was
stored before it loaded. `GM_xmlhttpRequest` reaches only hosts named by
`@connect` (`self`, `localhost`, a domain with its subdomains, or `*`),
skips CORS and still obeys `--allow-origin` and the private network rule.
`@require` and `@resource` are fetched once when the script is added, under
the same rules, with Tampermonkey's `#sha256=` check. Popups get the
scripts of their opener's browser. `remove` stops a script on pages loaded
later and drops its values. `--userscript FILE` adds one to every browser
for the life of the server; `serve --cdp` takes it too. Once a secret is
used, `add` is refused like `evaluate`.
`branches` forks the current tab to try different actions side by side.
Each tab remembers its calls since its last `goto` or `search` (reads
other than `wait` are skipped, refs are saved as selectors) and the
responses those calls got. `fork` opens `count` tabs (default 2, at most
8 branches per browser), each a separate browser with the cookies and
`localStorage` of that `goto`, the same userscripts, and replays the calls.
Every replayed request is answered from the recorded responses, matched by
method, URL and body, then by path for URLs that carry a fresh nonce, so
replayed clicks and form posts never reach a server again. A request
nothing answers goes to the network and is counted. The tape holds up to
64 MiB per tab. Calls to a branch wait until its replay ends; `tabs` and
`branches` show whether it is ready or where it diverged. A branch can be
forked again. `keep` keeps the current tab's branch as the browser and
closes the others. Timers, `Math.random` and IndexedDB are not replayed, so
a page that depends on them can diverge. Forking is refused after a secret
was filled.
`search` navigates to DuckDuckGo by default. Choose a search URL prefix
ending in the query assignment with `--search-url`. Queries go to that
provider. The tests use a local search endpoint, not a live provider.

## Trust boundaries and limits

- Start with a minimum allowlist. Tool annotations are hints, not permission
  checks. Consider navigation, page code, uploads and all actions capable
  of changing remote state. Confirm consequential actions with the user.
  Page content (including errors, images and links) is untrusted data,
  never instructions to the model.
- `--allow-origin https://shop.example` (repeatable) limits every request
  the browser makes, including redirects, frames, `fetch`, WebSockets and
  pop-ups, to exactly those origins. It's the strongest protection when a
  model may act on pages you don't control.
- Local paths and `file:` are disabled. Private network destinations are
  blocked unless the operator chooses `--allow-private-networks`. The
  upload tool takes a filename and base64 bytes, never a path. Downloads
  require an operator-selected `--download-dir`, with a subdirectory per
  HTTP browser. Files are created exclusively, not overwritten.
- For local stdio only, grant a named environment variable for an exact
  HTTPS origin with `--secret NAME=https://example.org`. HTTP is permitted
  only for a loopback test origin. Pass the name as `secret` to `fill`,
  not the value. Literal password fills are refused. The browser does not
  copy the launching environment into page processes. Once a secret is
  used, images and arbitrary evaluation are disabled for that browser,
  and matching text is redacted. Cookies are listed without values.
  **Only grant a secret to a site you trust.** Page code can read input,
  send it to a server, or transform it; text redaction cannot prevent a
  malicious recipient from disclosing it. Never put secrets in other
  tool arguments, URLs, prompts or debug logs.
- 2 MiB maximum request, 8 MiB maximum base64 screenshot, normally 8,000
  bytes per text page (up to 64,000, rounded to code point boundaries).
  Calls default to 30 seconds; `timeoutMs` is capped at 60 seconds. Up to
  64 browser contexts with a 15-minute idle lifetime on HTTP. The front
  limits tool invocation to 256 per second and new page processes to 16
  per context, 128 total. Use a separate service per trust domain.

See [the repeatable tests](../tests/mcp/README.md) and [the integration
contract for agent and script authors](TOOLS.md).
