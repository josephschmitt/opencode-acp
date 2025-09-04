import {
  Agent,
  AgentSideConnection,
  AuthenticateRequest,
  AvailableCommand,
  CancelNotification,
  ClientCapabilities,
  InitializeRequest,
  InitializeResponse,
  NewSessionRequest,
  NewSessionResponse,
  PromptRequest,
  PromptResponse,
  ReadTextFileRequest,
  ReadTextFileResponse,
  RequestError,
  SessionNotification,
  TerminalOutputResponse,
  WriteTextFileRequest,
  WriteTextFileResponse,
} from "@zed-industries/agent-client-protocol";
import { v7 as uuidv7 } from "uuid";
import { nodeToWebReadable, nodeToWebWritable, Pushable } from "./utils.js";
import { AddressInfo } from "node:net";
import { createMcpServer } from "./mcp-server.js";
import {
  abortSession,
  createSession,
  sseSubscribe,
  startOpenCodeServer,
  sendPrompt,
  type OpenCodeEvent,
  type OpenCodeServer,
} from "./opencode-client.js";

type Session = {
  id: string; // ACP session id
  oc: {
    server: OpenCodeServer;
    sessionId: string; // OpenCode session id
  };
  cancelled: boolean;
  clientCapabilities?: ClientCapabilities;
  activeMessageId?: string; // OpenCode assistant message id for current prompt
  // track part text length to stream only deltas
  partSeen: Record<string, number>;
};

export class OpenCodeAcpAgent implements Agent {
  sessions: Record<string, Session> = {};
  client: AgentSideConnection;
  fileContentCache: Record<string, string> = {};
  backgroundTerminals: { [key: string]: { status: string; pendingOutput?: TerminalOutputResponse } } = {};
  clientCapabilities?: ClientCapabilities;

  constructor(client: AgentSideConnection) {
    this.client = client;
  }

  async initialize(request: InitializeRequest): Promise<InitializeResponse> {
    this.clientCapabilities = request.clientCapabilities;
    return {
      protocolVersion: 1,
      agentCapabilities: {
        promptCapabilities: { image: true, embeddedContext: true },
      },
      authMethods: [],
    };
  }

  async newSession(params: NewSessionRequest): Promise<NewSessionResponse> {
    const acpSessionId = uuidv7();

    // Start a per-session MCP server (for future bridging if desired)
    const mcpHttpServer = await createMcpServer(this, acpSessionId, this.clientCapabilities);
    const mcpAddress = mcpHttpServer.address() as AddressInfo;
    const mcpUrl = `http://127.0.0.1:${mcpAddress.port}/mcp`;

    // Start per-session OpenCode server rooted at requested cwd
    const ocServer = await startOpenCodeServer({
      cwd: params.cwd || process.cwd(),
      configContent: {
        // disable destructive builtin tools; encourage remote MCP tool usage
        tools: { read: false, write: false, edit: false, multiedit: false, bash: false, patch: false },
        // wire remote MCP server so agent can still read/write via ACP
        mcp: {
          acp: { type: "remote", url: mcpUrl },
        },
      },
    });

    // Create OpenCode session
    const ocSession = await createSession(ocServer.url);

    // Subscribe to OpenCode events for this session
    const sub = sseSubscribe(ocServer.url, (evt) => this.onOpenCodeEvent(acpSessionId, evt));
    // Store a stop to close SSE when needed (stop() closes process; SSE closes with it)
    void sub;

    this.sessions[acpSessionId] = {
      id: acpSessionId,
      oc: { server: ocServer, sessionId: ocSession.id },
      cancelled: false,
      clientCapabilities: this.clientCapabilities,
      partSeen: {},
    };

    // Available commands: expose nothing custom for now
    return { sessionId: acpSessionId };
  }

  onOpenCodeEvent(acpSessionId: string, event: OpenCodeEvent) {
    const session = this.sessions[acpSessionId];
    if (!session) return;
    try {
      // Filter only message events for this session and active message
      if (event.type === "message.part.updated") {
        const part = event.properties.part;
        if (!part || part.sessionID !== session.oc.sessionId) return;
        if (session.activeMessageId && part.messageID !== session.activeMessageId) return;

        const notifications = this.partToAcp(part, acpSessionId, session);
        for (const n of notifications) this.client.sessionUpdate(n);
        return;
      }
      if (event.type === "message.updated") {
        const info = event.properties.info;
        if (!info || info.sessionID !== session.oc.sessionId) return;
        if (session.activeMessageId && info.id !== session.activeMessageId) return;
        // If assistant message completed, prompt can stop
        if (info.role === "assistant" && info.time?.completed) {
          // no-op here; prompt() loop watches this by polling a flag
        }
        return;
      }
    } catch (e) {
      console.error("event handling error", e);
    }
  }

