import { existsSync, statSync, watch, type FSWatcher } from "node:fs";
import { resolve } from "node:path";
import type {
  HarnessId,
  SubagentSummary,
  TaskWorkspace,
  UnifiedEvent,
  WsServerMessage,
} from "@hando/protocol";
import { WebSocket } from "ws";
import { reparseExternalSession } from "./session-importer.js";
import type { StateStore } from "./store.js";
import {
  discoverTaskSubagents,
  getSubagentTimeline,
  resolvePrimaryTaskTranscriptOrigin,
  resolveTaskSessionOrigins,
} from "./subagent-inspector.js";

export interface SessionWatcherCallbacks {
  onTaskUpdated: (task: TaskWorkspace) => void;
  onTaskSubagentsUpdated?: (taskId: string, subagents: SubagentSummary[]) => void;
  isTaskRunning?: (taskId: string) => boolean;
}

interface WatchedTaskEntry {
  taskId: string;
  harnessId?: HarnessId;
  sessionsSig: string;
  sourcePath: string;
  isImportedSession: boolean;
  clients: Set<WebSocket>;
  fsWatcher?: FSWatcher;
  childFsWatchers: Map<string, FSWatcher>;
  pollTimer?: NodeJS.Timeout;
  debounceTimer?: NodeJS.Timeout;
  subagentDebounceTimer?: NodeJS.Timeout;
  renameTimer?: ReturnType<typeof setTimeout>;
  lastStatSig: string;
  trackedSubagentPaths: string[];
  lastSubagentsStatSig: string;
  lastSubagentsJson: string;
  hasRunningSubagents: boolean;
  hasUnresolvedSubagentPath: boolean;
  lastDiscoveryAt: number;
}

interface BackgroundSubagentMonitorEntry {
  taskId: string;
  trackedPaths: string[];
  lastStatSig: string;
  lastSubagentsJson: string;
  lastEvaluatedAt: number;
  hasUnresolvedSubagentPath: boolean;
}

interface WatchedSubagentEntry {
  key: string;
  taskId: string;
  subagentId: string;
  sourcePath: string;
  clients: Set<WebSocket>;
  fsWatcher?: FSWatcher;
  pollTimer?: NodeJS.Timeout;
  debounceTimer?: NodeJS.Timeout;
  renameTimer?: ReturnType<typeof setTimeout>;
  lastStatSig: string;
  lastPayloadJson: string;
}

export interface SyncOnceResult {
  task?: TaskWorkspace;
  events: UnifiedEvent[];
  syncedAt: string;
  watching: boolean;
  changed: boolean;
  sourceAvailable: boolean;
}

function getFileStatSig(filePath: string): string {
  try {
    const st = statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "missing";
  }
}

function computeCombinedStatSig(paths: string[]): string {
  return paths.map((p) => `${p}=${getFileStatSig(p)}`).join("|");
}

function collectTaskAndSubagentPaths(task: TaskWorkspace, subagents: SubagentSummary[]): string[] {
  const set = new Set<string>();
  for (const origin of resolveTaskSessionOrigins(task)) {
    if (origin.sourcePath) set.add(origin.sourcePath);
  }
  for (const sub of subagents) {
    if (sub.sourcePath) set.add(sub.sourcePath);
  }
  return Array.from(set);
}

function getTaskSessionsSig(task: TaskWorkspace): string {
  const hs = task.harnessSessions;
  const hsPart = hs
    ? Object.keys(hs)
        .sort()
        .map((k) => `${k}=${hs[k as HarnessId] ?? ""}`)
        .join("&")
    : "";
  const impPart = task.importedFrom
    ? `${task.importedFrom.harnessId}:${task.importedFrom.externalId}:${task.importedFrom.sourcePath ?? ""}`
    : "";
  return `${task.activeHarnessId}|${hsPart}|${impPart}`;
}

function computeSubagentWatchFlags(subagents: SubagentSummary[]): {
  hasRunningSubagents: boolean;
  hasUnresolvedSubagentPath: boolean;
} {
  let hasRunningSubagents = false;
  let hasUnresolvedSubagentPath = false;
  for (const sub of subagents) {
    if (sub.status === "running") {
      hasRunningSubagents = true;
      if (!sub.sourcePath || !existsSync(sub.sourcePath)) {
        hasUnresolvedSubagentPath = true;
      }
    }
  }
  return { hasRunningSubagents, hasUnresolvedSubagentPath };
}

function sendToClient(client: WebSocket, message: WsServerMessage): void {
  if (client.readyState === WebSocket.OPEN) {
    client.send(JSON.stringify(message));
  }
}

