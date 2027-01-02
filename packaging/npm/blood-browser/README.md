# Blood Browser

A whole browser in one file, built for scraping, automation and AI agents. Written from scratch in
[Blood](https://blood-lang.org) by [Context.dev](https://link.context.dev/blood). No Chromium inside.

```sh
npx -y @context-dot-dev/blood-browser@latest html example.com
pnpm dlx @context-dot-dev/blood-browser@latest html example.com
bunx @context-dot-dev/blood-browser@latest html example.com
npx -y @context-dot-dev/blood-browser@latest screenshot example.com -o page.png
npx -y @context-dot-dev/blood-browser@latest serve --cdp        # for Playwright and Puppeteer
```

As an MCP server for Claude Code, Codex or Cursor:

```sh
claude mcp add blood-browser -- npx -y @context-dot-dev/blood-browser@latest mcp
```

For reproducible runs, replace `@latest` with an exact published version, such as `@0.1.13`.

Or install the command once: `npm install -g @context-dot-dev/blood-browser`, then `blood-browser --help`.

## Systems

- Linux on x86-64 (with AVX2) and Arm64 (Armv8.2 with dot product), glibc 2.28 or later:
  Ubuntu 20.04, Debian 10, RHEL 8, Amazon Linux 2023 or newer.
- macOS 15 or later on Apple silicon.

The experimental Windows x64 CLI requires an x86-64-v3 CPU and a release that includes `@context-dot-dev/blood-browser-win32-x64`.
If your release has no Windows program, use WSL or Docker. Intel Macs and musl (Alpine)
can use the Docker image `ghcr.io/context-dot-dev/blood-browser`.

npm installs the program for your system as an optional package, for example
`@context-dot-dev/blood-browser-linux-x64`. Nothing is downloaded when it runs and there are no install scripts.
If optional packages are turned off (`--omit=optional`), the command says so.

[Docs](https://bloodbrowser.context.dev) · [Source](https://github.com/context-dot-dev/blood-browser) ·
MIT licence; fonts and other third-party parts keep their own terms (NOTICES.txt).

## Optional global npm upgrades

No automatic upgrades by default. Set `BLOOD_BROWSER_AUTO_UPDATE=1` when
running the globally installed `blood-browser` to allow a silent background
npm upgrade after a successful exit, at most once per day per prefix.
This follows newer stable `latest` releases **even if you originally installed
an exact version**. The installed version alone doesn't tell the launcher
whether you requested that version or a floating tag. To stay pinned,
leave auto-update unset or override it with `BLOOD_BROWSER_AUTO_UPDATE=0`
for that invocation. Setting either
`BLOOD_BROWSER_NO_UPDATE_NOTIFIER` or `CI` disables the check.

Only direct launches from a writable standard npm global installation with
Node's bundled npm and the matching nested native package qualify. Custom
prefixes, links, project installs and package-manager launches such as npx
are skipped. npm fetches the exact matching launcher and native package
before installing the launcher with optional dependencies enabled and
lifecycle scripts disabled. No elevation or prompts. Offline or failed
checks are silent. A failed prefetch leaves the installation untouched.
The final install is managed by npm, not a rollback mechanism: if interrupted,
rerun `npm install -g @context-dot-dev/blood-browser@latest` or substitute your
chosen exact version for `latest`.
