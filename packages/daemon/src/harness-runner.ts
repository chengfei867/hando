import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HarnessRegistry } from "@hando/adapters";
import type {
  ChatAttachment,
  HarnessId,
  QueuedPromptItem,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";
import { extractPlanStepsFromTool } from "./session-importer.js";
import type { StateStore } from "./store.js";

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

interface ActiveRun {
  taskId: string;
  harnessId: HarnessId;
  proc: ChildProcess;
  cancelled: boolean;
  interruptedForSteer: boolean;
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

function findAgyTranscriptPath(conversationId: string): string | undefined {
  if (!conversationId) return undefined;
  const home = homedir();
  const candidates = [
    join(home, ".duagy", "gemini", "antigravity-cli", "brain", conversationId, ".system_generated", "logs", "transcript.jsonl"),
    join(home, ".gemini", "antigravity", "brain", conversationId, ".system_generated", "logs", "transcript.jsonl"),
  ];
  return candidates.find((p) => existsSync(p));
}

function getAgyMaxStepIndex(conversationId: string): number {
  const filePath = findAgyTranscriptPath(conversationId);
  if (!filePath) return -1;
  try {
    const raw = readFileSync(filePath, "utf-8");
    const lines = raw.trim().split(/\r?\n/);
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 30); i--) {
      const line = lines[i];
      if (!line) continue;
      try {
        const obj = JSON.parse(line) as { step_index?: unknown };
        if (typeof obj.step_index === "number" && Number.isFinite(obj.step_index)) {
          return obj.step_index;
        }
      } catch {
        // ignore partial line
      }
    }
  } catch {
    // ignore read error
  }
  return -1;
}