/**
 * On-demand external session & subagent live watcher.
 * - Watches parent & child subagent transcript files while a session is open.
 * - Maintains a lightweight background monitor ONLY for tasks that currently have
 *   running subagents so sidebar activity spinners stay accurate across tab switches.
 * - Streams live subagent timeline updates (`subagent_events_synced`) while a user
 *   has a specific subagent detail drawer open (`subagent_watch`).
 */
export class SessionWatcher {
  private readonly clientToTask = new Map<WebSocket, string>();
  private readonly watchedTasks = new Map<string, WatchedTaskEntry>();
  private readonly bgSubagentTasks = new Map<string, BackgroundSubagentMonitorEntry>();
  private bgSubagentTimer?: NodeJS.Timeout;

  private readonly clientToSubagent = new Map<WebSocket, string>();
  private readonly watchedSubagents = new Map<string, WatchedSubagentEntry>();

  private readonly pollIntervalMs: number;
  private readonly subagentPollIntervalMs: number;
  private readonly bgSubagentPollMs: number;
  private readonly debounceMs: number;

  constructor(
    private readonly store: StateStore,
    private readonly callbacks: SessionWatcherCallbacks,
    options?: {
      pollIntervalMs?: number;
      subagentPollIntervalMs?: number;
      bgSubagentPollMs?: number;
      debounceMs?: number;
    },
  ) {
    this.pollIntervalMs = options?.pollIntervalMs ?? 1200;
    this.subagentPollIntervalMs = options?.subagentPollIntervalMs ?? 1000;
    this.bgSubagentPollMs = options?.bgSubagentPollMs ?? 2000;
    this.debounceMs = options?.debounceMs ?? 140;
  }

  getActiveWatchCount(): number {
    return this.watchedTasks.size;
  }

  getActiveSubagentWatchCount(): number {
    return this.watchedSubagents.size;
  }

  getWatchedTaskIds(): string[] {
    return Array.from(this.watchedTasks.keys());
  }

  isWatching(taskId: string): boolean {
    return this.watchedTasks.has(taskId);
  }

