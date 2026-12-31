import { spawn } from "node:child_process";
import {
  createReadStream,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  buildEnrichedPath,
  createDefaultHarnessRegistry,
  stripAnsi,
  type HarnessRegistry,
} from "@hando/adapters";
import type {
  BrowserTakeoverMode,
  ChatAttachment,
  ForkCompareGroup,
  HandoffContextStrategy,
  HandoffLocale,
  HandoffTransferMode,
  HarnessDetectionResult,
  HarnessId,
  HarnessModelConfig,
  HarnessQuotaSnapshot,
  HarnessTransport,
  HarnessUpgradeResult,
  PromptTemplateCategory,
  SubagentSummary,
  TaskWorkspace,
  UnifiedEvent,
  WsClientMessage,
  WsServerMessage,
} from "@hando/protocol";
import { WebSocket, WebSocketServer } from "ws";
import { BROWSER_MCP_TOOLS, BrowserManager } from "./browser-manager.js";
import {
  inspectGitCommitDetail,
  inspectGitCommitLog,
  inspectGitFileDiff,
  isTrustedWorkspacePath,
} from "./git-service.js";
import {
  buildHandoffPacket,
  exportCleanedSessionHistory,
  generateSourceAgentSummary,
  inspectGitWorkspace,
  type BuildHandoffInput,
} from "./handoff-builder.js";
import { HarnessRunner, type HarnessRunnerOptions } from "./harness-runner.js";
import { PtyManager } from "./pty-manager.js";
import { materializeImportedTask, scanExternalSessions } from "./session-importer.js";
import { SessionWatcher } from "./session-watcher.js";
import { StateStore } from "./store.js";
import { discoverTaskSubagents, getSubagentTimeline } from "./subagent-inspector.js";
import { renderTaskArchiveMarkdown, type TaskArchivePayload } from "./task-exporter.js";
import { searchTasks } from "./task-search.js";
import { listWorkspaceFiles, readWorkspaceFile } from "./workspace-files.js";
import { createTaskWorktree, removeTaskWorktree } from "./worktree-manager.js";

export interface DaemonOptions {
  host?: string;
  port?: number;
  workspaceRoot?: string;
  dataDir?: string;
  webDistDir?: string;
  cdpPort?: number;
  registry?: HarnessRegistry;
  maxJsonBodyBytes?: number;
  runnerOptions?: HarnessRunnerOptions;
  ptyKillGraceMs?: number;
  allowLocalTakeover?: boolean;
  onTakeoverShutdown?: () => void;
}

const STATIC_MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json; charset=utf-8",
};

export interface DaemonHandle {
  server: Server;
  shutdown: () => Promise<void>;
}

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export function isTrustedLocalOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return (
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]" ||
      parsed.hostname === "::1"
    );
  } catch {
    return false;
  }
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

async function readJsonBody<T>(
  req: IncomingMessage,
  maxBytes = 25 * 1024 * 1024,
): Promise<T> {
  const contentType = req.headers["content-type"] ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new HttpError(415, "Content-Type must include application/json");
  }

  const declaredLen = Number(req.headers["content-length"] ?? "0");
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    req.pause();
    throw new HttpError(413, `Payload exceeds ${maxBytes} bytes limit`);
  }

  return new Promise<T>((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let aborted = false;

    const cleanup = () => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
    };

    const onData = (chunk: Buffer | string) => {
      if (aborted) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        aborted = true;
        cleanup();
        req.pause();
        rejectBody(new HttpError(413, `Payload exceeds ${maxBytes} bytes limit`));
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (aborted) return;
      cleanup();
      const raw = Buffer.concat(chunks).toString("utf-8").trim();
      try {
        resolveBody((raw ? JSON.parse(raw) : {}) as T);
      } catch (err) {
        rejectBody(err);
      }
    };

    const onError = (err: Error) => {
      if (aborted) return;
      cleanup();
      rejectBody(err);
    };

    req.on("data", onData);
    req.once("end", onEnd);
    req.once("error", onError);
  });
}

function applyLocalCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && isTrustedLocalOrigin(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-methods", "GET,POST,PATCH,DELETE,OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type");
  }
}

function isValidAttachmentPath(filePath: unknown, attachmentsDir: string): boolean {
  if (typeof filePath !== "string" || !filePath.trim()) return false;
  const root = resolve(attachmentsDir);
  const candidate = resolve(filePath.trim());
  const rel = relative(root, candidate);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    return false;
  }
  try {
    if (existsSync(candidate)) {
      const lst = lstatSync(candidate);
      if (lst.isSymbolicLink() || !lst.isFile()) return false;
      const realRoot = existsSync(root) ? realpathSync(root) : root;
      const realCandidate = realpathSync(candidate);
      const realRel = relative(realRoot, realCandidate);
      if (!realRel || realRel.startsWith("..") || isAbsolute(realRel)) {
        return false;
      }
    } else {
      // Reject dangling symlinks inside attachmentsDir
      try {
        const lst = lstatSync(candidate);
        if (lst.isSymbolicLink()) return false;
      } catch {
        // does not exist yet
      }
    }
  } catch {
    return false;
  }
  return true;
}

