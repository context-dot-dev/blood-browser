# One-click MCP, local

All of these start the same command: `npx -y @context-dot-dev/blood-browser@latest mcp` (stdio). They work once the
npm package is published.

- `server.json`: the entry for the MCP registry (registry.modelcontextprotocol.io). The npm package carries the
  matching `mcpName`, which the registry checks. [Publish](../README.md#publishing-from-main) sets both
  version fields in a temporary copy, waits for npm and registers that version automatically.
- `links.json`: install links. Cursor: the `cursor` URL (web page that opens Cursor) or `cursorDeepLink`.
  VS Code: the `vscode` URL or `vscodeDeepLink`. Regenerate them if the command changes: the Cursor config is
  base64 JSON, the VS Code one URL-encoded JSON.
- `../claude-plugin`: a Claude Code plugin with that MCP server, listed by `/.claude-plugin/marketplace.json`.
  `/plugin install blood-browser --marketplace context-dot-dev/blood-browser`. Without the plugin:
  `claude mcp add blood-browser -- npx -y @context-dot-dev/blood-browser@latest mcp`.

The registry entry pins a release. The links and plugin instead request npm's
latest on launch; `-y` approves installing it without another prompt. For a
repeatable setup replace `@latest` with an exact version such as `@0.1.13`.
Refresh the marketplace and update existing plugins, or edit the package
argument in existing npx configurations, then restart the MCP server.
