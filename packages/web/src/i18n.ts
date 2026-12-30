import type {
  HarnessQuotaBucket,
  HarnessQuotaSnapshot,
  HarnessUsageMetric,
  TaskStatus,
} from "@hando/protocol";

export {
  isEditableElement,
  isImeComposing,
  isMacPlatform,
  type ImeKeyEventLike,
} from "./utils/keyboardHelpers.js";

export const FALLBACK_HARNESS_LABELS: Record<string, string> = {
  codex: "Codex CLI",
  "claude-code": "Claude Code",
  ducc: "Ducc",
  agy: "Antigravity",
  dsh: "DeepSeek Harness",
  opencode: "OpenCode",
  custom: "Custom Agent",
};

const EXACT_LABEL_EN: Record<string, string> = {
  "5 小时剩余": "5h Remaining",
  每周剩余: "Weekly Remaining",
  每日剩余: "Daily Remaining",
  主窗口剩余: "Primary Window",
  周期剩余: "Secondary Window",
  今日用量: "Today",
  "近 7 日": "Last 7 Days",
  最近上下文: "Latest Context",
  今日暂无调用: "No calls today",
  "API / 代理模式": "API / Proxy",
  本地用量统计: "Local Usage",
};

function localizeQuotaLabel(text: string): string {
  const trimmed = text.trim();
  return EXACT_LABEL_EN[trimmed] ?? text;
}

function localizeMetricSublabel(sublabel: string | undefined): string | undefined {
  if (!sublabel) return sublabel;
  const trimmed = sublabel.trim();
  if (EXACT_LABEL_EN[trimmed]) return EXACT_LABEL_EN[trimmed];

  const outCacheMatch = trimmed.match(/^输出\s+(.+?)\s*·\s*缓存\s+(.+)$/);
  if (outCacheMatch) {
    return `Out ${outCacheMatch[1]} · Cache ${outCacheMatch[2]}`;
  }

  const sessionsMatch = trimmed.match(/^(\d+)\s*个活跃会话$/);
  if (sessionsMatch) {
    const n = Number(sessionsMatch[1]);
    return `${sessionsMatch[1]} active ${n === 1 ? "session" : "sessions"}`;
  }

  const turnsMatch = trimmed.match(/^(\d+)\s*次模型回复$/);
  if (turnsMatch) {
    const n = Number(turnsMatch[1]);
    return `${turnsMatch[1]} model ${n === 1 ? "turn" : "turns"}`;
  }

  const pctMatch = trimmed.match(/^占比\s*(\d+(?:\.\d+)?%)$/);
  if (pctMatch) {
    return `${pctMatch[1]} used`;
  }

  return sublabel;
}

function localizeQuotaSummary(summary: string | undefined): string | undefined {
  if (!summary) return summary;
  const trimmed = summary.trim();
  if (EXACT_LABEL_EN[trimmed]) return EXACT_LABEL_EN[trimmed];

  const todayTokMatch = trimmed.match(/^今日\s+(.+?)\s*tok$/i);
  if (todayTokMatch) {
    return `Today ${todayTokMatch[1]} tok`;
  }

  const leftOnlyMatch = trimmed.match(/^剩余\s*(\d+(?:\.\d+)?%)$/);
  if (leftOnlyMatch) {
    return `${leftOnlyMatch[1]} left`;
  }

  return trimmed
    .replace(/周\s*(\d+(?:\.\d+)?%)/g, "Wk $1")
    .replace(/每日\s*(\d+(?:\.\d+)?%)/g, "Daily $1")
    .replace(/剩余\s*(\d+(?:\.\d+)?%)/g, "$1 left")
    .replace(/今日\s+([^\s·]+)\s*tok/gi, "Today $1 tok");
}

function localizeQuotaNote(note: string | undefined): string | undefined {
  if (!note) return note;
  const trimmed = note.trim();

  if (trimmed.includes("Codex") && trimmed.includes("未返回")) {
    return "Percentage quota is unavailable for API/proxy accounts; showing real local token usage.";
  }
  if (trimmed.includes("Claude Code") && trimmed.includes("未开放")) {
    return "Claude Code CLI does not expose a percentage quota API; showing real 7-day local token usage.";
  }
  if (trimmed.includes("Antigravity") && trimmed.includes("请确认已登录")) {
    return "Unable to retrieve Antigravity quota (please make sure you are signed in).";
  }
  if (trimmed.includes("未检测到") && trimmed.includes("可执行文件")) {
    return "Antigravity CLI binary was not detected on PATH.";
  }
  if (trimmed.includes("查询额度超时或失败") || trimmed.includes("超时或失败")) {
    return "Quota check timed out or failed.";
  }

  return note;
}

