import type { SubagentStatus, SubagentSummary, TaskWorkspace } from "@hando/protocol";

export type SubagentStatusFilter = "all" | "running" | "completed" | "abnormal";

export interface SubagentGroupSummary {
  total: number;
  runningCount: number;
  completedCount: number;
  failedCount: number;
  killedCount: number;
  hasRunning: boolean;
  firstRunningId?: string;
  defaultInspectId?: string;
}

export function filterSubagents(
  subagents: readonly SubagentSummary[],
  statusFilter: SubagentStatusFilter,
  query: string,
  isZh: boolean,
): SubagentSummary[] {
  const q = query.trim().toLowerCase();
  if (statusFilter === "all" && !q) {
    return subagents as SubagentSummary[];
  }

  return subagents.filter((sub) => {
    if (statusFilter === "running" && sub.status !== "running") return false;
    if (statusFilter === "completed" && sub.status !== "completed") return false;
    if (
      statusFilter === "abnormal" &&
      sub.status !== "failed" &&
      sub.status !== "killed"
    ) {
      return false;
    }

    if (!q) return true;
    const activity = formatSubagentActivity(sub, isZh).toLowerCase();
    const hay = `${sub.role ?? ""} ${sub.typeName ?? ""} ${sub.currentActivity ?? ""} ${activity} ${sub.model ?? ""} ${sub.id}`.toLowerCase();
    return hay.includes(q);
  });
}

export function hasActiveSubagent(subagents: SubagentSummary[] | undefined): boolean {
  if (!subagents || subagents.length === 0) return false;
  return subagents.some((s) => s.status === "running");
}

export function summarizeSubagents(
  subagents: SubagentSummary[] | undefined,
): SubagentGroupSummary {
  if (!subagents || subagents.length === 0) {
    return {
      total: 0,
      runningCount: 0,
      completedCount: 0,
      failedCount: 0,
      killedCount: 0,
      hasRunning: false,
    };
  }

  let runningCount = 0;
  let completedCount = 0;
  let failedCount = 0;
  let killedCount = 0;
  let firstRunningId: string | undefined;

  for (const sub of subagents) {
    if (sub.status === "running") {
      runningCount += 1;
      if (!firstRunningId) firstRunningId = sub.id;
    } else if (sub.status === "completed") {
      completedCount += 1;
    } else if (sub.status === "failed") {
      failedCount += 1;
    } else if (sub.status === "killed") {
      killedCount += 1;
    }
  }

  return {
    total: subagents.length,
    runningCount,
    completedCount,
    failedCount,
    killedCount,
    hasRunning: runningCount > 0,
    firstRunningId,
    defaultInspectId: firstRunningId ?? subagents[0]?.id,
  };
}

/**
 * Determines whether a session should subscribe to `session_watch` and `/subagents`
 * discovery (covers both imported external CLI transcripts and native Hando sessions
 * that recorded harness session IDs such as `harnessSessions.agy` / `codex` / `claude-code`).
 */
export function shouldWatchTaskSession(task: TaskWorkspace | null | undefined): boolean {
  if (!task) return false;
  if (task.importedFrom?.sourcePath || task.importedFrom?.externalId) {
    return true;
  }
  if (task.harnessSessions) {
    for (const val of Object.values(task.harnessSessions)) {
      if (typeof val === "string" && val.trim().length > 0) {
        return true;
      }
    }
  }
  return false;
}

export function getTaskSessionWatchKey(task: TaskWorkspace | null | undefined): string {
  if (!task || !shouldWatchTaskSession(task)) return "";
  const importedKey = task.importedFrom?.sourcePath || task.importedFrom?.externalId || "";
  const sessionsKey = task.harnessSessions
    ? Object.entries(task.harnessSessions)
        .filter(([, v]) => Boolean(v && v.trim()))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => `${k}:${v}`)
        .join(",")
    : "";
  return `${task.id}::${importedKey}::${sessionsKey}`;
}

export function shallowEqualSubagent(a: SubagentSummary, b: SubagentSummary): boolean {
  return (
    a.id === b.id &&
    a.parentTaskId === b.parentTaskId &&
    a.harnessId === b.harnessId &&
    a.role === b.role &&
    a.typeName === b.typeName &&
    a.prompt === b.prompt &&
    a.status === b.status &&
    a.currentActivity === b.currentActivity &&
    a.stepCount === b.stepCount &&
    a.model === b.model &&
    a.sourcePath === b.sourcePath &&
    a.startedAt === b.startedAt &&
    a.updatedAt === b.updatedAt
  );
}

/**
 * Merges a single updated `SubagentSummary` into an existing list while preserving
 * array reference identity (`===`) when nothing changed.
 */
export function mergeSubagentSummary(
  existing: SubagentSummary[] | undefined,
  incoming: SubagentSummary,
): SubagentSummary[] {
  if (!existing || existing.length === 0) {
    return [incoming];
  }
  const idx = existing.findIndex((s) => s.id === incoming.id);
  if (idx === -1) {
    return [...existing, incoming];
  }
  if (shallowEqualSubagent(existing[idx], incoming)) {
    return existing;
  }
  const next = existing.slice();
  next[idx] = incoming;
  return next;
}

export function formatSubagentStatus(status: SubagentStatus, isZh: boolean): string {
  switch (status) {
    case "running":
      return isZh ? "工作中" : "Running";
    case "completed":
      return isZh ? "已完成" : "Completed";
    case "failed":
      return isZh ? "执行失败" : "Failed";
    case "killed":
      return isZh ? "已终止" : "Stopped";
    default:
      return status;
  }
}

export function formatSubagentActivity(subagent: SubagentSummary, isZh: boolean): string {
  const raw = subagent.currentActivity?.trim();
  if (raw) {
    if (!isZh) {
      if (raw === "正在思考…" || raw === "正在思考下一步…") return "Thinking…";
      if (raw === "已完成") return "Completed";
      if (raw === "执行失败") return "Failed";
      if (raw === "已终止") return "Stopped";
    } else {
      if (raw === "Thinking…" || raw === "Thinking...") return "正在思考下一步…";
      if (raw === "Completed") return "已完成";
    }
    return raw;
  }

  switch (subagent.status) {
    case "running":
      return isZh ? "正在思考与执行工具…" : "Thinking & running tools…";
    case "completed":
      return isZh ? "已完成子任务并汇报结论" : "Subtask completed";
    case "failed":
      return isZh ? "子任务执行异常中断" : "Subtask failed";
    case "killed":
      return isZh ? "子任务已停止" : "Subtask stopped";
    default:
      return "";
  }
}