  watch(client: WebSocket, taskId: string): void {
    const currentTaskId = this.clientToTask.get(client);
    if (currentTaskId && currentTaskId !== taskId) {
      this.unwatchClient(client);
    }

    const task = this.store.getTask(taskId);
    if (!task) {
      this.unwatchClient(client);
      return;
    }

    const importedSourcePath = task.importedFrom?.sourcePath;
    const resolvedOrigin = resolvePrimaryTaskTranscriptOrigin(task);
    const primarySourcePath = resolvedOrigin?.sourcePath ?? importedSourcePath;
    const primaryHarnessId = resolvedOrigin?.harnessId;
    const isImportedSession = Boolean(
      importedSourcePath &&
        (!primarySourcePath || resolve(importedSourcePath) === resolve(primarySourcePath)),
    );
    const hasPendingNativeSession =
      !resolvedOrigin &&
      Boolean(
        task.harnessSessions?.codex ||
          task.harnessSessions?.["claude-code"] ||
          task.harnessSessions?.ducc ||
          task.harnessSessions?.agy,
      );

    if (!primarySourcePath || !existsSync(primarySourcePath)) {
      if (hasPendingNativeSession) {
        let pendingEntry = this.watchedTasks.get(taskId);
        if (!pendingEntry) {
          pendingEntry = {
            taskId,
            harnessId: undefined,
            sessionsSig: "",
            sourcePath: "",
            isImportedSession: false,
            clients: new Set<WebSocket>(),
            childFsWatchers: new Map<string, FSWatcher>(),
            lastStatSig: "missing",
            trackedSubagentPaths: [],
            lastSubagentsStatSig: "",
            lastSubagentsJson: "[]",
            hasRunningSubagents: false,
            hasUnresolvedSubagentPath: false,
            lastDiscoveryAt: 0,
          };
          this.watchedTasks.set(taskId, pendingEntry);
          this.attachFileMonitors(pendingEntry);
        }
        pendingEntry.clients.add(client);
        this.clientToTask.set(client, taskId);
        sendToClient(client, {
          type: "task_subagents_updated",
          taskId,
          subagents: [],
        });
        return;
      }

      this.unwatchClient(client);
      if (primarySourcePath && isImportedSession) {
        sendToClient(client, {
          type: "task_events_synced",
          taskId,
          events: this.store.getEvents(taskId),
          syncedAt: new Date().toISOString(),
          watching: false,
        });
      }
      return;
    }

    const now = Date.now();
    const subagents = discoverTaskSubagents(task, { currentTurnOnly: true });
    const flags = computeSubagentWatchFlags(subagents);
    this.trackRunningSubagents(taskId, subagents);

    let syncResult:
      | {
          events: UnifiedEvent[];
          syncedAt: string;
          changed: boolean;
        }
      | undefined;

    if (isImportedSession) {
      const isRunning = Boolean(this.callbacks.isTaskRunning?.(taskId));
      syncResult = isRunning
        ? {
            events: this.store.getEvents(taskId),
            syncedAt: new Date().toISOString(),
            changed: false,
          }
        : this.syncFromDisk(taskId);
    }

    const trackedPaths = collectTaskAndSubagentPaths(task, subagents);
    const sessionsSig =
      primaryHarnessId === task.activeHarnessId ? getTaskSessionsSig(task) : "";
    let entry = this.watchedTasks.get(taskId);
    if (!entry) {
      entry = {
        taskId,
        harnessId: primaryHarnessId ?? task.activeHarnessId,
        sessionsSig,
        sourcePath: primarySourcePath,
        isImportedSession,
        clients: new Set<WebSocket>(),
        childFsWatchers: new Map<string, FSWatcher>(),
        lastStatSig: getFileStatSig(primarySourcePath),
        trackedSubagentPaths: trackedPaths,
        lastSubagentsStatSig: computeCombinedStatSig(trackedPaths),
        lastSubagentsJson: JSON.stringify(subagents),
        hasRunningSubagents: flags.hasRunningSubagents,
        hasUnresolvedSubagentPath: flags.hasUnresolvedSubagentPath,
        lastDiscoveryAt: now,
      };
      this.watchedTasks.set(taskId, entry);
      this.attachFileMonitors(entry);
      this.syncChildFsWatchers(entry, subagents);
    } else {
      const sourcePathChanged = entry.sourcePath !== primarySourcePath;
      if (sourcePathChanged) {
        this.teardownEntry(entry);
        entry.sourcePath = primarySourcePath;
        entry.isImportedSession = isImportedSession;
        entry.lastStatSig = getFileStatSig(primarySourcePath);
      }
      entry.harnessId = primaryHarnessId ?? task.activeHarnessId;
      entry.sessionsSig = sessionsSig;
      entry.trackedSubagentPaths = trackedPaths;
      entry.lastSubagentsStatSig = computeCombinedStatSig(trackedPaths);
      entry.lastSubagentsJson = JSON.stringify(subagents);
      entry.hasRunningSubagents = flags.hasRunningSubagents;
      entry.hasUnresolvedSubagentPath = flags.hasUnresolvedSubagentPath;
      entry.lastDiscoveryAt = now;
      if (sourcePathChanged) {
        this.attachFileMonitors(entry);
      }
      this.syncChildFsWatchers(entry, subagents);
    }

    entry.clients.add(client);
    this.clientToTask.set(client, taskId);

    if (isImportedSession && syncResult) {
      const msg: WsServerMessage = {
        type: "task_events_synced",
        taskId,
        events: syncResult.events,
        syncedAt: syncResult.syncedAt,
        watching: true,
      };

      if (syncResult.changed) {
        for (const viewer of entry.clients) {
          sendToClient(viewer, msg);
        }
      } else {
        sendToClient(client, msg);
      }
    }

    // Immediately deliver initial subagent snapshot for this session
    sendToClient(client, {
      type: "task_subagents_updated",
      taskId,
      subagents,
    });
  }

  unwatchClient(client: WebSocket, filterTaskId?: string): void {
    const taskId = this.clientToTask.get(client);
    if (!taskId) return;
    if (filterTaskId && taskId !== filterTaskId) return;
    this.clientToTask.delete(client);

    const entry = this.watchedTasks.get(taskId);
    if (!entry) return;
    entry.clients.delete(client);

    if (entry.clients.size === 0) {
      // Ensure background monitor retains any actively running subagents after unwatch
      const task = this.store.getTask(taskId);
      if (task) {
        const subagents = discoverTaskSubagents(task, { currentTurnOnly: true });
        this.trackRunningSubagents(taskId, subagents);
      }
      this.teardownEntry(entry);
      this.watchedTasks.delete(taskId);
    }
  }

  watchSubagent(client: WebSocket, taskId: string, subagentId: string): void {
    const nextKey = `${taskId}::${subagentId}`;
    const prevKey = this.clientToSubagent.get(client);
    if (prevKey && prevKey !== nextKey) {
      this.unwatchSubagentClient(client);
    }

    const task = this.store.getTask(taskId);
    if (!task) {
      this.unwatchSubagentClient(client);
      return;
    }

    const timeline = getSubagentTimeline(task, subagentId);
    if (!timeline.subagent) {
      this.unwatchSubagentClient(client);
      return;
    }

    const sourcePath =
      timeline.subagent.sourcePath && existsSync(timeline.subagent.sourcePath)
        ? timeline.subagent.sourcePath
        : undefined;

    if (!sourcePath) {
      this.unwatchSubagentClient(client);
      sendToClient(client, {
        type: "subagent_events_synced",
        taskId,
        subagentId,
        subagent: timeline.subagent,
        events: timeline.events,
        syncedAt: new Date().toISOString(),
        watching: false,
      });
      return;
    }

    const payloadJson = JSON.stringify({
      subagent: timeline.subagent,
      events: timeline.events,
    });

    let subEntry = this.watchedSubagents.get(nextKey);
    if (!subEntry) {
      subEntry = {
        key: nextKey,
        taskId,
        subagentId,
        sourcePath,
        clients: new Set<WebSocket>(),
        lastStatSig: getFileStatSig(sourcePath),
        lastPayloadJson: payloadJson,
      };
      this.watchedSubagents.set(nextKey, subEntry);
      this.attachSubagentMonitors(subEntry);
    }

    subEntry.clients.add(client);
    this.clientToSubagent.set(client, nextKey);

    sendToClient(client, {
      type: "subagent_events_synced",
      taskId,
      subagentId,
      subagent: timeline.subagent,
      events: timeline.events,
      syncedAt: new Date().toISOString(),
      watching: true,
    });
  }