export function localizeQuotaSnapshot(
  snap: HarnessQuotaSnapshot | undefined,
  isZh: boolean,
): HarnessQuotaSnapshot | undefined {
  if (!snap) return undefined;
  if (isZh) {
    // Also scrub internal binary shorthand in Chinese note if present
    if (snap.note && snap.note.includes("agy / duagy")) {
      return {
        ...snap,
        note: snap.note.replace("agy / duagy", "Antigravity CLI"),
      };
    }
    return snap;
  }

  const buckets: HarnessQuotaBucket[] = snap.buckets.map((b) => ({
    ...b,
    label: localizeQuotaLabel(b.label),
  }));

  const metrics: HarnessUsageMetric[] = snap.metrics.map((m) => ({
    ...m,
    label: localizeQuotaLabel(m.label),
    sublabel: localizeMetricSublabel(m.sublabel),
  }));

  return {
    ...snap,
    summary: localizeQuotaSummary(snap.summary),
    planLabel: snap.planLabel ? localizeQuotaLabel(snap.planLabel) : undefined,
    buckets,
    metrics,
    note: localizeQuotaNote(snap.note),
  };
}

export function formatTaskStatus(status: TaskStatus, isZh: boolean): string {
  switch (status) {
    case "idle":
      return isZh ? "空闲" : "Idle";
    case "running":
      return isZh ? "运行中" : "Running";
    case "waiting_approval":
      return isZh ? "待审批" : "Awaiting Approval";
    case "blocked":
      return isZh ? "已阻塞" : "Blocked";
    case "completed":
      return isZh ? "已完成" : "Completed";
    case "failed":
      return isZh ? "执行失败" : "Failed";
    default:
      return status;
  }
}

export function localizeQuickRootLabel(label: string, isZh: boolean): string {
  if (isZh) return label;
  const trimmed = label.trim();
  if (trimmed === "当前工作区") return "Current Workspace";
  if (trimmed === "主目录 (~)") return "Home (~)";
  return label;
}

const EXACT_SYSTEM_NOTICE_EN: Record<string, string> = {
  "已手动停止当前 Agent 执行。": "Agent execution stopped manually.",
  "已手动停止当前 Agent 执行": "Agent execution stopped manually.",
  "已打断上一轮执行，正在立即处理你补充的新指令…":
    "Interrupted previous turn — processing your new follow-up instruction immediately…",
  "已打断上一轮并立即执行新指令…":
    "Interrupted previous turn and executing new instruction immediately…",
  "已创建独立 Git Worktree 隔离工作区…": "Created isolated Git Worktree workspace…",
  "原生会话已结束。": "Native session ended.",
  "原生会话已结束…": "Native session ended…",
  "子 Agent 执行遇到异常错误": "Subagent encountered an execution error",
  "子 Agent 启动超时未响应": "Subagent timed out during startup",
  "子 Agent 超时未完成": "Subagent timed out before completion",
  已被主控会话终止: "Terminated by parent session",
  "子 Agent 执行中断": "Subagent execution interrupted",
  子任务执行失败: "Subtask execution failed",
  执行返回错误结果: "Execution returned an error result",
};

/**
 * Translates Codex / cross-harness subagent delegation system prefixes
 * (such as `[NEW_TASK] 父会话委派子任务 (/root/worker_1)` or `[FINAL_ANSWER] ...`)
 * into clean English when `!isZh`, while preserving user/agent payload text verbatim.
 */
