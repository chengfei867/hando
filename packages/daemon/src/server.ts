import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createDefaultHarnessRegistry, type HarnessRegistry } from "@hando/adapters";
import type {
  BrowserStageState,
  BrowserTakeoverMode,
  HarnessDetectionResult,
  HarnessId,
  TaskWorkspace,
} from "@hando/protocol";
import { buildHandoffPacket, type BuildHandoffInput } from "./handoff-builder.js";

export interface DaemonOptions {
  host?: string;
  port?: number;
  workspaceRoot?: string;
  registry?: HarnessRegistry;
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf-8").trim();
  return (raw ? JSON.parse(raw) : {}) as T;
}

function applyLocalCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (
    origin &&
    (origin.startsWith("http://127.0.0.1:") || origin.startsWith("http://localhost:"))
  ) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-methods", "GET,POST,PATCH,OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type");
  }
}

export function createDaemonServer(options: DaemonOptions = {}): Server {
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const registry = options.registry ?? createDefaultHarnessRegistry();

  let cachedHarnesses: HarnessDetectionResult[] | undefined;

  const now = new Date().toISOString();
  const tasks: TaskWorkspace[] = [
    {
      id: "task_welcome",
      title: "Bootstrap Hando Workbench",
      repoPath: workspaceRoot,
      branch: "main",
      activeHarnessId: "claude-code",
      status: "idle",
      createdAt: now,
      updatedAt: now,
    },
  ];

  const browserStage: BrowserStageState = {
    sessionId: "browser_shared_01",
    status: "stopped",
    currentUrl: "http://127.0.0.1:4311",
    cdpEndpoint: "http://127.0.0.1:9222",
    takeoverMode: "agent",
    attachedHarnessId: "claude-code",
  };

  return createServer(async (req, res) => {
    applyLocalCors(req, res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", "http://127.0.0.1");

    try {
      if (req.method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          service: "hando-daemon",
          version: "0.1.0",
          workspaceRoot,
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/harnesses") {
        const refresh = url.searchParams.get("refresh") === "1";
        if (!cachedHarnesses || refresh) {
          cachedHarnesses = await registry.detectAll();
        }
        sendJson(res, 200, { harnesses: cachedHarnesses });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/tasks") {
        sendJson(res, 200, { tasks });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/tasks") {
        const body = await readJsonBody<{
          title?: string;
          repoPath?: string;
          activeHarnessId?: HarnessId;
        }>(req);

        const timestamp = new Date().toISOString();
        const task: TaskWorkspace = {
          id: `task_${randomUUID().slice(0, 8)}`,
          title: body.title?.trim() || "Untitled Agent Task",
          repoPath: body.repoPath?.trim() || workspaceRoot,
          branch: "main",
          activeHarnessId: body.activeHarnessId ?? "codex",
          status: "idle",
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        tasks.unshift(task);
        sendJson(res, 201, { task });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/handoff/preview") {
        const body = await readJsonBody<Partial<BuildHandoffInput>>(req);
        const task = tasks.find((entry) => entry.id === body.taskId) ?? tasks[0];
        const result = await buildHandoffPacket({
          taskId: task?.id ?? "task_ad_hoc",
          fromHarnessId: body.fromHarnessId ?? task?.activeHarnessId ?? "claude-code",
          toHarnessId: body.toHarnessId ?? "codex",
          repoPath: body.repoPath ?? task?.repoPath ?? workspaceRoot,
          worktreePath: body.worktreePath ?? task?.worktreePath,
          goal: body.goal?.trim() || task?.title || "Continue active task",
          summary:
            body.summary?.trim() ||
            "Session context ready for cross-harness transfer with live git snapshot.",
          decisions: body.decisions ?? [],
          deadEnds: body.deadEnds ?? [],
          blockers: body.blockers ?? [],
          nextSteps: body.nextSteps ?? [],
          handoffNote: body.handoffNote?.trim() || undefined,
          browserCdpUrl: browserStage.cdpEndpoint,
          browserCurrentUrl: browserStage.currentUrl,
        });

        if (task && body.toHarnessId) {
          task.activeHarnessId = body.toHarnessId;
          task.updatedAt = new Date().toISOString();
          browserStage.attachedHarnessId = body.toHarnessId;
        }

        sendJson(res, 200, result);
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/stage/browser") {
        sendJson(res, 200, { browser: browserStage });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/stage/browser/mode") {
        const body = await readJsonBody<{
          takeoverMode?: BrowserTakeoverMode;
          currentUrl?: string;
        }>(req);

        if (body.takeoverMode === "human" || body.takeoverMode === "agent") {
          browserStage.takeoverMode = body.takeoverMode;
        }
        if (body.currentUrl?.trim()) {
          browserStage.currentUrl = body.currentUrl.trim();
        }
        sendJson(res, 200, { browser: browserStage });
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Internal server error";
      sendJson(res, 500, { error: message });
    }
  });
}
