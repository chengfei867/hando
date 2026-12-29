import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { HarnessRegistry } from "@hando/adapters";
import type { HarnessId, TaskWorkspace, UnifiedEvent } from "@hando/protocol";
import type { StateStore } from "./store.js";

export interface RunnerCallbacks {
  onTaskUpdated: (task: TaskWorkspace) => void;
  onEvent: (taskId: string, event: UnifiedEvent) => void;
  onEventPatch: (taskId: string, eventId: string, content: string, streaming: boolean) => void;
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
    harnessId?: HarnessId;
    mcpConfigPath?: string;
  }): Promise<{ started: boolean; error?: string }> {
    const { task, prompt, mcpConfigPath } = options;
    const harnessId = options.harnessId ?? task.activeHarnessId;

    if (this.activeRuns.has(task.id)) {
      return { started: false, error: "当前任务正在执行中，请等待完成或先点击停止。" };
    }

    const adapter = this.registry.get(harnessId);
    if (!adapter) {
      return { started: false, error: `未找到 Harness 适配器：${harnessId}` };
    }

    const detection = await adapter.detect();
    if (!detection.installed) {
      const notice = this.emitEvent(task.id, {
        id: `evt_${randomUUID().slice(0, 8)}`,
        taskId: task.id,
        harnessId,
        timestamp: new Date().toISOString(),
        type: "system_notice",
        level: "warn",
        message: `本机未检测到 ${adapter.descriptor.displayName}（期望命令：${adapter.descriptor.binaries.join(" / ")}）。请安装后刷新探测，或切换到已安装的 Harness。`,
      });
      void notice;
      return { started: false, error: `${adapter.descriptor.displayName} 未安装` };
    }

    // Record user prompt
    this.emitEvent(task.id, {
      id: `evt_${randomUUID().slice(0, 8)}`,
      taskId: task.id,
      harnessId,
      timestamp: new Date().toISOString(),
      type: "user_message",
      content: prompt,
    });

    // Interactive-only TUI harnesses (agy/duagy, dsh) work best in PTY terminal
    if (harnessId === "agy" || harnessId === "dsh") {
      this.emitEvent(task.id, {
        id: `evt_${randomUUID().slice(0, 8)}`,
        taskId: task.id,
        harnessId,
        timestamp: new Date().toISOString(),
        type: "system_notice",
        level: "info",
        message: `${adapter.descriptor.displayName} 为交互式 TUI Harness，请点击右侧「交互终端」一键启动原生会话；你刚刚输入的指令已记录到时间线，交接时会自动保留。`,
      });
      return { started: false };
    }

    const cwd = task.worktreePath || task.repoPath;
    const existingSessionId = task.harnessSessions?.[harnessId];
    const transport =
      harnessId === "claude-code" || harnessId === "codex" ? "stream-json" : "pty";

    const plan = await adapter.buildLaunchPlan({
      cwd,
      prompt,
      transport,
      sessionId: existingSessionId,
      mcpConfigPath: harnessId === "claude-code" ? mcpConfigPath : undefined,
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
    let assistantBuffer = "";
    let stdoutRemainder = "";
    let stderrBuffer = "";

    const appendAssistantText = (chunk: string, replace = false) => {
      if (!chunk) return;
      if (!assistantEventId) {
        assistantEventId = `evt_${randomUUID().slice(0, 8)}`;
        assistantBuffer = chunk;
        this.emitEvent(task.id, {
          id: assistantEventId,
          taskId: task.id,
          harnessId,
          timestamp: new Date().toISOString(),
          type: "assistant_message",
          content: assistantBuffer,
          streaming: true,
        });
      } else {
        assistantBuffer = replace ? chunk : `${assistantBuffer}${chunk}`;
        this.store.patchEventContent(task.id, assistantEventId, assistantBuffer, true);
        this.callbacks.onEventPatch(task.id, assistantEventId, assistantBuffer, true);
      }
    };

    const handleJsonLine = (line: string) => {
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        appendAssistantText(`${assistantBuffer ? "\n" : ""}${line}`);
        return;
      }

      if (harnessId === "claude-code") {
        this.handleClaudeStreamEvent(task, obj, appendAssistantText);
      } else if (harnessId === "codex") {
        this.handleCodexStreamEvent(task, obj, appendAssistantText);
      } else {
        appendAssistantText(`${assistantBuffer ? "\n" : ""}${line}`);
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
        appendAssistantText(text);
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
        this.store.patchEventContent(task.id, assistantEventId, assistantBuffer, false);
        this.callbacks.onEventPatch(task.id, assistantEventId, assistantBuffer, false);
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
    appendAssistantText: (text: string, replace?: boolean) => void,
  ): void {
    const type = obj.type;
    if (type === "system" && typeof obj.session_id === "string") {
      task.harnessSessions = { ...task.harnessSessions, "claude-code": obj.session_id };
      this.store.markDirty();
      return;
    }

    if (type === "assistant" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as { content?: Array<Record<string, unknown>> };
      for (const block of msg.content ?? []) {
        if (block.type === "text" && typeof block.text === "string") {
          appendAssistantText(block.text);
        } else if (block.type === "tool_use" && typeof block.name === "string") {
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
      appendAssistantText(obj.result, true);
    }
  }

  private handleCodexStreamEvent(
    task: TaskWorkspace,
    obj: Record<string, unknown>,
    appendAssistantText: (text: string, replace?: boolean) => void,
  ): void {
    const type = obj.type;
    if (type === "thread.started" && typeof obj.thread_id === "string") {
      task.harnessSessions = { ...task.harnessSessions, codex: obj.thread_id };
      this.store.markDirty();
      return;
    }

    if (
      (type === "item.completed" || type === "item.started") &&
      obj.item &&
      typeof obj.item === "object"
    ) {
      const item = obj.item as Record<string, unknown>;
      const itemType = item.type;

      if (type === "item.completed" && itemType === "agent_message" && typeof item.text === "string") {
        appendAssistantText(item.text);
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
        } else {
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

  private emitEvent(taskId: string, event: UnifiedEvent): UnifiedEvent {
    this.store.appendEvent(taskId, event);
    this.callbacks.onEvent(taskId, event);
    return event;
  }
}
