# Changelog

All notable changes to Blood Browser are documented in this file.

## Unreleased

### Changed

- Updated the website header and Context.dev links, including a GitHub link and
  a link-preview image.
- Moved the install and `npx` commands earlier in the website command-line
  sample.
- Added Databuddy visit counting to the published site.
- Improved the pull request template's proof prompt.

### Added

- Userscripts: the MCP `userscripts` tool lists, adds and removes
  Tampermonkey-style scripts while an agent browses. `--userscript FILE`
  loads one into every browser of `mcp`, `serve --mcp` and `serve --cdp`, and
  into one-shot commands such as `html` and `screenshot`; the HTTP API takes
  a `userscripts` list. Granted scripts get `GM_setValue` and friends,
  `GM_xmlhttpRequest` limited by `@connect`, and `@require` and `@resource`
  with `#sha256=` checks. Popups inherit them.
- Branches: the MCP `branches` tool forks a tab into up to 8 parallel
  copies, each with its own cookies and storage. A fork replays the tab's
  steps since its last `goto` from a recorded network tape, so the server
  doesn't see them again. `branches keep` keeps one branch and closes the
  rest. Forking is refused once a secret has been used.
- GitHub community files: issue forms for bugs, features, and site
  compatibility; a Contributor Covenant Code of Conduct; CODEOWNERS;
  Dependabot configuration; and CI checks for repository metadata and the web
  app.

The repository's earlier history does not provide a maintained changelog. See
[GitHub releases](https://github.com/context-dot-dev/blood-browser/releases)
and the commit history for published changes.