function readNewAgyThinkingsFromDisk(
  conversationId: string,
  afterStepIndex: number,
  seenSteps: Set<number>,
): Array<{ stepIndex: number; thinking: string }> {
  const filePath = findAgyTranscriptPath(conversationId);
  if (!filePath) return [];
  const found: Array<{ stepIndex: number; thinking: string }> = [];
  try {
    const raw = readFileSync(filePath, "utf-8");
    const lines = raw.trim().split(/\r?\n/);
    for (let i = Math.max(0, lines.length - 40); i < lines.length; i++) {
      const line = lines[i];
      if (!line || !line.includes('"PLANNER_RESPONSE"')) continue;
      try {
        const obj = JSON.parse(line) as { step_index?: unknown; thinking?: unknown };
        if (
          typeof obj.step_index === "number" &&
          obj.step_index > afterStepIndex &&
          !seenSteps.has(obj.step_index) &&
          typeof obj.thinking === "string" &&
          obj.thinking.trim()
        ) {
          seenSteps.add(obj.step_index);
          found.push({ stepIndex: obj.step_index, thinking: obj.thinking.trim() });
        }
      } catch {
        // ignore partial line
      }
    }
  } catch {
    // ignore read races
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

export class HarnessRunner {
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly queuedPrompts = new Map<string, QueuedPromptItem[]>();
  private readonly pendingInterrupts = new Map<string, QueuedPromptItem>();
  private readonly mcpConfigByTask = new Map<string, string | undefined>();

  constructor(
    private readonly registry: HarnessRegistry,
    private readonly store: StateStore,
    private readonly callbacks: RunnerCallbacks,
  ) {}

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
      deliveryMode: "interrupt",
    });
    return {
      started: res.started,
      interrupted: res.interrupted,
      queue: nextQueue,
      error: res.error,
    };
  }

  stop(taskId: string): boolean {
    const run = this.activeRuns.get(taskId);
    if (!run) return false;
    run.cancelled = true;
    this.pendingInterrupts.delete(taskId);
    try {
      run.proc.kill("SIGTERM");
      setTimeout(() => {
        if (!run.proc.killed) {
          run.proc.kill("SIGKILL");
        }
      }, 2000);
    } catch {
      // ignore
    }
    return true;
  }

  stopAll(): void {
    for (const taskId of Array.from(this.activeRuns.keys())) {
      this.stop(taskId);
    }
    this.pendingInterrupts.clear();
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
        createdAt: new Date().toISOString(),
      };

      if (options.deliveryMode === "interrupt") {
        // Interrupt current run gracefully and immediately follow up with this supplemental prompt
        this.pendingInterrupts.set(task.id, item);
        activeRun.interruptedForSteer = true;
        activeRun.cancelled = false;
        try {
          activeRun.proc.kill("SIGTERM");
          setTimeout(() => {
            if (!activeRun.proc.killed) {
              activeRun.proc.kill("SIGKILL");
            }
          }, 1800);
        } catch {
          // ignore
        }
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

    const detection = await adapter.detect();
    if (!detection.installed) {
      this.emitEvent(task.id, {
        id: `evt_${randomUUID().slice(0, 8)}`,
        taskId: task.id,
        harnessId,
        timestamp: new Date().toISOString(),
        type: "system_notice",
        level: "warn",
        message: `本机未检测到 ${adapter.descriptor.displayName}（期望命令：${adapter.descriptor.binaries.join(" / ")}）。请安装后刷新探测，或切换到已安装的 Harness。`,
      });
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

    if (harnessId === "dsh") {
      this.emitEvent(task.id, {
        id: `evt_${randomUUID().slice(0, 8)}`,
        taskId: task.id,
        harnessId,
        timestamp: new Date().toISOString(),
        type: "system_notice",
        level: "info",
        message: `${adapter.descriptor.displayName} 为交互式 TUI Harness，请点击右侧「交互终端」启动原生会话；你刚刚输入的指令已记录到时间线，交接时会自动保留。`,
      });
      return { started: false };
    }

    const cwd = task.worktreePath || task.repoPath;
    const existingSessionId = task.harnessSessions?.[harnessId];
    const transport =
      harnessId === "claude-code" || harnessId === "codex" || harnessId === "agy"
        ? "stream-json"
        : "pty";

    const plan = await adapter.buildLaunchPlan({
      cwd,
      prompt: effectiveCliPrompt,
      model: configuredModel,
      transport,
      sessionId: existingSessionId,
      mcpConfigPath: harnessId === "claude-code" ? mcpConfigPath : undefined,
      images: attachments?.map((a) => a.filePath),
      additionalDirs: options.additionalDirs,
    });

    const commandPath =
      detection.binaryPath && detection.binaryName === plan.command
        ? detection.binaryPath
        : plan.command;

    task.activeHarnessId = harnessId;
    task.status = "running";
    task.updatedAt = new Date().toISOString();
    this.store.markDirty();
    this.callbacks.onTaskUpdated(task);

    const proc = spawn(commandPath, plan.args, {
      cwd: plan.cwd,
      env: { ...process.env, ...plan.env, FORCE_COLOR: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const run: ActiveRun = {
      taskId: task.id,
      harnessId,
      proc,
      cancelled: false,
      interruptedForSteer: false,
    };
    this.activeRuns.set(task.id, run);

    let assistantEventId: string | null = null;
    let assistantContent = "";
    let assistantThinking = "";
    let thinkingStreaming = true;
    let resolvedModel = configuredModel;
    let usedPartialTextDeltas = false;
    let usedPartialThinkingDeltas = false;
    let stdoutRemainder = "";
    let stderrBuffer = "";
    let emittedStreamError = false;

    const agyBaselineStepIndex =
      harnessId === "agy" && existingSessionId ? getAgyMaxStepIndex(existingSessionId) : -1;
    const emittedAgyThinkingSteps = new Set<number>();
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

    // Immediately emit a live streaming assistant turn placeholder so the user gets
    // instant visual feedback ("正在思考 / 执行中…") at +0ms instead of silence!
    ensureAssistantMessage(true);

    const pollAgyThinking = () => {
      if (
        harnessId !== "agy" ||
        !this.activeRuns.has(task.id) ||
        run.cancelled ||
        run.interruptedForSteer
      ) {
        return;
      }
      const cid = task.harnessSessions?.agy ?? existingSessionId ?? "";
      if (!cid) return;
      const newThinkings = readNewAgyThinkingsFromDisk(
        cid,
        agyBaselineStepIndex,
        emittedAgyThinkingSteps,
      );
      for (const item of newThinkings) {
        this.emitEvent(task.id, {
          id: `evt_${randomUUID().slice(0, 8)}`,
          taskId: task.id,
          harnessId: "agy",
          timestamp: new Date().toISOString(),
          type: "assistant_message",
          content: "",
          thinking: item.thinking,
          thinkingStreaming: false,
          model: resolvedModel,
          streaming: false,
        });
      }
    };

    if (harnessId === "agy") {
      agyThinkingTimer = setInterval(pollAgyThinking, 650);
      agyThinkingTimer.unref?.();
    }

    const finishCurrentAssistantSegment = () => {
      if (assistantEventId) {
        thinkingStreaming = false;
        ensureAssistantMessage(false);
        // Only split into a new segment if the current segment already had content or thinking
        if (assistantContent.trim() || assistantThinking.trim()) {
          assistantEventId = null;
          assistantContent = "";
          assistantThinking = "";
          usedPartialTextDeltas = false;
          usedPartialThinkingDeltas = false;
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

    const handleJsonLine = (line: string) => {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        appendText(`${assistantContent ? "\n" : ""}${line}`);
        return;
      }

      if (harnessId === "claude-code") {
        this.handleClaudeStreamEvent(task, obj, {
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
        });
      } else if (harnessId === "codex") {
        this.handleCodexStreamEvent(task, obj, {
          appendText,
          appendThinking,
          setModel,
          onBeforeTool: finishCurrentAssistantSegment,
        });
      } else if (harnessId === "agy") {
        this.handleAgyStreamEvent(task, obj, {
          appendText,
          appendThinking,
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
      } else {
        appendText(`${assistantContent ? "\n" : ""}${line}`);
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
        appendText(text);
      }
    });

    proc.stderr?.on("data", (buf: Buffer) => {
      stderrBuffer += buf.toString("utf-8");
    });

    const finalize = (exitCode: number | null, errMessage?: string) => {
      if (agyThinkingTimer) {
        clearInterval(agyThinkingTimer);
        agyThinkingTimer = undefined;
      }
      if (!this.activeRuns.has(task.id)) return;
      if (!run.cancelled && !run.interruptedForSteer) {
        pollAgyThinking();
      }
      this.activeRuns.delete(task.id);

      if (
        !run.cancelled &&
        !run.interruptedForSteer &&
        stdoutRemainder.trim() &&
        plan.transport === "stream-json"
      ) {
        handleJsonLine(stdoutRemainder.trim());
      }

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
        this.emitEvent(task.id, {
          id: `evt_${randomUUID().slice(0, 8)}`,
          taskId: task.id,
          harnessId,
          timestamp: new Date().toISOString(),
          type: "system_notice",
          level: "warn",
          message: "已手动停止当前 Agent 执行。",
        });
      } else if (errMessage || (exitCode !== null && exitCode !== 0)) {
        task.status = "failed";
        if (!emittedStreamError) {
          const errDetail = errMessage || stderrBuffer.trim().slice(-600) || `退出码 ${exitCode}`;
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

      task.updatedAt = new Date().toISOString();
      this.store.markDirty();
      this.callbacks.onTaskUpdated(task);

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
          });
          return;
        }
      }

      this.callbacks.onRunFinished?.(task.id);
    };

    proc.on("close", (code) => finalize(code));
    proc.on("error", (err) => finalize(1, err.message));

    return { started: true };
  }

  private handleClaudeStreamEvent(
    task: TaskWorkspace,
    obj: Record<string, unknown>,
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
    },
  ): void {
    const type = obj.type;

    if (type === "system") {
      if (typeof obj.session_id === "string") {
        task.harnessSessions = { ...task.harnessSessions, "claude-code": obj.session_id };
        this.store.markDirty();
      }
      if (typeof obj.model === "string") {
        hooks.setModel(obj.model);
      }
      return;
    }

    // Live token-by-token partial streaming (--include-partial-messages)
    if (type === "stream_event" && obj.event && typeof obj.event === "object") {
      const ev = obj.event as Record<string, unknown>;
      if (ev.type === "message_start" && ev.message && typeof ev.message === "object") {
        const model = (ev.message as { model?: unknown }).model;
        if (typeof model === "string") hooks.setModel(model);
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
          if (planSteps) {
            this.emitEvent(task.id, {
              id: `evt_${randomUUID().slice(0, 8)}`,
              taskId: task.id,
              harnessId: "claude-code",
              timestamp: new Date().toISOString(),
              type: "plan_steps",
              steps: planSteps,
            });
          } else {
            this.emitEvent(task.id, {
              id: `evt_${randomUUID().slice(0, 8)}`,
              taskId: task.id,
              harnessId: "claude-code",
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
          this.emitEvent(task.id, {
            id: `evt_${randomUUID().slice(0, 8)}`,
            taskId: task.id,
            harnessId: "claude-code",
            timestamp: new Date().toISOString(),
            type: "tool_result",
            toolName: typeof block.tool_use_id === "string" ? block.tool_use_id : "tool",
            ok: !block.is_error,
            outputSummary: summarize(block.content),
          });
        }
      }
      return;
    }

    if (type === "result" && typeof obj.result === "string" && obj.result.trim()) {
      hooks.stopThinking();
      hooks.appendText(obj.result, true);
    }
  }

  private handleCodexStreamEvent(
    task: TaskWorkspace,
    obj: Record<string, unknown>,
    hooks: {
      appendText: (text: string, replace?: boolean) => void;
      appendThinking: (text: string, replace?: boolean) => void;
      setModel: (model?: string) => void;
      onBeforeTool: () => void;
    },
  ): void {
    const type = obj.type;
    if (type === "thread.started" && typeof obj.thread_id === "string") {
      task.harnessSessions = { ...task.harnessSessions, codex: obj.thread_id };
      this.store.markDirty();
      return;
    }

    if (typeof obj.model === "string") {
      hooks.setModel(obj.model);
    }

    if (
      (type === "item.completed" || type === "item.started" || type === "item.updated") &&
      obj.item &&
      typeof obj.item === "object"
    ) {
      const item = obj.item as Record<string, unknown>;
      const itemType = item.type;

      if (itemType === "reasoning") {
        const text = extractReasoningText(item);
        if (text) {
          hooks.appendThinking(text, type === "item.completed");
        }
        return;
      }

      if (
        (type === "item.completed" || type === "item.updated") &&
        itemType === "agent_message" &&
        typeof item.text === "string"
      ) {
        hooks.appendText(item.text, true);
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
      if (typeof cid === "string" && cid.trim()) {
        if (task.harnessSessions?.agy !== cid.trim()) {
          task.harnessSessions = { ...task.harnessSessions, agy: cid.trim() };
          this.store.markDirty();
        }
      }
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

      // Antigravity stream-json omits thinking_delta on stdout, but writes the step's thinking
      // to transcript.jsonl asynchronously. Trigger a poll now and let the 650ms poller catch async flushes!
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
          // Skip tool_result for update_steps since it's already rendered as live plan_steps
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

  private emitEvent(taskId: string, event: UnifiedEvent): UnifiedEvent {
    this.store.appendEvent(taskId, event);
    this.callbacks.onEvent(taskId, event);
    return event;
  }
}
