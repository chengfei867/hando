import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createDefaultHarnessRegistry, type HarnessRegistry } from "@hando/adapters";
import type {
  BrowserStageState,
  BrowserTakeoverMode,
  HarnessDetectionResult,
  HarnessId,
  HarnessTransport,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";
import {
  buildHandoffPacket,
  inspectGitWorkspace,
  type BuildHandoffInput,
} from "./handoff-builder.js";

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
      title: "初始化 Hando 多 Agent 工作台",
      repoPath: workspaceRoot,
      branch: "main",
      activeHarnessId: "claude-code",
      status: "idle",
      createdAt: now,
      updatedAt: now,
    },
  ];

  const eventsByTask = new Map<string, UnifiedEvent[]>([
    [
      "task_welcome",
      [
        {
          id: "evt_boot_1",
          taskId: "task_welcome",
          harnessId: "claude-code",
          timestamp: now,
          type: "system_notice",
          level: "info",
          message:
            "本地控制面已就绪。你可以在此记录任务指令与关键决策，随时一键交接给 Codex、Claude Code、Antigravity (agy)、dsh 或 OpenCode。",
        },
      ],
    ],
  ]);

  const browserStage: BrowserStageState = {
    sessionId: "browser_shared_01",
    status: "running",
    currentUrl: "http://127.0.0.1:4311",
    cdpEndpoint: "http://127.0.0.1:9222",
    takeoverMode: "agent",
    attachedHarnessId: "claude-code",
  };

  function appendEvent(taskId: string, event: UnifiedEvent): void {
    const list = eventsByTask.get(taskId) ?? [];
    list.push(event);
    eventsByTask.set(taskId, list);
  }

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

      if (req.method === "POST" && url.pathname === "/api/harnesses/launch-plan") {
        const body = await readJsonBody<{
          harnessId?: HarnessId;
          cwd?: string;
          prompt?: string;
          transport?: HarnessTransport;
        }>(req);

        const adapter = registry.get(body.harnessId ?? "codex");
        if (!adapter) {
          sendJson(res, 404, { error: "Unknown harness adapter" });
          return;
        }

        const plan = await adapter.buildLaunchPlan({
          cwd: body.cwd?.trim() || workspaceRoot,
          prompt: body.prompt?.trim() || undefined,
          transport: body.transport,
        });
        sendJson(res, 200, { plan });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/tasks") {
        sendJson(res, 200, {
          tasks,
          eventsByTask: Object.fromEntries(eventsByTask.entries()),
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/tasks") {
        const body = await readJsonBody<{
          title?: string;
          repoPath?: string;
          activeHarnessId?: HarnessId;
        }>(req);

        const timestamp = new Date().toISOString();
        const repoPath = body.repoPath?.trim() || workspaceRoot;
        const git = await inspectGitWorkspace(repoPath);
        const task: TaskWorkspace = {
          id: `task_${randomUUID().slice(0, 8)}`,
          title: body.title?.trim() || "未命名 Agent 任务",
          repoPath,
          branch: git.branch ?? "main",
          activeHarnessId: body.activeHarnessId ?? "codex",
          status: "idle",
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        tasks.unshift(task);
        appendEvent(task.id, {
          id: `evt_${randomUUID().slice(0, 8)}`,
          taskId: task.id,
          harnessId: task.activeHarnessId,
          timestamp,
          type: "system_notice",
          level: "info",
          message: `已创建任务工作区（分支 ${task.branch}），当前挂载 Harness：${task.activeHarnessId}。`,
        });
        sendJson(res, 201, { task, events: eventsByTask.get(task.id) ?? [] });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/events") {
        const body = await readJsonBody<{
          taskId?: string;
          content?: string;
          harnessId?: HarnessId;
        }>(req);
        const task = tasks.find((entry) => entry.id === body.taskId) ?? tasks[0];
        if (!task || !body.content?.trim()) {
          sendJson(res, 400, { error: "taskId and content are required" });
          return;
        }
        const timestamp = new Date().toISOString();
        const event: UnifiedEvent = {
          id: `evt_${randomUUID().slice(0, 8)}`,
          taskId: task.id,
          harnessId: body.harnessId ?? task.activeHarnessId,
          timestamp,
          type: "user_message",
          content: body.content.trim(),
        };
        appendEvent(task.id, event);
        task.updatedAt = timestamp;
        sendJson(res, 201, { event });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/workspace/git") {
        const targetPath = url.searchParams.get("path")?.trim() || workspaceRoot;
        const snapshot = await inspectGitWorkspace(targetPath);
        sendJson(res, 200, { git: snapshot });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/handoff/preview") {
        const body = await readJsonBody<Partial<BuildHandoffInput>>(req);
        const task = tasks.find((entry) => entry.id === body.taskId) ?? tasks[0];
        const fromHarnessId = body.fromHarnessId ?? task?.activeHarnessId ?? "claude-code";
        const toHarnessId = body.toHarnessId ?? "codex";

        const result = await buildHandoffPacket({
          taskId: task?.id ?? "task_ad_hoc",
          fromHarnessId,
          toHarnessId,
          repoPath: body.repoPath ?? task?.repoPath ?? workspaceRoot,
          worktreePath: body.worktreePath ?? task?.worktreePath,
          goal: body.goal?.trim() || task?.title || "继续推进当前任务",
          summary:
            body.summary?.trim() ||
            "已汇总当前任务上下文、Git 变更快照及共享浏览器现场，可交由目标 Harness 无缝接管。",
          decisions: body.decisions ?? [],
          deadEnds: body.deadEnds ?? [],
          blockers: body.blockers ?? [],
          nextSteps: body.nextSteps ?? [],
          handoffNote: body.handoffNote?.trim() || undefined,
          browserCdpUrl: browserStage.cdpEndpoint,
          browserCurrentUrl: browserStage.currentUrl,
          locale: body.locale ?? "zh",
        });

        let handoffEvent: UnifiedEvent | undefined;
        if (task) {
          const timestamp = new Date().toISOString();
          task.activeHarnessId = toHarnessId;
          task.updatedAt = timestamp;
          browserStage.attachedHarnessId = toHarnessId;
          handoffEvent = {
            id: `evt_${randomUUID().slice(0, 8)}`,
            taskId: task.id,
            harnessId: toHarnessId,
            timestamp,
            type: "handoff_created",
            packetId: result.packet.id,
            fromHarnessId,
            toHarnessId,
          };
          appendEvent(task.id, handoffEvent);
        }

        sendJson(res, 200, { ...result, event: handoffEvent });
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
