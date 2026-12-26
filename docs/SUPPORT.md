# What works and what doesn't yet

The website's landing page is built from the two lists below, so keep each item to one short sentence with a bold name first. Move an item up only once a test proves it. Pass rates are in [CONFORMANCE.md](CONFORMANCE.md), every DevTools gap is in [CDP.md](CDP.md).

## Works

- **JavaScript.** Modern syntax with modules, promises, async functions and generators.
- **Pages.** HTML, CSS with flexbox, grid, tables, 3D transforms and vertical text, web fonts, images and SVG.
- **Output.** PNG and JPEG screenshots, Markdown, HTML, text, links, metadata, tables, PDF and structured extraction.
- **Actions.** Click, type, press, hover, select, scroll, wait and run scripts before reading a page.
- **Network.** HTTP and HTTPS, cookies, compression, and HTTP, HTTPS and SOCKS5 proxies.
- **Playwright and Puppeteer.** Common scripts run unmodified over the Chrome DevTools Protocol, with isolated script worlds, workers, popups and downloads.
- **Selenium.** Scripts run over WebDriver.
- **WebDriver BiDi.** Navigation, scripts, console messages, downloads, workers and network interception, from Selenium and Puppeteer.
- **Agent.** Use explicit commands or ask a local model to read a page through llama.cpp or Ollama.
- **Saved scripts.** Run JavaScript files with the page API without a model.
- **MCP server.** Connect Claude Code, Codex or Cursor over standard I/O, or use Streamable HTTP.
- **Userscripts.** Agents add and remove Tampermonkey-style scripts while they browse, or load them with `--userscript` in MCP, DevTools servers and one-shot commands. `GM_*` storage, `GM_xmlhttpRequest` (DevTools and MCP only), `@require` and `@resource` are supported.
- **HTTP service.** Return several outputs from a single page load, with optional bearer authentication.

## Not yet

- **Looking exactly like Chrome.** Many pages still differ from Chrome in layout or detail.
- **All of WebDriver.** Some of the standard's own tests that Chrome passes still fail here.
- **Live service tests.** Hosted model providers and paid search APIs were tested with local responses only.
- **All of DevTools.** Traces contain fewer events than Chrome’s, and JavaScript coverage works by function, not by block.
- **Audio and video.** Media is neither fetched nor decoded; pages show their player and its cover.
- **Stealth.** Pages that block automated browsers will block this one.
- **An audit.** Blood is pre-alpha and its TLS code hasn't been audited, so don't rely on it for secrets.

## Details

- **Audio and video.** `canPlayType` answers as Chrome does, so that pages show their player and its cover instead of an "unsupported" message. The element then stays without data, and `play()` is rejected.