  unwatchSubagentClient(
    client: WebSocket,
    filterTaskId?: string,
    filterSubagentId?: string,
  ): void {
    const key = this.clientToSubagent.get(client);
    if (!key) return;

    const entry = this.watchedSubagents.get(key);
    if (filterTaskId && entry && entry.taskId !== filterTaskId) return;
    if (filterSubagentId && entry && entry.subagentId !== filterSubagentId) return;

    this.clientToSubagent.delete(client);
    if (!entry) return;

    entry.clients.delete(client);
    if (entry.clients.size === 0) {
      this.teardownSubagentEntry(entry);
      this.watchedSubagents.delete(key);
    }
  }

  trackRunningSubagents(taskId: string, precomputed?: SubagentSummary[]): SubagentSummary[] {
    const task = this.store.getTask(taskId);
    if (!task) {
      this.bgSubagentTasks.delete(taskId);
      this.updateBgTimerState();
      return [];
    }

    const subagents = precomputed ?? discoverTaskSubagents(task, { currentTurnOnly: true });
    const flags = computeSubagentWatchFlags(subagents);

    if (flags.hasRunningSubagents) {
      const trackedPaths = collectTaskAndSubagentPaths(task, subagents);
      this.bgSubagentTasks.set(taskId, {
        taskId,
        trackedPaths,
        lastStatSig: computeCombinedStatSig(trackedPaths),
        lastSubagentsJson: JSON.stringify(subagents),
        lastEvaluatedAt: Date.now(),
        hasUnresolvedSubagentPath: flags.hasUnresolvedSubagentPath,
      });
    } else {
      this.bgSubagentTasks.delete(taskId);
    }

    this.updateBgTimerState();
    return subagents;
  }

  notifyTaskUpdated(taskId: string): void {
    const entry = this.watchedTasks.get(taskId);
    if (!entry || entry.clients.size === 0) return;
    const latestTask = this.store.getTask(taskId);
    if (!latestTask) return;

    const nextSessionsSig = getTaskSessionsSig(latestTask);
    if (
      !entry.sourcePath ||
      latestTask.activeHarnessId !== entry.harnessId ||
      nextSessionsSig !== entry.sessionsSig
    ) {
      const origin = resolvePrimaryTaskTranscriptOrigin(latestTask);
      if (origin?.sourcePath && existsSync(origin.sourcePath)) {
        if (origin.sourcePath !== entry.sourcePath) {
          this.teardownEntry(entry);
          entry.sourcePath = origin.sourcePath;
          entry.harnessId = origin.harnessId;
          entry.sessionsSig =
            origin.harnessId === latestTask.activeHarnessId ? nextSessionsSig : "";
          entry.isImportedSession = Boolean(
            latestTask.importedFrom?.sourcePath &&
              resolve(latestTask.importedFrom.sourcePath) === resolve(origin.sourcePath),
          );
          entry.lastStatSig = getFileStatSig(entry.sourcePath);
          this.attachFileMonitors(entry);
          this.refreshTaskSubagents(taskId);
        } else {
          entry.harnessId = origin.harnessId;
          if (origin.harnessId === latestTask.activeHarnessId) {
            entry.sessionsSig = nextSessionsSig;
          }
        }
      }
    }
  }

