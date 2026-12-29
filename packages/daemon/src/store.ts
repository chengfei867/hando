import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ChatAttachment,
  ForkCompareGroup,
  HarnessId,
  HarnessModelConfig,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";

const IMAGE_MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

const EXT_TO_IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

function normalizeMessageForDedup(content: string): string {
  return content.replace(/\n*\[用户附带了本地图片[^\]]*\]/g, "").trim();
}

export interface PersistedState {
  version: 1;
  tasks: TaskWorkspace[];
  eventsByTask: Record<string, UnifiedEvent[]>;
  forkGroups: ForkCompareGroup[];
  harnessModels: HarnessModelConfig;
}

export class StateStore {
  readonly dataDir: string;
  readonly stateFile: string;
  readonly handoffsDir: string;
  readonly attachmentsDir: string;
  readonly worktreesDir: string;
  readonly browserProfileDir: string;
  readonly mcpConfigFile: string;

  private state: PersistedState;
  private persistTimer?: NodeJS.Timeout;

  constructor(workspaceRoot: string, customDataDir?: string) {
    this.dataDir = customDataDir ?? join(workspaceRoot, ".hando");
    this.stateFile = join(this.dataDir, "state.json");
    this.handoffsDir = join(this.dataDir, "handoffs");
    this.attachmentsDir = join(this.dataDir, "attachments");
    this.worktreesDir = join(this.dataDir, "worktrees");
    this.browserProfileDir = join(this.dataDir, "browser-profile");
    this.mcpConfigFile = join(this.dataDir, "browser-mcp.json");

    mkdirSync(this.dataDir, { recursive: true });
    mkdirSync(this.handoffsDir, { recursive: true });
    mkdirSync(this.attachmentsDir, { recursive: true });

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
            harnessModels: parsed.harnessModels ?? {},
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
        [initialTask.id]: [],
      },
      forkGroups: [],
      harnessModels: {},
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

  getHarnessModels(): HarnessModelConfig {
    return { ...this.state.harnessModels };
  }

  getHarnessModel(id: HarnessId): string | undefined {
    const val = this.state.harnessModels[id]?.trim();
    return val || undefined;
  }

  setHarnessModels(patch: HarnessModelConfig): HarnessModelConfig {
    for (const [key, value] of Object.entries(patch)) {
      const id = key as HarnessId;
      if (typeof value === "string" && value.trim()) {
        this.state.harnessModels[id] = value.trim();
      } else {
        delete this.state.harnessModels[id];
      }
    }
    this.scheduleSave();
    return this.getHarnessModels();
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

  patchAssistantEvent(
    taskId: string,
    eventId: string,
    patch: {
      content: string;
      thinking?: string;
      thinkingStreaming?: boolean;
      model?: string;
      streaming: boolean;
    },
  ): void {
    const list = this.state.eventsByTask[taskId];
    if (!list) return;
    const target = list.find((e) => e.id === eventId);
    if (target && target.type === "assistant_message") {
      target.content = patch.content;
      if (patch.thinking !== undefined) target.thinking = patch.thinking;
      if (patch.thinkingStreaming !== undefined) target.thinkingStreaming = patch.thinkingStreaming;
      if (patch.model !== undefined) target.model = patch.model;
      target.streaming = patch.streaming;
      this.scheduleSave();
    }
  }

  syncTaskEvents(
    taskId: string,
    syncedEvents: UnifiedEvent[],
    meta?: { updatedAt?: string; branch?: string },
  ): { events: UnifiedEvent[]; changed: boolean; taskUpdated: boolean; task?: TaskWorkspace } {
    const task = this.getTask(taskId);
    const prevEvents = this.state.eventsByTask[taskId] ?? [];

    // Preserve Hando-native events (e.g. handoff_created, system_notice, or messages created inside Hando)
    // while replacing disk-imported turns (evt_sync_* and legacy evt_imp_*).
    const nativeAttachmentsByContent = new Map<string, ChatAttachment[]>();
    for (const evt of prevEvents) {
      if (evt.type === "user_message" && evt.attachments?.length) {
        nativeAttachmentsByContent.set(normalizeMessageForDedup(evt.content), evt.attachments);
      }
    }

    const normalizedSyncedEvents = syncedEvents.map((evt) => {
      if (evt.type === "user_message") {
        const clean = normalizeMessageForDedup(evt.content);
        if (!evt.attachments?.length) {
          const matched = nativeAttachmentsByContent.get(clean);
          if (matched) return { ...evt, content: clean, attachments: matched };
        }
        if (clean !== evt.content) {
          return { ...evt, content: clean };
        }
      }
      return evt;
    });

    const syncedContentKeys = new Set<string>();
    const syncedAttachmentPaths = new Set<string>();
    for (const evt of normalizedSyncedEvents) {
      if (evt.type === "user_message") {
        syncedContentKeys.add(`user_message::${normalizeMessageForDedup(evt.content)}`);
        for (const att of evt.attachments ?? []) {
          syncedAttachmentPaths.add(att.filePath);
        }
      } else if (evt.type === "assistant_message") {
        syncedContentKeys.add(`assistant_message::${evt.content.trim()}`);
      }
    }

    const preservedNative = prevEvents.filter((evt) => {
      if (evt.id.startsWith("evt_sync_") || evt.id.startsWith("evt_imp_")) {
        return false;
      }
      // Always preserve Hando-native meta events
      if (
        evt.type === "handoff_created" ||
        evt.type === "system_notice" ||
        evt.type === "approval_request"
      ) {
        return true;
      }
      // When disk transcript already synced events, drop ephemeral Hando-run execution traces
      // (tool_call / tool_result / plan_steps / empty thinking placeholders) to prevent duplicates
      if (normalizedSyncedEvents.length > 0) {
        if (evt.type === "tool_call" || evt.type === "tool_result" || evt.type === "plan_steps") {
          return false;
        }
        if (evt.type === "assistant_message" && !evt.content.trim()) {
          return false;
        }
      }
      if (evt.type === "user_message") {
        const norm = normalizeMessageForDedup(evt.content);
        if (syncedContentKeys.has(`user_message::${norm}`)) {
          return false;
        }
        if (evt.attachments?.some((att) => syncedAttachmentPaths.has(att.filePath))) {
          return false;
        }
      } else if (evt.type === "assistant_message") {
        if (syncedContentKeys.has(`assistant_message::${evt.content.trim()}`)) {
          return false;
        }
      }
      return true;
    });

    let merged: UnifiedEvent[];
    if (preservedNative.length === 0) {
      merged = normalizedSyncedEvents;
    } else {
      merged = [...normalizedSyncedEvents, ...preservedNative]
        .map((evt, idx) => ({
          evt,
          idx,
          ts: Number.isFinite(Date.parse(evt.timestamp)) ? Date.parse(evt.timestamp) : 0,
        }))
        .sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.idx - b.idx))
        .map((item) => item.evt);
    }

