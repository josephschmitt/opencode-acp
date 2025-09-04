# OpenCode ACP Adapter

Bridge any ACP-compatible client (like Zed) to the OpenCode engine. This adapter mirrors the shape of Zed’s [ Claude adapter ](https://github.com/zed-industries/claude-code-acp) but drives sessions through OpenCode.

## Features

- Plug‑and‑play ACP agent: expose `stdio` via the Agent Client Protocol
- Per‑session OpenCode server rooted at the project `cwd`
- Streams assistant text and reasoning to the client in real time
- File edits and shell commands flow through ACP permissions (via a local MCP bridge)
- Cancel support maps to OpenCode’s session abort
- Connect to an existing OpenCode server or let the adapter spawn one per session

## Requirements

- Node.js 18+
- OpenCode CLI installed (`opencode` on PATH) or set `OPENCODE_BIN`

## Install

```bash
git clone https://github.com/josephschmitt/opencode-acp
cd opencode-acp
npm install
npm run build
```

Optionally make the binary available on PATH for local development:

```bash
npm link
# now `opencode-acp` is available globally from this checkout
```

## Use with an ACP Client

Point your ACP‑compatible client to execute the `opencode-acp` binary for the provider. The adapter speaks ACP over stdio, so no extra flags are required.

Common environment options:

- `OPENCODE_URL`: connect to an already running OpenCode server (eg. `http://127.0.0.1:3000`).
- `OPENCODE_BIN`: path to the `opencode` binary if it’s not on PATH (used when the adapter spawns the server).

## Use with Zed

Add this adapter as a custom ACP provider in Zed:

1. Install the adapter (from this repo):

   ```bash
   npm install -g opencode-acp # or: npm link (from the repo checkout)
   ```

2. In Zed, open Settings → Assistant → Providers → Add Provider → Custom (ACP).
   - Name: OpenCode
   - Command: `opencode-acp`
   - Arguments: (leave empty)
   - Environment (optional):
     - `OPENCODE_BIN=/full/path/to/opencode` (if not on PATH)
     - `OPENCODE_URL=http://127.0.0.1:3000` (to use an existing server)

3. Save, then select the “OpenCode” provider in the Assistant panel.

4. Open a project and start chatting. The provider will spawn a per‑session OpenCode server in your project directory (unless `OPENCODE_URL` is set) and stream results back into Zed.

## How It Works

On session start, the adapter:

1. Launches a per‑session MCP HTTP server that proxies file and terminal actions back to ACP.
2. Starts `opencode serve` in the session’s `cwd` (unless `OPENCODE_URL` is set) and injects config to:
   - disable built‑in destructive tools (`read`, `write`, `edit`, `multiedit`, `bash`, `patch`)
   - register the MCP server as a remote endpoint so OpenCode uses ACP‑backed tools
3. Creates an OpenCode session and subscribes to SSE events.

During prompts, user parts are forwarded to OpenCode; streaming updates (text, reasoning, and tool updates) are translated to ACP notifications. Cancels map to OpenCode’s session abort.

## Configuration

You can pass a full OpenCode config blob via `OPENCODE_CONFIG_CONTENT` if you want to tweak models or behavior. The adapter merges this into the ephemeral per‑session server configuration.

Examples:

```bash
# Use an existing server
OPENCODE_URL=http://127.0.0.1:3000 opencode-acp

# Spawn server with a specific model via inline config
OPENCODE_CONFIG_CONTENT='{"model":"anthropic/claude-3-7-sonnet"}' opencode-acp
```

Security note: by default, the adapter disables OpenCode’s built‑in file and terminal tools and routes those operations through ACP via the MCP bridge. This keeps edits and commands inside your client’s approval flow.

## Development

Project layout:

- `src/opencode-agent.ts` – ACP agent implementation and event translation
- `src/opencode-client.ts` – lightweight OpenCode HTTP/SSE client and process manager
- `src/mcp-server.ts` – MCP server that proxies read/write/edit/bash back to ACP
- `src/index.ts` – CLI entrypoint

Scripts:

```bash
npm run build   # compile TypeScript to ./dist
npm run start   # run ./dist/index.js
npm run dev     # build then start
```

Logs are written to stderr (ACP messages use stdout), so you can safely run under an ACP client.

## Status

Early version. Streaming coverage includes text, reasoning, and basic tool call status. Planned improvements: richer diff/plan rendering and broader content types.
