import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ForkCompareGroup, TaskWorkspace, UnifiedEvent } from "@hando/protocol";

export interface PersistedState {
  version: 1;
  tasks: TaskWorkspace[];
  eventsByTask: Record<string, UnifiedEvent[]>;
  forkGroups: ForkCompareGroup[];
}

export class StateStore {
  readonly dataDir: string;
  readonly stateFile: string;
  readonly handoffsDir: string;
  readonly worktreesDir: string;
  readonly browserProfileDir: string;
  readonly mcpConfigFile: string;

  private state: PersistedState;
  private persistTimer?: NodeJS.Timeout;

  constructor(workspaceRoot: string, customDataDir?: string) {
    this.dataDir = customDataDir ?? join(workspaceRoot, ".hando");
    this.stateFile = join(this.dataDir, "state.json");
    this.handoffsDir = join(this.dataDir, "handoffs");
    this.worktreesDir = join(this.dataDir, "worktrees");
    this.browserProfileDir = join(this.dataDir, "browser-profile");
    this.mcpConfigFile = join(this.dataDir, "browser-mcp.json");

    mkdirSync(this.dataDir, { recursive: true });
    mkdirSync(this.handoffsDir, { recursive: true });

    this.state = this.load(workspaceRoot);
  }

  private load(workspaceRoot: string): PersistedState {
    if (existsSync(this.stateFile)) {
      try {
        const raw = readFileSync(this.stateFile, "utf-8");
        const parsed = JSON.parse(raw) as Partial<PersistedState>;
        if (Array.isArray(parsed.tasks) && parsed.tasks.length > 0) {
          return {
            version: 1,
            tasks: parsed.tasks.map((task) => ({
              ...task,
              decisions: Array.isArray(task.decisions) ? task.decisions : [],
              deadEnds: Array.isArray(task.deadEnds) ? task.deadEnds : [],
              status: task.status === "running" ? "idle" : task.status,
            })),
            eventsByTask: parsed.eventsByTask ?? {},
            forkGroups: Array.isArray(parsed.forkGroups) ? parsed.forkGroups : [],
          };
        }
      } catch {
        // Fall through to seed initial workspace state
      }
    }

    const now = new Date().toISOString();
    const initialTask: TaskWorkspace = {
      id: "task_welcome",
      title: "Hando 默认工作区",
      repoPath: workspaceRoot,
      branch: "main",
      activeHarnessId: "claude-code",
      decisions: [],
      deadEnds: [],
      status: "idle",
      createdAt: now,
      updatedAt: now,
    };

    return {
      version: 1,
      tasks: [initialTask],
      eventsByTask: {
        [initialTask.id]: [
          {
            id: "evt_welcome_1",
            taskId: initialTask.id,
            harnessId: "claude-code",
            timestamp: now,
            type: "system_notice",
            level: "info",
            message:
              "欢迎使用 Hando。直接在下方输入任务发给当前 Harness（Codex / Claude Code 等），或在右侧打开交互终端运行 agy / dsh / opencode，也可启动共享浏览器随时人工接管。",
          },
        ],
      },
      forkGroups: [],
    };
  }

  getState(): PersistedState {
    return this.state;
  }

  getTasks(): TaskWorkspace[] {
    return this.state.tasks;
  }

  getTask(taskId: string): TaskWorkspace | undefined {
    return this.state.tasks.find((t) => t.id === taskId);
  }

  addTask(task: TaskWorkspace, initialEvents: UnifiedEvent[] = []): void {
    this.state.tasks.unshift(task);
    this.state.eventsByTask[task.id] = initialEvents;
    this.scheduleSave();
  }

  deleteTask(taskId: string): TaskWorkspace | undefined {
    const idx = this.state.tasks.findIndex((t) => t.id === taskId);
    if (idx === -1) return undefined;
    const [removed] = this.state.tasks.splice(idx, 1);
    delete this.state.eventsByTask[taskId];
    this.scheduleSave();
    return removed;
  }

  getEvents(taskId: string): UnifiedEvent[] {
    return this.state.eventsByTask[taskId] ?? [];
  }

  appendEvent(taskId: string, event: UnifiedEvent): void {
    const list = this.state.eventsByTask[taskId] ?? [];
    list.push(event);
    this.state.eventsByTask[taskId] = list;
    this.scheduleSave();
  }

  patchEventContent(taskId: string, eventId: string, content: string, streaming: boolean): void {
    const list = this.state.eventsByTask[taskId];
    if (!list) return;
    const target = list.find((e) => e.id === eventId);
    if (target && target.type === "assistant_message") {
      target.content = content;
      target.streaming = streaming;
      this.scheduleSave();
    }
  }

  addForkGroup(group: ForkCompareGroup): void {
    this.state.forkGroups.unshift(group);
    this.scheduleSave();
  }

  getForkGroups(): ForkCompareGroup[] {
    return this.state.forkGroups;
  }

  saveHandoffMarkdown(packetId: string, markdown: string): string {
    mkdirSync(this.handoffsDir, { recursive: true });
    const filePath = join(this.handoffsDir, `${packetId}.md`);
    writeFileSync(filePath, markdown, "utf-8");
    return filePath;
  }

  writeBrowserMcpConfig(daemonUrl: string): string {
    const currentDir = dirname(fileURLToPath(import.meta.url));
    const distBridge = resolve(currentDir, "../dist/mcp-browser-stdio.js");
    const srcBridge = resolve(currentDir, "mcp-browser-stdio.ts");

    const useCompiled = existsSync(distBridge);
    const config = {
      mcpServers: {
        "hando-browser": useCompiled
          ? {
              command: process.execPath,
              args: [distBridge],
              env: { HANDO_DAEMON_URL: daemonUrl },
            }
          : {
              command: "npx",
              args: ["tsx", srcBridge],
              env: { HANDO_DAEMON_URL: daemonUrl },
            },
      },
    };

    writeFileSync(this.mcpConfigFile, JSON.stringify(config, null, 2), "utf-8");
    return this.mcpConfigFile;
  }

  markDirty(): void {
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined;
      this.flushSync();
    }, 150);
  }

  flushSync(): void {
    try {
      mkdirSync(this.dataDir, { recursive: true });
      const tmp = `${this.stateFile}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.state, null, 2), "utf-8");
      renameSync(tmp, this.stateFile);
    } catch {
      // ignore disk write issues in ephemeral test dirs
    }
  }
}