  partToAcp(part: any, acpSessionId: string, session: Session): SessionNotification[] {
    const out: SessionNotification[] = [];
    if (part.type === "text") {
      const prev = session.partSeen[part.id] || 0;
      const text: string = part.text || "";
      const chunk = text.slice(prev);
      session.partSeen[part.id] = text.length;
      if (chunk.length > 0) {
        out.push({
          sessionId: acpSessionId,
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } },
        });
      }
    }
    if (part.type === "reasoning") {
      const prev = session.partSeen[part.id] || 0;
      const text: string = part.text || "";
      const chunk = text.slice(prev);
      session.partSeen[part.id] = text.length;
      if (chunk.length > 0) {
        out.push({
          sessionId: acpSessionId,
          update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: chunk } },
        });
      }
    }
    if (part.type === "tool") {
      const state = part.state?.status;
      const toolCallId = part.callID || part.id;
      if (state === "running") {
        out.push({
          sessionId: acpSessionId,
          update: {
            sessionUpdate: "tool_call",
            toolCallId,
            status: "pending",
            title: part.tool,
            rawInput: part.state?.input,
            kind: "other",
            content: [],
            locations: [],
          },
        });
      }
      if (state === "completed" || state === "error") {
        out.push({
          sessionId: acpSessionId,
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId,
            status: state === "completed" ? "completed" : "failed",
            content: part.state?.output ? [{ type: "content", content: { type: "text", text: part.state.output } }] : [],
            locations: [],
          },
        });
      }
    }
    return out;
  }

  async authenticate(_params: AuthenticateRequest): Promise<void> {
    throw new Error("Method not implemented.");
  }

  private promptToOpenCodeParts(prompt: PromptRequest): {
    parts: { type: string; [k: string]: any }[];
  } {
    const parts: any[] = [];
    for (const chunk of prompt.prompt) {
      switch (chunk.type) {
        case "text":
          parts.push({ type: "text", text: chunk.text });
          break;
        case "resource_link":
          parts.push({ type: "text", text: chunk.uri });
          break;
        case "resource":
          if ("text" in chunk.resource) {
            parts.push({ type: "text", text: chunk.resource.text });
          }
          break;
        case "image": {
          if (chunk.data && chunk.mimeType) {
            const dataUrl = `data:${chunk.mimeType};base64,${chunk.data}`;
            parts.push({ type: "file", url: dataUrl, mime: chunk.mimeType });
          } else if (chunk.uri) {
            parts.push({ type: "file", url: chunk.uri, mime: chunk.mimeType || "application/octet-stream" });
          }
          break;
        }
        default:
          break;
      }
    }
    return { parts };
  }

  async prompt(params: PromptRequest): Promise<PromptResponse> {
    const session = this.sessions[params.sessionId];
    if (!session) throw new Error("Session not found");
    session.cancelled = false;

    const { parts } = this.promptToOpenCodeParts(params);
    const res = await sendPrompt(session.oc.server.url, session.oc.sessionId, { parts });
    session.activeMessageId = res.info.id;

    // Wait until assistant message completes or cancelled
    const start = Date.now();
    while (true) {
      if (session.cancelled) return { stopReason: "cancelled" };
      // Poll for completion by asking server for message info
      try {
        const info = await fetch(
          `${session.oc.server.url}/session/${session.oc.sessionId}/message/${session.activeMessageId}`,
        ).then((r) => r.json());
        if (info?.time?.completed) {
          session.activeMessageId = undefined;
          return { stopReason: "end_turn" };
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 150));
      // safety: break if too long (10 minutes)
      if (Date.now() - start > 10 * 60 * 1000) return { stopReason: "refusal" };
    }
  }

  async cancel(params: CancelNotification): Promise<void> {
    const session = this.sessions[params.sessionId];
    if (!session) throw new Error("Session not found");
    session.cancelled = true;
    try {
      await abortSession(session.oc.server.url, session.oc.sessionId);
    } catch {}
  }

  async readTextFile(params: ReadTextFileRequest): Promise<ReadTextFileResponse> {
    const response = await this.client.readTextFile(params);
    if (!params.limit && !params.line) this.fileContentCache[params.path] = response.content;
    return response;
  }

  async writeTextFile(params: WriteTextFileRequest): Promise<WriteTextFileResponse> {
    const response = await this.client.writeTextFile(params);
    this.fileContentCache[params.path] = params.content;
    return response;
  }
}

export function runAcp() {
  new AgentSideConnection(
    (client) => new OpenCodeAcpAgent(client),
    nodeToWebWritable(process.stdout),
    nodeToWebReadable(process.stdin),
  );
}

