import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import {
  buildEnrichedPath,
  stripAnsi,
  type HarnessAdapter,
  type HarnessRegistry,
} from "@hando/adapters";
import type {
  ChatAttachment,
  HarnessDetectionResult,
  HarnessId,
  PlanStepItem,
  QueuedPromptItem,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";
import { extractPlanStepsFromTool } from "./session-importer.js";
import type { StateStore } from "./store.js";

const MAX_STDERR_CHARS = 16 * 1024;

export interface AssistantPatchPayload {
  content: string;
  thinking?: string;
  thinkingStreaming?: boolean;
  model?: string;
  streaming: boolean;
}

export interface RunnerCallbacks {
  onTaskUpdated: (task: TaskWorkspace) => void;
  onEvent: (taskId: string, event: UnifiedEvent) => void;
  onEventPatch: (taskId: string, eventId: string, patch: AssistantPatchPayload) => void;
  onQueueUpdated?: (taskId: string, queue: QueuedPromptItem[]) => void;
  onRunFinished?: (taskId: string) => void;
}

export interface HarnessRunnerOptions {
  sigkillGraceMs?: number;
  interruptGraceMs?: number;
  detectCacheTtlMs?: number;
  agyPollIntervalMs?: number;
  agyBrainRoots?: string[];
  enableAiTitleGeneration?: boolean;
}

interface ActiveRun {
  taskId: string;
  harnessId: HarnessId;
  proc?: ChildProcess;
  killTimer?: NodeJS.Timeout;
  exitDrainTimer?: NodeJS.Timeout;
  cancelled: boolean;
  silentCancel: boolean;
  interruptedForSteer: boolean;
  doneResolvers: Array<() => void>;
}

const POST_EXIT_CLOSE_GRACE_MS = 1500;
const AI_TITLE_TIMEOUT_MS = 18_000;

const PLACEHOLDER_TASK_TITLES = new Set([
  "新对话",
  "New Chat",
  "未命名 Agent 任务",
  "Untitled Agent Task",
]);

export function isPlaceholderTaskTitle(title: string | undefined): boolean {
  if (!title) return true;
  return PLACEHOLDER_TASK_TITLES.has(title.trim());
}

const VAGUE_IMAGE_OR_SHORT_PROMPTS = new Set([
  "看下这张图",
  "看看这张图",
  "看图",
  "看看这个",
  "看下这个",
  "帮我看下",
  "帮我看看",
  "这是什么报错",
  "这是什么问题",
  "怎么回事",
  "look at this",
  "check this",
  "fix this",
  "what is this",
]);

function stripTitleNoise(raw: string): string {
  let cleaned = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/[^\s)]+/g, " ");

  const lines = cleaned
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*(?:#+|[>*+-]|\d+\.)\s+/, "")
        .replace(/`+/g, "")
        .replace(/\*\*|__/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .filter((line) => line.length >= 2 && !/^[-=_*]{3,}$/.test(line));

  if (lines.length === 0) return "";

  const candidate =
    lines.find((line) => line.length >= 4 && !/^(?:error|traceback|at\s+\S+)/i.test(line)) ??
    lines[0];

  return candidate
    .replace(
      /^(?:你好[，,。!\s]*|嗨[，,。!\s]*|hi[,\s]+|hello[,\s]+)?(?:麻烦你|麻烦帮我|请你帮我|请帮我|请你|请先|帮我先|帮我看下|帮我看看|帮我|能否帮我|可以帮我|我想让你|我想请你|需要你)\s*/i,
      "",
    )
    .replace(/^(?:please\s+help\s+me\s+|please\s+|can\s+you\s+|could\s+you\s+|help\s+me\s+)/i, "")
    .replace(/[，。！？；：、,.!?;:\s]+$/g, "")
    .trim();
}

function truncateSmartTitle(text: string, maxUnits = 24): string {
  if (!text) return "";
  // Prefer stopping naturally at the first sentence delimiter if it's already descriptive
  const firstClause = text.split(/[。！？!?\n]|(?:[，,；;]\s*)/)[0]?.trim() || text;
  const target = firstClause.length >= 5 ? firstClause : text;

  let units = 0;
  let cutIdx = target.length;
  for (let i = 0; i < target.length; i += 1) {
    const code = target.charCodeAt(i);
    units += code > 0x024f ? 1.15 : 0.6;
    if (units > maxUnits) {
      cutIdx = i;
      break;
    }
  }
  if (cutIdx >= target.length) {
    return target.replace(/[，。！？；：、,.!?;:\s]+$/g, "").trim();
  }
  let sliced = target.slice(0, cutIdx);
  // Avoid cutting mid-ASCII word
  if (/[A-Za-z0-9]$/.test(sliced) && /[A-Za-z0-9]/.test(target[cutIdx] ?? "")) {
    const lastSpace = sliced.lastIndexOf(" ");
    if (lastSpace >= Math.floor(cutIdx * 0.6)) {
      sliced = sliced.slice(0, lastSpace);
    }
  }
  return sliced.replace(/[，。！？；：、,.!?;:\s]+$/g, "").trim();
}

export function deriveSmartSessionTitle(
  userPrompt: string,
  assistantReply?: string,
): string | null {
  const fromPrompt = stripTitleNoise(userPrompt);
  const promptLower = fromPrompt.toLowerCase();
  const isPromptTooVague =
    fromPrompt.length < 3 || VAGUE_IMAGE_OR_SHORT_PROMPTS.has(promptLower);

  if (!isPromptTooVague) {
    const title = truncateSmartTitle(fromPrompt, 24);
    if (title.length >= 2) return title;
  }

  if (assistantReply && assistantReply.trim()) {
    const fromReply = stripTitleNoise(assistantReply);
    const replyTitle = truncateSmartTitle(fromReply, 22);
    if (replyTitle.length >= 2) return replyTitle;
  }

  if (fromPrompt.length >= 2) {
    return truncateSmartTitle(fromPrompt, 24);
  }
  return null;
}

export function sanitizeAiSessionTitle(raw: string): string | null {
  const firstLine = stripAnsi(raw)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstLine) return null;

  const cleaned = firstLine
    .replace(/^(?:会话标题|标题|Title)\s*[:：]\s*/i, "")
    .replace(/^[#>*\-\s]+/, "")
    .replace(/^["'“”‘’《》【】「」`]+|["'“”‘’《》【】「」`。！!.,;；:：\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length < 2 || cleaned.length > 36) return null;
  if (
    /error|exception|failed|unauthorized|forbidden|\b(?:401|403|404|429|500|502|503)\b/i.test(
      cleaned,
    )
  ) {
    return null;
  }
  return cleaned;
}

function isCliAutoUpgradeLine(line: string): boolean {
  return (
    /try to update baidu-cc client/i.test(line) ||
    /download new client package takes:/i.test(line) ||
    /baidu-cc client updates from \[.+\] to \[.+\]/i.test(line) ||
    /updating\s+(?:codex|claude|duagy|agy|opencode)\s+(?:via|from|to)/i.test(line)
  );
}

function sendSignalToProcessTree(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  if (process.platform !== "win32" && typeof proc.pid === "number" && proc.pid > 0) {
    try {
      process.kill(-proc.pid, signal);
      return;
    } catch {
      // Fallback to direct child signal if not a process group leader
    }
  }
  try {
    proc.kill(signal);
  } catch {
    // ignore
  }
}

function buildRewindSeededPrompt(
  rawPrompt: string,
  seed: NonNullable<TaskWorkspace["pendingContextSeed"]>,
): string {
  const parts: string[] = [
    "[Hando 上下文恢复提示：用户在上一轮进行了对话回退/撤回，已清除被撤回轮次以避免污染上下文。请基于下方截断后的干净历史上下文，自然无缝地继续回应用户最新消息；不要提及此内部提示。]",
  ];
  if (seed.filePath) {
    parts.push(`如需回溯完整早期历史，可读取干净归档文件：${seed.filePath}`);
  }
  if (seed.inlineContext?.trim()) {
    parts.push(`--- 回退点之前的对话上下文 ---\n${seed.inlineContext.trim()}\n--- 上下文结束 ---`);
  }
  parts.push(`用户最新消息：\n${rawPrompt}`);
  return parts.join("\n\n");
}

interface AgyTranscriptCursor {
  conversationId?: string;
  filePath?: string;
  isPreExistingSession: boolean;
  initialized: boolean;
  byteOffset: number;
  partialLine: string;
  decoder: StringDecoder;
  baselineStepIndex: number;
  seenSteps: Set<number>;
}

function summarize(value: unknown, maxLen = 280): string {
  const str = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return str.length > maxLen ? `${str.slice(0, maxLen)}…` : str;
}

function summarizeToolParams(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return summarize(value, 240);
  if (typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    const preferred = [
      "toolSummary",
      "CommandLine",
      "command",
      "Path",
      "path",
      "file_path",
      "Query",
      "query",
      "url",
    ];
    const parts: string[] = [];
    for (const key of preferred) {
      const v = obj[key];
      if (typeof v === "string" && v.trim()) {
        const clean = v.replace(/\s+/g, " ").trim();
        parts.push(`${key}: ${clean.length > 140 ? `${clean.slice(0, 140)}…` : clean}`);
      }
      if (parts.length >= 2) break;
    }
    if (parts.length > 0) return parts.join(" · ");
  }
  return summarize(value, 240);
}

function findAgyTranscriptPath(conversationId: string, customRoots?: string[]): string | undefined {
  if (!conversationId) return undefined;
  const home = homedir();
  const roots = customRoots ?? [
    join(home, ".duagy", "gemini", "antigravity-cli", "brain"),
    join(home, ".gemini", "antigravity", "brain"),
  ];
  const candidates = roots.map((root) =>
    join(root, conversationId, ".system_generated", "logs", "transcript.jsonl"),
  );
  return candidates.find((p) => existsSync(p));
}

function inspectTailMaxStepIndex(filePath: string): { size: number; maxStepIndex: number } {
  try {
    const st = statSync(filePath);
    if (st.size === 0) return { size: 0, maxStepIndex: -1 };
    const readLen = Math.min(st.size, 32 * 1024);
    const startOffset = Math.max(0, st.size - readLen);
    const fd = openSync(filePath, "r");
    let raw = "";
    try {
      const buf = Buffer.allocUnsafe(readLen);
      const bytesRead = readSync(fd, buf, 0, readLen, startOffset);
      raw = buf.subarray(0, bytesRead).toString("utf-8");
    } finally {
      closeSync(fd);
    }
    const lines = raw.trim().split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line) continue;
      try {
        const obj = JSON.parse(line) as { step_index?: unknown };
        if (typeof obj.step_index === "number" && Number.isFinite(obj.step_index)) {
          return { size: st.size, maxStepIndex: obj.step_index };
        }
      } catch {
        // ignore partial line
      }
    }
    return { size: st.size, maxStepIndex: -1 };
  } catch {
    return { size: 0, maxStepIndex: -1 };
  }
}

