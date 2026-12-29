import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createDefaultHarnessRegistry, type HarnessRegistry } from "@hando/adapters";
import type {
  BrowserTakeoverMode,
  ForkCompareGroup,
  HarnessDetectionResult,
  HarnessId,
  HarnessTransport,
  TaskWorkspace,
  UnifiedEvent,
  WsClientMessage,
  WsServerMessage,
} from "@hando/protocol";
import { WebSocket, WebSocketServer } from "ws";
import { BROWSER_MCP_TOOLS, BrowserManager } from "./browser-manager.js";
import {
  buildHandoffPacket,
  inspectGitWorkspace,
  type BuildHandoffInput,
} from "./handoff-builder.js";
import { HarnessRunner } from "./harness-runner.js";
import { PtyManager } from "./pty-manager.js";
import { StateStore } from "./store.js";
import { createTaskWorktree, removeTaskWorktree } from "./worktree-manager.js";

export interface DaemonOptions {
  host?: string;
  port?: number;
  workspaceRoot?: string;
  dataDir?: string;
  cdpPort?: number;
  registry?: HarnessRegistry;
}

export interface DaemonHandle {
  server: Server;
  shutdown: () => Promise<void>;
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
    res.setHeader("access-control-allow-methods", "GET,POST,PATCH,DELETE,OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type");
  }
}