export function localizeDelegationPrefix(content: string, isZh: boolean): string {
  if (isZh || !content) return content;
  if (!content.includes("[") && !/父会话|主会话|委派子任务|子任务/.test(content)) {
    return content;
  }

  return content
    .replace(
      /^(\s*\[[A-Z0-9_:-]+\]\s*)(?:父会话委派子任务|主会话委派子任务|父会话派发子任务|委派子任务)(?=\s|\(|（|[:：]|$)/gm,
      "$1Delegated subagent task",
    )
    .replace(
      /^(\s*\[FINAL_ANSWER\]\s*)(?:子\s*Agent\s*|子任务)?(?:已完成并)?(?:向[主父]会话)?(?:回传|汇报)(?:最终)?(?:结果|结论)(?=\s|\(|（|[:：]|$)/gm,
      "$1Subagent final answer",
    )
    .replace(
      /^(\s*\[(?:FOLLOW_UP|TASK_UPDATE|UPDATE|MESSAGE)\]\s*)(?:父会话|主会话)(?:补充指令|追问子任务|发送消息)(?=\s|\(|（|[:：]|$)/gm,
      "$1Delegated follow-up instruction",
    );
}

function normalizeNoticeErrorTail(detail: string): string {
  return detail
    .trim()
    .replace(/^退出码\s*(-?\d+)$/, "exit code $1")
    .replace(/（退出码\s*(-?\d+)）/g, " (exit code $1)")
    .replace(/^执行返回错误结果$/, "execution returned an error result");
}

/**
 * Translates known backend Chinese `system_notice` strings into idiomatic English when `!isZh`.
 */
export function localizeSystemNotice(content: string, isZh: boolean): string {
  if (isZh || !content) return content;
  const trimmed = content.trim();
  if (!trimmed) return content;

  const exact = EXACT_SYSTEM_NOTICE_EN[trimmed];
  if (exact) return exact;

  const worktreeMatch = trimmed.match(
    /^已创建独立\s*Git\s*Worktree\s*隔离工作区(?:[（(]分支\s*(.+?)[）)])?[。….]?$/i,
  );
  if (worktreeMatch) {
    return worktreeMatch[1]
      ? `Created isolated Git Worktree workspace (branch ${worktreeMatch[1].trim()})`
      : "Created isolated Git Worktree workspace";
  }

  const interruptMatch = trimmed.match(/^已打断上一轮(?:执行)?[，,、\s]*(.*)$/);
  if (interruptMatch) {
    return "Interrupted previous turn and executing new instruction immediately…";
  }

  const manualStopMatch = trimmed.match(/^已手动停止当前\s*Agent\s*执行[。.]?$/i);
  if (manualStopMatch) {
    return "Agent execution stopped manually.";
  }

  const nativeEndedMatch = trimmed.match(
    /^原生会话已结束(?:[（(]退出码\s*(.+?)[）)]|[：:\s—-]+(.+?))?[。….]?$/,
  );
  if (nativeEndedMatch) {
    if (nativeEndedMatch[1]) {
      return `Native session ended (exit code ${nativeEndedMatch[1].trim()}).`;
    }
    if (nativeEndedMatch[2]) {
      return `Native session ended: ${normalizeNoticeErrorTail(nativeEndedMatch[2])}`;
    }
    return "Native session ended.";
  }

  const missingBinaryMatch = trimmed.match(
    /^本机未检测到\s+(.+?)[（(]期望命令[：:]\s*(.+?)[）)][。.]?\s*请安装后刷新探测.*$/,
  );
  if (missingBinaryMatch) {
    return `${missingBinaryMatch[1].trim()} was not detected on this machine (expected command: ${missingBinaryMatch[2].trim()}). Install it and rescan, or switch to an installed harness.`;
  }

  const tuiOnlyMatch = trimmed.match(
    /^(.+?)\s*为交互式\s*TUI\s*Harness[，,].*$/,
  );
  if (tuiOnlyMatch) {
    return `${tuiOnlyMatch[1].trim()} is an interactive TUI harness. Open the Terminal tab on the right to start a native session; your prompt has been recorded in the timeline for handoffs.`;
  }

  const exitedAbnormalMatch = trimmed.match(
    /^(.+?)\s*执行结束[（(]异常[）)][：:]\s*([\s\S]+)$/,
  );
  if (exitedAbnormalMatch) {
    return `${exitedAbnormalMatch[1].trim()} exited with error: ${normalizeNoticeErrorTail(exitedAbnormalMatch[2])}`;
  }

  const execErrMatch = trimmed.match(/^(.+?)\s*执行出错[：:]\s*([\s\S]+)$/);
  if (execErrMatch) {
    return `${execErrMatch[1].trim()} execution error: ${normalizeNoticeErrorTail(execErrMatch[2])}`;
  }

  const forkFromTaskMatch = trimmed.match(
    /^基于会话「(.+?)」创建分叉对比\s*(.+?)[（(]分支\s*(.+?)[）)]$/,
  );
  if (forkFromTaskMatch) {
    return `Created Fork Compare ${forkFromTaskMatch[2].trim()} from session "${forkFromTaskMatch[1]}" (branch ${forkFromTaskMatch[3].trim()})`;
  }

  const forkCleanMatch = trimmed.match(
    /^空白上下文分叉对比\s*(.+?)[（(]分支\s*(.+?)[）)]$/,
  );
  if (forkCleanMatch) {
    return `Clean-slate Fork Compare ${forkCleanMatch[1].trim()} (branch ${forkCleanMatch[2].trim()})`;
  }

  return localizeDelegationPrefix(content, false);
}