function readIncrementalAgyThinkings(
  cursor: AgyTranscriptCursor,
  conversationId: string,
  customRoots?: string[],
): Array<{ stepIndex: number; thinking: string }> {
  if (!conversationId) return [];
  if (!cursor.filePath || cursor.conversationId !== conversationId) {
    const resolved = findAgyTranscriptPath(conversationId, customRoots);
    if (!resolved) return [];
    cursor.conversationId = conversationId;
    cursor.filePath = resolved;
    if (!cursor.initialized) {
      cursor.initialized = true;
      if (cursor.isPreExistingSession) {
        const tail = inspectTailMaxStepIndex(resolved);
        cursor.baselineStepIndex = tail.maxStepIndex;
        cursor.byteOffset = tail.size;
      } else {
        cursor.baselineStepIndex = -1;
        cursor.byteOffset = 0;
      }
    }
  }

  const filePath = cursor.filePath;
  if (!filePath) return [];

  let fileSize = 0;
  try {
    fileSize = statSync(filePath).size;
  } catch {
    return [];
  }

  if (fileSize < cursor.byteOffset) {
    // Handle atomic truncation/rewrite
    cursor.byteOffset = 0;
    cursor.partialLine = "";
    cursor.decoder = new StringDecoder("utf-8");
  }
  if (fileSize === cursor.byteOffset) {
    return [];
  }

  let chunkText = "";
  const bytesToRead = fileSize - cursor.byteOffset;
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(bytesToRead);
    const bytesRead = readSync(fd, buf, 0, bytesToRead, cursor.byteOffset);
    if (bytesRead <= 0) return [];
    cursor.byteOffset += bytesRead;
    chunkText = cursor.decoder.write(buf.subarray(0, bytesRead));
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }

  const combined = `${cursor.partialLine}${chunkText}`;
  const parts = combined.split("\n");
  cursor.partialLine = parts.pop() ?? "";

  const found: Array<{ stepIndex: number; thinking: string }> = [];
  for (const rawLine of parts) {
    const line = rawLine.trim();
    if (!line || !line.includes('"PLANNER_RESPONSE"')) continue;
    try {
      const obj = JSON.parse(line) as { type?: unknown; step_index?: unknown; thinking?: unknown };
      if (
        obj.type === "PLANNER_RESPONSE" &&
        typeof obj.step_index === "number" &&
        obj.step_index > cursor.baselineStepIndex &&
        !cursor.seenSteps.has(obj.step_index) &&
        typeof obj.thinking === "string" &&
        obj.thinking.trim()
      ) {
        cursor.seenSteps.add(obj.step_index);
        found.push({ stepIndex: obj.step_index, thinking: obj.thinking.trim() });
      }
    } catch {
      // ignore malformed line
    }
  }
  return found;
}