export function createDaemonServer(options: DaemonOptions = {}): DaemonHandle {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 4310;
  const workspaceRoot = options.workspaceRoot ?? process.cwd();
  const resolvedWebDistDir =
    options.webDistDir && existsSync(resolve(options.webDistDir))
      ? resolve(options.webDistDir)
      : undefined;
  const maxJsonBodyBytes = options.maxJsonBodyBytes ?? 25 * 1024 * 1024;
  const registry = options.registry ?? createDefaultHarnessRegistry();
  const store = new StateStore(workspaceRoot, options.dataDir);
  const mcpConfigPath = store.writeBrowserMcpConfig(`http://${host}:${port}`);

  let isShuttingDown = false;
  let cachedHarnesses: HarnessDetectionResult[] | undefined;
  let cachedQuotas: Record<string, HarnessQuotaSnapshot> = {};
  let lastQuotaFetchAt = 0;
  const QUOTA_CACHE_TTL_MS = 60_000;
  const wsClients = new Set<WebSocket>();
  const activeSummarizations = new Map<string, AbortController>();
  const activeHarnessUpgrades = new Map<HarnessId, Promise<HarnessUpgradeResult>>();
  const ptyOwnerBySession = new Map<string, WebSocket>();
  const ptySessionsByWs = new Map<WebSocket, Set<string>>();

  const sendToWs = (client: WebSocket, message: WsServerMessage): void => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify(message));
    }
  };

  const broadcast = (message: WsServerMessage): void => {
    const serialized = JSON.stringify(message);
    for (const client of wsClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  };

  const bindPtySession = (ws: WebSocket, sessionId: string): void => {
    const prevOwner = ptyOwnerBySession.get(sessionId);
    if (prevOwner && prevOwner !== ws) {
      ptySessionsByWs.get(prevOwner)?.delete(sessionId);
    }
    ptyOwnerBySession.set(sessionId, ws);
    let set = ptySessionsByWs.get(ws);
    if (!set) {
      set = new Set<string>();
      ptySessionsByWs.set(ws, set);
    }
    set.add(sessionId);
  };

  const unbindPtySession = (sessionId: string): WebSocket | undefined => {
    const owner = ptyOwnerBySession.get(sessionId);
    if (owner) {
      ptySessionsByWs.get(owner)?.delete(sessionId);
      ptyOwnerBySession.delete(sessionId);
    }
    return owner;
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
      if (!isShuttingDown && snap) {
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

    if (installedIds.length === 0 || isShuttingDown) {
      return cachedQuotas;
    }

    const fresh = await registry.fetchAllQuotas(installedIds);
    if (!isShuttingDown) {
      cachedQuotas = { ...cachedQuotas, ...fresh };
      lastQuotaFetchAt = Date.now();
      broadcast({ type: "quotas_updated", quotas: cachedQuotas });
    }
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

  const runner = new HarnessRunner(
    registry,
    store,
    {
      onTaskUpdated: (task) => {
        if (isShuttingDown) return;
        broadcast({ type: "task_updated", task });
        if (
          task.status === "running" &&
          task.harnessSessions &&
          Object.keys(task.harnessSessions).length > 0 &&
          sessionWatcher?.isWatching(task.id)
        ) {
          sessionWatcher.notifyTaskUpdated(task.id);
        }
      },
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
        if (isShuttingDown) return;
        const finishedTask = store.getTask(taskId);
        // Reconcile disk transcript & subagents once a Hando-driven run completes
        if (finishedTask) {
          const reconcileTimer = setTimeout(() => {
            if (isShuttingDown) return;
            if (
              !runner.isRunning(taskId) &&
              finishedTask.importedFrom?.sourcePath &&
              sessionWatcher.isWatching(taskId)
            ) {
              sessionWatcher.syncOnce(taskId);
            } else {
              sessionWatcher.refreshTaskSubagents(taskId);
            }
          }, 350);
          reconcileTimer.unref?.();
        }
        // Refresh remaining quota / usage for the harness that just ran
        if (finishedTask?.activeHarnessId) {
          const quotaTimer = setTimeout(() => {
            if (isShuttingDown) return;
            void fetchQuotas({ force: true, harnessId: finishedTask.activeHarnessId }).catch(
              () => undefined,
            );
          }, 600);
          quotaTimer.unref?.();
        }
      },
    },
    {
      enableAiTitleGeneration: !options.registry,
      ...options.runnerOptions,
    },
  );

  const ptyManager = new PtyManager(
    {
      onData: (sessionId, data) => {
        const owner = ptyOwnerBySession.get(sessionId);
        if (owner) {
          sendToWs(owner, { type: "pty_data", sessionId, data });
        } else {
          broadcast({ type: "pty_data", sessionId, data });
        }
      },
      onExit: (sessionId, exitCode) => {
        const owner = unbindPtySession(sessionId);
        if (owner) {
          sendToWs(owner, { type: "pty_exit", sessionId, exitCode });
        } else {
          broadcast({ type: "pty_exit", sessionId, exitCode });
        }
      },
    },
    options.ptyKillGraceMs !== undefined ? { killGraceMs: options.ptyKillGraceMs } : undefined,
  );

  sessionWatcher = new SessionWatcher(store, {
    onTaskUpdated: (task) => broadcast({ type: "task_updated", task }),
    onTaskSubagentsUpdated: (taskId, subagents) =>
      broadcast({ type: "task_subagents_updated", taskId, subagents }),
    isTaskRunning: (taskId) => runner.isRunning(taskId),
  });

  const server = createServer(async (req, res) => {
    applyLocalCors(req, res);

    if (req.method === "OPTIONS") {
      if (req.headers.origin !== undefined && !isTrustedLocalOrigin(req.headers.origin)) {
        sendJson(res, 403, { error: "Forbidden origin" });
        return;
      }
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = url.pathname;
    const isMutatingApi =
      pathname.startsWith("/api/") &&
      (req.method === "POST" || req.method === "PATCH" || req.method === "DELETE");

    if (isMutatingApi) {
      if (req.headers.origin !== undefined && !isTrustedLocalOrigin(req.headers.origin)) {
        sendJson(res, 403, { error: "Forbidden origin" });
        return;
      }
      const contentType = req.headers["content-type"];
      const hasBody =
        Number(req.headers["content-length"] ?? "0") > 0 ||
        Boolean(req.headers["transfer-encoding"]);
      if (
        (contentType !== undefined || hasBody) &&
        !(contentType ?? "").toLowerCase().includes("application/json")
      ) {
        sendJson(res, 415, { error: "Content-Type must include application/json" });
        return;
      }
    }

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

      if (
        options.allowLocalTakeover &&
        req.method === "POST" &&
        pathname === "/api/shutdown"
      ) {
        const remote = req.socket.remoteAddress ?? "";
        const isLoopback =
          remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
        if (
          !isLoopback ||
          req.headers.origin !== undefined ||
          req.headers["x-hando-takeover"] !== "1"
        ) {
          sendJson(res, 403, { error: "Forbidden" });
          return;
        }
        sendJson(res, 200, { ok: true, shuttingDown: true });
        setImmediate(() => {
          void shutdown().finally(() => {
            options.onTakeoverShutdown?.();
          });
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/harnesses") {
        const refresh = url.searchParams.get("refresh") === "1";
        if (!cachedHarnesses || refresh) {
          if (refresh) runner.invalidateDetectionCache();
          cachedHarnesses = await registry.detectAll();
        }
        sendJson(res, 200, {
          harnesses: cachedHarnesses,
          harnessModels: store.getHarnessModels(),
        });
        return;
      }

      const upgradeMatch = pathname.match(/^\/api\/harnesses\/([^/]+)\/upgrade$/);
      if (req.method === "POST" && upgradeMatch) {
        const harnessId = decodeURIComponent(upgradeMatch[1]) as HarnessId;
        const adapter = registry.get(harnessId);
        if (!adapter) {
          sendJson(res, 404, { error: "Unknown harness adapter" });
          return;
        }

        let inflight = activeHarnessUpgrades.get(harnessId);
        if (!inflight) {
          inflight = (async (): Promise<HarnessUpgradeResult> => {
            const beforeDet = await adapter.detect();
            if (!beforeDet.installed) {
              throw new HttpError(400, `本机尚未安装 ${adapter.descriptor.displayName}`);
            }
            const plan = adapter.buildUpgradePlan
              ? await adapter.buildUpgradePlan(beforeDet)
              : null;
            if (!plan) {
              throw new HttpError(400, `${adapter.descriptor.displayName} 暂不支持自动升级`);
            }

            const env: Record<string, string | undefined> = {
              ...process.env,
              PATH: buildEnrichedPath(process.env.PATH),
              FORCE_COLOR: "0",
              ...plan.env,
            };
            for (const unsetKey of plan.unsetEnv ?? []) {
              delete env[unsetKey];
            }

            const { exitCode, output, errorMsg } = await new Promise<{
              exitCode: number | null;
              output: string;
              errorMsg?: string;
            }>((resolveRun) => {
              let combined = "";
              let settled = false;
              let drainTimer: NodeJS.Timeout | undefined;
              const proc = spawn(plan.command, plan.args, {
                cwd: workspaceRoot,
                env,
                stdio: ["ignore", "pipe", "pipe"],
                detached: process.platform !== "win32",
              });

              const finish = (code: number | null, errText?: string) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeoutTimer);
                if (drainTimer) clearTimeout(drainTimer);
                resolveRun({ exitCode: code, output: combined.trim(), errorMsg: errText });
              };

              const timeoutTimer = setTimeout(() => {
                try {
                  if (process.platform !== "win32" && proc.pid) {
                    process.kill(-proc.pid, "SIGTERM");
                  } else {
                    proc.kill("SIGTERM");
                  }
                } catch {
                  // ignore
                }
                finish(1, "升级命令执行超时（120s）");
              }, 120_000);
              timeoutTimer.unref?.();

              const onChunk = (buf: Buffer) => {
                const clean = stripAnsi(buf.toString("utf-8"));
                if (!clean) return;
                combined += clean;
                if (combined.length > 24_000) {
                  combined = combined.slice(-24_000);
                }
                broadcast({
                  type: "harness_upgrade_progress",
                  harnessId,
                  chunk: clean,
                });
              };

              proc.stdout?.on("data", onChunk);
              proc.stderr?.on("data", onChunk);
              proc.on("exit", (code) => {
                if (settled || drainTimer) return;
                drainTimer = setTimeout(() => {
                  try {
                    proc.stdout?.destroy();
                    proc.stderr?.destroy();
                  } catch {
                    // ignore
                  }
                  finish(code);
                }, 1500);
                drainTimer.unref?.();
              });
              proc.on("close", (code) => finish(code));
              proc.on("error", (err) => finish(1, err.message));
            });

            runner.invalidateDetectionCache(harnessId);
            const afterDet = await adapter.detect();
            cachedHarnesses = await registry.detectAll();
            broadcast({ type: "harnesses_updated", harnesses: cachedHarnesses });
            broadcast({
              type: "harness_upgrade_progress",
              harnessId,
              chunk: "",
              done: true,
            });

            const versionChanged = Boolean(
              beforeDet.version &&
                afterDet.version &&
                beforeDet.version !== afterDet.version,
            );
            const outputIndicatesUpgrade =
              /updates from \[.+\] to \[.+\] successfully|updated .* to|upgraded .* to|installed latest/i.test(
                output,
              );
            const ok = !errorMsg && (exitCode === 0 || versionChanged || outputIndicatesUpgrade);

            return {
              harnessId,
              ok,
              command: plan.displayCommand,
              previousVersion: beforeDet.version,
              currentVersion: afterDet.version,
              upgraded: versionChanged || outputIndicatesUpgrade,
              output: output.slice(-4000),
              error: ok
                ? undefined
                : errorMsg || output.split(/\r?\n/).filter(Boolean).slice(-3).join(" ") || `退出码 ${exitCode}`,
              checkedAt: new Date().toISOString(),
            };
          })().finally(() => {
            activeHarnessUpgrades.delete(harnessId);
          });
          activeHarnessUpgrades.set(harnessId, inflight);
        }

        const result = await inflight;
        sendJson(res, 200, {
          result,
          harnesses: cachedHarnesses ?? (await registry.detectAll()),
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
        const body = await readJsonBody<{ harnessModels?: HarnessModelConfig }>(
          req,
          maxJsonBodyBytes,
        );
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
        }>(req, maxJsonBodyBytes);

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
          mcpConfigPath:
            harnessId === "claude-code" || harnessId === "ducc" || harnessId === "codex"
              ? mcpConfigPath
              : undefined,
        });
        sendJson(res, 200, { plan });
        return;
      }

      if (req.method === "GET" && pathname === "/api/tasks") {
        const state = store.getState();
        const subagentsByTask: Record<string, SubagentSummary[]> = {};
        for (const t of state.tasks) {
          if (
            t.importedFrom?.sourcePath ||
            (t.harnessSessions && Object.keys(t.harnessSessions).length > 0)
          ) {
            const subs = discoverTaskSubagents(t, { currentTurnOnly: true });
            if (subs.length > 0) {
              subagentsByTask[t.id] = subs;
              sessionWatcher.trackRunningSubagents(t.id, subs);
            }
          }
        }
        sendJson(res, 200, {
          tasks: state.tasks,
          eventsByTask: state.eventsByTask,
          subagentsByTask,
          queuedByTask: runner.getAllQueues(),
          forkGroups: state.forkGroups,
          harnessModels: store.getHarnessModels(),
          promptTemplates: store.getPromptTemplates(),
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/tasks/search") {
        const q = url.searchParams.get("q") ?? "";
        const rawLimit = url.searchParams.get("limit");
        const parsedLimit =
          rawLimit !== null && rawLimit.trim() !== "" ? Number(rawLimit) : undefined;
        const result = searchTasks(store, {
          query: q,
          limit: parsedLimit,
        });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === "GET" && pathname === "/api/prompt-templates") {
        sendJson(res, 200, { templates: store.getPromptTemplates() });
        return;
      }

      if (req.method === "POST" && pathname === "/api/prompt-templates") {
        const body = await readJsonBody<{
          slash?: string;
          title?: string;
          titleEn?: string;
          description?: string;
          descriptionEn?: string;
          content?: string;
          contentEn?: string;
          category?: PromptTemplateCategory;
        }>(req, maxJsonBodyBytes);
        const created = store.createPromptTemplate(body);
        broadcast({ type: "prompt_templates_updated", templates: created.templates });
        sendJson(res, 201, created);
        return;
      }

      const templateMatch = pathname.match(/^\/api\/prompt-templates\/([^/]+)$/);
      if (templateMatch) {
        const templateId = decodeURIComponent(templateMatch[1]);
        if (req.method === "PATCH") {
          const body = await readJsonBody<{
            slash?: string;
            title?: string;
            titleEn?: string;
            description?: string;
            descriptionEn?: string;
            content?: string;
            contentEn?: string;
            category?: PromptTemplateCategory;
          }>(req, maxJsonBodyBytes);
          const updated = store.updatePromptTemplate(templateId, body);
          broadcast({ type: "prompt_templates_updated", templates: updated.templates });
          sendJson(res, 200, updated);
          return;
        }
        if (req.method === "DELETE") {
          const deleted = store.deletePromptTemplate(templateId);
          broadcast({ type: "prompt_templates_updated", templates: deleted.templates });
          sendJson(res, 200, { ok: true, templates: deleted.templates });
          return;
        }
      }

      if (req.method === "POST" && pathname === "/api/tasks") {
        const body = await readJsonBody<{
          title?: string;
          repoPath?: string;
          activeHarnessId?: HarnessId;
          useWorktree?: boolean;
          locale?: HandoffLocale;
        }>(req, maxJsonBodyBytes);

        const isEn = body.locale === "en";
        const timestamp = new Date().toISOString();
        const taskId = `task_${randomUUID().slice(0, 8)}`;
        const explicitTitle = body.title?.trim() ?? "";
        const autoTitle = explicitTitle.length === 0;
        const title = explicitTitle || (isEn ? "New Chat" : "新对话");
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
          ...(autoTitle ? { autoTitle: true } : {}),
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
                message: isEn
                  ? `Created isolated Git Worktree workspace: ${worktreePath} (branch ${branch})`
                  : `已创建独立 Git Worktree 隔离工作区（分支 ${branch}）`,
              },
            ]
          : [];

        store.addTask(task, initialEvents);
        broadcast({ type: "task_updated", task });
        sendJson(res, 201, { task, events: initialEvents });
        return;
      }

      if (req.method === "POST" && pathname === "/api/tasks/batch-delete") {
        const body = await readJsonBody<{ taskIds?: string[] }>(req, maxJsonBodyBytes);
        const ids = Array.isArray(body.taskIds)
          ? Array.from(
              new Set(
                body.taskIds.filter(
                  (x): x is string => typeof x === "string" && x.trim().length > 0,
                ),
              ),
            )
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
          activeSummarizations.get(id)?.abort();
          activeSummarizations.delete(id);
          const removed = store.deleteTask(id);
          if (removed) {
            deletedIds.push(id);
            if (removed.worktreePath) {
              await removeTaskWorktree(
                removed.repoPath,
                removed.worktreePath,
                removed.branch,
              ).catch(() => undefined);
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

      const subagentsMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/subagents(?:\/([^/]+))?$/);
      if (req.method === "GET" && subagentsMatch) {
        const taskId = decodeURIComponent(subagentsMatch[1]);
        const subagentId = subagentsMatch[2] ? decodeURIComponent(subagentsMatch[2]) : undefined;
        const task = store.getTask(taskId);
        if (!task) {
          sendJson(res, 404, { error: "Task not found" });
          return;
        }
        if (!subagentId) {
          const subagents = discoverTaskSubagents(task, { currentTurnOnly: true });
          sessionWatcher.trackRunningSubagents(task.id, subagents);
          sendJson(res, 200, { taskId: task.id, subagents });
          return;
        }
        const timeline = getSubagentTimeline(task, subagentId);
        if (!timeline.subagent) {
          sendJson(res, 404, { error: "Subagent not found" });
          return;
        }
        sendJson(res, 200, {
          taskId: task.id,
          subagent: timeline.subagent,
          events: timeline.events,
        });
        return;
      }

      const taskMatch = pathname.match(
        /^\/api\/tasks\/([^/]+)(?:\/(run|stop|sync|export|rewind))?$/,
      );
      if (taskMatch) {
        const taskId = decodeURIComponent(taskMatch[1]);
        const subAction = taskMatch[2];
        const task = store.getTask(taskId);
        if (!task) {
          sendJson(res, 404, { error: "Task not found" });
          return;
        }

        if (req.method === "GET" && subAction === "export") {
          const rawFormat = url.searchParams.get("format")?.trim().toLowerCase();
          if (
            rawFormat &&
            rawFormat !== "markdown" &&
            rawFormat !== "md" &&
            rawFormat !== "json"
          ) {
            sendJson(res, 400, { error: "Unsupported format; expected 'markdown' or 'json'" });
            return;
          }
          const format = rawFormat === "json" ? "json" : "markdown";
          const locale: HandoffLocale =
            url.searchParams.get("locale")?.trim().toLowerCase() === "en" ? "en" : "zh";
          const safeId = task.id.replace(/[^a-zA-Z0-9_-]/g, "_") || "session";
          const forkGroup =
            (task.forkGroupId ? store.getForkGroup(task.forkGroupId) : undefined) ??
            store
              .getForkGroups()
              .find((g) => g.leftTaskId === task.id || g.rightTaskId === task.id) ??
            null;

          const archivePayload: TaskArchivePayload = {
            exportedAt: new Date().toISOString(),
            task,
            events: store.getEvents(task.id),
            forkGroup,
          };

          if (format === "json") {
            const jsonBytes = Buffer.from(JSON.stringify(archivePayload, null, 2), "utf-8");
            res.writeHead(200, {
              "content-type": "application/json; charset=utf-8",
              "content-length": String(jsonBytes.length),
              "content-disposition": `attachment; filename="hando-${safeId}.json"`,
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
            });
            res.end(jsonBytes);
            return;
          }

          const markdown = renderTaskArchiveMarkdown(archivePayload, locale);
          const mdBytes = Buffer.from(markdown, "utf-8");
          res.writeHead(200, {
            "content-type": "text/markdown; charset=utf-8",
            "content-length": String(mdBytes.length),
            "content-disposition": `attachment; filename="hando-${safeId}.md"`,
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          });
          res.end(mdBytes);
          return;
        }

        if (req.method === "PATCH" && !subAction) {
          const body = await readJsonBody<{
            activeHarnessId?: HarnessId;
            decisions?: string[];
            deadEnds?: string[];
            title?: string;
            pinned?: boolean;
          }>(req, maxJsonBodyBytes);

          if (body.activeHarnessId) {
            task.activeHarnessId = body.activeHarnessId;
            browserManager.setAttachedHarness(body.activeHarnessId);
          }
          if (Array.isArray(body.decisions)) task.decisions = body.decisions;
          if (Array.isArray(body.deadEnds)) task.deadEnds = body.deadEnds;
          if (body.title?.trim()) {
            task.title = body.title.trim();
            delete task.autoTitle;
            runner.abortTitleGeneration(taskId);
          }
          if (typeof body.pinned === "boolean") task.pinned = body.pinned;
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
          activeSummarizations.get(taskId)?.abort();
          activeSummarizations.delete(taskId);
          const removed = store.deleteTask(taskId);
          if (removed?.worktreePath) {
            await removeTaskWorktree(removed.repoPath, removed.worktreePath, removed.branch);
          }
          sendJson(res, 200, { ok: true, deletedId: taskId });
          return;
        }

        if (req.method === "POST" && subAction === "rewind") {
          const body = await readJsonBody<{ eventId?: string }>(req, maxJsonBodyBytes);
          const targetEventId = body.eventId?.trim();
          if (!targetEventId) {
            sendJson(res, 400, { error: "eventId is required" });
            return;
          }

          // 1. Pause any active run & clear pending follow-up queue first so no in-flight chunks leak after rewind
          if (runner.isRunning(taskId)) {
            await runner.stopAndWait(taskId, { silent: true });
          }
          runner.clearQueue(taskId);
          activeSummarizations.get(taskId)?.abort();
          activeSummarizations.delete(taskId);

          const currentEvents = store.getEvents(taskId);
          const targetIdx = currentEvents.findIndex((e) => e.id === targetEventId);
          if (targetIdx === -1) {
            sendJson(res, 404, { error: "Target message event not found" });
            return;
          }
          const targetEvt = currentEvents[targetIdx];
          if (targetEvt.type !== "user_message") {
            sendJson(res, 400, { error: "Can only rewind to a user_message event" });
            return;
          }

          const rewoundPrompt = targetEvt.content
            .replace(/\n*\[用户附带了本地图片[\s\S]*\]$/, "")
            .trim();
          const rewoundAttachments = targetEvt.attachments ? [...targetEvt.attachments] : [];
          const keptEvents = currentEvents.slice(0, targetIdx);
          const now = new Date().toISOString();

          // 2. Detach old native CLI session IDs & external watcher so rolled-back turns NEVER pollute subsequent context
          sessionWatcher.stopTask(taskId);
          delete task.importedFrom;
          delete task.harnessSessions;

          const priorConversationalTurns = keptEvents.filter(
            (e) =>
              e.type === "user_message" ||
              (e.type === "assistant_message" && Boolean(e.content.trim())),
          );

          if (priorConversationalTurns.length === 0) {
            delete task.pendingContextSeed;
          } else {
            const exported = exportCleanedSessionHistory({
              task,
              events: keptEvents,
              handoffsDir: store.handoffsDir,
              locale: "zh",
              packetId: `rewind_${task.id}_${Date.now()}`,
            });
            // Build compact inline context of the most recent clean turns (up to 10,000 chars) + full file pointer
            const recentConversational = keptEvents
              .filter(
                (e): e is Extract<UnifiedEvent, { type: "user_message" | "assistant_message" }> =>
                  e.type === "user_message" ||
                  (e.type === "assistant_message" && Boolean(e.content.trim())),
              )
              .slice(-16)
              .map((e) =>
                e.type === "user_message"
                  ? `[User]: ${e.content.trim()}`
                  : `[Assistant (${e.harnessId})]: ${e.content.trim()}`,
              )
              .join("\n\n");
            const inlineContext =
              recentConversational.length > 10_000
                ? `…（更早轮次详见 ${exported.filePath}）\n\n${recentConversational.slice(-10_000)}`
                : recentConversational;

            task.pendingContextSeed = {
              filePath: exported.filePath,
              inlineContext,
              rewoundAt: now,
              keptTurns: exported.turnCount,
            };
          }

          store.replaceTaskEvents(taskId, keptEvents);
          task.status = "idle";
          task.updatedAt = now;
          store.markDirty();

          broadcast({ type: "task_updated", task });
          broadcast({
            type: "task_events_synced",
            taskId,
            events: keptEvents,
            syncedAt: now,
            watching: false,
          });
          broadcast({
            type: "task_subagents_updated",
            taskId,
            subagents: [],
          });

          sendJson(res, 200, {
            ok: true,
            task,
            events: keptEvents,
            rewoundPrompt,
            rewoundAttachments,
          });
          return;
        }

        if (req.method === "POST" && subAction === "run") {
          const body = await readJsonBody<{
            prompt?: string;
            attachments?: ChatAttachment[];
            harnessId?: HarnessId;
            model?: string;
            deliveryMode?: "queue" | "interrupt";
          }>(req, maxJsonBodyBytes);
          const attachments = Array.isArray(body.attachments) ? body.attachments : [];
          for (const att of attachments) {
            if (!att || !isValidAttachmentPath(att.filePath, store.attachmentsDir)) {
              sendJson(res, 400, {
                error: "Attachment filePath must be located inside store.attachmentsDir",
              });
              return;
            }
          }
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
        }>(req, maxJsonBodyBytes);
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
          "x-content-type-options": "nosniff",
        });
        res.end(bytes);
        return;
      }

      if (req.method === "POST" && pathname === "/api/events") {
        const body = await readJsonBody<{
          taskId?: string;
          content?: string;
          harnessId?: HarnessId;
        }>(req, maxJsonBodyBytes);
        const rawTaskId = typeof body.taskId === "string" ? body.taskId.trim() : "";
        if (!rawTaskId || !body.content?.trim()) {
          sendJson(res, 400, { error: "taskId and content are required" });
          return;
        }
        const task = store.getTask(rawTaskId);
        if (!task) {
          sendJson(res, 404, { error: "Task not found" });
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
        if (!isTrustedWorkspacePath(targetPath, workspaceRoot, store.getTasks())) {
          sendJson(res, 403, { error: "Untrusted workspace path" });
          return;
        }
        const snapshot = await inspectGitWorkspace(resolve(targetPath));
        sendJson(res, 200, { git: snapshot });
        return;
      }

      if (req.method === "GET" && pathname === "/api/workspace/git/diff") {
        const targetPath = url.searchParams.get("path")?.trim() || workspaceRoot;
        if (!isTrustedWorkspacePath(targetPath, workspaceRoot, store.getTasks())) {
          sendJson(res, 403, { error: "Untrusted workspace path" });
          return;
        }
        const fileParam = url.searchParams.get("file") ?? "";
        const contextParam = Number(url.searchParams.get("context") ?? "3");
        const fileDiff = await inspectGitFileDiff({
          cwd: resolve(targetPath),
          file: fileParam,
          contextLines: Number.isFinite(contextParam) ? contextParam : 3,
        });
        sendJson(res, 200, { fileDiff });
        return;
      }

      if (req.method === "GET" && pathname === "/api/workspace/git/log") {
        const targetPath = url.searchParams.get("path")?.trim() || workspaceRoot;
        if (!isTrustedWorkspacePath(targetPath, workspaceRoot, store.getTasks())) {
          sendJson(res, 403, { error: "Untrusted workspace path" });
          return;
        }
        const rawLimit = url.searchParams.get("limit");
        const parsedLimit =
          rawLimit !== null && rawLimit.trim() !== "" ? Number(rawLimit) : undefined;
        const result = await inspectGitCommitLog(
          resolve(targetPath),
          parsedLimit !== undefined && Number.isFinite(parsedLimit) ? parsedLimit : 20,
        );
        sendJson(res, 200, result);
        return;
      }

      if (req.method === "GET" && pathname === "/api/workspace/git/commit") {
        const targetPath = url.searchParams.get("path")?.trim() || workspaceRoot;
        if (!isTrustedWorkspacePath(targetPath, workspaceRoot, store.getTasks())) {
          sendJson(res, 403, { error: "Untrusted workspace path" });
          return;
        }
        const shaParam = url.searchParams.get("sha") ?? "";
        const rawFileParam = url.searchParams.get("file");
        const fileParam =
          rawFileParam !== null && rawFileParam.length > 0 ? rawFileParam : undefined;
        const result = await inspectGitCommitDetail(resolve(targetPath), shaParam, fileParam);
        sendJson(res, 200, result);
        return;
      }

      if (req.method === "GET" && pathname === "/api/workspace/files") {
        const targetPath = url.searchParams.get("path")?.trim() || workspaceRoot;
        if (!isTrustedWorkspacePath(targetPath, workspaceRoot, store.getTasks())) {
          sendJson(res, 403, { error: "Untrusted workspace path" });
          return;
        }
        const query = url.searchParams.get("q") ?? "";
        const rawLimit = Number(url.searchParams.get("limit") ?? "150");
        const limit = Number.isFinite(rawLimit) ? rawLimit : 150;
        const files = await listWorkspaceFiles({
          cwd: resolve(targetPath),
          query,
          limit,
        });
        sendJson(res, 200, { files });
        return;
      }

      if (req.method === "GET" && pathname === "/api/workspace/file") {
        const targetPath = url.searchParams.get("path")?.trim() || workspaceRoot;
        if (!isTrustedWorkspacePath(targetPath, workspaceRoot, store.getTasks())) {
          sendJson(res, 403, { error: "Untrusted workspace path" });
          return;
        }
        const fileParam = url.searchParams.get("file") ?? "";
        const file = readWorkspaceFile({
          cwd: resolve(targetPath),
          file: fileParam,
          workspaceRoot,
          tasks: store.getTasks(),
        });
        sendJson(res, 200, { file });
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
        let currentStat;
        try {
          currentStat = statSync(currentPath);
        } catch {
          sendJson(res, 404, { error: "Directory not found" });
          return;
        }
        if (!currentStat.isDirectory()) {
          sendJson(res, 400, { error: "Path is not a directory" });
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
        ].filter(
          (item, idx, arr) =>
            existsSync(item.path) && arr.findIndex((x) => x.path === item.path) === idx,
        );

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
          maxPerHarness: Number.isFinite(maxPerHarness)
            ? Math.min(80, Math.max(5, maxPerHarness))
            : 30,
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
        }>(req, maxJsonBodyBytes);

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
          locale?: HandoffLocale;
        }>(req, maxJsonBodyBytes);

        const rawTaskId = typeof body.taskId === "string" ? body.taskId.trim() : "";
        if (!rawTaskId) {
          sendJson(res, 400, {
            ok: false,
            error: "taskId is required",
            suggestTargetDigest: true,
          });
          return;
        }
        const task = store.getTask(rawTaskId);
        if (!task) {
          sendJson(res, 404, { ok: false, error: "Task not found", suggestTargetDigest: true });
          return;
        }
        const fromHarnessId = body.fromHarnessId ?? task.activeHarnessId;
        const toHarnessId = body.toHarnessId ?? "codex";
        const locale: HandoffLocale = body.locale === "en" ? "en" : "zh";

        if (runner.isRunning(task.id)) {
          sendJson(res, 200, {
            ok: false,
            error:
              locale === "en"
                ? "Current session is actively running. Wait for it to finish or use Target Self-Digest."
                : "当前会话正在运行中，请等待本轮结束或改用「新 Agent 自主消化历史」模式。",
            suggestTargetDigest: true,
          });
          return;
        }

        if (activeSummarizations.has(task.id)) {
          sendJson(res, 409, {
            ok: false,
            error:
              locale === "en"
                ? "A handoff summary is already running for this task."
                : "当前会话正在生成交接总结，请勿重复提交。",
            suggestTargetDigest: true,
          });
          return;
        }

        const abortController = new AbortController();
        activeSummarizations.set(task.id, abortController);
        const onResClose = () => {
          if (!res.writableEnded) {
            abortController.abort();
          }
        };
        res.on("close", onResClose);

        try {
          const exported = exportCleanedSessionHistory({
            task,
            events: store.getEvents(task.id),
            handoffsDir: store.handoffsDir,
            locale,
            writeToDisk: true,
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
            signal: abortController.signal,
          });

          if (abortController.signal.aborted || res.writableEnded || res.destroyed) {
            return;
          }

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
        } finally {
          res.off("close", onResClose);
          if (activeSummarizations.get(task.id) === abortController) {
            activeSummarizations.delete(task.id);
          }
        }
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
        >(req, maxJsonBodyBytes);

        const isCommitting = body.commit !== false;
        const rawTaskId = typeof body.taskId === "string" ? body.taskId.trim() : "";
        const task = rawTaskId ? store.getTask(rawTaskId) : undefined;

        if (isCommitting) {
          if (!rawTaskId) {
            sendJson(res, 400, { error: "taskId is required when committing handoff" });
            return;
          }
          if (!task) {
            sendJson(res, 404, { error: "Task not found" });
            return;
          }
        } else if (rawTaskId && !task) {
          sendJson(res, 404, { error: "Task not found" });
          return;
        }

        const fromHarnessId = body.fromHarnessId ?? task?.activeHarnessId ?? "claude-code";
        const toHarnessId = body.toHarnessId ?? "codex";
        const handoffMode: HandoffTransferMode = body.handoffMode === "fork" ? "fork" : "transfer";
        const strategy: HandoffContextStrategy =
          body.strategy === "source_summary" ||
          body.strategy === "target_digest" ||
          body.strategy === "quick_snapshot"
            ? body.strategy
            : "quick_snapshot";
        const locale: HandoffLocale = body.locale === "en" ? "en" : "zh";
        const browser = browserManager.getState();
        const packetId = `ho_${randomUUID().slice(0, 8)}`;

        // In Fork commit mode with useWorktree, create the target Worktree FIRST (from source's
        // live worktreePath || repoPath and syncing uncommitted changes) so buildHandoffPacket
        // snapshots the exact worktreePath and branch that the target Agent will run inside!
        let preCreatedForkTaskId: string | undefined;
        let preCreatedForkWorktreePath: string | undefined;
        let preCreatedForkBranch: string | undefined;

        if (isCommitting && task && handoffMode === "fork") {
          preCreatedForkTaskId = `task_${randomUUID().slice(0, 8)}`;
          if (body.useWorktree) {
            const baseCwd = task.worktreePath || task.repoPath;
            const wt = await createTaskWorktree(
              baseCwd,
              store.worktreesDir,
              preCreatedForkTaskId,
              `${toHarnessId}-fork`,
            ).catch(() => null);
            if (wt) {
              preCreatedForkWorktreePath = wt.worktreePath;
              preCreatedForkBranch = wt.branch;
            }
          }
        }

        const exportedHistory = task
          ? exportCleanedSessionHistory({
              task,
              events: store.getEvents(task.id),
              handoffsDir: store.handoffsDir,
              locale,
              writeToDisk: isCommitting,
              packetId: isCommitting ? packetId : undefined,
            })
          : undefined;

        const effectiveWorktreePath =
          preCreatedForkWorktreePath ?? body.worktreePath ?? task?.worktreePath;

        const built = await buildHandoffPacket({
          packetId,
          taskId: task?.id ?? "task_ad_hoc",
          fromHarnessId,
          toHarnessId,
          sourceSessionId: task?.harnessSessions?.[fromHarnessId],
          repoPath: body.repoPath ?? task?.repoPath ?? workspaceRoot,
          worktreePath: effectiveWorktreePath,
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
          locale,
        });

        let rawOverride = body.overrideMarkdown?.trim();
        if (rawOverride && isCommitting && task && exportedHistory?.filePath) {
          const previewPlaceholder = join(
            store.handoffsDir,
            `history_${task.id.replace(/[^a-zA-Z0-9_-]/g, "_")}.md`,
          );
          if (previewPlaceholder !== exportedHistory.filePath) {
            rawOverride = rawOverride.split(previewPlaceholder).join(exportedHistory.filePath);
          }
        }

        const finalMarkdown = rawOverride || built.markdown;
        let filePath: string | undefined;
        let handoffEvent: UnifiedEvent | undefined;
        let targetTask: TaskWorkspace | undefined = task;
        let targetEvents: UnifiedEvent[] | undefined;
        let runResult: { started: boolean; error?: string } | undefined;

        if (isCommitting && task) {
          filePath = store.saveHandoffMarkdown(built.packet.id, finalMarkdown);
          const timestamp = new Date().toISOString();

          if (handoffMode === "fork") {
            const newTaskId = preCreatedForkTaskId ?? `task_${randomUUID().slice(0, 8)}`;
            const worktreePath = preCreatedForkWorktreePath ?? task.worktreePath;
            const branch =
              preCreatedForkBranch ?? built.packet.workspaceSnapshot.branch ?? task.branch ?? "main";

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

            targetEvents = [...store.getEvents(forkedTask.id)];
          } else {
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
            if (sessionWatcher.isWatching(task.id)) {
              sessionWatcher.notifyTaskUpdated(task.id);
            }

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
          locale?: HandoffLocale;
        }>(req, maxJsonBodyBytes);

        const hasSource = Boolean(body.sourceTaskId && body.sourceTaskId !== "none");
        const sourceTask =
          hasSource && body.sourceTaskId ? store.getTask(body.sourceTaskId) : undefined;
        const repoPath = body.repoPath?.trim() || sourceTask?.repoPath || workspaceRoot;
        const baseCwd = sourceTask ? sourceTask.worktreePath || sourceTask.repoPath : repoPath;
        const prompt = body.prompt?.trim();
        if (!prompt) {
          sendJson(res, 400, { error: "prompt is required" });
          return;
        }

        const locale: HandoffLocale = body.locale === "en" ? "en" : "zh";
        const isZh = locale === "zh";
        const harnessA = body.harnessA ?? "claude-code";
        const harnessB = body.harnessB ?? "codex";
        const groupId = `fork_${randomUUID().slice(0, 8)}`;
        const timestamp = new Date().toISOString();

        const createBranchTask = async (
          harnessId: HarnessId,
          label: string,
        ): Promise<TaskWorkspace> => {
          const taskId = `task_${randomUUID().slice(0, 8)}`;
          const title = isZh
            ? `[对比 ${label}] ${prompt.slice(0, 24)}`
            : `[Compare ${label}] ${prompt.slice(0, 24)}`;
          let worktreePath: string | undefined;
          let branch: string | undefined;

          if (body.useWorktrees !== false) {
            const wt = await createTaskWorktree(
              baseCwd,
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
            const git = await inspectGitWorkspace(baseCwd);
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
              ? isZh
                ? `基于会话「${sourceTask.title}」创建分叉对比 ${label}（分支 ${branch}）`
                : `Created fork compare ${label} from session "${sourceTask.title}" (branch ${branch})`
              : isZh
                ? `空白上下文分叉对比 ${label}（分支 ${branch}）`
                : `Created clean-context fork compare ${label} (branch ${branch})`,
          };

          store.addTask(task, [initNotice]);
          broadcast({ type: "task_updated", task });
          return task;
        };

        const [leftTask, rightTask] = await Promise.all([
          createBranchTask(harnessA, "A"),
          createBranchTask(harnessB, "B"),
        ]);

        let effectivePromptA = prompt;
        let effectivePromptB = prompt;
        let packetIdA: string | undefined;
        let packetIdB: string | undefined;

        if (sourceTask) {
          const browser = browserManager.getState();
          const sourceEvents = store.getEvents(sourceTask.id);
          const footerInstruction = isZh
            ? `请基于以上上下文执行本次对比任务：\n${prompt}`
            : `Please execute this comparison task based on the context above:\n${prompt}`;

          const [ctxA, ctxB] = await Promise.all([
            buildHandoffPacket({
              taskId: sourceTask.id,
              fromHarnessId: sourceTask.activeHarnessId,
              toHarnessId: harnessA,
              repoPath: leftTask.repoPath,
              worktreePath: leftTask.worktreePath ?? sourceTask.worktreePath,
              goal: sourceTask.title,
              recentEvents: sourceEvents,
              decisions: sourceTask.decisions,
              deadEnds: sourceTask.deadEnds,
              handoffNote: prompt,
              browserCdpUrl: browser.cdpEndpoint,
              browserCurrentUrl: browser.currentUrl,
              locale,
            }),
            buildHandoffPacket({
              taskId: sourceTask.id,
              fromHarnessId: sourceTask.activeHarnessId,
              toHarnessId: harnessB,
              repoPath: rightTask.repoPath,
              worktreePath: rightTask.worktreePath ?? sourceTask.worktreePath,
              goal: sourceTask.title,
              recentEvents: sourceEvents,
              decisions: sourceTask.decisions,
              deadEnds: sourceTask.deadEnds,
              handoffNote: prompt,
              browserCdpUrl: browser.cdpEndpoint,
              browserCurrentUrl: browser.currentUrl,
              locale,
            }),
          ]);

          packetIdA = ctxA.packet.id;
          packetIdB = ctxB.packet.id;
          effectivePromptA = `${ctxA.markdown}\n\n---\n\n${footerInstruction}`;
          effectivePromptB = `${ctxB.markdown}\n\n---\n\n${footerInstruction}`;
        }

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
          const handleForkRunRejection = (
            branchTask: TaskWorkspace,
            branchHarnessId: HarnessId,
            err: unknown,
          ) => {
            const errMsg = err instanceof Error ? err.message : String(err);
            console.error(
              `[hando-daemon] fork-compare runPrompt failed for ${branchTask.id}:`,
              errMsg,
            );
            if (isShuttingDown) return;
            const errTs = new Date().toISOString();
            branchTask.status = "failed";
            branchTask.updatedAt = errTs;
            const errNotice: UnifiedEvent = {
              id: `evt_${randomUUID().slice(0, 8)}`,
              taskId: branchTask.id,
              harnessId: branchHarnessId,
              timestamp: errTs,
              type: "system_notice",
              level: "error",
              message: isZh
                ? `分叉对比启动失败：${errMsg}`
                : `Fork compare launch failed: ${errMsg}`,
            };
            store.appendEvent(branchTask.id, errNotice);
            store.markDirty();
            broadcast({ type: "task_event", taskId: branchTask.id, event: errNotice });
            broadcast({ type: "task_updated", task: branchTask });
          };

          void runner
            .runPrompt({
              task: leftTask,
              harnessId: harnessA,
              prompt: effectivePromptA,
              mcpConfigPath,
              isHandoffPayload: Boolean(sourceTask),
              handoffPacketId: packetIdA,
            })
            .then((result) => {
              if (!result.started && result.error && !result.error.endsWith("未安装")) {
                handleForkRunRejection(leftTask, harnessA, new Error(result.error));
              }
            })
            .catch((err) => handleForkRunRejection(leftTask, harnessA, err));
          void runner
            .runPrompt({
              task: rightTask,
              harnessId: harnessB,
              prompt: effectivePromptB,
              mcpConfigPath,
              isHandoffPayload: Boolean(sourceTask),
              handoffPacketId: packetIdB,
            })
            .then((result) => {
              if (!result.started && result.error && !result.error.endsWith("未安装")) {
                handleForkRunRejection(rightTask, harnessB, new Error(result.error));
              }
            })
            .catch((err) => handleForkRunRejection(rightTask, harnessB, err));
        }

        sendJson(res, 201, { group, leftTask, rightTask });
        return;
      }

      const pickWinnerMatch = pathname.match(/^\/api\/fork-compare\/([^/]+)\/pick-winner$/);
      if (req.method === "POST" && pickWinnerMatch) {
        const groupId = decodeURIComponent(pickWinnerMatch[1]);
        const body = await readJsonBody<{
          winnerTaskId?: string;
          cleanupLoserWorktree?: boolean;
        }>(req, maxJsonBodyBytes);

        const group = store.getForkGroup(groupId);
        if (!group) {
          sendJson(res, 404, { error: "Fork compare group not found" });
          return;
        }

        const winnerTaskId = typeof body.winnerTaskId === "string" ? body.winnerTaskId.trim() : "";
        if (
          !winnerTaskId ||
          (winnerTaskId !== group.leftTaskId && winnerTaskId !== group.rightTaskId)
        ) {
          sendJson(res, 400, {
            error: "winnerTaskId must match leftTaskId or rightTaskId of the fork group",
          });
          return;
        }

        const winnerTask = store.getTask(winnerTaskId);
        if (!winnerTask) {
          sendJson(res, 404, { error: "Winner task not found" });
          return;
        }

        store.setForkGroupWinner(groupId, winnerTaskId);

        if (body.cleanupLoserWorktree) {
          const loserTaskId =
            winnerTaskId === group.leftTaskId ? group.rightTaskId : group.leftTaskId;
          runner.stop(loserTaskId);
          runner.clearQueue(loserTaskId);
          const loserTask = store.getTask(loserTaskId);
          if (loserTask) {
            sessionWatcher.stopTask(loserTask.id);
          } else {
            sessionWatcher.stopTask(loserTaskId);
          }
          if (loserTask?.worktreePath) {
            const loserWtPath = loserTask.worktreePath;
            const loserBranch = loserTask.branch;
            await removeTaskWorktree(loserTask.repoPath, loserWtPath, loserBranch).catch(
              () => undefined,
            );
            loserTask.worktreePath = undefined;
            loserTask.branch = (await inspectGitWorkspace(loserTask.repoPath)).branch;
            loserTask.updatedAt = new Date().toISOString();
            store.markDirty();
            broadcast({ type: "task_updated", task: loserTask });
          }
        }

        broadcast({ type: "fork_group_updated", group });
        sendJson(res, 200, { group, winnerTask });
        return;
      }

      if (req.method === "GET" && pathname === "/api/stage/browser") {
        sendJson(res, 200, { browser: browserManager.getState() });
        return;
      }

      if (req.method === "POST" && pathname === "/api/stage/browser/start") {
        const body = await readJsonBody<{ url?: string }>(req, maxJsonBodyBytes);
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
        }>(req, maxJsonBodyBytes);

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
        const body = await readJsonBody<{ url?: string }>(req, maxJsonBodyBytes);
        if (!body.url?.trim()) {
          sendJson(res, 400, { error: "url is required" });
          return;
        }
        const browser = await browserManager.navigate(body.url.trim());
        sendJson(res, 200, { browser });
        return;
      }

      if (req.method === "POST" && pathname === "/api/stage/browser/action") {
        const body = await readJsonBody<{ action?: "back" | "forward" | "reload" }>(
          req,
          maxJsonBodyBytes,
        );
        const browser = await browserManager.pageAction(body.action ?? "reload");
        sendJson(res, 200, { browser });
        return;
      }

      if (req.method === "GET" && pathname === "/api/browser-mcp/tools") {
        sendJson(res, 200, { tools: BROWSER_MCP_TOOLS });
        return;
      }

      if (req.method === "POST" && pathname === "/api/browser-mcp/call") {
        const body = await readJsonBody<{ name?: string; arguments?: Record<string, unknown> }>(
          req,
          maxJsonBodyBytes,
        );
        const result = await browserManager.executeMcpTool(body.name ?? "", body.arguments ?? {});
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/api" || pathname.startsWith("/api/")) {
        sendJson(res, 404, { error: "Not found" });
        return;
      }

      if (resolvedWebDistDir && (req.method === "GET" || req.method === "HEAD")) {
        const rawUrlPath = (req.url ?? "/").split("?")[0].split("#")[0];
        let decodedRawPath: string;
        let decodedPathname: string;
        try {
          decodedRawPath = decodeURIComponent(rawUrlPath);
          decodedPathname = decodeURIComponent(pathname);
        } catch {
          sendJson(res, 400, { error: "Malformed URI" });
          return;
        }

        if (decodedRawPath.includes("\0") || decodedPathname.includes("\0")) {
          sendJson(res, 400, { error: "Invalid path" });
          return;
        }

        if (
          rawUrlPath.split(/[\\/]/).includes("..") ||
          decodedRawPath.split(/[\\/]/).includes("..") ||
          decodedPathname.split(/[\\/]/).includes("..") ||
          decodedRawPath.includes("\\")
        ) {
          sendJson(res, 403, { error: "Forbidden path" });
          return;
        }

        const relSubpath = decodedPathname.replace(/^\/+/, "") || "index.html";
        const candidatePath = resolve(resolvedWebDistDir, relSubpath);
        const relToDist = relative(resolvedWebDistDir, candidatePath);
        if (!relToDist || relToDist.startsWith("..") || isAbsolute(relToDist)) {
          sendJson(res, 403, { error: "Forbidden path" });
          return;
        }

        const realDistDir = existsSync(resolvedWebDistDir)
          ? realpathSync(resolvedWebDistDir)
          : resolvedWebDistDir;

        const serveStaticFile = (filePath: string, cacheControl: string): boolean => {
          try {
            if (!existsSync(filePath)) return false;
            const realFile = realpathSync(filePath);
            const realRel = relative(realDistDir, realFile);
            if (!realRel || realRel.startsWith("..") || isAbsolute(realRel)) {
              sendJson(res, 403, { error: "Forbidden path" });
              return true;
            }
            const st = statSync(realFile);
            if (!st.isFile()) return false;
            const ext = extname(realFile).toLowerCase();
            const contentType = STATIC_MIME_TYPES[ext] ?? "application/octet-stream";
            res.writeHead(200, {
              "content-type": contentType,
              "content-length": String(st.size),
              "cache-control": cacheControl,
              "x-content-type-options": "nosniff",
            });
            if (req.method === "HEAD") {
              res.end();
              return true;
            }
            const stream = createReadStream(realFile);
            stream.on("error", () => {
              if (!res.headersSent) {
                sendJson(res, 500, { error: "Failed to read static asset" });
              } else {
                res.destroy();
              }
            });
            stream.pipe(res);
            return true;
          } catch {
            return false;
          }
        };

        const isIndexRequest = relToDist === "index.html";
        const assetCacheHeader = isIndexRequest
          ? "no-cache"
          : decodedPathname.startsWith("/assets/")
            ? "public, max-age=31536000, immutable"
            : "public, max-age=3600";

        if (serveStaticFile(candidatePath, assetCacheHeader)) {
          return;
        }

        // SPA Fallback for extensionless routes (e.g. /tasks/123)
        if (!extname(basename(decodedPathname))) {
          const indexHtmlPath = join(resolvedWebDistDir, "index.html");
          if (serveStaticFile(indexHtmlPath, "no-cache")) {
            return;
          }
        }
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (error) {
      const statusCode =
        error instanceof HttpError
          ? error.statusCode
          : typeof (error as { statusCode?: unknown })?.statusCode === "number"
            ? (error as { statusCode: number }).statusCode
            : error instanceof SyntaxError
              ? 400
              : 500;
      const message =
        statusCode === 400 && error instanceof SyntaxError
          ? "Invalid JSON body"
          : error instanceof Error
            ? error.message
            : "Internal server error";
      if (statusCode === 413) {
        res.setHeader("connection", "close");
        res.on("finish", () => {
          req.destroy();
        });
      }
      sendJson(res, statusCode, { error: message });
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (reqUrl.pathname !== "/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const origin = req.headers.origin;
    if (origin !== undefined && !isTrustedLocalOrigin(origin)) {
      socket.write(
        "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\nForbidden origin",
      );
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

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
                mcpConfigPath:
                  msg.harnessId === "claude-code" ||
                  msg.harnessId === "ducc" ||
                  msg.harnessId === "codex"
                    ? mcpConfigPath
                    : undefined,
              });
              command = det.binaryPath;
              args = plan.args;
              env = plan.env;
            } else {
              sendToWs(ws, {
                type: "pty_data",
                sessionId: msg.sessionId,
                data: `\x1b[33m[hando] 未检测到 ${adapter.descriptor.displayName}，已自动回退到本机 Shell。\x1b[0m\r\n`,
              });
            }
          }
        }

        if (ws.readyState !== WebSocket.OPEN) {
          return;
        }
        ptyManager.close(msg.sessionId);
        bindPtySession(ws, msg.sessionId);
        const opened = ptyManager.open({
          sessionId: msg.sessionId,
          command,
          args,
          cwd,
          cols: msg.cols,
          rows: msg.rows,
          env,
        });
        sendToWs(ws, {
          type: "pty_opened",
          sessionId: msg.sessionId,
          command: opened.command,
          cwd: opened.cwd,
        });
        return;
      }

      if (msg.type === "pty_input") {
        const owner = ptyOwnerBySession.get(msg.sessionId);
        if (!owner || owner === ws) {
          ptyManager.write(msg.sessionId, msg.data);
        }
        return;
      }

      if (msg.type === "pty_resize") {
        const owner = ptyOwnerBySession.get(msg.sessionId);
        if (!owner || owner === ws) {
          ptyManager.resize(msg.sessionId, msg.cols, msg.rows);
        }
        return;
      }

      if (msg.type === "pty_close") {
        const owner = ptyOwnerBySession.get(msg.sessionId);
        if (!owner || owner === ws) {
          unbindPtySession(msg.sessionId);
          ptyManager.close(msg.sessionId);
        }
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
        sessionWatcher.unwatchClient(ws, msg.taskId);
        return;
      }

      if (msg.type === "subagent_watch") {
        sessionWatcher.watchSubagent(ws, msg.taskId, msg.subagentId);
        return;
      }

      if (msg.type === "subagent_unwatch") {
        sessionWatcher.unwatchSubagentClient(ws, msg.taskId, msg.subagentId);
      }
    });

    ws.on("close", () => {
      sessionWatcher.unwatchClient(ws);
      sessionWatcher.unwatchSubagentClient(ws);
      const ownedPtys = ptySessionsByWs.get(ws);
      if (ownedPtys) {
        for (const sid of Array.from(ownedPtys)) {
          ptyOwnerBySession.delete(sid);
          ptyManager.close(sid);
        }
        ptySessionsByWs.delete(ws);
      }
      wsClients.delete(ws);
    });
  });

  const shutdown = async () => {
    isShuttingDown = true;
    for (const ac of activeSummarizations.values()) {
      ac.abort();
    }
    activeSummarizations.clear();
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
