import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createDefaultHarnessRegistry, type HarnessRegistry } from "@hando/adapters";
import type {
  BrowserTakeoverMode,
  ChatAttachment,
  ForkCompareGroup,
  HandoffContextStrategy,
  HandoffTransferMode,
  HarnessDetectionResult,
  HarnessId,
  HarnessModelConfig,
  HarnessQuotaSnapshot,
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
  exportCleanedSessionHistory,
  generateSourceAgentSummary,
  inspectGitWorkspace,
  type BuildHandoffInput,
} from "./handoff-builder.js";
import { HarnessRunner } from "./harness-runner.js";
import { PtyManager } from "./pty-manager.js";
import { materializeImportedTask, scanExternalSessions } from "./session-importer.js";
import { SessionWatcher } from "./session-watcher.js";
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
  let cachedQuotas: Record<string, HarnessQuotaSnapshot> = {};
  let lastQuotaFetchAt = 0;
  const QUOTA_CACHE_TTL_MS = 60_000;
  const wsClients = new Set<WebSocket>();

  const broadcast = (message: WsServerMessage): void => {
    const serialized = JSON.stringify(message);
    for (const client of wsClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  };

  const fetchQuotas = async (opts?: {
    force?: boolean;
    harnessId?: HarnessId;
  }): Promise<Record<string, HarnessQuotaSnapshot>> => {
    if (!cachedHarnesses) {
      cachedHarnesses = await registry.detectAll();
    }
    const installedIds = cachedHarnesses.filter((h) => h.installed).map((h) => h.id);

    if (opts?.harnessId) {
      const snap = await registry.fetchQuota(opts.harnessId);
      if (snap) {
        cachedQuotas = { ...cachedQuotas, [opts.harnessId]: snap };
        broadcast({ type: "quotas_updated", quotas: cachedQuotas });
      }
      return cachedQuotas;
    }

    const now = Date.now();
    if (
      !opts?.force &&
      Object.keys(cachedQuotas).length > 0 &&
      now - lastQuotaFetchAt < QUOTA_CACHE_TTL_MS
    ) {
      return cachedQuotas;
    }

    if (installedIds.length === 0) {
      return cachedQuotas;
    }

    const fresh = await registry.fetchAllQuotas(installedIds);
    cachedQuotas = { ...cachedQuotas, ...fresh };
    lastQuotaFetchAt = Date.now();
    broadcast({ type: "quotas_updated", quotas: cachedQuotas });
    return cachedQuotas;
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

  let sessionWatcher: SessionWatcher;

  const runner = new HarnessRunner(registry, store, {
    onTaskUpdated: (task) => broadcast({ type: "task_updated", task }),
    onEvent: (taskId, event) => broadcast({ type: "task_event", taskId, event }),
    onEventPatch: (taskId, eventId, patch) =>
      broadcast({
        type: "task_event_patch",
        taskId,
        eventId,
        content: patch.content,
        thinking: patch.thinking,
        thinkingStreaming: patch.thinkingStreaming,
        model: patch.model,
        streaming: patch.streaming,
      }),
    onQueueUpdated: (taskId, queue) => broadcast({ type: "task_queue_updated", taskId, queue }),
    onRunFinished: (taskId) => {
      const finishedTask = store.getTask(taskId);
      // Reconcile disk transcript once a Hando-driven run on an imported session completes
      if (finishedTask?.importedFrom?.sourcePath) {
        setTimeout(() => {
          if (!runner.isRunning(taskId) && sessionWatcher.isWatching(taskId)) {
            sessionWatcher.syncOnce(taskId);
          }
        }, 350);
      }
      // Refresh remaining quota / usage for the harness that just ran
      if (finishedTask?.activeHarnessId) {
        setTimeout(() => {
          void fetchQuotas({ force: true, harnessId: finishedTask.activeHarnessId }).catch(
            () => undefined,
          );
        }, 600);
      }
    },
  });

  const ptyManager = new PtyManager({
    onData: (sessionId, data) => broadcast({ type: "pty_data", sessionId, data }),
    onExit: (sessionId, exitCode) => broadcast({ type: "pty_exit", sessionId, exitCode }),
  });

  sessionWatcher = new SessionWatcher(store, {
    onTaskUpdated: (task) => broadcast({ type: "task_updated", task }),
    isTaskRunning: (taskId) => runner.isRunning(taskId),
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
          version: "0.3.0",
          workspaceRoot,
          mcpConfigPath,
          activeSessionWatchers: sessionWatcher.getActiveWatchCount(),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/harnesses") {
        const refresh = url.searchParams.get("refresh") === "1";
        if (!cachedHarnesses || refresh) {
          cachedHarnesses = await registry.detectAll();
        }
        sendJson(res, 200, {
          harnesses: cachedHarnesses,
          harnessModels: store.getHarnessModels(),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/models") {
        sendJson(res, 200, { harnessModels: store.getHarnessModels() });
        return;
      }

      if (req.method === "GET" && pathname === "/api/quotas") {
        const refresh = url.searchParams.get("refresh") === "1";
        const rawHarnessId = url.searchParams.get("harnessId")?.trim() as HarnessId | undefined;
        const quotas = await fetchQuotas({
          force: refresh,
          harnessId: rawHarnessId || undefined,
        });
        sendJson(res, 200, { quotas });
        return;
      }

      if (req.method === "PATCH" && pathname === "/api/models") {
        const body = await readJsonBody<{ harnessModels?: HarnessModelConfig }>(req);
        const harnessModels = store.setHarnessModels(body.harnessModels ?? {});
        broadcast({ type: "models_updated", harnessModels });
        sendJson(res, 200, { harnessModels });
        return;
      }

      if (req.method === "POST" && pathname === "/api/harnesses/launch-plan") {
        const body = await readJsonBody<{
          harnessId?: HarnessId;
          cwd?: string;
          prompt?: string;
          model?: string;
          transport?: HarnessTransport;
        }>(req);

        const harnessId = body.harnessId ?? "codex";
        const adapter = registry.get(harnessId);
        if (!adapter) {
          sendJson(res, 404, { error: "Unknown harness adapter" });
          return;
        }

        const plan = await adapter.buildLaunchPlan({
          cwd: body.cwd?.trim() || workspaceRoot,
          prompt: body.prompt?.trim() || undefined,
          model: body.model?.trim() || store.getHarnessModel(harnessId),
          transport: body.transport,
          mcpConfigPath: harnessId === "claude-code" ? mcpConfigPath : undefined,
        });
        sendJson(res, 200, { plan });
        return;
      }

      if (req.method === "GET" && pathname === "/api/tasks") {
        const state = store.getState();
        sendJson(res, 200, {
          tasks: state.tasks,
          eventsByTask: state.eventsByTask,
          queuedByTask: runner.getAllQueues(),
          forkGroups: state.forkGroups,
          harnessModels: store.getHarnessModels(),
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

        const initialEvents: UnifiedEvent[] = worktreePath
          ? [
              {
                id: `evt_${randomUUID().slice(0, 8)}`,
                taskId,
                harnessId: activeHarnessId,
                timestamp,
                type: "system_notice",
                level: "info",
                message: `已创建独立 Git Worktree 隔离工作区（分支 ${branch}）`,
              },
            ]
          : [];

        store.addTask(task, initialEvents);
        broadcast({ type: "task_updated", task });
        sendJson(res, 201, { task, events: initialEvents });
        return;
      }

      if (req.method === "POST" && pathname === "/api/tasks/batch-delete") {
        const body = await readJsonBody<{ taskIds?: string[] }>(req);
        const ids = Array.isArray(body.taskIds)
          ? Array.from(new Set(body.taskIds.filter((x): x is string => typeof x === "string" && x.trim().length > 0)))
          : [];
        if (ids.length === 0) {
          sendJson(res, 400, { error: "taskIds is required" });
          return;
        }
        const deletedIds: string[] = [];
        for (const id of ids) {
          runner.stop(id);
          runner.clearQueue(id);
          sessionWatcher.stopTask(id);
          const removed = store.deleteTask(id);
          if (removed) {
            deletedIds.push(id);
            if (removed.worktreePath) {
              await removeTaskWorktree(removed.repoPath, removed.worktreePath).catch(() => undefined);
            }
          }
        }
        sendJson(res, 200, {
          ok: true,
          deletedIds,
          remainingCount: store.getTasks().length,
        });
        return;
      }

      const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)(?:\/(run|stop|sync))?$/);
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
          runner.clearQueue(taskId);
          sessionWatcher.stopTask(taskId);
          const removed = store.deleteTask(taskId);
          if (removed?.worktreePath) {
            await removeTaskWorktree(removed.repoPath, removed.worktreePath);
          }
          sendJson(res, 200, { ok: true, deletedId: taskId });
          return;
        }

        if (req.method === "POST" && subAction === "run") {
          const body = await readJsonBody<{
            prompt?: string;
            attachments?: ChatAttachment[];
            harnessId?: HarnessId;
            model?: string;
            deliveryMode?: "queue" | "interrupt";
          }>(req);
          const attachments = Array.isArray(body.attachments) ? body.attachments : [];
          const trimmedPrompt = body.prompt?.trim() ?? "";
          if (!trimmedPrompt && attachments.length === 0) {
            sendJson(res, 400, { error: "prompt or attachments is required" });
            return;
          }
          const result = await runner.runPrompt({
            task,
            prompt: trimmedPrompt,
            attachments,
            harnessId: body.harnessId ?? task.activeHarnessId,
            model: body.model,
            mcpConfigPath,
            deliveryMode: body.deliveryMode,
          });
          sendJson(res, result.started || result.queued || result.interrupted ? 202 : 200, {
            ...result,
            task,
          });
          return;
        }

        if (req.method === "POST" && subAction === "stop") {
          const stopped = runner.stop(taskId);
          sendJson(res, 200, { stopped });
          return;
        }

        if (req.method === "POST" && subAction === "sync") {
          const result = sessionWatcher.syncOnce(taskId);
          sendJson(res, 200, result);
          return;
        }
      }

      const queueMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/queue\/([^/]+)(?:\/(send-now))?$/);
      if (queueMatch) {
        const taskId = decodeURIComponent(queueMatch[1]);
        const queueId = decodeURIComponent(queueMatch[2]);
        const queueAction = queueMatch[3];
        const task = store.getTask(taskId);
        if (!task) {
          sendJson(res, 404, { error: "Task not found" });
          return;
        }

        if (req.method === "DELETE" && !queueAction) {
          const queue = runner.removeQueuedPrompt(taskId, queueId);
          sendJson(res, 200, { queue });
          return;
        }

        if (req.method === "POST" && queueAction === "send-now") {
          const result = await runner.sendQueuedNow(task, queueId, mcpConfigPath);
          sendJson(res, result.started || result.interrupted ? 202 : 200, result);
          return;
        }
      }

      if (req.method === "POST" && pathname === "/api/attachments") {
        const body = await readJsonBody<{
          name?: string;
          mimeType?: string;
          dataBase64?: string;
        }>(req);
        if (!body.mimeType || !body.dataBase64) {
          sendJson(res, 400, { error: "mimeType and dataBase64 are required" });
          return;
        }
        const attachment = store.saveImageAttachment({
          name: body.name,
          mimeType: body.mimeType,
          dataBase64: body.dataBase64,
        });
        sendJson(res, 201, { attachment });
        return;
      }

      const attachmentMatch = pathname.match(/^\/api\/attachments\/([^/]+)$/);
      if (req.method === "GET" && attachmentMatch) {
        const filename = decodeURIComponent(attachmentMatch[1]);
        const found = store.getAttachmentFile(filename);
        if (!found) {
          sendJson(res, 404, { error: "Attachment not found" });
          return;
        }
        const bytes = readFileSync(found.filePath);
        res.writeHead(200, {
          "content-type": found.mimeType,
          "content-length": String(bytes.length),
          "cache-control": "public, max-age=86400",
        });
        res.end(bytes);
        return;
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

      if (req.method === "GET" && pathname === "/api/fs/list") {
        const home = homedir();
        const requested = url.searchParams.get("path")?.trim();
        const currentPath = requested ? resolve(requested.replace(/^~(?=$|\/)/, home)) : home;

        if (!existsSync(currentPath)) {
          sendJson(res, 404, { error: "Directory not found" });
          return;
        }

        const directories: Array<{ name: string; path: string; isGitRepo: boolean }> = [];
        try {
          const names = readdirSync(currentPath);
          for (const name of names) {
            if (name.startsWith(".")) continue;
            const full = join(currentPath, name);
            try {
              if (!statSync(full).isDirectory()) continue;
              directories.push({
                name,
                path: full,
                isGitRepo: existsSync(join(full, ".git")),
              });
            } catch {
              // skip unreadable entries
            }
          }
        } catch {
          // ignore permission errors
        }

        directories.sort((a, b) => {
          if (a.isGitRepo !== b.isGitRepo) return a.isGitRepo ? -1 : 1;
          return a.name.localeCompare(b.name);
        });

        const parentPath = dirname(currentPath);
        const quickRoots = [
          { label: "当前工作区", path: workspaceRoot },
          { label: "workspace", path: join(home, "workspace") },
          { label: "主目录 (~)", path: home },
        ].filter((item, idx, arr) => existsSync(item.path) && arr.findIndex((x) => x.path === item.path) === idx);

        sendJson(res, 200, {
          currentPath,
          parentPath: parentPath !== currentPath ? parentPath : null,
          isGitRepo: existsSync(join(currentPath, ".git")),
          directories: directories.slice(0, 120),
          quickRoots,
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/import/scan") {
        const maxPerHarness = Number(url.searchParams.get("limit") ?? "30");
        const parsed = scanExternalSessions(store.getTasks(), {
          maxPerHarness: Number.isFinite(maxPerHarness) ? Math.min(80, Math.max(5, maxPerHarness)) : 30,
          includeEvents: false,
        });
        sendJson(res, 200, { sessions: parsed.map((p) => p.meta) });
        return;
      }

      if (req.method === "POST" && pathname === "/api/import/sessions") {
        const body = await readJsonBody<{
          mode?: "all" | "selected";
          keys?: string[];
          harnessIds?: HarnessId[];
          maxPerHarness?: number;
        }>(req);

        const parsed = scanExternalSessions(store.getTasks(), {
          maxPerHarness: body.maxPerHarness ?? 30,
          includeEvents: true,
        });

        const keySet = body.keys ? new Set(body.keys) : null;
        const harnessSet = body.harnessIds?.length ? new Set(body.harnessIds) : null;

        const importedTasks: TaskWorkspace[] = [];
        const importedEventsByTask: Record<string, UnifiedEvent[]> = {};
        let skippedCount = 0;

        for (const entry of parsed) {
          const compositeKey = `${entry.meta.harnessId}:${entry.meta.externalId}`;
          if (harnessSet && !harnessSet.has(entry.meta.harnessId)) continue;
          if (body.mode === "selected" && keySet && !keySet.has(compositeKey)) continue;

          if (entry.meta.alreadyImported) {
            skippedCount++;
            continue;
          }

          const { task, events } = materializeImportedTask(entry);
          store.addTask(task, events);
          importedTasks.push(task);
          importedEventsByTask[task.id] = events;
          broadcast({ type: "task_updated", task });
        }

        sendJson(res, 200, {
          importedCount: importedTasks.length,
          skippedCount,
          tasks: importedTasks,
          eventsByTask: importedEventsByTask,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/handoff/summarize") {
        const body = await readJsonBody<{
          taskId?: string;
          fromHarnessId?: HarnessId;
          toHarnessId?: HarnessId;
          handoffNote?: string;
          locale?: "zh" | "en";
        }>(req);

        const task = (body.taskId ? store.getTask(body.taskId) : undefined) ?? store.getTasks()[0];
        if (!task) {
          sendJson(res, 404, { ok: false, error: "Task not found", suggestTargetDigest: true });
          return;
        }
        const fromHarnessId = body.fromHarnessId ?? task.activeHarnessId;
        const toHarnessId = body.toHarnessId ?? "codex";
        const locale = body.locale ?? "zh";

        if (runner.isRunning(task.id)) {
          sendJson(res, 200, {
            ok: false,
            error: "当前会话正在运行中，请等待本轮结束或改用「新 Agent 自主消化历史」模式。",
            suggestTargetDigest: true,
          });
          return;
        }

        const exported = exportCleanedSessionHistory({
          task,
          events: store.getEvents(task.id),
          handoffsDir: store.handoffsDir,
          locale,
        });

        const summaryRes = await generateSourceAgentSummary({
          task,
          sourceHarnessId: fromHarnessId,
          toHarnessId,
          handoffNote: body.handoffNote,
          historyFilePath: exported.filePath,
          locale,
          registry,
          store,
        });

        if (!summaryRes.ok || !summaryRes.summaryMarkdown) {
          sendJson(res, 200, {
            ...summaryRes,
            historyFilePath: exported.filePath,
            historyTurnCount: exported.turnCount,
            historyCharCount: exported.charCount,
          });
          return;
        }

        const browser = browserManager.getState();
        const built = await buildHandoffPacket({
          taskId: task.id,
          fromHarnessId,
          toHarnessId,
          sourceSessionId: task.harnessSessions?.[fromHarnessId],
          repoPath: task.repoPath,
          worktreePath: task.worktreePath,
          goal: task.title,
          strategy: "source_summary",
          historyFilePath: exported.filePath,
          historyTurnCount: exported.turnCount,
          sourceSummaryMarkdown: summaryRes.summaryMarkdown,
          recentEvents: store.getEvents(task.id),
          decisions: task.decisions,
          deadEnds: task.deadEnds,
          handoffNote: body.handoffNote?.trim() || undefined,
          browserCdpUrl: browser.cdpEndpoint,
          browserCurrentUrl: browser.currentUrl,
          locale,
        });

        sendJson(res, 200, {
          ok: true,
          summaryMarkdown: summaryRes.summaryMarkdown,
          model: summaryRes.model,
          durationMs: summaryRes.durationMs,
          usedNativeSession: summaryRes.usedNativeSession,
          historyFilePath: exported.filePath,
          historyTurnCount: exported.turnCount,
          historyCharCount: exported.charCount,
          packet: built.packet,
          markdown: built.markdown,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/handoff/preview") {
        const body = await readJsonBody<
          Partial<BuildHandoffInput> & {
            commit?: boolean;
            autoRun?: boolean;
            handoffMode?: HandoffTransferMode;
            strategy?: HandoffContextStrategy;
            sourceSummaryMarkdown?: string;
            useWorktree?: boolean;
            overrideMarkdown?: string;
            targetModel?: string;
          }
        >(req);

        const task = (body.taskId ? store.getTask(body.taskId) : undefined) ?? store.getTasks()[0];
        const fromHarnessId = body.fromHarnessId ?? task?.activeHarnessId ?? "claude-code";
        const toHarnessId = body.toHarnessId ?? "codex";
        const handoffMode: HandoffTransferMode = body.handoffMode === "fork" ? "fork" : "transfer";
        const strategy: HandoffContextStrategy =
          body.strategy === "source_summary" ||
          body.strategy === "target_digest" ||
          body.strategy === "quick_snapshot"
            ? body.strategy
            : "quick_snapshot";
        const browser = browserManager.getState();

        // Always export a clean denoised history file for the source session so all 3 strategies
        // have a reliable full-context reference on disk (<5ms local write)
        const exportedHistory = task
          ? exportCleanedSessionHistory({
              task,
              events: store.getEvents(task.id),
              handoffsDir: store.handoffsDir,
              locale: body.locale ?? "zh",
            })
          : undefined;

        const built = await buildHandoffPacket({
          taskId: task?.id ?? "task_ad_hoc",
          fromHarnessId,
          toHarnessId,
          sourceSessionId: task?.harnessSessions?.[fromHarnessId],
          repoPath: body.repoPath ?? task?.repoPath ?? workspaceRoot,
          worktreePath: body.worktreePath ?? task?.worktreePath,
          goal: body.goal?.trim() || task?.title || "继续推进当前任务",
          summary: body.summary,
          strategy,
          historyFilePath: exportedHistory?.filePath,
          historyTurnCount: exportedHistory?.turnCount,
          sourceSummaryMarkdown: body.sourceSummaryMarkdown,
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
        let targetTask: TaskWorkspace | undefined = task;
        let targetEvents: UnifiedEvent[] | undefined;
        let runResult: { started: boolean; error?: string } | undefined;

        if (body.commit !== false) {
          filePath = store.saveHandoffMarkdown(built.packet.id, finalMarkdown);
          if (task) {
            const timestamp = new Date().toISOString();

            if (handoffMode === "fork") {
              // Fork mode: keep original session intact under source harness, create a copy under target harness in the same workspace
              const newTaskId = `task_${randomUUID().slice(0, 8)}`;
              let worktreePath: string | undefined;
              let branch = task.branch ?? "main";

              if (body.useWorktree) {
                const wt = await createTaskWorktree(
                  task.repoPath,
                  store.worktreesDir,
                  newTaskId,
                  `${toHarnessId}-fork`,
                ).catch(() => null);
                if (wt) {
                  worktreePath = wt.worktreePath;
                  branch = wt.branch;
                }
              }

              const forkedTask: TaskWorkspace = {
                id: newTaskId,
                title: task.title.startsWith("[Fork]") ? task.title : `[Fork] ${task.title}`,
                repoPath: task.repoPath,
                worktreePath,
                branch,
                activeHarnessId: toHarnessId,
                decisions: [...task.decisions],
                deadEnds: [...task.deadEnds],
                parentTaskId: task.id,
                handoffOrigin: {
                  mode: "fork",
                  fromTaskId: task.id,
                  fromHarnessId,
                  packetId: built.packet.id,
                },
                status: "idle",
                createdAt: timestamp,
                updatedAt: timestamp,
              };

              const targetEvent: UnifiedEvent = {
                id: `evt_${randomUUID().slice(0, 8)}`,
                taskId: newTaskId,
                harnessId: toHarnessId,
                timestamp,
                type: "handoff_created",
                packetId: built.packet.id,
                mode: "fork",
                fromHarnessId,
                toHarnessId,
                targetTaskId: newTaskId,
                filePath,
                markdown: finalMarkdown,
              };

              const sourceMarkerEvent: UnifiedEvent = {
                id: `evt_${randomUUID().slice(0, 8)}`,
                taskId: task.id,
                harnessId: fromHarnessId,
                timestamp,
                type: "handoff_created",
                packetId: built.packet.id,
                mode: "fork",
                fromHarnessId,
                toHarnessId,
                targetTaskId: newTaskId,
                filePath,
                markdown: finalMarkdown,
              };

              store.addTask(forkedTask, [targetEvent]);
              store.appendEvent(task.id, sourceMarkerEvent);
              task.updatedAt = timestamp;
              store.markDirty();

              browserManager.setAttachedHarness(toHarnessId);
              broadcast({ type: "task_event", taskId: task.id, event: sourceMarkerEvent });
              broadcast({ type: "task_updated", task: forkedTask });
              broadcast({ type: "task_event", taskId: newTaskId, event: targetEvent });

              targetTask = forkedTask;
              handoffEvent = targetEvent;

              if (body.autoRun) {
                runResult = await runner.runPrompt({
                  task: forkedTask,
                  harnessId: toHarnessId,
                  model: body.targetModel,
                  prompt: finalMarkdown,
                  mcpConfigPath,
                  additionalDirs: [store.handoffsDir],
                  isHandoffPayload: true,
                  handoffPacketId: built.packet.id,
                });
              }

              // Read events AFTER autoRun so initial user_message & streaming assistant placeholder
              // emitted during runPrompt are included (preventing HTTP response from wiping WS events)
              targetEvents = [...store.getEvents(forkedTask.id)];
            } else {
              // Transfer mode: move this session completely to target harness in the same workspace
              task.activeHarnessId = toHarnessId;
              task.handoffOrigin = {
                mode: "transfer",
                fromTaskId: task.id,
                fromHarnessId,
                packetId: built.packet.id,
              };
              task.updatedAt = timestamp;
              browserManager.setAttachedHarness(toHarnessId);
              handoffEvent = {
                id: `evt_${randomUUID().slice(0, 8)}`,
                taskId: task.id,
                harnessId: toHarnessId,
                timestamp,
                type: "handoff_created",
                packetId: built.packet.id,
                mode: "transfer",
                fromHarnessId,
                toHarnessId,
                targetTaskId: task.id,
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
                  model: body.targetModel,
                  prompt: finalMarkdown,
                  mcpConfigPath,
                  additionalDirs: [store.handoffsDir],
                  isHandoffPayload: true,
                  handoffPacketId: built.packet.id,
                });
              }
            }
          }
        }

        sendJson(res, 200, {
          packet: built.packet,
          markdown: finalMarkdown,
          filePath,
          strategy,
          historyFilePath: exportedHistory?.filePath,
          historyTurnCount: exportedHistory?.turnCount,
          historyCharCount: exportedHistory?.charCount,
          mode: handoffMode,
          targetTask,
          targetEvents,
          event: handoffEvent,
          runResult,
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/fork-compare") {
        const body = await readJsonBody<{
          sourceTaskId?: string | null;
          repoPath?: string;
          prompt?: string;
          harnessA?: HarnessId;
          harnessB?: HarnessId;
          useWorktrees?: boolean;
          autoRun?: boolean;
        }>(req);

        const hasSource = Boolean(body.sourceTaskId && body.sourceTaskId !== "none");
        const sourceTask = hasSource && body.sourceTaskId ? store.getTask(body.sourceTaskId) : undefined;
        const repoPath = body.repoPath?.trim() || sourceTask?.repoPath || workspaceRoot;
        const prompt = body.prompt?.trim();
        if (!prompt) {
          sendJson(res, 400, { error: "prompt is required" });
          return;
        }

        const harnessA = body.harnessA ?? "claude-code";
        const harnessB = body.harnessB ?? "codex";
        const groupId = `fork_${randomUUID().slice(0, 8)}`;
        const timestamp = new Date().toISOString();

        // If based on an existing session, compile shared context snapshot for both branches
        let effectivePrompt = prompt;
        if (sourceTask) {
          const browser = browserManager.getState();
          const ctx = await buildHandoffPacket({
            taskId: sourceTask.id,
            fromHarnessId: sourceTask.activeHarnessId,
            toHarnessId: harnessA,
            repoPath: sourceTask.repoPath,
            worktreePath: sourceTask.worktreePath,
            goal: sourceTask.title,
            recentEvents: store.getEvents(sourceTask.id),
            decisions: sourceTask.decisions,
            deadEnds: sourceTask.deadEnds,
            handoffNote: prompt,
            browserCdpUrl: browser.cdpEndpoint,
            browserCurrentUrl: browser.currentUrl,
            locale: "zh",
          });
          effectivePrompt = `${ctx.markdown}\n\n---\n\n请基于以上上下文执行本次对比任务：\n${prompt}`;
        }

        const createBranchTask = async (harnessId: HarnessId, label: string): Promise<TaskWorkspace> => {
          const taskId = `task_${randomUUID().slice(0, 8)}`;
          const title = `[对比 ${label}] ${prompt.slice(0, 24)}`;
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

          const initNotice: UnifiedEvent = {
            id: `evt_${randomUUID().slice(0, 8)}`,
            taskId,
            harnessId,
            timestamp,
            type: "system_notice",
            level: "info",
            message: sourceTask
              ? `基于会话「${sourceTask.title}」创建分叉对比 ${label}（分支 ${branch}）`
              : `空白上下文分叉对比 ${label}（分支 ${branch}）`,
          };

          store.addTask(task, [initNotice]);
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
          void runner.runPrompt({
            task: leftTask,
            harnessId: harnessA,
            prompt: effectivePrompt,
            mcpConfigPath,
            isHandoffPayload: Boolean(sourceTask),
          });
          void runner.runPrompt({
            task: rightTask,
            harnessId: harnessB,
            prompt: effectivePrompt,
            mcpConfigPath,
            isHandoffPayload: Boolean(sourceTask),
          });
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
        let env: Record<string, string> | undefined;

        if (msg.harnessId && msg.harnessId !== "shell") {
          const adapter = registry.get(msg.harnessId);
          if (adapter) {
            const det = await adapter.detect();
            if (det.installed && det.binaryPath) {
              const plan = await adapter.buildLaunchPlan({
                cwd,
                model: msg.model?.trim() || store.getHarnessModel(msg.harnessId),
                transport: "pty",
                mcpConfigPath: msg.harnessId === "claude-code" ? mcpConfigPath : undefined,
              });
              command = det.binaryPath;
              args = plan.args;
              env = plan.env;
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
          env,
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
        return;
      }

      if (msg.type === "browser_resize") {
        await browserManager.resizeViewport(msg.width, msg.height);
        return;
      }

      if (msg.type === "session_watch") {
        sessionWatcher.watch(ws, msg.taskId);
        return;
      }

      if (msg.type === "session_unwatch") {
        sessionWatcher.unwatchClient(ws);
      }
    });

    ws.on("close", () => {
      sessionWatcher.unwatchClient(ws);
      wsClients.delete(ws);
    });
  });

  const shutdown = async () => {
    runner.stopAll();
    sessionWatcher.closeAll();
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
