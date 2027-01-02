# Changelog

All notable changes to Blood Browser are documented in this file.

## Unreleased

### Fixed

- When a derived constructor's return is invalid, `Error.stack` keeps the
  constructor frame and points to the `return` statement or, if execution
  falls through, the closing brace, even across `finally`.
- A popup keeps its `Window` for its first same-origin page, so properties, listeners and timers the opener set right after `window.open` are no longer lost.

### Changed

- Made ordinary JavaScript run with about a quarter fewer instructions on a React
  application: the interpreter executes frequent instructions in a loop of their own.
- Made scripts called by built-ins and browser functions start with less work:
  callbacks of `forEach`, `sort` and `replace`, event listeners and accessors.
- Made `slice`, `concat` and spreading of short arrays cheaper, and reading `id`
  and `className` of elements.
- Made garbage collection cheaper on pages with many weak maps or DOM wrappers.
- Functions of another window or realm make objects of their own realm also when
  that realm's first call comes from outside.
- Made the first layout of a page run once, by loading the fonts its text uses
  before solving it, and made a continued layout pass over blocks that did not
  change. A small change to a large page costs up to eight times less.
- On Windows, a page that needs fonts starts about 7 ms sooner: a font folder is read with one
  query instead of opening every file in it.
- The Windows release program is now linked with ThinLTO, like the Linux ones below.
- Linux release programs are now linked with ThinLTO, which lets small functions be inlined across
  packages: a React application under Playwright takes 14% fewer CPU cycles and public pages 7% fewer.
- Sped up regular expressions: most patterns need no matcher any more, `test`
  allocates nothing, and `replace`, `match`, `matchAll`, `split` and
  `replaceAll` set a search up once for all matches of a text.
- Sped up case-insensitive attribute selector matching by comparing without
  allocating lower-case copies of the element and selector values.
- Reduced script memory use by allocating property-key and top-level name
  caches only when needed. Module key tables remain available during linking.
- Made reading and iterating `classList` faster by reusing the element's class tokens.
- Avoided copying every inline `style` value just to look for the
  `sibling-` function prefix during style sharing.
- Updated the website header and Context.dev links, including a GitHub link and
  a link-preview image.
- Sped up `querySelectorAll('#id')` when an ID is unique or missing.
- Moved the install and `npx` commands earlier in the website command-line
  sample.
- Made `Array.prototype.copyWithin` faster on ordinary arrays, including ones with holes.
- Added Databuddy visit counting to the published site.
- Reduced memory use when `TypedArray.set` copies between views of the same type and buffer.
- Improved the pull request template's proof prompt.
- Sped up `indexOf`, `lastIndexOf` and `includes` on byte arrays.
- Made depth-tested WebGL draws faster: large triangles are shaded in parallel and
  hidden samples are not shaded, so more of a scene fits the unchanged draw limits.
- Made WebGL draws of small triangles faster on machines with four or more cores: they no longer
  move to a worker thread that has nothing to split.
- Made indexed WebGL draws faster: a vertex shared by several triangles is usually
  shaded once instead of once per triangle.

### Added

- The Windows x64 program has every command: `serve`, `--cdp` for Playwright and Puppeteer, `--webdriver`,
  `mcp`, `agent` and `run`, and several pages at once with `-j`. Each page has its own process, which
  ends with the program that started it.
- Hot JavaScript loops run as machine code on Windows x64 too.
- `blood-browser run` takes `--storage-state-in FILE` and `--storage-state-out FILE`: cookies and
  local storage in Playwright's `storageState` form, so that one script can sign in for the next.
- `--disable-frame-rate-limit` for the DevTools server: pages run up to 1000 frames a
  second instead of 60, so tests that wait for frames wait less.
- `--urls-file` for page commands reads URLs from a text file, one per line, or
  from standard input with `-`.
- GitHub community files: issue forms for bugs, features, and site
  compatibility; a Contributor Covenant Code of Conduct; CODEOWNERS;
  Dependabot configuration; and CI checks for repository metadata and the web
  app.

### Fixed

- A file sent to an iframe, by its `src`, a form or a blob URL, is now a download that
  DevTools clients hear of, instead of being dropped.
- A `::before` that appears or goes in front of a first letter no longer leaves
  the old letter behind, and every upright word of vertical text gets its line
  height, not only the first.
- `Performance.getMetrics` counts every style pass in `RecalcStyleCount` and
  `RecalcStyleDuration`.
- A page whose scripts run out of memory says so on stderr and in `notes`, also when the
  limit ends an async function. Before, plain CLI output exited 0 with no message.
- PowerShell tab completion lists the commands again. It reads the sections of the new
  command-line help.
- `Page.addScriptToEvaluateOnNewDocument` with `runImmediately` and a `worldName`
  makes that isolated world at once even when `source` is empty, as Chrome does.
- The `fill` tool sets date, time, month, week, range and color inputs, and fails
  without touching the field when a control can't hold the value.
- MCP and agent tools find controls by role and name on a freshly opened page,
  before anything else has laid it out.
- Markdown no longer turns check marks and crosses in comparison tables around. An icon
  labelled "Not included" became a check mark, and a check mark with a class such as
  `gap-x-3` became a cross. Such labels are written out, and text for screen readers tells
  what an unknown icon means.
- Clicks go through the parts of an element that `clip-path` cuts away.

The repository's earlier history does not provide a maintained changelog. See
[GitHub releases](https://github.com/context-dot-dev/blood-browser/releases)
and the commit history for published changes.
