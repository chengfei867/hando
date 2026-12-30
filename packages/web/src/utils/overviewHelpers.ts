import type { SubagentSummary, TaskWorkspace } from "@hando/protocol";

export interface OverviewQuickResumeItem {
  task: TaskWorkspace;
  isRunning: boolean;
  activeSubagentCount: number;
  totalSubagentCount: number;
  sortTimestamp: string;
}

export function selectOverviewQuickResumeTasks(params: {
  tasks: TaskWorkspace[];
  runningTaskIds: ReadonlySet<string>;
  subagentsByTask: Record<string, SubagentSummary[]>;
  latestTimestampByTask?: Record<string, string>;
  limit?: number;
}): OverviewQuickResumeItem[] {
  const {
    tasks,
    runningTaskIds,
    subagentsByTask,
    latestTimestampByTask,
    limit = 6,
  } = params;

  const effectiveLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 6;
  if (tasks.length === 0 || effectiveLimit === 0) {
    return [];
  }

  const items: OverviewQuickResumeItem[] = tasks.map((task) => {
    const subagents = subagentsByTask[task.id] ?? [];
    let activeSubagentCount = 0;
    for (const sub of subagents) {
      if (sub.status === "running") {
        activeSubagentCount += 1;
      }
    }
    const isRunning = runningTaskIds.has(task.id) || activeSubagentCount > 0;
    const sortTimestamp =
      latestTimestampByTask?.[task.id] || task.updatedAt || task.createdAt || "";

    return {
      task,
      isRunning,
      activeSubagentCount,
      totalSubagentCount: subagents.length,
      sortTimestamp,
    };
  });

  items.sort((a, b) => {
    if (a.isRunning !== b.isRunning) {
      return a.isRunning ? -1 : 1;
    }

    const aPinned = Boolean(a.task.pinned);
    const bPinned = Boolean(b.task.pinned);
    if (aPinned !== bPinned) {
      return aPinned ? -1 : 1;
    }

    const aMs = a.sortTimestamp ? Date.parse(a.sortTimestamp) : Number.NaN;
    const bMs = b.sortTimestamp ? Date.parse(b.sortTimestamp) : Number.NaN;
    const aValid = Number.isFinite(aMs);
    const bValid = Number.isFinite(bMs);

    if (aValid && bValid) {
      if (aMs !== bMs) {
        return bMs - aMs;
      }
    } else if (aValid !== bValid) {
      return aValid ? -1 : 1;
    } else if (a.sortTimestamp !== b.sortTimestamp) {
      return b.sortTimestamp > a.sortTimestamp ? 1 : -1;
    }

    return a.task.id < b.task.id ? -1 : a.task.id > b.task.id ? 1 : 0;
  });

  return items.slice(0, effectiveLimit);
}

export function formatOverviewRelativeTime(
  isoTimestamp: string,
  nowMs: number,
  isZh: boolean,
): string {
  if (!isoTimestamp || typeof isoTimestamp !== "string") {
    return "";
  }
  const trimmed = isoTimestamp.trim();
  if (!trimmed) {
    return "";
  }
  const parsedMs = Date.parse(trimmed);
  if (!Number.isFinite(parsedMs)) {
    return "";
  }

  const refMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const diffMs = Math.max(0, refMs - parsedMs);
  const diffSec = Math.floor(diffMs / 1000);

  if (diffSec < 60) {
    return isZh ? "刚刚" : "just now";
  }

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return isZh ? `${diffMin}m 前` : `${diffMin}m ago`;
  }

  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) {
    return isZh ? `${diffHr}h 前` : `${diffHr}h ago`;
  }

  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) {
    return isZh ? `${diffDay}d 前` : `${diffDay}d ago`;
  }

  const date = new Date(parsedMs);
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${mm}-${dd}`;
}