    const changed = !areEventListsEqual(prevEvents, merged);
    if (changed) {
      this.state.eventsByTask[taskId] = merged;
    }

    let taskUpdated = false;
    if (task && meta) {
      if (meta.updatedAt && meta.updatedAt > task.updatedAt) {
        task.updatedAt = meta.updatedAt;
        taskUpdated = true;
      }
      if (meta.branch && meta.branch !== task.branch) {
        task.branch = meta.branch;
        taskUpdated = true;
      }
    }

    if (changed || taskUpdated) {
      this.scheduleSave();
    }

    return {
      events: changed ? merged : prevEvents,
      changed,
      taskUpdated,
      task,
    };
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

  saveImageAttachment(input: {
    name?: string;
    mimeType: string;
    dataBase64: string;
  }): ChatAttachment {
    const normalizedMime = input.mimeType.toLowerCase().trim();
    const ext = IMAGE_MIME_TO_EXT[normalizedMime];
    if (!ext) {
      throw new Error(`Unsupported image type: ${input.mimeType}`);
    }
    const cleanBase64 = input.dataBase64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, "");
    const buffer = Buffer.from(cleanBase64, "base64");
    if (buffer.length === 0) {
      throw new Error("Empty image payload");
    }
    if (buffer.length > 15 * 1024 * 1024) {
      throw new Error("Image exceeds 15MB limit");
    }

    mkdirSync(this.attachmentsDir, { recursive: true });
    const id = `img_${randomUUID().slice(0, 12)}`;
    const filename = `${id}${ext}`;
    const filePath = join(this.attachmentsDir, filename);
    writeFileSync(filePath, buffer);

    return {
      id,
      kind: "image",
      name: input.name?.trim() || `screenshot${ext}`,
      mimeType: normalizedMime === "image/jpg" ? "image/jpeg" : normalizedMime,
      filePath,
      url: `/api/attachments/${filename}`,
      size: buffer.length,
    };
  }

  getAttachmentFile(filename: string): { filePath: string; mimeType: string } | null {
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) return null;
    const filePath = join(this.attachmentsDir, filename);
    if (!existsSync(filePath)) return null;
    const mimeType = EXT_TO_IMAGE_MIME[extname(filename).toLowerCase()] ?? "application/octet-stream";
    return { filePath, mimeType };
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

function areEventListsEqual(a: UnifiedEvent[], b: UnifiedEvent[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ea = a[i];
    const eb = b[i];
    if (ea.id !== eb.id || ea.type !== eb.type || ea.timestamp !== eb.timestamp) {
      return false;
    }
    if (ea.type === "user_message" && eb.type === "user_message") {
      if (ea.content !== eb.content) return false;
      if ((ea.attachments?.length ?? 0) !== (eb.attachments?.length ?? 0)) return false;
    } else if (ea.type === "assistant_message" && eb.type === "assistant_message") {
      if (ea.content !== eb.content || ea.thinking !== eb.thinking || ea.model !== eb.model) {
        return false;
      }
    } else if (ea.type === "tool_call" && eb.type === "tool_call") {
      if (ea.toolName !== eb.toolName || ea.inputSummary !== eb.inputSummary) return false;
    } else if (ea.type === "tool_result" && eb.type === "tool_result") {
      if (ea.toolName !== eb.toolName || ea.outputSummary !== eb.outputSummary || ea.ok !== eb.ok) {
        return false;
      }
    } else if (ea.type === "system_notice" && eb.type === "system_notice") {
      if (ea.message !== eb.message) return false;
    } else if (ea.type === "handoff_created" && eb.type === "handoff_created") {
      if (ea.packetId !== eb.packetId) return false;
    } else if (ea.type === "plan_steps" && eb.type === "plan_steps") {
      if (ea.steps.length !== eb.steps.length) return false;
      for (let j = 0; j < ea.steps.length; j++) {
        if (ea.steps[j].title !== eb.steps[j].title || ea.steps[j].status !== eb.steps[j].status) {
          return false;
        }
      }
    }
  }
  return true;
}
