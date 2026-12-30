import type {
  SubagentStatus,
  SubagentSummary,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";

/**
 * Filters a task's subagent list down to ONLY subagents belonging to the CURRENT conversation turn
 * (i.e. spawned/active at or after the latest `user_message` event, plus any actively `running` subagents),
 * so completed subagents from previous turns never accumulate forever in the UI.
 */
export function selectCurrentTurnSubagents(
  subagents: readonly SubagentSummary[] | undefined,
  events: readonly UnifiedEvent[] | undefined,
): SubagentSummary[] {
  if (!subagents || subagents.length === 0) {
    return [];
  }

  if (!events || events.length === 0) {
    return subagents as SubagentSummary[];
  }

  let lastUserTimestamp: string | undefined;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i]?.type === "user_message") {
      lastUserTimestamp = events[i].timestamp;
      break;
    }
  }

  if (!lastUserTimestamp) {
    return subagents as SubagentSummary[];
  }

  const turnStartMs = Date.parse(lastUserTimestamp);
  if (!Number.isFinite(turnStartMs)) {
    return subagents as SubagentSummary[];
  }

  return subagents.filter((sub) => {
    if (sub.status === "running") return true;
    const startMs = sub.startedAt ? Date.parse(sub.startedAt) || 0 : 0;
    const updateMs = sub.updatedAt ? Date.parse(sub.updatedAt) || 0 : 0;
    const effectiveMs = Math.max(startMs, updateMs);
    return effectiveMs >= turnStartMs - 1500;
  });
}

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

export function getDefaultInspectSubagent(
  subagents: readonly SubagentSummary[] | undefined,
): SubagentSummary | undefined {
  if (!subagents || subagents.length === 0) return undefined;
  return subagents.find((s) => s.status === "running") ?? subagents[0];
}

/**
 * Rebinds an open subagent inspector target ID when a temporary placeholder ID
 * (such as `pending_4_0` or `codex_sub_1_role`) is promoted to its real transcript UUID.
 */