  refreshTaskSubagents(taskId: string, precomputedSubagents?: SubagentSummary[]): SubagentSummary[] {
    const task = this.store.getTask(taskId);
    if (!task) return [];
    const subagents = precomputedSubagents ?? discoverTaskSubagents(task, { currentTurnOnly: true });
    const flags = computeSubagentWatchFlags(subagents);
    const nextJson = JSON.stringify(subagents);
    const trackedPaths = collectTaskAndSubagentPaths(task, subagents);
    const nextSig = computeCombinedStatSig(trackedPaths);

    const watchedEntry = this.watchedTasks.get(taskId);
    const bgEntry = this.bgSubagentTasks.get(taskId);
    const prevJson = watchedEntry?.lastSubagentsJson ?? bgEntry?.lastSubagentsJson;

    if (watchedEntry) {
      watchedEntry.trackedSubagentPaths = trackedPaths;
      watchedEntry.lastSubagentsStatSig = nextSig;
      watchedEntry.lastSubagentsJson = nextJson;
      watchedEntry.hasRunningSubagents = flags.hasRunningSubagents;
      watchedEntry.hasUnresolvedSubagentPath = flags.hasUnresolvedSubagentPath;
      watchedEntry.lastDiscoveryAt = Date.now();
      this.syncChildFsWatchers(watchedEntry, subagents);
    }

    this.trackRunningSubagents(taskId, subagents);

    if (prevJson !== nextJson) {
      this.emitSubagentsUpdated(taskId, subagents, watchedEntry);
    }

    return subagents;
  }

  stopTask(taskId: string): void {
    const entry = this.watchedTasks.get(taskId);
    if (entry) {
      for (const client of entry.clients) {
        if (this.clientToTask.get(client) === taskId) {
          this.clientToTask.delete(client);
        }
      }
      this.teardownEntry(entry);
      this.watchedTasks.delete(taskId);
    }

    this.bgSubagentTasks.delete(taskId);
    this.updateBgTimerState();

    for (const [key, subEntry] of Array.from(this.watchedSubagents.entries())) {
      if (subEntry.taskId === taskId) {
        for (const client of subEntry.clients) {
          if (this.clientToSubagent.get(client) === key) {
            this.clientToSubagent.delete(client);
          }
        }
        this.teardownSubagentEntry(subEntry);
        this.watchedSubagents.delete(key);
      }
    }
  }

  syncOnce(taskId: string): SyncOnceResult {
    const task = this.store.getTask(taskId);
    const sourceAvailable = Boolean(
      task?.importedFrom?.sourcePath && existsSync(task.importedFrom.sourcePath),
    );
    const watching = this.watchedTasks.has(taskId);

    if (task) {
      this.refreshTaskSubagents(taskId);
    }

    if (!task || !sourceAvailable || this.callbacks.isTaskRunning?.(taskId)) {
      return {
        task,
        events: task ? this.store.getEvents(taskId) : [],
        syncedAt: new Date().toISOString(),
        watching,
        changed: false,
        sourceAvailable,
      };
    }

    const result = this.syncFromDisk(taskId);
    const entry = this.watchedTasks.get(taskId);
    if (entry) {
      entry.lastStatSig = getFileStatSig(entry.sourcePath);
      const msg: WsServerMessage = {
        type: "task_events_synced",
        taskId,
        events: result.events,
        syncedAt: result.syncedAt,
        watching: true,
      };
      for (const client of entry.clients) {
        sendToClient(client, msg);
      }
    }

    return {
      task: result.task ?? task,
      events: result.events,
      syncedAt: result.syncedAt,
      watching,
      changed: result.changed,
      sourceAvailable: true,
    };
  }

  closeAll(): void {
    for (const entry of this.watchedTasks.values()) {
      this.teardownEntry(entry);
    }
    this.watchedTasks.clear();
    this.clientToTask.clear();

    for (const subEntry of this.watchedSubagents.values()) {
      this.teardownSubagentEntry(subEntry);
    }
    this.watchedSubagents.clear();
    this.clientToSubagent.clear();

    this.bgSubagentTasks.clear();
    if (this.bgSubagentTimer) {
      clearInterval(this.bgSubagentTimer);
      this.bgSubagentTimer = undefined;
    }
  }

  private emitSubagentsUpdated(
    taskId: string,
    subagents: SubagentSummary[],
    entry?: WatchedTaskEntry,
  ): void {
    if (this.callbacks.onTaskSubagentsUpdated) {
      this.callbacks.onTaskSubagentsUpdated(taskId, subagents);
    } else if (entry) {
      const msg: WsServerMessage = {
        type: "task_subagents_updated",
        taskId,
        subagents,
      };
      for (const client of entry.clients) {
        sendToClient(client, msg);
      }
    }
  }