export function createDaemonServer(options: DaemonOptions = {}): DaemonHandle {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 4310;
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const registry = options.registry ?? createDefaultHarnessRegistry();
  const store = new StateStore(workspaceRoot, options.dataDir);
  const mcpConfigPath = store.writeBrowserMcpConfig(`http://${host}:${port}`);

  let cachedHarnesses: HarnessDetectionResult[] | undefined;
  const wsClients = new Set<WebSocket>();

  const broadcast = (message: WsServerMessage): void => {
    const serialized = JSON.stringify(message);
    for (const client of wsClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  };

  const browserManager = new BrowserManager(
    store.browserProfileDir,
    {
      onState: (browser) => broadcast({ type: "browser_state", browser }),
      onFrame: (frame) => broadcast({ type: "browser_frame", ...frame }),
    },
    options.cdpPort ?? 9222,
  );
  browserManager.setMcpConfigPath(mcpConfigPath);

  const runner = new HarnessRunner(registry, store, {
    onTaskUpdated: (task) => broadcast({ type: "task_updated", task }),
    onEvent: (taskId, event) => broadcast({ type: "task_event", taskId, event }),
    onEventPatch: (taskId, eventId, content, streaming) =>
      broadcast({ type: "task_event_patch", taskId, eventId, content, streaming }),
  });

  const ptyManager = new PtyManager({
    onData: (sessionId, data) => broadcast({ type: "pty_data", sessionId, data }),
    onExit: (sessionId, exitCode) => broadcast({ type: "pty_exit", sessionId, exitCode }),
  });

  const server = createServer(async (req, res) => {
    applyLocalCors(req, res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;

    try {
      if (req.method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          service: "hando-daemon",
          version: "0.2.0",
          workspaceRoot,
          mcpConfigPath,
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/harnesses") {
        const refresh = url.searchParams.get("refresh") === "1";
        if (!cachedHarnesses || refresh) {
          cachedHarnesses = await registry.detectAll();
        }
        sendJson(res, 200, { harnesses: cachedHarnesses });
        return;
      }

      if (req.method === "POST" && pathname === "/api/harnesses/launch-plan") {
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
          mcpConfigPath: body.harnessId === "claude-code" ? mcpConfigPath : undefined,
        });
        sendJson(res, 200, { plan });
        return;
      }

      if (req.method === "GET" && pathname === "/api/tasks") {
        const state = store.getState();
        sendJson(res, 200, {
          tasks: state.tasks,
          eventsByTask: state.eventsByTask,
          forkGroups: state.forkGroups,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/tasks") {
        const body = await readJsonBody<{
          title?: string;
          repoPath?: string;
          activeHarnessId?: HarnessId;
          useWorktree?: boolean;
        }>(req);

        const timestamp = new Date().toISOString();
        const taskId = `task_${randomUUID().slice(0, 8)}`;
        const title = body.title?.trim() || "未命名 Agent 任务";
        const repoPath = body.repoPath?.trim() || workspaceRoot;
        const activeHarnessId = body.activeHarnessId ?? "claude-code";

        let worktreePath: string | undefined;
        let branch: string | undefined;

        if (body.useWorktree) {
          const wt = await createTaskWorktree(repoPath, store.worktreesDir, taskId, title).catch(
            () => null,
          );
          if (wt) {
            worktreePath = wt.worktreePath;
            branch = wt.branch;
          }
        }

        if (!branch) {
          const git = await inspectGitWorkspace(repoPath);
          branch = git.branch ?? "main";
        }

        const task: TaskWorkspace = {
          id: taskId,
          title,
          repoPath,
          worktreePath,
          branch,
          activeHarnessId,
          decisions: [],
          deadEnds: [],
          status: "idle",
          createdAt: timestamp,
          updatedAt: timestamp,
        };

        const bootEvent: UnifiedEvent = {
          id: `evt_${randomUUID().slice(0, 8)}`,
          taskId,
          harnessId: activeHarnessId,
          timestamp,
          type: "system_notice",
          level: "info",
          message: worktreePath
            ? `已创建独立 Git Worktree 隔离工作区（分支 ${branch}），路径：${worktreePath}`
            : `已创建任务工作区（分支 ${branch}），当前挂载 Harness：${activeHarnessId}`,
        };

        store.addTask(task, [bootEvent]);
        broadcast({ type: "task_updated", task });
        sendJson(res, 201, { task, events: [bootEvent] });
        return;
      }

      const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)(?:\/(run|stop))?$/);
      if (taskMatch) {
        const taskId = decodeURIComponent(taskMatch[1]);
        const subAction = taskMatch[2];
        const task = store.getTask(taskId);
        if (!task) {
          sendJson(res, 404, { error: "Task not found" });
          return;
        }

        if (req.method === "PATCH" && !subAction) {
          const body = await readJsonBody<{
            activeHarnessId?: HarnessId;
            decisions?: string[];
            deadEnds?: string[];
            title?: string;
          }>(req);

          if (body.activeHarnessId) {
            task.activeHarnessId = body.activeHarnessId;
            browserManager.setAttachedHarness(body.activeHarnessId);
          }
          if (Array.isArray(body.decisions)) task.decisions = body.decisions;
          if (Array.isArray(body.deadEnds)) task.deadEnds = body.deadEnds;
          if (body.title?.trim()) task.title = body.title.trim();
          task.updatedAt = new Date().toISOString();
          store.markDirty();
          broadcast({ type: "task_updated", task });
          sendJson(res, 200, { task });
          return;
        }

        if (req.method === "DELETE" && !subAction) {
          runner.stop(taskId);
          const removed = store.deleteTask(taskId);
          if (removed?.worktreePath) {
            await removeTaskWorktree(removed.repoPath, removed.worktreePath);
          }
          sendJson(res, 200, { ok: true, deletedId: taskId });
          return;
        }

        if (req.method === "POST" && subAction === "run") {
          const body = await readJsonBody<{ prompt?: string; harnessId?: HarnessId }>(req);
          if (!body.prompt?.trim()) {
            sendJson(res, 400, { error: "prompt is required" });
            return;
          }
          const result = await runner.runPrompt({
            task,
            prompt: body.prompt.trim(),
            harnessId: body.harnessId ?? task.activeHarnessId,
            mcpConfigPath,
          });
          sendJson(res, result.started ? 202 : 200, { ...result, task });
          return;
        }

        if (req.method === "POST" && subAction === "stop") {
          const stopped = runner.stop(taskId);
          sendJson(res, 200, { stopped });
          return;
        }
      }

      if (req.method === "POST" && pathname === "/api/events") {
        const body = await readJsonBody<{
          taskId?: string;
          content?: string;
          harnessId?: HarnessId;
        }>(req);
        const task = (body.taskId ? store.getTask(body.taskId) : undefined) ?? store.getTasks()[0];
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
        store.appendEvent(task.id, event);
        task.updatedAt = timestamp;
        store.markDirty();
        broadcast({ type: "task_event", taskId: task.id, event });
        sendJson(res, 201, { event });
        return;
      }

      if (req.method === "GET" && pathname === "/api/workspace/git") {
        const targetPath = url.searchParams.get("path")?.trim() || workspaceRoot;
        const snapshot = await inspectGitWorkspace(targetPath);
        sendJson(res, 200, { git: snapshot });
        return;
      }

      if (req.method === "POST" && pathname === "/api/handoff/preview") {
        const body = await readJsonBody<
          Partial<BuildHandoffInput> & {
            commit?: boolean;
            autoRun?: boolean;
            overrideMarkdown?: string;
          }
        >(req);

        const task = (body.taskId ? store.getTask(body.taskId) : undefined) ?? store.getTasks()[0];
        const fromHarnessId = body.fromHarnessId ?? task?.activeHarnessId ?? "claude-code";
        const toHarnessId = body.toHarnessId ?? "codex";
        const browser = browserManager.getState();

        const built = await buildHandoffPacket({
          taskId: task?.id ?? "task_ad_hoc",
          fromHarnessId,
          toHarnessId,
          repoPath: body.repoPath ?? task?.repoPath ?? workspaceRoot,
          worktreePath: body.worktreePath ?? task?.worktreePath,
          goal: body.goal?.trim() || task?.title || "继续推进当前任务",
          summary: body.summary,
          recentEvents: task ? store.getEvents(task.id) : undefined,
          decisions: body.decisions ?? task?.decisions ?? [],
          deadEnds: body.deadEnds ?? task?.deadEnds ?? [],
          blockers: body.blockers ?? [],
          nextSteps: body.nextSteps ?? [],
          handoffNote: body.handoffNote?.trim() || undefined,
          browserCdpUrl: browser.cdpEndpoint,
          browserCurrentUrl: browser.currentUrl,
          locale: body.locale ?? "zh",
        });

        const finalMarkdown = body.overrideMarkdown?.trim() || built.markdown;
        let filePath: string | undefined;
        let handoffEvent: UnifiedEvent | undefined;
        let runResult: { started: boolean; error?: string } | undefined;

        if (body.commit !== false) {
          filePath = store.saveHandoffMarkdown(built.packet.id, finalMarkdown);
          if (task) {
            const timestamp = new Date().toISOString();
            task.activeHarnessId = toHarnessId;
            task.updatedAt = timestamp;
            browserManager.setAttachedHarness(toHarnessId);
            handoffEvent = {
              id: `evt_${randomUUID().slice(0, 8)}`,
              taskId: task.id,
              harnessId: toHarnessId,
              timestamp,
              type: "handoff_created",
              packetId: built.packet.id,
              fromHarnessId,
              toHarnessId,
              filePath,
              markdown: finalMarkdown,
            };
            store.appendEvent(task.id, handoffEvent);
            store.markDirty();
            broadcast({ type: "task_event", taskId: task.id, event: handoffEvent });
            broadcast({ type: "task_updated", task });

            if (body.autoRun) {
              runResult = await runner.runPrompt({
                task,
                harnessId: toHarnessId,
                prompt: finalMarkdown,
                mcpConfigPath,
              });
            }
          }
        }

        sendJson(res, 200, {
          packet: built.packet,
          markdown: finalMarkdown,
          filePath,
          event: handoffEvent,
          runResult,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/fork-compare") {
        const body = await readJsonBody<{
          sourceTaskId?: string;
          prompt?: string;
          harnessA?: HarnessId;
          harnessB?: HarnessId;
          useWorktrees?: boolean;
          autoRun?: boolean;
        }>(req);

        const sourceTask =
          (body.sourceTaskId ? store.getTask(body.sourceTaskId) : undefined) ?? store.getTasks()[0];
        const repoPath = sourceTask?.repoPath ?? workspaceRoot;
        const prompt = body.prompt?.trim();
        if (!prompt) {
          sendJson(res, 400, { error: "prompt is required" });
          return;
        }

        const harnessA = body.harnessA ?? "claude-code";
        const harnessB = body.harnessB ?? "codex";
        const groupId = `fork_${randomUUID().slice(0, 8)}`;
        const timestamp = new Date().toISOString();

        const createBranchTask = async (harnessId: HarnessId, label: string): Promise<TaskWorkspace> => {
          const taskId = `task_${randomUUID().slice(0, 8)}`;
          const title = `[对比 ${label}] ${prompt.slice(0, 26)}`;
          let worktreePath: string | undefined;
          let branch: string | undefined;

          if (body.useWorktrees !== false) {
            const wt = await createTaskWorktree(
              repoPath,
              store.worktreesDir,
              taskId,
              `${harnessId}-${label}`,
            ).catch(() => null);
            if (wt) {
              worktreePath = wt.worktreePath;
              branch = wt.branch;
            }
          }
          if (!branch) {
            const git = await inspectGitWorkspace(repoPath);
            branch = git.branch ?? "main";
          }

          const task: TaskWorkspace = {
            id: taskId,
            title,
            repoPath,
            worktreePath,
            branch,
            activeHarnessId: harnessId,
            decisions: sourceTask ? [...sourceTask.decisions] : [],
            deadEnds: sourceTask ? [...sourceTask.deadEnds] : [],
            parentTaskId: sourceTask?.id,
            forkGroupId: groupId,
            status: "idle",
            createdAt: timestamp,
            updatedAt: timestamp,
          };

          store.addTask(task, [
            {
              id: `evt_${randomUUID().slice(0, 8)}`,
              taskId,
              harnessId,
              timestamp,
              type: "system_notice",
              level: "info",
              message: worktreePath
                ? `分叉对比任务已就绪（独立分支 ${branch}，路径 ${worktreePath}）`
                : `分叉对比任务已就绪（${harnessId}）`,
            },
          ]);
          broadcast({ type: "task_updated", task });
          return task;
        };

        const [leftTask, rightTask] = await Promise.all([
          createBranchTask(harnessA, "A"),
          createBranchTask(harnessB, "B"),
        ]);

        const group: ForkCompareGroup = {
          id: groupId,
          sourceTaskId: sourceTask?.id,
          prompt,
          leftTaskId: leftTask.id,
          rightTaskId: rightTask.id,
          createdAt: timestamp,
        };
        store.addForkGroup(group);

        if (body.autoRun !== false) {
          void runner.runPrompt({ task: leftTask, harnessId: harnessA, prompt, mcpConfigPath });
          void runner.runPrompt({ task: rightTask, harnessId: harnessB, prompt, mcpConfigPath });
        }

        sendJson(res, 201, { group, leftTask, rightTask });
        return;
      }

      if (req.method === "GET" && pathname === "/api/stage/browser") {
        sendJson(res, 200, { browser: browserManager.getState() });
        return;
      }

      if (req.method === "POST" && pathname === "/api/stage/browser/start") {
        const body = await readJsonBody<{ url?: string }>(req);
        const browser = await browserManager.start(body.url);
        sendJson(res, 200, { browser });
        return;
      }

      if (req.method === "POST" && pathname === "/api/stage/browser/stop") {
        const browser = await browserManager.stop();
        sendJson(res, 200, { browser });
        return;
      }

      if (req.method === "POST" && pathname === "/api/stage/browser/mode") {
        const body = await readJsonBody<{
          takeoverMode?: BrowserTakeoverMode;
          currentUrl?: string;
        }>(req);

        if (body.takeoverMode === "human" || body.takeoverMode === "agent") {
          browserManager.setTakeoverMode(body.takeoverMode);
        }
        if (body.currentUrl?.trim()) {
          await browserManager.navigate(body.currentUrl.trim());
        }
        sendJson(res, 200, { browser: browserManager.getState() });
        return;
      }

      if (req.method === "POST" && pathname === "/api/stage/browser/navigate") {
        const body = await readJsonBody<{ url?: string }>(req);
        if (!body.url?.trim()) {
          sendJson(res, 400, { error: "url is required" });
          return;
        }
        const browser = await browserManager.navigate(body.url.trim());
        sendJson(res, 200, { browser });
        return;
      }

      if (req.method === "POST" && pathname === "/api/stage/browser/action") {
        const body = await readJsonBody<{ action?: "back" | "forward" | "reload" }>(req);
        const browser = await browserManager.pageAction(body.action ?? "reload");
        sendJson(res, 200, { browser });
        return;
      }

      if (req.method === "GET" && pathname === "/api/browser-mcp/tools") {
        sendJson(res, 200, { tools: BROWSER_MCP_TOOLS });
        return;
      }

      if (req.method === "POST" && pathname === "/api/browser-mcp/call") {
        const body = await readJsonBody<{ name?: string; arguments?: Record<string, unknown> }>(req);
        const result = await browserManager.executeMcpTool(body.name ?? "", body.arguments ?? {});
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Internal server error";
      sendJson(res, 500, { error: message });
    }
  });

  const wss = new WebSocketServer({ server, path: "/ws" });
  wss.on("connection", (ws) => {
    wsClients.add(ws);
    ws.send(JSON.stringify({ type: "browser_state", browser: browserManager.getState() }));
    const lastFrame = browserManager.getLastFrame();
    if (lastFrame) {
      ws.send(JSON.stringify({ type: "browser_frame", ...lastFrame }));
    }

    ws.on("message", async (raw) => {
      let msg: WsClientMessage;
      try {
        msg = JSON.parse(raw.toString("utf-8")) as WsClientMessage;
      } catch {
        return;
      }

      if (msg.type === "pty_open") {
        const task = msg.taskId ? store.getTask(msg.taskId) : undefined;
        const cwd = msg.cwd || task?.worktreePath || task?.repoPath || workspaceRoot;
        let command = process.env.SHELL || "/bin/zsh";
        let args: string[] = [];

        if (msg.harnessId && msg.harnessId !== "shell") {
          const adapter = registry.get(msg.harnessId);
          if (adapter) {
            const det = await adapter.detect();
            if (det.installed && det.binaryPath) {
              const plan = await adapter.buildLaunchPlan({
                cwd,
                transport: "pty",
                mcpConfigPath: msg.harnessId === "claude-code" ? mcpConfigPath : undefined,
              });
              command = det.binaryPath;
              args = plan.args;
            } else {
              ws.send(
                JSON.stringify({
                  type: "pty_data",
                  sessionId: msg.sessionId,
                  data: `\x1b[33m[hando] 未检测到 ${adapter.descriptor.displayName}，已自动回退到本机 Shell。\x1b[0m\r\n`,
                }),
              );
            }
          }
        }

        const opened = ptyManager.open({
          sessionId: msg.sessionId,
          command,
          args,
          cwd,
          cols: msg.cols,
          rows: msg.rows,
        });
        ws.send(
          JSON.stringify({
            type: "pty_opened",
            sessionId: msg.sessionId,
            command: opened.command,
            cwd: opened.cwd,
          }),
        );
        return;
      }

      if (msg.type === "pty_input") {
        ptyManager.write(msg.sessionId, msg.data);
        return;
      }

      if (msg.type === "pty_resize") {
        ptyManager.resize(msg.sessionId, msg.cols, msg.rows);
        return;
      }

      if (msg.type === "pty_close") {
        ptyManager.close(msg.sessionId);
        return;
      }

      if (msg.type === "browser_mouse") {
        if (browserManager.getState().takeoverMode === "human") {
          await browserManager.dispatchMouse(msg);
        }
        return;
      }

      if (msg.type === "browser_key") {
        if (browserManager.getState().takeoverMode === "human") {
          await browserManager.dispatchKey(msg);
        }
      }
    });

    ws.on("close", () => {
      wsClients.delete(ws);
    });
  });

  const shutdown = async () => {
    runner.stopAll();
    ptyManager.closeAll();
    await browserManager.stop();
    store.flushSync();
    for (const client of wsClients) {
      client.close();
    }
    wss.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return { server, shutdown };
}