export function rebindPromotedSubagentId(
  prevList: readonly SubagentSummary[],
  nextList: readonly SubagentSummary[],
  currentSubagentId: string,
): string | null {
  if (!currentSubagentId) {
    return getDefaultInspectSubagent(nextList)?.id ?? null;
  }
  if (nextList.length === 0) {
    return null;
  }
  if (nextList.some((s) => s.id === currentSubagentId)) {
    return currentSubagentId;
  }

  const prevIds = new Set(prevList.map((s) => s.id));
  const newlyAppeared = nextList.filter((s) => !prevIds.has(s.id));
  const prev = prevList.find((s) => s.id === currentSubagentId);

  if (prev && newlyAppeared.length > 0) {
    const prevRole = prev.role?.trim().toLowerCase() || "";
    const prevType = prev.typeName?.trim().toLowerCase() || "";
    const prevPrompt = prev.prompt?.trim() || "";

    if (prevRole) {
      const roleMatches = newlyAppeared.filter(
        (s) => (s.role?.trim().toLowerCase() || "") === prevRole,
      );
      if (roleMatches.length === 1) {
        return roleMatches[0].id;
      }
      if (roleMatches.length > 1) {
        if (prevPrompt) {
          const promptMatch = roleMatches.find((s) => (s.prompt?.trim() || "") === prevPrompt);
          if (promptMatch) return promptMatch.id;
        }
        if (prevType) {
          const typeMatch = roleMatches.find(
            (s) => (s.typeName?.trim().toLowerCase() || "") === prevType,
          );
          if (typeMatch) return typeMatch.id;
        }
        return roleMatches[0].id;
      }
    }

    if (prevType) {
      const typeMatch = newlyAppeared.find(
        (s) => (s.typeName?.trim().toLowerCase() || "") === prevType,
      );
      if (typeMatch) {
        return typeMatch.id;
      }
    }

    if (prevPrompt) {
      const promptMatch = newlyAppeared.find((s) => (s.prompt?.trim() || "") === prevPrompt);
      if (promptMatch) {
        return promptMatch.id;
      }
    }

    if (newlyAppeared.length === 1 && prevList.length === nextList.length) {
      return newlyAppeared[0].id;
    }
  }

  if (prev?.role) {
    const prevRole = prev.role.trim().toLowerCase();
    const sameRoleInNext = nextList.find(
      (s) => (s.role?.trim().toLowerCase() || "") === prevRole,
    );
    if (sameRoleInNext) {
      return sameRoleInNext.id;
    }
  }

  return getDefaultInspectSubagent(nextList)?.id ?? null;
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

const SUBAGENT_ACTIVITY_EXACT_EN: Record<string, string> = {
  "正在思考…": "Thinking…",
  "正在思考...": "Thinking…",
  "正在思考下一步…": "Thinking…",
  "正在思考下一步...": "Thinking…",
  "思考中…": "Thinking…",
  已完成: "Completed",
  已完成任务: "Task completed",
  已完成并向主会话回传结果: "Completed and reported results to main session",
  "子 Agent 执行遇到异常错误": "Subagent encountered an execution error",
  "子 Agent 启动超时未响应": "Subagent timed out during startup",
  "子 Agent 超时未完成": "Subagent timed out before completion",
  已被主控会话终止: "Terminated by parent session",
  "正在启动子 Agent…": "Starting subagent…",
  "正在启动子 Agent...": "Starting subagent…",
  已完成子任务: "Subtask completed",
  "子 Agent 执行中断": "Subagent execution interrupted",
  "已派发子 Agent 任务…": "Dispatched subagent task…",
  "已派发子 Agent 任务...": "Dispatched subagent task…",
  已完成派发: "Task dispatched",
  子任务执行失败: "Subtask execution failed",
  "正在执行子任务…": "Running subtask…",
  "正在执行子任务...": "Running subtask…",
  "正在思考与执行工具…": "Thinking & running tools…",
  已完成子任务并汇报结论: "Subtask completed",
  子任务执行异常中断: "Subtask failed",
  子任务已停止: "Subtask stopped",
  执行失败: "Failed",
  已终止: "Stopped",
};

const SUBAGENT_ACTIVITY_PREFIX_EN: Array<[RegExp, (rest: string) => string]> = [
  [
    /^已派发子\s*Agent\s*任务(?:[：:\s—-]+(.*))?$/i,
    (rest) => {
      const clean = rest.replace(/^[.…\s]+/, "").trim();
      return clean ? `Dispatched subagent task: ${clean}` : "Dispatched subagent task…";
    },
  ],
  [
    /^正在启动子\s*Agent(?:[：:\s—-]+(.*))?$/i,
    (rest) => {
      const clean = rest.replace(/^[.…\s]+/, "").trim();
      return clean ? `Starting subagent: ${clean}` : "Starting subagent…";
    },
  ],
  [
    /^正在执行子任务(?:[：:\s—-]+(.*))?$/i,
    (rest) => {
      const clean = rest.replace(/^[.…\s]+/, "").trim();
      return clean ? `Running subtask: ${clean}` : "Running subtask…";
    },
  ],
  [
    /^调用工具(?:[：:\s—-]+(.*))?$/,
    (rest) => (rest.trim() ? `Calling tool: ${rest.trim()}` : "Calling tool…"),
  ],
  [
    /^执行命令(?:[：:\s—-]+(.*))?$/,
    (rest) => (rest.trim() ? `Running command: ${rest.trim()}` : "Running command…"),
  ],
  [
    /^读取文件(?:[：:\s—-]+(.*))?$/,
    (rest) => (rest.trim() ? `Reading file: ${rest.trim()}` : "Reading file…"),
  ],
  [
    /^编辑文件(?:[：:\s—-]+(.*))?$/,
    (rest) => (rest.trim() ? `Editing file: ${rest.trim()}` : "Editing file…"),
  ],
  [
    /^写入文件(?:[：:\s—-]+(.*))?$/,
    (rest) => (rest.trim() ? `Writing file: ${rest.trim()}` : "Writing file…"),
  ],
  [
    /^搜索(?:代码|文件)?(?:[：:\s—-]+(.*))?$/,
    (rest) => (rest.trim() ? `Searching: ${rest.trim()}` : "Searching…"),
  ],
];

export function localizeSubagentActivityText(rawText: string, isZh: boolean): string {
  const raw = rawText.trim();
  if (!raw) return rawText;

  if (!isZh) {
    const exact = SUBAGENT_ACTIVITY_EXACT_EN[raw];
    if (exact) return exact;

    for (const [pattern, formatter] of SUBAGENT_ACTIVITY_PREFIX_EN) {
      const m = raw.match(pattern);
      if (m) {
        return formatter(m[1] ?? "");
      }
    }
    return raw;
  }

  if (raw === "Thinking…" || raw === "Thinking...") return "正在思考下一步…";
  if (raw === "Completed" || raw === "Task completed") return "已完成";
  if (raw === "Failed") return "执行失败";
  if (raw === "Stopped") return "已终止";
  return raw;
}

export function formatSubagentActivity(subagent: SubagentSummary, isZh: boolean): string {
  const raw = subagent.currentActivity?.trim();
  if (raw) {
    return localizeSubagentActivityText(raw, isZh);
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

/**
 * Formats subagent execution duration from `startedAt` to `updatedAt` (e.g. `<1s`, `14s`, `2m 18s`).
 */
export function formatSubagentDuration(
  startedAt?: string,
  updatedAt?: string,
): string | null {
  if (!startedAt || !updatedAt) return null;
  const startMs = Date.parse(startedAt);
  const endMs = Date.parse(updatedAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) {
    return null;
  }
  const diffSec = Math.round((endMs - startMs) / 1000);
  if (diffSec <= 0) return "<1s";
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) {
    return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}