  private updateBgTimerState(): void {
    if (this.bgSubagentTasks.size > 0 && !this.bgSubagentTimer) {
      this.bgSubagentTimer = setInterval(() => {
        for (const [taskId, bgEntry] of Array.from(this.bgSubagentTasks.entries())) {
          // If currently open in watchedTasks, watchedTasks' 1.2s poll + fs.watch handles it
          if (this.watchedTasks.has(taskId)) continue;

          const task = this.store.getTask(taskId);
          if (!task) {
            this.bgSubagentTasks.delete(taskId);
            continue;
          }

          const now = Date.now();
          const currentSig = computeCombinedStatSig(bgEntry.trackedPaths);
          if (
            !bgEntry.hasUnresolvedSubagentPath &&
            currentSig === bgEntry.lastStatSig &&
            now - bgEntry.lastEvaluatedAt < 3500
          ) {
            continue;
          }

          const nextSubagents = discoverTaskSubagents(task, { currentTurnOnly: true });
          const nextFlags = computeSubagentWatchFlags(nextSubagents);
          const nextPaths = collectTaskAndSubagentPaths(task, nextSubagents);
          const pathsUnchanged =
            nextPaths.length === bgEntry.trackedPaths.length &&
            nextPaths.every((p, idx) => p === bgEntry.trackedPaths[idx]);
          bgEntry.trackedPaths = nextPaths;
          bgEntry.lastStatSig = pathsUnchanged ? currentSig : computeCombinedStatSig(nextPaths);
          bgEntry.lastEvaluatedAt = now;
          bgEntry.hasUnresolvedSubagentPath = nextFlags.hasUnresolvedSubagentPath;

          const nextJson = JSON.stringify(nextSubagents);
          if (nextJson !== bgEntry.lastSubagentsJson) {
            bgEntry.lastSubagentsJson = nextJson;
            this.emitSubagentsUpdated(taskId, nextSubagents);
          }

          if (!nextSubagents.some((s) => s.status === "running")) {
            this.bgSubagentTasks.delete(taskId);
          }
        }

        if (this.bgSubagentTasks.size === 0 && this.bgSubagentTimer) {
          clearInterval(this.bgSubagentTimer);
          this.bgSubagentTimer = undefined;
        }
      }, this.bgSubagentPollMs);
      this.bgSubagentTimer.unref?.();
    } else if (this.bgSubagentTasks.size === 0 && this.bgSubagentTimer) {
      clearInterval(this.bgSubagentTimer);
      this.bgSubagentTimer = undefined;
    }
  }

  private syncChildFsWatchers(entry: WatchedTaskEntry, subagents: SubagentSummary[]): void {
    const activeChildPaths = new Set<string>();
    for (const sub of subagents) {
      if (
        sub.sourcePath &&
        sub.sourcePath !== entry.sourcePath &&
        existsSync(sub.sourcePath)
      ) {
        activeChildPaths.add(sub.sourcePath);
      }
    }

    for (const [watchedPath, watcher] of Array.from(entry.childFsWatchers.entries())) {
      if (!activeChildPaths.has(watchedPath)) {
        try {
          watcher.close();
        } catch {
          // ignore
        }
        entry.childFsWatchers.delete(watchedPath);
      }
    }

    for (const childPath of activeChildPaths) {
      if (entry.childFsWatchers.has(childPath)) continue;
      try {
        const w = watch(childPath, { persistent: false }, () => {
          this.scheduleSubagentSync(entry);
        });
        w.on("error", () => {
          try {
            w.close();
          } catch {
            // ignore
          }
          entry.childFsWatchers.delete(childPath);
        });
        entry.childFsWatchers.set(childPath, w);
      } catch {
        // pollTimer remains active as reliable fallback
      }
    }
  }

