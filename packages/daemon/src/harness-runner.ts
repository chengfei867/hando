import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { HarnessRegistry } from "@hando/adapters";
import type { ChatAttachment, HarnessId, TaskWorkspace, UnifiedEvent } from "@hando/protocol";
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
}

interface ActiveRun {
  taskId: string;
  harnessId: HarnessId;
  proc: ChildProcess;
  cancelled: boolean;
}

function summarize(value: unknown, maxLen = 280): string {
  const str = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return str.length > maxLen ? `${str.slice(0, maxLen)}…` : str;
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

  constructor(
    private readonly registry: HarnessRegistry,
    private readonly store: StateStore,
    private readonly callbacks: RunnerCallbacks,
  ) {}

  isRunning(taskId: string): boolean {
    return this.activeRuns.has(taskId);
  }

  stop(taskId: string): boolean {
    const run = this.activeRuns.get(taskId);
    if (!run) return false;
    run.cancelled = true;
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
  }

  async runPrompt(options: {
    task: TaskWorkspace;
    prompt: string;
    attachments?: ChatAttachment[];
    harnessId?: HarnessId;
    model?: string;
    mcpConfigPath?: string;
    isHandoffPayload?: boolean;
    handoffPacketId?: string;
  }): Promise<{ started: boolean; error?: string }> {
    const { task, prompt, mcpConfigPath } = options;
    const attachments = options.attachments?.length ? options.attachments : undefined;
    const effectiveCliPrompt =
      prompt.trim() || (attachments ? "请查看我附带的图片并结合上下文回复。" : "");
    const harnessId = options.harnessId ?? task.activeHarnessId;
    const configuredModel = options.model?.trim() || this.store.getHarnessModel(harnessId);

    if (this.activeRuns.has(task.id)) {
      return { started: false, error: "当前任务正在执行中，请等待完成或先点击停止。" };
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
    };
    this.activeRuns.set(task.id, run);

    let assistantEventId: string | null = null;
    let assistantContent = "";
    let assistantThinking = "";
    let thinkingStreaming = false;
    let resolvedModel = configuredModel;
    let usedPartialTextDeltas = false;
    let usedPartialThinkingDeltas = false;
    let stdoutRemainder = "";
    let stderrBuffer = "";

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
        });
      } else if (harnessId === "agy") {
        this.handleAgyStreamEvent(task, obj, {
          appendText,
          appendThinking,
          setModel,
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
        });
      } else {
        appendText(`${assistantContent ? "\n" : ""}${line}`);
      }
    };

    proc.stdout?.on("data", (buf: Buffer) => {
      const text = buf.toString("utf-8");
      if (plan.transport === "stream-json") {
        stdoutRemainder += text;
        let nl = stdoutRemainder.indexOf("\n");
        while (nl !== -1) {
          const line = stdoutRemainder.slice(0, nl).trim();
          stdoutRemainder = stdoutRemainder.slice(nl + 1);
          if (line) handleJsonLine(line);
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
      if (!this.activeRuns.has(task.id)) return;
      this.activeRuns.delete(task.id);

      if (stdoutRemainder.trim() && plan.transport === "stream-json") {
        handleJsonLine(stdoutRemainder.trim());
      }

      if (assistantEventId) {
        thinkingStreaming = false;
        ensureAssistantMessage(false);
      }

      if (run.cancelled) {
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
      } else {
        task.status = "completed";
      }

      task.updatedAt = new Date().toISOString();
      this.store.markDirty();
      this.callbacks.onTaskUpdated(task);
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
              inputSummary: summarize(block.input),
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
      markPartialText: () => void;
      hasPartialText: () => boolean;
      stopThinking: () => void;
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
      if (su.state === "DONE" && su.step_type === "agent_response") {
        hooks.stopThinking();
      }
      if (
        (su.step_type === "tool_call" || typeof su.tool_name === "string") &&
        su.state === "ACTIVE"
      ) {
        const toolName =
          typeof su.tool_name === "string" && su.tool_name.trim() ? su.tool_name.trim() : "Tool";
        const rawArgs = su.args ?? su.input ?? "";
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
            inputSummary: summarize(rawArgs),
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
      if (res.status === "ERROR" && typeof res.error === "string" && res.error.trim()) {
        this.emitEvent(task.id, {
          id: `evt_${randomUUID().slice(0, 8)}`,
          taskId: task.id,
          harnessId: "agy",
          timestamp: new Date().toISOString(),
          type: "system_notice",
          level: "error",
          message: `Antigravity (agy) 执行出错：${res.error.trim()}`,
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
