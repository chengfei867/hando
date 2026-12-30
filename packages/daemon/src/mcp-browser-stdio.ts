import { createInterface } from "node:readline";

const daemonUrl = process.env.HANDO_DAEMON_URL ?? "http://127.0.0.1:4310";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

function send(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleRequest(req: JsonRpcRequest): Promise<void> {
  if (req.method.startsWith("notifications/") || req.id === undefined) {
    return;
  }

  if (req.method === "ping") {
    send({
      jsonrpc: "2.0",
      id: req.id ?? null,
      result: {},
    });
    return;
  }

  if (req.method === "initialize") {
    const requestedVersion =
      typeof req.params?.protocolVersion === "string" && req.params.protocolVersion.trim()
        ? req.params.protocolVersion.trim()
        : "2024-11-05";
    send({
      jsonrpc: "2.0",
      id: req.id ?? null,
      result: {
        protocolVersion: requestedVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "hando-browser-mcp", version: "0.1.0" },
      },
    });
    return;
  }

  if (req.method === "tools/list") {
    const res = await fetch(`${daemonUrl}/api/browser-mcp/tools`);
    const data = (await res.json()) as { tools: unknown[] };
    send({
      jsonrpc: "2.0",
      id: req.id ?? null,
      result: { tools: data.tools },
    });
    return;
  }

  if (req.method === "tools/call") {
    const name = String(req.params?.name ?? "");
    const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
    const res = await fetch(`${daemonUrl}/api/browser-mcp/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, arguments: args }),
    });
    const data = (await res.json()) as { ok: boolean; content: string };
    send({
      jsonrpc: "2.0",
      id: req.id ?? null,
      result: {
        content: [{ type: "text", text: data.content }],
        isError: !data.ok,
      },
    });
    return;
  }

  send({
    jsonrpc: "2.0",
    id: req.id ?? null,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  });
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const parsed = JSON.parse(trimmed) as JsonRpcRequest;
    void handleRequest(parsed).catch((err) => {
      send({
        jsonrpc: "2.0",
        id: parsed.id ?? null,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      });
    });
  } catch {
    // ignore malformed json
  }
});