  private attachFileMonitors(entry: WatchedTaskEntry): void {
    const attachFsWatch = () => {
      try {
        entry.fsWatcher?.close();
      } catch {
        // ignore
      }
      if (!entry.sourcePath || !existsSync(entry.sourcePath)) {
        entry.fsWatcher = undefined;
        return;
      }
      try {
        entry.fsWatcher = watch(entry.sourcePath, { persistent: false }, (eventType) => {
          if (entry.isImportedSession) {
            this.scheduleSync(entry);
          }
          this.scheduleSubagentSync(entry);
          if (eventType === "rename") {
            if (entry.renameTimer) {
              clearTimeout(entry.renameTimer);
            }
            entry.renameTimer = setTimeout(() => {
              entry.renameTimer = undefined;
              if (this.watchedTasks.get(entry.taskId) === entry && entry.clients.size > 0) {
                attachFsWatch();
              }
            }, 250);
            entry.renameTimer.unref?.();
          }
        });
        entry.fsWatcher.on("error", () => {
          entry.fsWatcher = undefined;
        });
      } catch {
        entry.fsWatcher = undefined;
      }
    };

    attachFsWatch();

    // Poll parent + all discovered subagent transcript files so subagent progress updates
    // in real time even while the parent transcript.jsonl sits completely idle!
    entry.pollTimer = setInterval(() => {
      if (entry.clients.size === 0) {
        this.teardownEntry(entry);
        this.watchedTasks.delete(entry.taskId);
        return;
      }

      const latestTask = this.store.getTask(entry.taskId);
      if (!latestTask) {
        this.teardownEntry(entry);
        this.watchedTasks.delete(entry.taskId);
        return;
      }

      const nextSessionsSig = getTaskSessionsSig(latestTask);
      if (
        !entry.sourcePath ||
        latestTask.activeHarnessId !== entry.harnessId ||
        nextSessionsSig !== entry.sessionsSig
      ) {
        const origin = resolvePrimaryTaskTranscriptOrigin(latestTask);
        if (origin?.sourcePath && existsSync(origin.sourcePath)) {
          if (origin.sourcePath !== entry.sourcePath) {
            entry.sourcePath = origin.sourcePath;
            entry.harnessId = origin.harnessId;
            entry.sessionsSig =
              origin.harnessId === latestTask.activeHarnessId ? nextSessionsSig : "";
            entry.isImportedSession = Boolean(
              latestTask.importedFrom?.sourcePath &&
                resolve(latestTask.importedFrom.sourcePath) === resolve(origin.sourcePath),
            );
            entry.lastStatSig = getFileStatSig(entry.sourcePath);
            attachFsWatch();
            if (entry.isImportedSession) {
              this.scheduleSync(entry);
            }
            this.refreshTaskSubagents(entry.taskId);
            return;
          }
          entry.harnessId = origin.harnessId;
          if (origin.harnessId === latestTask.activeHarnessId) {
            entry.sessionsSig = nextSessionsSig;
          }
        }
        if (!entry.sourcePath) {
          return;
        }
      }

      const parentSig = getFileStatSig(entry.sourcePath);
      if (parentSig !== entry.lastStatSig) {
        entry.lastStatSig = parentSig;
        if (!entry.fsWatcher && parentSig !== "missing") {
          attachFsWatch();
        }
        if (entry.isImportedSession) {
          this.scheduleSync(entry);
        }
        this.scheduleSubagentSync(entry);
        return;
      }

      const combinedSubSig = computeCombinedStatSig(entry.trackedSubagentPaths);
      if (combinedSubSig !== entry.lastSubagentsStatSig) {
        entry.lastSubagentsStatSig = combinedSubSig;
        this.scheduleSubagentSync(entry);
        return;
      }

      if (
        entry.hasUnresolvedSubagentPath ||
        (entry.hasRunningSubagents && Date.now() - entry.lastDiscoveryAt >= 3500)
      ) {
        this.scheduleSubagentSync(entry);
      }
    }, this.pollIntervalMs);
    entry.pollTimer.unref?.();
  }

  private attachSubagentMonitors(subEntry: WatchedSubagentEntry): void {
    const attachFsWatch = () => {
      try {
        subEntry.fsWatcher?.close();
      } catch {
        // ignore
      }
      if (!existsSync(subEntry.sourcePath)) {
        subEntry.fsWatcher = undefined;
        return;
      }
      try {
        subEntry.fsWatcher = watch(subEntry.sourcePath, { persistent: false }, (eventType) => {
          this.scheduleSubagentTimelineSync(subEntry);
          if (eventType === "rename") {
            if (subEntry.renameTimer) {
              clearTimeout(subEntry.renameTimer);
            }
            subEntry.renameTimer = setTimeout(() => {
              subEntry.renameTimer = undefined;
              if (this.watchedSubagents.get(subEntry.key) === subEntry && subEntry.clients.size > 0) {
                attachFsWatch();
              }
            }, 250);
            subEntry.renameTimer.unref?.();
          }
        });
        subEntry.fsWatcher.on("error", () => {
          subEntry.fsWatcher = undefined;
        });
      } catch {
        subEntry.fsWatcher = undefined;
      }
    };

    attachFsWatch();

    subEntry.pollTimer = setInterval(() => {
      if (subEntry.clients.size === 0) {
        this.teardownSubagentEntry(subEntry);
        this.watchedSubagents.delete(subEntry.key);
        return;
      }
      const sig = getFileStatSig(subEntry.sourcePath);
      if (sig !== subEntry.lastStatSig) {
        subEntry.lastStatSig = sig;
        if (!subEntry.fsWatcher && sig !== "missing") {
          attachFsWatch();
        }
        this.scheduleSubagentTimelineSync(subEntry);
      }
    }, this.subagentPollIntervalMs);
    subEntry.pollTimer.unref?.();
  }

