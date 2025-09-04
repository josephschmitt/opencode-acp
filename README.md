OpenCode ACP Adapter

An ACP-compatible coding agent that proxies Zed’s ACP to the OpenCode server. It mirrors the structure of Zed’s Claude adapter, but sources capabilities from OpenCode.

Quick start

- Prereqs: Node 18+, OpenCode CLI installed (`opencode` on PATH) or set `OPENCODE_BIN` to its path.
- Build: `npm install && npm run build`
- Binary: `opencode-acp` (exports on `./dist/index.js`).

How it works

- On `newSession`, the adapter:
  - Starts a per-session MCP HTTP server that bridges file/terminal operations back to ACP.
  - Launches an `opencode serve` instance in the session’s `cwd` and injects config to:
    - disable builtin destructive tools (`read`, `write`, `edit`, `multiedit`, `bash`, `patch`)
    - register the above MCP server as a remote MCP endpoint so OpenCode will use ACP-backed tools instead.
  - Creates an OpenCode session and subscribes to its server-sent events.
- On `prompt`, user content is sent to OpenCode; streaming updates are translated to ACP notifications.
- On `cancel`, the current OpenCode session run is aborted.

Configuration

- `OPENCODE_URL`: if set, the adapter connects to an existing OpenCode server instead of spawning one.
- `OPENCODE_BIN`: optional path to the `opencode` binary if it’s not on PATH.

Caveats

- This is a minimal first pass. The streaming mapping covers text, reasoning, and basic tool call status. Further enhancements (eg. richer diffs, plan entries) can be added.