function extractReasoningText(item: Record<string, unknown>): string {
  if (typeof item.text === "string" && item.text.trim()) {
    return item.text;
  }
  if (Array.isArray(item.summary)) {
    return item.summary
      .map((entry) => {
        if (typeof entry === "string") return entry;
        if (entry && typeof entry === "object" && typeof (entry as { text?: unknown }).text === "string") {
          return (entry as { text: string }).text;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function normalizeTodoStatus(entry: Record<string, unknown>): PlanStepItem["status"] {
  if (typeof entry.status === "string") {
    const s = entry.status.toLowerCase().trim();
    if (s === "done" || s === "completed") return "done";
    if (s === "in_progress" || s === "running" || s === "active") return "in_progress";
    if (s === "skipped") return "skipped";
    if (s === "failed" || s === "error") return "failed";
    return "pending";
  }
  if (typeof entry.completed === "boolean") {
    return entry.completed ? "done" : "pending";
  }
  return "pending";
}

function extractCodexTodoSteps(item: Record<string, unknown>): PlanStepItem[] | null {
  const rawList = Array.isArray(item.items)
    ? item.items
    : Array.isArray(item.todos)
      ? item.todos
      : Array.isArray(item.steps)
        ? item.steps
        : null;
  if (!rawList || rawList.length === 0) return null;

  const steps: PlanStepItem[] = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;
    const title =
      typeof rec.text === "string"
        ? rec.text.trim()
        : typeof rec.title === "string"
          ? rec.title.trim()
          : typeof rec.content === "string"
            ? rec.content.trim()
            : typeof rec.step === "string"
              ? rec.step.trim()
              : "";
    if (!title) continue;
    steps.push({
      title,
      status: normalizeTodoStatus(rec),
    });
  }
  return steps.length > 0 ? steps : null;
}

export class HarnessRunner {
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly queuedPrompts = new Map<string, QueuedPromptItem[]>();
  private readonly pendingInterrupts = new Map<string, QueuedPromptItem>();
  private readonly mcpConfigByTask = new Map<string, string | undefined>();
  private readonly activeTitleControllers = new Map<string, AbortController>();
  private readonly detectionCache = new Map<
    HarnessId,
    { result: HarnessDetectionResult; expiresAt: number }
  >();
  private readonly detectInFlight = new Map<HarnessId, Promise<HarnessDetectionResult>>();
  private readonly sigkillGraceMs: number;
  private readonly interruptGraceMs: number;
  private readonly detectCacheTtlMs: number;
  private readonly agyPollIntervalMs: number;
  private readonly agyBrainRoots?: string[];
  private readonly enableAiTitleGeneration: boolean;

  constructor(
    private readonly registry: HarnessRegistry,
    private readonly store: StateStore,
    private readonly callbacks: RunnerCallbacks,
    options?: HarnessRunnerOptions,
  ) {
    this.sigkillGraceMs = options?.sigkillGraceMs ?? 2000;
    this.interruptGraceMs = options?.interruptGraceMs ?? 1800;
    this.detectCacheTtlMs = options?.detectCacheTtlMs ?? 20_000;
    this.agyPollIntervalMs = options?.agyPollIntervalMs ?? 650;
    this.agyBrainRoots = options?.agyBrainRoots;
    this.enableAiTitleGeneration = options?.enableAiTitleGeneration ?? false;
  }

  isRunning(taskId: string): boolean {
    return this.activeRuns.has(taskId);
  }

  getQueue(taskId: string): QueuedPromptItem[] {
    return [...(this.queuedPrompts.get(taskId) ?? [])];
  }

  getAllQueues(): Record<string, QueuedPromptItem[]> {
    const out: Record<string, QueuedPromptItem[]> = {};
    for (const [taskId, list] of this.queuedPrompts.entries()) {
      if (list.length > 0) out[taskId] = [...list];
    }
    return out;
  }

  removeQueuedPrompt(taskId: string, queueId: string): QueuedPromptItem[] {
    const prev = this.queuedPrompts.get(taskId) ?? [];
    const next = prev.filter((item) => item.id !== queueId);
    if (next.length > 0) {
      this.queuedPrompts.set(taskId, next);
    } else {
      this.queuedPrompts.delete(taskId);
    }
    this.callbacks.onQueueUpdated?.(taskId, [...next]);
    return [...next];
  }

  clearQueue(taskId: string): void {
    this.pendingInterrupts.delete(taskId);
    if (this.queuedPrompts.has(taskId)) {
      this.queuedPrompts.delete(taskId);
      this.callbacks.onQueueUpdated?.(taskId, []);
    }
  }

  invalidateDetectionCache(harnessId?: HarnessId): void {
    if (harnessId) {
      this.detectionCache.delete(harnessId);
      this.detectInFlight.delete(harnessId);
    } else {
      this.detectionCache.clear();
      this.detectInFlight.clear();
    }
  }

  private async detectCached(adapter: HarnessAdapter): Promise<HarnessDetectionResult> {
    const id = adapter.descriptor.id;
    const now = Date.now();
    const cached = this.detectionCache.get(id);
    if (cached && cached.expiresAt > now) {
      return cached.result;
    }

    const existingFlight = this.detectInFlight.get(id);
    if (existingFlight) {
      return existingFlight;
    }

    const flight = adapter
      .detect()
      .then((result) => {
        if (this.detectCacheTtlMs > 0) {
          this.detectionCache.set(id, {
            result,
            expiresAt: Date.now() + this.detectCacheTtlMs,
          });
        }
        return result;
      })
      .finally(() => {
        if (this.detectInFlight.get(id) === flight) {
          this.detectInFlight.delete(id);
        }
      });

    this.detectInFlight.set(id, flight);
    return flight;
  }

  private terminateRunProcess(run: ActiveRun, graceMs: number): void {
    if (run.killTimer) {
      clearTimeout(run.killTimer);
      run.killTimer = undefined;
    }
    const proc = run.proc;
    if (!proc) return;
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    sendSignalToProcessTree(proc, "SIGTERM");
    const timer = setTimeout(() => {
      run.killTimer = undefined;
      if (proc.exitCode === null && proc.signalCode === null) {
        sendSignalToProcessTree(proc, "SIGKILL");
      }
    }, graceMs);
    timer.unref?.();
    run.killTimer = timer;
  }

  async sendQueuedNow(
    task: TaskWorkspace,
    queueId: string,
    mcpConfigPath?: string,
  ): Promise<{
    started: boolean;
    interrupted?: boolean;
    queue: QueuedPromptItem[];
    error?: string;
  }> {
    const list = this.queuedPrompts.get(task.id) ?? [];
    const target = list.find((item) => item.id === queueId);
    if (!target) {
      return { started: false, queue: this.getQueue(task.id), error: "Queued item not found" };
    }
    const nextQueue = this.removeQueuedPrompt(task.id, queueId);
    const res = await this.runPrompt({
      task,
      prompt: target.prompt,
      attachments: target.attachments,
      harnessId: target.harnessId ?? task.activeHarnessId,
      model: target.model,
      mcpConfigPath: mcpConfigPath ?? this.mcpConfigByTask.get(task.id),
      additionalDirs: target.additionalDirs,
      isHandoffPayload: target.isHandoffPayload,
      handoffPacketId: target.handoffPacketId,
      deliveryMode: "interrupt",
    });
    return {
      started: res.started,
      interrupted: res.interrupted,
      queue: nextQueue,
      error: res.error,
    };
  }

  abortTitleGeneration(taskId?: string): void {
    if (taskId) {
      this.activeTitleControllers.get(taskId)?.abort();
      this.activeTitleControllers.delete(taskId);
      return;
    }
    for (const ctrl of this.activeTitleControllers.values()) {
      ctrl.abort();
    }
    this.activeTitleControllers.clear();
  }

  stop(taskId: string, options?: { silent?: boolean }): boolean {
    this.abortTitleGeneration(taskId);
    const run = this.activeRuns.get(taskId);
    if (!run) return false;
    run.cancelled = true;
    if (options?.silent) {
      run.silentCancel = true;
    }
    run.interruptedForSteer = false;
    this.pendingInterrupts.delete(taskId);
    this.terminateRunProcess(run, this.sigkillGraceMs);
    return true;
  }

  async stopAndWait(
    taskId: string,
    options?: { silent?: boolean; timeoutMs?: number },
  ): Promise<boolean> {
    const run = this.activeRuns.get(taskId);
    if (!run) return false;
    const waitDone = new Promise<void>((resolve) => {
      run.doneResolvers.push(resolve);
    });
    this.stop(taskId, { silent: options?.silent });
    const timeoutMs = options?.timeoutMs ?? this.sigkillGraceMs + 1200;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      waitDone,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
    if (timer) clearTimeout(timer);
    return true;
  }

  stopAll(): void {
    this.abortTitleGeneration();
    for (const taskId of Array.from(this.activeRuns.keys())) {
      this.stop(taskId);
    }
    this.pendingInterrupts.clear();
  }

  private dispatchNextAfterEarlyRelease(task: TaskWorkspace, wasCancelled: boolean): void {
    const steerItem = this.pendingInterrupts.get(task.id);
    if (steerItem) {
      this.pendingInterrupts.delete(task.id);
      void this.runPrompt({
        task,
        prompt: steerItem.prompt,
        attachments: steerItem.attachments,
        harnessId: steerItem.harnessId ?? task.activeHarnessId,
        model: steerItem.model,
        mcpConfigPath: this.mcpConfigByTask.get(task.id),
        additionalDirs: steerItem.additionalDirs,
        isHandoffPayload: steerItem.isHandoffPayload,
        handoffPacketId: steerItem.handoffPacketId,
      });
      return;
    }

    if (!wasCancelled) {
      const queued = this.queuedPrompts.get(task.id);
      if (queued && queued.length > 0) {
        const [nextItem, ...rest] = queued;
        if (rest.length > 0) {
          this.queuedPrompts.set(task.id, rest);
        } else {
          this.queuedPrompts.delete(task.id);
        }
        this.callbacks.onQueueUpdated?.(task.id, [...rest]);
        void this.runPrompt({
          task,
          prompt: nextItem.prompt,
          attachments: nextItem.attachments,
          harnessId: nextItem.harnessId ?? task.activeHarnessId,
          model: nextItem.model,
          mcpConfigPath: this.mcpConfigByTask.get(task.id),
          additionalDirs: nextItem.additionalDirs,
          isHandoffPayload: nextItem.isHandoffPayload,
          handoffPacketId: nextItem.handoffPacketId,
        });
      }
    }
  }

  async runPrompt(options: {
    task: TaskWorkspace;
    prompt: string;
    attachments?: ChatAttachment[];
    harnessId?: HarnessId;
    model?: string;
    mcpConfigPath?: string;
    additionalDirs?: string[];
    isHandoffPayload?: boolean;
    handoffPacketId?: string;
    deliveryMode?: "queue" | "interrupt";
  }): Promise<{
    started: boolean;
    queued?: boolean;
    interrupted?: boolean;
    queuedItem?: QueuedPromptItem;
    queue?: QueuedPromptItem[];
    error?: string;
  }> {
    const { task, prompt, mcpConfigPath } = options;
    const attachments = options.attachments?.length ? options.attachments : undefined;
    const effectiveCliPrompt =
      prompt.trim() || (attachments ? "请查看我附带的图片并结合上下文回复。" : "");
    const harnessId = options.harnessId ?? task.activeHarnessId;
    const configuredModel = options.model?.trim() || this.store.getHarnessModel(harnessId);
    this.mcpConfigByTask.set(task.id, mcpConfigPath);

    const activeRun = this.activeRuns.get(task.id);
    if (activeRun) {
      const item: QueuedPromptItem = {
        id: `q_${randomUUID().slice(0, 8)}`,
        taskId: task.id,
        prompt,
        attachments,
        harnessId,
        model: options.model,
        additionalDirs: options.additionalDirs,
        isHandoffPayload: options.isHandoffPayload,
        handoffPacketId: options.handoffPacketId,
        createdAt: new Date().toISOString(),
      };

      if (options.deliveryMode === "interrupt") {
        this.pendingInterrupts.set(task.id, item);
        activeRun.interruptedForSteer = true;
        activeRun.cancelled = false;
        this.terminateRunProcess(activeRun, this.interruptGraceMs);
        return {
          started: false,
          interrupted: true,
          queue: this.getQueue(task.id),
        };
      }

      const list = [...(this.queuedPrompts.get(task.id) ?? []), item];
      this.queuedPrompts.set(task.id, list);
      this.callbacks.onQueueUpdated?.(task.id, [...list]);
      return {
        started: false,
        queued: true,
        queuedItem: item,
        queue: [...list],
      };
    }

    const adapter = this.registry.get(harnessId);
    if (!adapter) {
      return { started: false, error: `未找到 Harness 适配器：${harnessId}` };
    }

    // Synchronously reserve activeRuns slot BEFORE the first await to eliminate TOCTOU races!
    const run: ActiveRun = {
      taskId: task.id,
      harnessId,
      proc: undefined,
      cancelled: false,
      silentCancel: false,
      interruptedForSteer: false,
      doneResolvers: [],
    };
    this.activeRuns.set(task.id, run);

    const resolveRunWaiters = () => {
      const resolvers = run.doneResolvers.splice(0, run.doneResolvers.length);
      for (const r of resolvers) r();
    };

    const releasePlaceholderRun = (): boolean => {
      if (this.activeRuns.get(task.id) === run) {
        if (run.killTimer) {
          clearTimeout(run.killTimer);
          run.killTimer = undefined;
        }
        if (run.exitDrainTimer) {
          clearTimeout(run.exitDrainTimer);
          run.exitDrainTimer = undefined;
        }
        this.activeRuns.delete(task.id);
        resolveRunWaiters();
        return true;
      }
      return false;
    };

    let detection: HarnessDetectionResult;
    try {
      detection = await this.detectCached(adapter);
    } catch (err) {
      releasePlaceholderRun();
      this.dispatchNextAfterEarlyRelease(task, run.cancelled);
      return {
        started: false,
        error: err instanceof Error ? err.message : "Failed to detect harness",
      };
    }

    if (run.cancelled || run.interruptedForSteer) {
      releasePlaceholderRun();
      this.dispatchNextAfterEarlyRelease(task, run.cancelled);
      return { started: false };
    }

    if (!detection.installed) {
      releasePlaceholderRun();
      this.emitEvent(task.id, {
        id: `evt_${randomUUID().slice(0, 8)}`,
        taskId: task.id,
        harnessId,
        timestamp: new Date().toISOString(),
        type: "system_notice",
        level: "warn",
        message: `本机未检测到 ${adapter.descriptor.displayName}（期望命令：${adapter.descriptor.binaries.join(" / ")}）。请安装后刷新探测，或切换到已安装的 Harness。`,
      });
      this.dispatchNextAfterEarlyRelease(task, false);
      return { started: false, error: `${adapter.descriptor.displayName} 未安装` };
    }

    this.emitEvent(task.id, {
      id: `evt_${randomUUID().slice(0, 8)}`,
      taskId: task.id,
      harnessId,
      timestamp: new Date().toISOString(),
      type: "user_message",
      content: prompt,
      attachments,
      isHandoffPayload: options.isHandoffPayload,
      handoffPacketId: options.handoffPacketId,
    });

    if (
      configuredModel &&
      detection.modelListAuthoritative &&
      detection.discoveredModels.length > 0 &&
      !detection.discoveredModels.includes(configuredModel)
    ) {
      const suggested = detection.defaultModel || detection.discoveredModels[0];
      this.emitEvent(task.id, {
        id: `evt_${randomUUID().slice(0, 8)}`,
        taskId: task.id,
        harnessId,
        timestamp: new Date().toISOString(),
        type: "system_notice",
        level: "warn",
        message: `当前所选模型「${configuredModel}」不在 ${adapter.descriptor.displayName} 实时可用模型列表中，可能会导致接口报错或长时间重试；建议在输入框右下角切换为「${suggested}」或默认模型。`,
      });
    }

    if (harnessId === "dsh") {
      releasePlaceholderRun();
      this.emitEvent(task.id, {
        id: `evt_${randomUUID().slice(0, 8)}`,
        taskId: task.id,
        harnessId,
        timestamp: new Date().toISOString(),
        type: "system_notice",
        level: "info",
        message: `${adapter.descriptor.displayName} 为交互式 TUI Harness，请点击右侧「交互终端」启动原生会话；你刚刚输入的指令已记录到时间线，交接时会自动保留。`,
      });
      this.dispatchNextAfterEarlyRelease(task, false);
      return { started: false };
    }

    const cwd = task.worktreePath || task.repoPath;
    const existingSessionId = task.harnessSessions?.[harnessId];
    const pendingSeed = !existingSessionId ? task.pendingContextSeed : undefined;
    const dispatchCliPrompt = pendingSeed
      ? buildRewindSeededPrompt(effectiveCliPrompt, pendingSeed)
      : effectiveCliPrompt;
    const mergedAdditionalDirs = Array.from(
      new Set([
        ...(options.additionalDirs ?? []),
        ...(pendingSeed?.filePath ? [dirname(pendingSeed.filePath)] : []),
      ]),
    );
    const transport =
      harnessId === "claude-code" ||
      harnessId === "ducc" ||
      harnessId === "codex" ||
      harnessId === "agy" ||
      harnessId === "opencode"
        ? "stream-json"
        : "pty";

    let plan;
    try {
      plan = await adapter.buildLaunchPlan({
        cwd,
        prompt: dispatchCliPrompt,
        model: configuredModel,
        transport,
        sessionId: existingSessionId,
        mcpConfigPath:
          harnessId === "claude-code" || harnessId === "ducc" || harnessId === "codex"
            ? mcpConfigPath
            : undefined,
        images: attachments?.map((a) => a.filePath),
        additionalDirs: mergedAdditionalDirs.length > 0 ? mergedAdditionalDirs : undefined,
      });
    } catch (err) {
      releasePlaceholderRun();
      this.dispatchNextAfterEarlyRelease(task, run.cancelled);
      return {
        started: false,
        error: err instanceof Error ? err.message : "Failed to build launch plan",
      };
    }

    if (run.cancelled || run.interruptedForSteer) {
      releasePlaceholderRun();
      if (run.interruptedForSteer) {
        this.emitEvent(task.id, {
          id: `evt_${randomUUID().slice(0, 8)}`,
          taskId: task.id,
          harnessId,
          timestamp: new Date().toISOString(),
          type: "system_notice",
          level: "info",
          message: "已打断上一轮执行，正在立即处理你补充的新指令…",
        });
      } else if (run.cancelled && !run.silentCancel) {
        this.emitEvent(task.id, {
          id: `evt_${randomUUID().slice(0, 8)}`,
          taskId: task.id,
          harnessId,
          timestamp: new Date().toISOString(),
          type: "system_notice",
          level: "warn",
          message: "已手动停止当前 Agent 执行。",
        });
      }
      this.dispatchNextAfterEarlyRelease(task, run.cancelled);
      return { started: false };
    }

    if (pendingSeed) {
      delete task.pendingContextSeed;
      this.store.markDirty();
    }

    const agyCursor: AgyTranscriptCursor = {
      conversationId: undefined,
      filePath: undefined,
      isPreExistingSession: Boolean(existingSessionId),
      initialized: false,
      byteOffset: 0,
      partialLine: "",
      decoder: new StringDecoder("utf-8"),
      baselineStepIndex: -1,
      seenSteps: new Set<number>(),
    };
    if (harnessId === "agy" && existingSessionId) {
      const prePath = findAgyTranscriptPath(existingSessionId, this.agyBrainRoots);
      if (prePath) {
        const tail = inspectTailMaxStepIndex(prePath);
        agyCursor.conversationId = existingSessionId;
        agyCursor.filePath = prePath;
        agyCursor.initialized = true;
        agyCursor.baselineStepIndex = tail.maxStepIndex;
        agyCursor.byteOffset = tail.size;
      }
    }

    const commandPath =
      detection.binaryPath && detection.binaryName === plan.command
        ? detection.binaryPath
        : plan.command;

    const shouldAutoTitleThisTurn =
      !options.isHandoffPayload && (Boolean(task.autoTitle) || isPlaceholderTaskTitle(task.title));
    if (shouldAutoTitleThisTurn) {
      task.autoTitle = true;
      const instantTitle = deriveSmartSessionTitle(prompt);
      if (instantTitle) {
        task.title = instantTitle;
      }
    }
    let lastAutoAssignedTitle = task.title;

    task.activeHarnessId = harnessId;
    task.status = "running";
    task.updatedAt = new Date().toISOString();
    this.store.markDirty();
    this.callbacks.onTaskUpdated(task);

    const launchProc = () =>
      spawn(commandPath, plan.args, {
        cwd: plan.cwd,
        env: {
          ...process.env,
          PATH: buildEnrichedPath(process.env.PATH),
          ...plan.env,
          FORCE_COLOR: "0",
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    let proc: ReturnType<typeof launchProc>;
    try {
      proc = launchProc();
    } catch (err) {
      releasePlaceholderRun();
      throw err;
    }
    run.proc = proc;

    let assistantEventId: string | null = null;
    let assistantContent = "";
    let assistantThinking = "";
    let thinkingStreaming = true;
    let resolvedModel = configuredModel;
    let usedPartialTextDeltas = false;
    let usedPartialThinkingDeltas = false;
    let receivedStdoutThinkingDelta = false;
    let stdoutRemainder = "";
    let stderrBuffer = "";
    let emittedStreamError = false;
    let lastUpgradeNoticeLine = "";
    let lastClaudeRetryNoticeKey = "";
    let currentCodexMessageItemId: string | null = null;
    let lastCodexPlanSig = "";
    let lastCodexErrorMsg = "";
    const claudeToolUseMap = new Map<string, { name: string; isPlan: boolean }>();

    let agyThinkingTimer: NodeJS.Timeout | undefined;

    const ensureAssistantMessage = (streaming = true) => {
      if (!assistantEventId) {
        assistantEventId = `evt_${randomUUID().slice(0, 8)}`;
        this.emitEvent(task.id, {
          id: assistantEventId,
          taskId: task.id,
          harnessId,
          timestamp: new Date().toISOString(),
          type: "assistant_message",
          content: assistantContent,
          thinking: assistantThinking || undefined,
          thinkingStreaming,
          model: resolvedModel,
          streaming,
        });
      } else {
        const patch: AssistantPatchPayload = {
          content: assistantContent,
          thinking: assistantThinking || undefined,
          thinkingStreaming,
          model: resolvedModel,
          streaming,
        };
        this.store.patchAssistantEvent(task.id, assistantEventId, patch);
        this.callbacks.onEventPatch(task.id, assistantEventId, patch);
      }
    };

    // Immediately emit a live streaming assistant turn placeholder for instant visual feedback
    ensureAssistantMessage(true);

    const finishCurrentAssistantSegment = () => {
      currentCodexMessageItemId = null;
      if (assistantEventId) {
        thinkingStreaming = false;
        ensureAssistantMessage(false);
        if (assistantContent.trim() || assistantThinking.trim()) {
          assistantEventId = null;
          assistantContent = "";
          assistantThinking = "";
          usedPartialTextDeltas = false;
          usedPartialThinkingDeltas = false;
          receivedStdoutThinkingDelta = false;
        }
      }
    };

    const appendText = (chunk: string, replace = false) => {
      if (!chunk) return;
      thinkingStreaming = false;
      assistantContent = replace ? chunk : `${assistantContent}${chunk}`;
      ensureAssistantMessage(true);
    };

    const appendThinking = (chunk: string, replace = false) => {
      if (!chunk) return;
      thinkingStreaming = true;
      assistantThinking = replace
        ? chunk
        : assistantThinking
          ? `${assistantThinking}${chunk}`
          : chunk;
      ensureAssistantMessage(true);
    };

    const setModel = (modelName?: string) => {
      if (modelName && modelName.trim()) {
        resolvedModel = modelName.trim();
        if (assistantEventId) {
          ensureAssistantMessage(true);
        }
      }
    };

    const pollAgyThinking = () => {
      if (
        harnessId !== "agy" ||
        this.activeRuns.get(task.id) !== run ||
        run.cancelled ||
        run.interruptedForSteer
      ) {
        return;
      }
      const cid = task.harnessSessions?.agy ?? existingSessionId ?? "";
      if (!cid) return;
      const newThinkings = readIncrementalAgyThinkings(agyCursor, cid, this.agyBrainRoots);
      if (newThinkings.length === 0) return;

      if (!receivedStdoutThinkingDelta) {
        for (const item of newThinkings) {
          const prefix = assistantThinking.trim() ? "\n\n" : "";
          appendThinking(`${prefix}${item.thinking}`);
        }
        if (assistantContent.trim()) {
          // If text was already streamed into this unclosed bubble, keep thinkingStreaming closed
          thinkingStreaming = false;
          ensureAssistantMessage(true);
        }
      }
    };

    if (harnessId === "agy") {
      agyThinkingTimer = setInterval(pollAgyThinking, this.agyPollIntervalMs);
      agyThinkingTimer.unref?.();
    }

    const handleJsonLine = (rawLine: string) => {
      const cleanLine = stripAnsi(rawLine).replace(/\r/g, "").trim();
      if (!cleanLine) return;

      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(cleanLine) as Record<string, unknown>;
      } catch {
        if (isCliAutoUpgradeLine(cleanLine)) {
          if (cleanLine !== lastUpgradeNoticeLine) {
            lastUpgradeNoticeLine = cleanLine;
            this.emitEvent(task.id, {
              id: `evt_${randomUUID().slice(0, 8)}`,
              taskId: task.id,
              harnessId,
              timestamp: new Date().toISOString(),
              type: "system_notice",
              level: "info",
              message: `${adapter.descriptor.displayName} 客户端自动更新提示：${cleanLine}`,
            });
          }
          return;
        }
        appendText(`${assistantContent ? "\n" : ""}${cleanLine}`);
        return;
      }

      if (harnessId === "claude-code" || harnessId === "ducc") {
        this.handleClaudeStreamEvent(task, harnessId, obj, claudeToolUseMap, {
          appendText,
          appendThinking,
          setModel,
          onBeforeTool: finishCurrentAssistantSegment,
          markPartialText: () => {
            usedPartialTextDeltas = true;
          },
          markPartialThinking: () => {
            usedPartialThinkingDeltas = true;
          },
          hasPartialText: () => usedPartialTextDeltas,
          hasPartialThinking: () => usedPartialThinkingDeltas,
          stopThinking: () => {
            if (thinkingStreaming) {
              thinkingStreaming = false;
              if (assistantEventId) ensureAssistantMessage(true);
            }
          },
          isAborting: () => run.cancelled || run.interruptedForSteer,
          onStreamError: () => {
            emittedStreamError = true;
          },
          onApiRetry: (detailKey, noticeMessage) => {
            if (detailKey !== lastClaudeRetryNoticeKey) {
              lastClaudeRetryNoticeKey = detailKey;
              this.emitEvent(task.id, {
                id: `evt_${randomUUID().slice(0, 8)}`,
                taskId: task.id,
                harnessId,
                timestamp: new Date().toISOString(),
                type: "system_notice",
                level: "warn",
                message: noticeMessage,
              });
            }
          },
        });
      } else if (harnessId === "codex") {
        this.handleCodexStreamEvent(
          task,
          obj,
          {
            getCurrentMessageItemId: () => currentCodexMessageItemId,
            setCurrentMessageItemId: (id) => {
              currentCodexMessageItemId = id;
            },
            getLastPlanSig: () => lastCodexPlanSig,
            setLastPlanSig: (sig) => {
              lastCodexPlanSig = sig;
            },
            getLastErrorMsg: () => lastCodexErrorMsg,
            setLastErrorMsg: (msg) => {
              lastCodexErrorMsg = msg;
            },
          },
          {
            appendText,
            appendThinking,
            setModel,
            onBeforeTool: finishCurrentAssistantSegment,
            onNewSegment: finishCurrentAssistantSegment,
            stopThinking: () => {
              if (thinkingStreaming) {
                thinkingStreaming = false;
                if (assistantEventId) ensureAssistantMessage(true);
              }
            },
            isAborting: () => run.cancelled || run.interruptedForSteer,
            onStreamError: () => {
              emittedStreamError = true;
            },
          },
        );
      } else if (harnessId === "agy") {
        this.handleAgyStreamEvent(task, obj, {
          appendText,
          appendThinking: (chunk, replace) => {
            receivedStdoutThinkingDelta = true;
            appendThinking(chunk, replace);
          },
          setModel,
          onBeforeTool: () => {
            pollAgyThinking();
            finishCurrentAssistantSegment();
          },
          onStepDone: pollAgyThinking,
          markPartialText: () => {
            usedPartialTextDeltas = true;
          },
          hasPartialText: () => usedPartialTextDeltas,
          stopThinking: () => {
            if (thinkingStreaming) {
              thinkingStreaming = false;
              if (assistantEventId) ensureAssistantMessage(true);
            }
          },
          isAborting: () => run.cancelled || run.interruptedForSteer,
          onStreamError: () => {
            emittedStreamError = true;
          },
        });
      } else if (harnessId === "opencode") {
        this.handleOpenCodeStreamEvent(task, obj, {
          appendText,
          appendThinking,
          setModel,
          onBeforeTool: finishCurrentAssistantSegment,
          stopThinking: () => {
            if (thinkingStreaming) {
              thinkingStreaming = false;
              if (assistantEventId) ensureAssistantMessage(true);
            }
          },
          isAborting: () => run.cancelled || run.interruptedForSteer,
          onStreamError: () => {
            emittedStreamError = true;
          },
        });
      } else {
        appendText(`${assistantContent ? "\n" : ""}${cleanLine}`);
      }
    };

    proc.stdout?.on("data", (buf: Buffer) => {
      if (run.cancelled || run.interruptedForSteer) return;
      const text = buf.toString("utf-8");
      if (plan.transport === "stream-json") {
        stdoutRemainder += text;
        let nl = stdoutRemainder.indexOf("\n");
        while (nl !== -1) {
          const line = stdoutRemainder.slice(0, nl).trim();
          stdoutRemainder = stdoutRemainder.slice(nl + 1);
          if (line && !run.cancelled && !run.interruptedForSteer) handleJsonLine(line);
          nl = stdoutRemainder.indexOf("\n");
        }
      } else {
        appendText(stripAnsi(text));
      }
    });

    proc.stderr?.on("data", (buf: Buffer) => {
      stderrBuffer += buf.toString("utf-8");
      if (stderrBuffer.length > MAX_STDERR_CHARS) {
        stderrBuffer = stderrBuffer.slice(-MAX_STDERR_CHARS);
      }
    });

    const finalize = (exitCode: number | null, errMessage?: string) => {
      if (agyThinkingTimer) {
        clearInterval(agyThinkingTimer);
        agyThinkingTimer = undefined;
      }
      if (run.killTimer) {
        clearTimeout(run.killTimer);
        run.killTimer = undefined;
      }
      if (run.exitDrainTimer) {
        clearTimeout(run.exitDrainTimer);
        run.exitDrainTimer = undefined;
      }
      if (this.activeRuns.get(task.id) !== run) return;

      if (
        !run.cancelled &&
        !run.interruptedForSteer &&
        stdoutRemainder.trim() &&
        plan.transport === "stream-json"
      ) {
        handleJsonLine(stdoutRemainder.trim());
      }

      if (!run.cancelled && !run.interruptedForSteer) {
        pollAgyThinking();
      }
      this.activeRuns.delete(task.id);

      if (assistantEventId) {
        thinkingStreaming = false;
        ensureAssistantMessage(false);
      }

      if (run.interruptedForSteer) {
        task.status = "idle";
        this.emitEvent(task.id, {
          id: `evt_${randomUUID().slice(0, 8)}`,
          taskId: task.id,
          harnessId,
          timestamp: new Date().toISOString(),
          type: "system_notice",
          level: "info",
          message: "已打断上一轮执行，正在立即处理你补充的新指令…",
        });
      } else if (run.cancelled) {
        task.status = "idle";
        if (!run.silentCancel) {
          this.emitEvent(task.id, {
            id: `evt_${randomUUID().slice(0, 8)}`,
            taskId: task.id,
            harnessId,
            timestamp: new Date().toISOString(),
            type: "system_notice",
            level: "warn",
            message: "已手动停止当前 Agent 执行。",
          });
        }
      } else if (errMessage || (exitCode !== null && exitCode !== 0) || emittedStreamError) {
        task.status = "failed";
        if (!emittedStreamError) {
          const errDetail =
            errMessage || stripAnsi(stderrBuffer).trim().slice(-600) || `退出码 ${exitCode}`;
          this.emitEvent(task.id, {
            id: `evt_${randomUUID().slice(0, 8)}`,
            taskId: task.id,
            harnessId,
            timestamp: new Date().toISOString(),
            type: "system_notice",
            level: "error",
            message: `${adapter.descriptor.displayName} 执行结束（异常）：${errDetail}`,
          });
        }
      } else {
        task.status = "completed";
      }

      let triggerBackgroundAiTitle = false;
      if (
        shouldAutoTitleThisTurn &&
        !run.cancelled &&
        !run.interruptedForSteer &&
        task.autoTitle &&
        task.title === lastAutoAssignedTitle
      ) {
        const refinedHeuristic = deriveSmartSessionTitle(prompt, assistantContent);
        if (
          refinedHeuristic &&
          (isPlaceholderTaskTitle(task.title) ||
            prompt.trim().length < 6 ||
            VAGUE_IMAGE_OR_SHORT_PROMPTS.has(prompt.trim().toLowerCase()))
        ) {
          task.title = refinedHeuristic;
          lastAutoAssignedTitle = refinedHeuristic;
        }

        const supportsZeroTraceEphemeral =
          harnessId === "codex" || harnessId === "claude-code" || harnessId === "ducc";
        if (
          this.enableAiTitleGeneration &&
          supportsZeroTraceEphemeral &&
          task.status === "completed" &&
          (prompt.trim().length > 0 || assistantContent.trim().length > 0)
        ) {
          triggerBackgroundAiTitle = true;
        } else if (!isPlaceholderTaskTitle(task.title)) {
          delete task.autoTitle;
        }
      }

      task.updatedAt = new Date().toISOString();
      this.store.markDirty();
      this.callbacks.onTaskUpdated(task);

      if (triggerBackgroundAiTitle) {
        void this.refineSessionTitleWithAi({
          task,
          harnessId,
          adapter,
          detection,
          cwd: plan.cwd,
          model: configuredModel,
          userPrompt: prompt,
          assistantReply: assistantContent,
          expectedTitle: lastAutoAssignedTitle,
        });
      }

      resolveRunWaiters();

      // Priority 1: Immediately dispatch a steering/interrupt follow-up prompt
      const steerItem = this.pendingInterrupts.get(task.id);
      if (steerItem) {
        this.pendingInterrupts.delete(task.id);
        void this.runPrompt({
          task,
          prompt: steerItem.prompt,
          attachments: steerItem.attachments,
          harnessId: steerItem.harnessId ?? task.activeHarnessId,
          model: steerItem.model,
          mcpConfigPath: this.mcpConfigByTask.get(task.id),
          additionalDirs: steerItem.additionalDirs,
          isHandoffPayload: steerItem.isHandoffPayload,
          handoffPacketId: steerItem.handoffPacketId,
        });
        return;
      }

      // Priority 2: Auto-drain the next queued prompt if the previous run wasn't manually cancelled
      if (!run.cancelled) {
        const queued = this.queuedPrompts.get(task.id);
        if (queued && queued.length > 0) {
          const [nextItem, ...rest] = queued;
          if (rest.length > 0) {
            this.queuedPrompts.set(task.id, rest);
          } else {
            this.queuedPrompts.delete(task.id);
          }
          this.callbacks.onQueueUpdated?.(task.id, [...rest]);
          void this.runPrompt({
            task,
            prompt: nextItem.prompt,
            attachments: nextItem.attachments,
            harnessId: nextItem.harnessId ?? task.activeHarnessId,
            model: nextItem.model,
            mcpConfigPath: this.mcpConfigByTask.get(task.id),
            additionalDirs: nextItem.additionalDirs,
            isHandoffPayload: nextItem.isHandoffPayload,
            handoffPacketId: nextItem.handoffPacketId,
          });
          return;
        }
      }

      this.callbacks.onRunFinished?.(task.id);
    };

    // Safeguard: if the primary CLI process has exited (e.g., after an auto-upgrade or hook),
    // never hang indefinitely waiting on a leaked grandchild stdout/stderr FD for "close".
    proc.on("exit", (code) => {
      if (this.activeRuns.get(task.id) !== run || run.exitDrainTimer) return;
      const timer = setTimeout(() => {
        run.exitDrainTimer = undefined;
        if (this.activeRuns.get(task.id) !== run) return;
        try {
          proc.stdout?.destroy();
          proc.stderr?.destroy();
        } catch {
          // ignore
        }
        if (process.platform !== "win32" && typeof proc.pid === "number" && proc.pid > 0) {
          try {
            process.kill(-proc.pid, "SIGTERM");
          } catch {
            // ignore
          }
        }
        finalize(code);
      }, POST_EXIT_CLOSE_GRACE_MS);
      timer.unref?.();
      run.exitDrainTimer = timer;
    });
    proc.on("close", (code) => finalize(code));
    proc.on("error", (err) => finalize(1, err.message));

    return { started: true };
  }

  private recordHarnessSessionId(
    task: TaskWorkspace,
    harnessId: HarnessId,
    rawSessionId: unknown,
  ): void {
    if (typeof rawSessionId !== "string") return;
    const sid = rawSessionId.trim();
    if (!sid) return;
    if (task.harnessSessions?.[harnessId] === sid) return;
    task.harnessSessions = { ...task.harnessSessions, [harnessId]: sid };
    task.updatedAt = new Date().toISOString();
    this.store.markDirty();
    this.callbacks.onTaskUpdated(task);
  }

  private handleClaudeStreamEvent(
    task: TaskWorkspace,
    harnessId: "claude-code" | "ducc",
    obj: Record<string, unknown>,
    toolUseMap: Map<string, { name: string; isPlan: boolean }>,
    hooks: {
      appendText: (text: string, replace?: boolean) => void;
      appendThinking: (text: string, replace?: boolean) => void;
      setModel: (model?: string) => void;
      onBeforeTool: () => void;
      markPartialText: () => void;
      markPartialThinking: () => void;
      hasPartialText: () => boolean;
      hasPartialThinking: () => boolean;
      stopThinking: () => void;
      isAborting: () => boolean;
      onStreamError: () => void;
      onApiRetry?: (detailKey: string, noticeMessage: string) => void;
    },
  ): void {
    const type = obj.type;
    const displayName = harnessId === "ducc" ? "Ducc" : "Claude Code";
    if (typeof obj.session_id === "string") {
      this.recordHarnessSessionId(task, harnessId, obj.session_id);
    }

    if (type === "system") {
      if (typeof obj.model === "string") {
        hooks.setModel(obj.model);
      }
      if (obj.subtype === "api_retry" && !hooks.isAborting()) {
        const attempt = typeof obj.attempt === "number" ? obj.attempt : undefined;
        const maxRetries = typeof obj.max_retries === "number" ? obj.max_retries : undefined;
        const status =
          typeof obj.error_status === "number" || typeof obj.error_status === "string"
            ? String(obj.error_status)
            : "";
        const retryDelayMs =
          typeof obj.retry_delay_ms === "number" ? obj.retry_delay_ms : undefined;
        const rawErr =
          typeof obj.error === "string"
            ? obj.error.trim()
            : obj.error &&
                typeof obj.error === "object" &&
                typeof (obj.error as { message?: unknown }).message === "string"
              ? (obj.error as { message: string }).message.trim()
              : "";
        const shouldNotify =
          attempt === undefined || attempt === 1 || attempt === 3 || attempt === maxRetries;
        if (shouldNotify) {
          const statusPart = status ? `HTTP ${status}` : "请求异常";
          const attemptPart =
            attempt !== undefined
              ? maxRetries !== undefined
                ? `第 ${attempt}/${maxRetries} 次重试`
                : `第 ${attempt} 次重试`
              : "正在重试";
          const delayPart =
            retryDelayMs && retryDelayMs >= 1000
              ? `，约 ${Math.round(retryDelayMs / 1000)}s 后重试`
              : "";
          const errSnippet = rawErr ? `（${summarize(rawErr, 120)}）` : "";
          const hint =
            status === "503" || status === "404" || status === "400"
              ? " — 如当前模型不可用，可点击停止并在下方输入框切换为其他模型。"
              : "";
          hooks.onApiRetry?.(
            `${status}:${attempt ?? 0}`,
            `${displayName} 接口返回 ${statusPart}（${attemptPart}${delayPart}）${errSnippet}${hint}`,
          );
        }
      }
      return;
    }

    // Live token-by-token partial streaming (--include-partial-messages)
    if (type === "stream_event" && obj.event && typeof obj.event === "object") {
      const ev = obj.event as Record<string, unknown>;
      if (ev.type === "message_start" && ev.message && typeof ev.message === "object") {
        const model = (ev.message as { model?: unknown }).model;
        if (typeof model === "string") hooks.setModel(model);
      } else if (
        ev.type === "content_block_start" &&
        ev.content_block &&
        typeof ev.content_block === "object"
      ) {
        const cb = ev.content_block as Record<string, unknown>;
        if (cb.type === "tool_use" && typeof cb.id === "string" && typeof cb.name === "string") {
          if (!toolUseMap.has(cb.id)) {
            toolUseMap.set(cb.id, { name: cb.name, isPlan: false });
          }
        }
      } else if (ev.type === "content_block_delta" && ev.delta && typeof ev.delta === "object") {
        const delta = ev.delta as Record<string, unknown>;
        if (delta.type === "thinking_delta" && typeof delta.thinking === "string") {
          hooks.markPartialThinking();
          hooks.appendThinking(delta.thinking);
        } else if (delta.type === "text_delta" && typeof delta.text === "string") {
          hooks.markPartialText();
          hooks.appendText(delta.text);
        }
      } else if (ev.type === "content_block_stop") {
        hooks.stopThinking();
      }
      return;
    }

    if (type === "assistant" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as { model?: unknown; content?: Array<Record<string, unknown>> };
      if (typeof msg.model === "string") hooks.setModel(msg.model);

      for (const block of msg.content ?? []) {
        if (block.type === "thinking" && typeof block.thinking === "string") {
          if (!hooks.hasPartialThinking()) {
            hooks.appendThinking(block.thinking, true);
          }
          hooks.stopThinking();
        } else if (block.type === "text" && typeof block.text === "string") {
          if (!hooks.hasPartialText()) {
            hooks.appendText(block.text);
          }
        } else if (block.type === "tool_use" && typeof block.name === "string") {
          hooks.onBeforeTool();
          const planSteps = extractPlanStepsFromTool(block.name, block.input);
          const isPlan = Boolean(planSteps);
          if (typeof block.id === "string" && block.id) {
            toolUseMap.set(block.id, { name: block.name, isPlan });
          }
          if (planSteps) {
            this.emitEvent(task.id, {
              id: `evt_${randomUUID().slice(0, 8)}`,
              taskId: task.id,
              harnessId,
              timestamp: new Date().toISOString(),
              type: "plan_steps",
              steps: planSteps,
            });
          } else {
            this.emitEvent(task.id, {
              id: `evt_${randomUUID().slice(0, 8)}`,
              taskId: task.id,
              harnessId,
              timestamp: new Date().toISOString(),
              type: "tool_call",
              toolName: block.name,
              inputSummary: summarizeToolParams(block.input),
            });
          }
        }
      }
      return;
    }

    if (type === "user" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as { content?: Array<Record<string, unknown>> };
      for (const block of msg.content ?? []) {
        if (block.type === "tool_result") {
          const toolUseId = typeof block.tool_use_id === "string" ? block.tool_use_id : "";
          const mapped = toolUseId ? toolUseMap.get(toolUseId) : undefined;
          if (mapped?.isPlan) {
            continue;
          }
          this.emitEvent(task.id, {
            id: `evt_${randomUUID().slice(0, 8)}`,
            taskId: task.id,
            harnessId,
            timestamp: new Date().toISOString(),
            type: "tool_result",
            toolName: mapped?.name || toolUseId || "tool",
            ok: !block.is_error,
            outputSummary: summarize(block.content),
          });
        }
      }
      return;
    }

    if (type === "result") {
      hooks.stopThinking();
      if (typeof obj.session_id === "string") {
        this.recordHarnessSessionId(task, harnessId, obj.session_id);
      }
      if (obj.is_error === true) {
        if (!hooks.isAborting()) {
          const errDetail =
            (typeof obj.result === "string" && obj.result.trim()) ||
            (Array.isArray(obj.errors) &&
              obj.errors
                .filter((e): e is string => typeof e === "string" && Boolean(e.trim()))
                .join("; ")) ||
            (typeof obj.error === "string" && obj.error.trim()) ||
            "执行返回错误结果";
          hooks.onStreamError();
          this.emitEvent(task.id, {
            id: `evt_${randomUUID().slice(0, 8)}`,
            taskId: task.id,
            harnessId,
            timestamp: new Date().toISOString(),
            type: "system_notice",
            level: "error",
            message: `${displayName} 执行出错：${errDetail}`,
          });
        }
        return;
      }
      if (typeof obj.result === "string" && obj.result.trim() && !hooks.hasPartialText()) {
        hooks.appendText(obj.result, true);
      }
    }
  }

  private handleCodexStreamEvent(
    task: TaskWorkspace,
    obj: Record<string, unknown>,
    codexState: {
      getCurrentMessageItemId: () => string | null;
      setCurrentMessageItemId: (id: string | null) => void;
      getLastPlanSig: () => string;
      setLastPlanSig: (sig: string) => void;
      getLastErrorMsg: () => string;
      setLastErrorMsg: (msg: string) => void;
    },
    hooks: {
      appendText: (text: string, replace?: boolean) => void;
      appendThinking: (text: string, replace?: boolean) => void;
      setModel: (model?: string) => void;
      onBeforeTool: () => void;
      onNewSegment: () => void;
      stopThinking: () => void;
      isAborting: () => boolean;
      onStreamError: () => void;
    },
  ): void {
    const type = obj.type;
    if (type === "thread.started" && typeof obj.thread_id === "string") {
      this.recordHarnessSessionId(task, "codex", obj.thread_id);
      return;
    }
    if (typeof obj.thread_id === "string") {
      this.recordHarnessSessionId(task, "codex", obj.thread_id);
    }

    if (typeof obj.model === "string") {
      hooks.setModel(obj.model);
    }

    if (type === "turn.failed" || type === "error") {
      if (!hooks.isAborting()) {
        const rawErr = obj.error;
        const errMsg =
          typeof obj.message === "string" && obj.message.trim()
            ? obj.message.trim()
            : typeof rawErr === "string" && rawErr.trim()
              ? rawErr.trim()
              : rawErr &&
                  typeof rawErr === "object" &&
                  typeof (rawErr as { message?: unknown }).message === "string" &&
                  (rawErr as { message: string }).message.trim()
                ? (rawErr as { message: string }).message.trim()
                : type === "turn.failed"
                  ? "Codex turn failed"
                  : "";
        if (errMsg && errMsg !== codexState.getLastErrorMsg()) {
          codexState.setLastErrorMsg(errMsg);
          hooks.stopThinking();
          hooks.onStreamError();
          this.emitEvent(task.id, {
            id: `evt_${randomUUID().slice(0, 8)}`,
            taskId: task.id,
            harnessId: "codex",
            timestamp: new Date().toISOString(),
            type: "system_notice",
            level: "error",
            message: `Codex 执行出错：${errMsg}`,
          });
        }
      }
      return;
    }

    if (
      (type === "item.completed" || type === "item.started" || type === "item.updated") &&
      obj.item &&
      typeof obj.item === "object"
    ) {
      const item = obj.item as Record<string, unknown>;
      const itemType = item.type;

      if (itemType === "reasoning") {
        // If current segment already streamed final message text for a previous item, split first
        if (codexState.getCurrentMessageItemId() !== null) {
          hooks.onNewSegment();
        }
        const text = extractReasoningText(item);
        if (text) {
          hooks.appendThinking(text, type === "item.completed");
        }
        return;
      }

      if (itemType === "agent_message") {
        const itemId = typeof item.id === "string" && item.id.trim() ? item.id.trim() : null;
        const prevItemId = codexState.getCurrentMessageItemId();
        if (itemId && prevItemId && itemId !== prevItemId) {
          hooks.onNewSegment();
        }
        if (itemId) {
          codexState.setCurrentMessageItemId(itemId);
        }
        if (
          (type === "item.completed" || type === "item.updated" || type === "item.started") &&
          typeof item.text === "string" &&
          item.text.length > 0
        ) {
          hooks.appendText(item.text, true);
        }
        return;
      }

      if (itemType === "todo_list") {
        const steps = extractCodexTodoSteps(item);
        if (steps) {
          const sig = JSON.stringify(steps);
          if (sig !== codexState.getLastPlanSig()) {
            codexState.setLastPlanSig(sig);
            hooks.onBeforeTool();
            this.emitEvent(task.id, {
              id: `evt_${randomUUID().slice(0, 8)}`,
              taskId: task.id,
              harnessId: "codex",
              timestamp: new Date().toISOString(),
              type: "plan_steps",
              steps,
            });
          }
        }
        return;
      }

      if (itemType === "mcp_tool_call") {
        const server = typeof item.server === "string" && item.server.trim() ? item.server.trim() : "";
        const tool =
          typeof item.tool === "string" && item.tool.trim()
            ? item.tool.trim()
            : typeof item.name === "string" && item.name.trim()
              ? item.name.trim()
              : "mcp_tool";
        const toolName = server ? `${server}/${tool}` : tool;

        if (type === "item.started") {
          hooks.onBeforeTool();
          this.emitEvent(task.id, {
            id: `evt_${randomUUID().slice(0, 8)}`,
            taskId: task.id,
            harnessId: "codex",
            timestamp: new Date().toISOString(),
            type: "tool_call",
            toolName,
            inputSummary: summarizeToolParams(item.arguments ?? item.input ?? ""),
          });
        } else if (type === "item.completed") {
          const hasError = item.status === "failed" || Boolean(item.error);
          const errDetail =
            item.error &&
            typeof item.error === "object" &&
            typeof (item.error as { message?: unknown }).message === "string"
              ? (item.error as { message: string }).message
              : item.error;
          this.emitEvent(task.id, {
            id: `evt_${randomUUID().slice(0, 8)}`,
            taskId: task.id,
            harnessId: "codex",
            timestamp: new Date().toISOString(),
            type: "tool_result",
            toolName,
            ok: !hasError,
            outputSummary: summarize(
              hasError ? (errDetail ?? "MCP tool failed") : (item.result ?? item.output ?? ""),
            ),
          });
        }
        return;
      }

      if (itemType === "command_execution" && typeof item.command === "string") {
        if (type === "item.started") {
          hooks.onBeforeTool();
          this.emitEvent(task.id, {
            id: `evt_${randomUUID().slice(0, 8)}`,
            taskId: task.id,
            harnessId: "codex",
            timestamp: new Date().toISOString(),
            type: "tool_call",
            toolName: "shell",
            inputSummary: summarize(item.command),
          });
        } else if (type === "item.completed") {
          this.emitEvent(task.id, {
            id: `evt_${randomUUID().slice(0, 8)}`,
            taskId: task.id,
            harnessId: "codex",
            timestamp: new Date().toISOString(),
            type: "tool_result",
            toolName: "shell",
            ok: item.exit_code === 0 || item.exit_code === undefined,
            outputSummary: summarize(item.aggregated_output ?? item.command),
          });
        }
        return;
      }

      if (type === "item.completed" && itemType === "file_change") {
        this.emitEvent(task.id, {
          id: `evt_${randomUUID().slice(0, 8)}`,
          taskId: task.id,
          harnessId: "codex",
          timestamp: new Date().toISOString(),
          type: "tool_result",
          toolName: "file_change",
          ok: true,
          outputSummary: summarize(item.changes ?? item),
        });
      }
    }
  }

  private handleOpenCodeStreamEvent(
    task: TaskWorkspace,
    obj: Record<string, unknown>,
    hooks: {
      appendText: (text: string, replace?: boolean) => void;
      appendThinking: (text: string, replace?: boolean) => void;
      setModel: (model?: string) => void;
      onBeforeTool: () => void;
      stopThinking: () => void;
      isAborting: () => boolean;
      onStreamError: () => void;
    },
  ): void {
    const sid =
      typeof obj.sessionID === "string"
        ? obj.sessionID.trim()
        : typeof obj.session_id === "string"
          ? obj.session_id.trim()
          : "";
    if (sid) {
      this.recordHarnessSessionId(task, "opencode", sid);
    }

    if (typeof obj.model === "string") {
      hooks.setModel(obj.model);
    }

    const type = obj.type;
    const part =
      obj.part && typeof obj.part === "object" ? (obj.part as Record<string, unknown>) : undefined;

    if (part && typeof part.sessionID === "string" && part.sessionID.trim()) {
      this.recordHarnessSessionId(task, "opencode", part.sessionID);
    }
    if (part && typeof part.model === "string") {
      hooks.setModel(part.model);
    }

    if (type === "reasoning" || part?.type === "reasoning") {
      const text =
        typeof part?.text === "string"
          ? part.text
          : typeof obj.text === "string"
            ? obj.text
            : "";
      if (text) hooks.appendThinking(text);
      return;
    }

    if (type === "text" || part?.type === "text") {
      const text =
        typeof part?.text === "string"
          ? part.text
          : typeof obj.text === "string"
            ? obj.text
            : typeof obj.content === "string"
              ? obj.content
              : "";
      if (text) hooks.appendText(text);
      return;
    }

    if (type === "tool_use" || part?.type === "tool") {
      const toolName =
        typeof part?.tool === "string" && part.tool.trim()
          ? part.tool.trim()
          : typeof part?.name === "string" && part.name.trim()
            ? part.name.trim()
            : typeof obj.tool === "string" && obj.tool.trim()
              ? obj.tool.trim()
              : "tool";
      const state =
        part?.state && typeof part.state === "object"
          ? (part.state as Record<string, unknown>)
          : undefined;
      const input = state?.input ?? part?.input ?? obj.input ?? "";
      const status = typeof state?.status === "string" ? state.status : "";

      hooks.onBeforeTool();
      const planSteps = extractPlanStepsFromTool(toolName, input);
      if (planSteps) {
        this.emitEvent(task.id, {
          id: `evt_${randomUUID().slice(0, 8)}`,
          taskId: task.id,
          harnessId: "opencode",
          timestamp: new Date().toISOString(),
          type: "plan_steps",
          steps: planSteps,
        });
        return;
      }

      this.emitEvent(task.id, {
        id: `evt_${randomUUID().slice(0, 8)}`,
        taskId: task.id,
        harnessId: "opencode",
        timestamp: new Date().toISOString(),
        type: "tool_call",
        toolName,
        inputSummary: summarizeToolParams(input),
      });

      if (status === "completed" || status === "error" || state?.output !== undefined || state?.error !== undefined) {
        const hasError = status === "error" || Boolean(state?.error);
        this.emitEvent(task.id, {
          id: `evt_${randomUUID().slice(0, 8)}`,
          taskId: task.id,
          harnessId: "opencode",
          timestamp: new Date().toISOString(),
          type: "tool_result",
          toolName,
          ok: !hasError,
          outputSummary: summarize(hasError ? state?.error : (state?.output ?? part?.output ?? "")),
        });
      }
      return;
    }

    if (type === "step_finish") {
      hooks.stopThinking();
      return;
    }

    if (type === "error" && !hooks.isAborting()) {
      const rawErr = obj.error;
      const errData =
        rawErr && typeof rawErr === "object"
          ? ((rawErr as { data?: { message?: unknown }; message?: unknown }))
          : undefined;
      const errMsg =
        typeof errData?.data?.message === "string"
          ? errData.data.message
          : typeof errData?.message === "string"
            ? errData.message
            : typeof rawErr === "string"
              ? rawErr
              : typeof obj.message === "string"
                ? obj.message
                : "OpenCode error";
      hooks.stopThinking();
      hooks.onStreamError();
      this.emitEvent(task.id, {
        id: `evt_${randomUUID().slice(0, 8)}`,
        taskId: task.id,
        harnessId: "opencode",
        timestamp: new Date().toISOString(),
        type: "system_notice",
        level: "error",
        message: `OpenCode 执行出错：${errMsg}`,
      });
    }
  }

  private handleAgyStreamEvent(
    task: TaskWorkspace,
    obj: Record<string, unknown>,
    hooks: {
      appendText: (text: string, replace?: boolean) => void;
      appendThinking: (text: string, replace?: boolean) => void;
      setModel: (model?: string) => void;
      onBeforeTool: () => void;
      onStepDone?: () => void;
      markPartialText: () => void;
      hasPartialText: () => boolean;
      stopThinking: () => void;
      isAborting: () => boolean;
      onStreamError: () => void;
    },
  ): void {
    const event = obj.event;
    const saveConversationId = (cid: unknown) => {
      this.recordHarnessSessionId(task, "agy", cid);
    };

    saveConversationId(obj.conversation_id);

    if (event === "init") {
      const init = obj.init as Record<string, unknown> | undefined;
      if (init && typeof init.model === "string") {
        hooks.setModel(init.model);
      }
      return;
    }

    if (event === "step_update" && obj.step_update && typeof obj.step_update === "object") {
      const su = obj.step_update as Record<string, unknown>;
      saveConversationId(su.conversation_id);
      if (typeof su.model === "string") {
        hooks.setModel(su.model);
      }

      const thinkingDelta =
        typeof su.thinking_delta === "string"
          ? su.thinking_delta
          : typeof su.thought_delta === "string"
            ? su.thought_delta
            : "";
      if (thinkingDelta) {
        hooks.appendThinking(thinkingDelta);
      }

      if (typeof su.text_delta === "string" && su.text_delta) {
        hooks.markPartialText();
        hooks.appendText(su.text_delta);
      }

      if (su.step_type === "agent_response" && su.state === "DONE") {
        hooks.onStepDone?.();
        hooks.stopThinking();
        return;
      }

      const isToolStep =
        su.step_type === "tool" ||
        su.step_type === "tool_call" ||
        typeof su.tool_name === "string";

      if (isToolStep) {
        const toolInfo = (su.tool_info && typeof su.tool_info === "object"
          ? su.tool_info
          : {}) as Record<string, unknown>;
        const toolName =
          typeof su.tool_name === "string" && su.tool_name.trim()
            ? su.tool_name.trim()
            : typeof toolInfo.name === "string" && toolInfo.name.trim()
              ? toolInfo.name.trim()
              : "Tool";
        const rawArgs = toolInfo.parameters ?? su.args ?? su.input ?? "";

        if (su.state === "ACTIVE") {
          hooks.onBeforeTool();
          const planSteps = extractPlanStepsFromTool(toolName, rawArgs);
          if (planSteps) {
            this.emitEvent(task.id, {
              id: `evt_${randomUUID().slice(0, 8)}`,
              taskId: task.id,
              harnessId: "agy",
              timestamp: new Date().toISOString(),
              type: "plan_steps",
              steps: planSteps,
            });
          } else {
            this.emitEvent(task.id, {
              id: `evt_${randomUUID().slice(0, 8)}`,
              taskId: task.id,
              harnessId: "agy",
              timestamp: new Date().toISOString(),
              type: "tool_call",
              toolName,
              inputSummary: summarizeToolParams(rawArgs),
            });
          }
        } else if (su.state === "DONE") {
          if (extractPlanStepsFromTool(toolName, rawArgs)) {
            return;
          }
          const rawOutput = toolInfo.output ?? su.output ?? "";
          const hasError = Boolean(toolInfo.error || su.error);
          this.emitEvent(task.id, {
            id: `evt_${randomUUID().slice(0, 8)}`,
            taskId: task.id,
            harnessId: "agy",
            timestamp: new Date().toISOString(),
            type: "tool_result",
            toolName,
            ok: !hasError,
            outputSummary: summarize(hasError ? (toolInfo.error ?? su.error) : rawOutput, 260),
          });
        }
      }
      return;
    }

    if (event === "result" && obj.result && typeof obj.result === "object") {
      const res = obj.result as Record<string, unknown>;
      saveConversationId(res.conversation_id);
      hooks.stopThinking();
      if (typeof res.response === "string" && res.response.trim() && !hooks.hasPartialText()) {
        hooks.appendText(res.response.trim(), true);
      }
      if (
        res.status === "ERROR" &&
        typeof res.error === "string" &&
        res.error.trim() &&
        !hooks.isAborting()
      ) {
        hooks.onStreamError();
        this.emitEvent(task.id, {
          id: `evt_${randomUUID().slice(0, 8)}`,
          taskId: task.id,
          harnessId: "agy",
          timestamp: new Date().toISOString(),
          type: "system_notice",
          level: "error",
          message: `Antigravity 执行出错：${res.error.trim()}`,
        });
      }
    }
  }

  private async refineSessionTitleWithAi(params: {
    task: TaskWorkspace;
    harnessId: HarnessId;
    adapter: HarnessAdapter;
    detection: HarnessDetectionResult;
    cwd: string;
    model?: string;
    userPrompt: string;
    assistantReply: string;
    expectedTitle: string;
  }): Promise<void> {
    const {
      task,
      harnessId,
      adapter,
      detection,
      cwd,
      model,
      userPrompt,
      assistantReply,
      expectedTitle,
    } = params;

    this.abortTitleGeneration(task.id);
    const controller = new AbortController();
    this.activeTitleControllers.set(task.id, controller);

    const finalizeNoChange = () => {
      if (this.activeTitleControllers.get(task.id) === controller) {
        this.activeTitleControllers.delete(task.id);
      }
      if (!controller.signal.aborted && task.autoTitle && task.title === expectedTitle) {
        if (!isPlaceholderTaskTitle(task.title)) {
          delete task.autoTitle;
          this.store.markDirty();
          this.callbacks.onTaskUpdated(task);
        }
      }
    };

    try {
      const promptSnippet = userPrompt.trim().slice(0, 500) || "(图片消息)";
      const replySnippet = assistantReply.trim().slice(0, 500);
      const titleInstruction = [
        "请根据下方首轮对话，起一个简短精炼、一目了然的会话标题（若用户用英文提问则用英文，中文提问则用中文），长度控制在 6 到 18 个字以内。",
        "只输出单行标题本身，禁止使用引号、书名号、句号、Markdown 或任何前后缀说明，禁止调用任何工具。",
        "",
        `用户提问：${promptSnippet}`,
        replySnippet ? `助手回复摘要：${replySnippet}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      const plan = await adapter.buildLaunchPlan({
        cwd,
        prompt: titleInstruction,
        model,
        transport: "stream-json",
        readonly: true,
        ephemeral: true,
      });

      if (controller.signal.aborted) return;

      const commandPath =
        detection.binaryPath && detection.binaryName === plan.command
          ? detection.binaryPath
          : plan.command;

      const rawOutput = await new Promise<string>((resolveOut) => {
        let settled = false;
        let stdoutBuf = "";
        let extractedText = "";
        let usedPartial = false;
        let drainTimer: NodeJS.Timeout | undefined;

        const child = spawn(commandPath, plan.args, {
          cwd: plan.cwd,
          env: {
            ...process.env,
            PATH: buildEnrichedPath(process.env.PATH),
            ...plan.env,
            FORCE_COLOR: "0",
          },
          stdio: ["ignore", "pipe", "ignore"],
          detached: process.platform !== "win32",
        });

        const done = (val: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutTimer);
          if (drainTimer) clearTimeout(drainTimer);
          controller.signal.removeEventListener("abort", onAbort);
          resolveOut(val);
        };

        const onAbort = () => {
          sendSignalToProcessTree(child, "SIGTERM");
          done("");
        };
        controller.signal.addEventListener("abort", onAbort, { once: true });

        const timeoutTimer = setTimeout(() => {
          sendSignalToProcessTree(child, "SIGTERM");
          done(extractedText);
        }, AI_TITLE_TIMEOUT_MS);
        timeoutTimer.unref?.();

        const parseLine = (line: string) => {
          const clean = stripAnsi(line).trim();
          if (!clean) return;
          try {
            const obj = JSON.parse(clean) as Record<string, unknown>;
            if (harnessId === "codex") {
              const item = obj.item as Record<string, unknown> | undefined;
              if (item?.type === "agent_message" && typeof item.text === "string" && item.text) {
                extractedText = item.text;
              }
            } else if (harnessId === "claude-code" || harnessId === "ducc") {
              if (obj.type === "stream_event" && obj.event && typeof obj.event === "object") {
                const ev = obj.event as Record<string, unknown>;
                const delta = ev.delta as Record<string, unknown> | undefined;
                if (delta?.type === "text_delta" && typeof delta.text === "string") {
                  usedPartial = true;
                  extractedText += delta.text;
                }
              } else if (obj.type === "result" && typeof obj.result === "string" && !usedPartial) {
                extractedText = obj.result;
              } else if (
                obj.type === "assistant" &&
                obj.message &&
                typeof obj.message === "object" &&
                !usedPartial
              ) {
                const content = (obj.message as { content?: unknown }).content;
                if (Array.isArray(content)) {
                  const textBlocks = content
                    .filter(
                      (b): b is { type: string; text: string } =>
                        Boolean(b && typeof b === "object" && (b as { type?: unknown }).type === "text"),
                    )
                    .map((b) => b.text)
                    .join("");
                  if (textBlocks) extractedText = textBlocks;
                }
              }
            }
          } catch {
            // ignore non-json line
          }
        };

        child.stdout?.on("data", (chunk: Buffer) => {
          stdoutBuf += chunk.toString("utf-8");
          let idx = stdoutBuf.indexOf("\n");
          while (idx !== -1) {
            const line = stdoutBuf.slice(0, idx);
            stdoutBuf = stdoutBuf.slice(idx + 1);
            parseLine(line);
            idx = stdoutBuf.indexOf("\n");
          }
        });

        child.on("exit", () => {
          if (settled || drainTimer) return;
          drainTimer = setTimeout(() => {
            try {
              child.stdout?.destroy();
            } catch {
              // ignore
            }
            if (stdoutBuf.trim()) parseLine(stdoutBuf);
            done(extractedText);
          }, 800);
          drainTimer.unref?.();
        });
        child.on("close", () => {
          if (stdoutBuf.trim()) parseLine(stdoutBuf);
          done(extractedText);
        });
        child.on("error", () => done(""));
      });

      if (controller.signal.aborted) return;

      const aiTitle = sanitizeAiSessionTitle(rawOutput);
      if (aiTitle && task.autoTitle && task.title === expectedTitle) {
        task.title = aiTitle;
        delete task.autoTitle;
        task.updatedAt = new Date().toISOString();
        this.store.markDirty();
        this.callbacks.onTaskUpdated(task);
        if (this.activeTitleControllers.get(task.id) === controller) {
          this.activeTitleControllers.delete(task.id);
        }
        return;
      }
      finalizeNoChange();
    } catch {
      finalizeNoChange();
    }
  }

  private emitEvent(taskId: string, event: UnifiedEvent): UnifiedEvent {
    this.store.appendEvent(taskId, event);
    this.callbacks.onEvent(taskId, event);
    return event;
  }
}