  private scheduleSubagentTimelineSync(subEntry: WatchedSubagentEntry): void {
    if (subEntry.debounceTimer) {
      clearTimeout(subEntry.debounceTimer);
    }
    subEntry.debounceTimer = setTimeout(() => {
      subEntry.debounceTimer = undefined;
      if (this.watchedSubagents.get(subEntry.key) !== subEntry || subEntry.clients.size === 0) {
        return;
      }
      subEntry.lastStatSig = getFileStatSig(subEntry.sourcePath);
      const task = this.store.getTask(subEntry.taskId);
      if (!task) return;

      const subagents = discoverTaskSubagents(task);
      const timeline = getSubagentTimeline(task, subEntry.subagentId, subagents);
      if (timeline.subagent) {
        const nextPayloadJson = JSON.stringify({
          subagent: timeline.subagent,
          events: timeline.events,
        });
        if (nextPayloadJson !== subEntry.lastPayloadJson) {
          subEntry.lastPayloadJson = nextPayloadJson;
          const msg: WsServerMessage = {
            type: "subagent_events_synced",
            taskId: subEntry.taskId,
            subagentId: subEntry.subagentId,
            subagent: timeline.subagent,
            events: timeline.events,
            syncedAt: new Date().toISOString(),
            watching: true,
          };
          for (const client of subEntry.clients) {
            sendToClient(client, msg);
          }
        }
      }

      // Keep parent session's subagent summary strip & sidebar spinner synchronized without re-running discovery
      this.refreshTaskSubagents(subEntry.taskId, subagents);
    }, this.debounceMs);
  }

  private scheduleSubagentSync(entry: WatchedTaskEntry): void {
    if (entry.subagentDebounceTimer) {
      clearTimeout(entry.subagentDebounceTimer);
    }
    entry.subagentDebounceTimer = setTimeout(() => {
      entry.subagentDebounceTimer = undefined;
      if (this.watchedTasks.get(entry.taskId) !== entry || entry.clients.size === 0) {
        return;
      }
      this.refreshTaskSubagents(entry.taskId);
    }, this.debounceMs);
  }

  private scheduleSync(entry: WatchedTaskEntry): void {
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
    }
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = undefined;
      if (this.watchedTasks.get(entry.taskId) !== entry || entry.clients.size === 0) {
        return;
      }
      if (!entry.isImportedSession || this.callbacks.isTaskRunning?.(entry.taskId)) {
        return;
      }
      entry.lastStatSig = getFileStatSig(entry.sourcePath);
      const result = this.syncFromDisk(entry.taskId);
      if (!result.changed) return;

      const msg: WsServerMessage = {
        type: "task_events_synced",
        taskId: entry.taskId,
        events: result.events,
        syncedAt: result.syncedAt,
        watching: true,
      };
      for (const client of entry.clients) {
        sendToClient(client, msg);
      }
    }, this.debounceMs);
  }

  private syncFromDisk(taskId: string): {
    task?: TaskWorkspace;
    events: UnifiedEvent[];
    syncedAt: string;
    changed: boolean;
    taskUpdated: boolean;
  } {
    const syncedAt = new Date().toISOString();
    const task = this.store.getTask(taskId);
    if (!task?.importedFrom) {
      return {
        task,
        events: task ? this.store.getEvents(taskId) : [],
        syncedAt,
        changed: false,
        taskUpdated: false,
      };
    }

    const reparsed = reparseExternalSession(task.importedFrom, taskId);
    if (!reparsed) {
      return {
        task,
        events: this.store.getEvents(taskId),
        syncedAt,
        changed: false,
        taskUpdated: false,
      };
    }

    const res = this.store.syncTaskEvents(taskId, reparsed.events, {
      updatedAt: reparsed.updatedAt,
      branch: reparsed.branch,
    });

    if (res.taskUpdated && res.task) {
      this.callbacks.onTaskUpdated(res.task);
    }

    return {
      task: res.task,
      events: res.events,
      syncedAt,
      changed: res.changed,
      taskUpdated: res.taskUpdated,
    };
  }

  private teardownEntry(entry: WatchedTaskEntry): void {
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
      entry.debounceTimer = undefined;
    }
    if (entry.subagentDebounceTimer) {
      clearTimeout(entry.subagentDebounceTimer);
      entry.subagentDebounceTimer = undefined;
    }
    if (entry.renameTimer) {
      clearTimeout(entry.renameTimer);
      entry.renameTimer = undefined;
    }
    if (entry.pollTimer) {
      clearInterval(entry.pollTimer);
      entry.pollTimer = undefined;
    }
    if (entry.fsWatcher) {
      try {
        entry.fsWatcher.close();
      } catch {
        // ignore
      }
      entry.fsWatcher = undefined;
    }
    for (const watcher of entry.childFsWatchers.values()) {
      try {
        watcher.close();
      } catch {
        // ignore
      }
    }
    entry.childFsWatchers.clear();
  }

  private teardownSubagentEntry(entry: WatchedSubagentEntry): void {
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
      entry.debounceTimer = undefined;
    }
    if (entry.renameTimer) {
      clearTimeout(entry.renameTimer);
      entry.renameTimer = undefined;
    }
    if (entry.pollTimer) {
      clearInterval(entry.pollTimer);
      entry.pollTimer = undefined;
    }
    if (entry.fsWatcher) {
      try {
        entry.fsWatcher.close();
      } catch {
        // ignore
      }
      entry.fsWatcher = undefined;
    }
  }
}
