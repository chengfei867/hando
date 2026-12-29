import { existsSync, statSync, watch, type FSWatcher } from "node:fs";
import type { TaskWorkspace, UnifiedEvent, WsServerMessage } from "@hando/protocol";
import { WebSocket } from "ws";
import { reparseExternalSession } from "./session-importer.js";
import type { StateStore } from "./store.js";

export interface SessionWatcherCallbacks {
  onTaskUpdated: (task: TaskWorkspace) => void;
  isTaskRunning?: (taskId: string) => boolean;
}

interface WatchedTaskEntry {
  taskId: string;
  sourcePath: string;
  clients: Set<WebSocket>;
  fsWatcher?: FSWatcher;
  pollTimer?: NodeJS.Timeout;
  debounceTimer?: NodeJS.Timeout;
  lastStatSig: string;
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

function sendToClient(client: WebSocket, message: WsServerMessage): void {
  if (client.readyState === WebSocket.OPEN) {
    client.send(JSON.stringify(message));
  }
}

/**
 * Strict on-demand external session watcher.
 * Only watches a transcript file while at least one browser client actively has
 * that imported session open. Immediately closes fs.watch and timers when the
 * user switches away or disconnects.
 */
export class SessionWatcher {
  private readonly clientToTask = new Map<WebSocket, string>();
  private readonly watchedTasks = new Map<string, WatchedTaskEntry>();
  private readonly pollIntervalMs: number;
  private readonly debounceMs: number;

  constructor(
    private readonly store: StateStore,
    private readonly callbacks: SessionWatcherCallbacks,
    options?: { pollIntervalMs?: number; debounceMs?: number },
  ) {
    this.pollIntervalMs = options?.pollIntervalMs ?? 1200;
    this.debounceMs = options?.debounceMs ?? 160;
  }

  getActiveWatchCount(): number {
    return this.watchedTasks.size;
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
    const origin = task?.importedFrom;
    if (!task || !origin?.sourcePath) {
      this.unwatchClient(client);
      return;
    }

    if (!existsSync(origin.sourcePath)) {
      this.unwatchClient(client);
      sendToClient(client, {
        type: "task_events_synced",
        taskId,
        events: this.store.getEvents(taskId),
        syncedAt: new Date().toISOString(),
        watching: false,
      });
      return;
    }

    const isRunning = Boolean(this.callbacks.isTaskRunning?.(taskId));
    const syncResult = isRunning
      ? {
          events: this.store.getEvents(taskId),
          syncedAt: new Date().toISOString(),
          changed: false,
        }
      : this.syncFromDisk(taskId);

    let entry = this.watchedTasks.get(taskId);
    if (!entry) {
      entry = {
        taskId,
        sourcePath: origin.sourcePath,
        clients: new Set<WebSocket>(),
        lastStatSig: getFileStatSig(origin.sourcePath),
      };
      this.watchedTasks.set(taskId, entry);
      this.attachFileMonitors(entry);
    }

    entry.clients.add(client);
    this.clientToTask.set(client, taskId);

    // Send fresh snapshot to the newly subscribing client (and others if changed)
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

  unwatchClient(client: WebSocket): void {
    const taskId = this.clientToTask.get(client);
    if (!taskId) return;
    this.clientToTask.delete(client);

    const entry = this.watchedTasks.get(taskId);
    if (!entry) return;
    entry.clients.delete(client);

    if (entry.clients.size === 0) {
      this.teardownEntry(entry);
      this.watchedTasks.delete(taskId);
    }
  }

  stopTask(taskId: string): void {
    const entry = this.watchedTasks.get(taskId);
    if (!entry) return;
    for (const client of entry.clients) {
      if (this.clientToTask.get(client) === taskId) {
        this.clientToTask.delete(client);
      }
    }
    this.teardownEntry(entry);
    this.watchedTasks.delete(taskId);
  }

  syncOnce(taskId: string): SyncOnceResult {
    const task = this.store.getTask(taskId);
    const sourceAvailable = Boolean(task?.importedFrom?.sourcePath && existsSync(task.importedFrom.sourcePath));
    const watching = this.watchedTasks.has(taskId);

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
  }

  private attachFileMonitors(entry: WatchedTaskEntry): void {
    const attachFsWatch = () => {
      try {
        entry.fsWatcher?.close();
      } catch {
        // ignore
      }
      if (!existsSync(entry.sourcePath)) {
        entry.fsWatcher = undefined;
        return;
      }
      try {
        entry.fsWatcher = watch(entry.sourcePath, { persistent: false }, (eventType) => {
          this.scheduleSync(entry);
          if (eventType === "rename") {
            // Re-attach if tool performed an atomic rename swap
            setTimeout(() => {
              if (this.watchedTasks.get(entry.taskId) === entry) {
                attachFsWatch();
              }
            }, 250);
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

    // Lightweight stat fallback while actively open (handles macOS kqueue edge cases & atomic swaps)
    entry.pollTimer = setInterval(() => {
      if (entry.clients.size === 0) {
        this.teardownEntry(entry);
        this.watchedTasks.delete(entry.taskId);
        return;
      }
      const sig = getFileStatSig(entry.sourcePath);
      if (sig !== entry.lastStatSig) {
        entry.lastStatSig = sig;
        if (!entry.fsWatcher && sig !== "missing") {
          attachFsWatch();
        }
        this.scheduleSync(entry);
      }
    }, this.pollIntervalMs);
    entry.pollTimer.unref?.();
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
      // Do NOT clobber live token-by-token HarnessRunner streaming on an imported session!
      // Once HarnessRunner finishes, server.ts triggers syncOnce(taskId) cleanly.
      if (this.callbacks.isTaskRunning?.(entry.taskId)) {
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
