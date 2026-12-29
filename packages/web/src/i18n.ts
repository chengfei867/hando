import type {
  HarnessQuotaBucket,
  HarnessQuotaSnapshot,
  HarnessUsageMetric,
  TaskStatus,
} from "@hando/protocol";

export const FALLBACK_HARNESS_LABELS: Record<string, string> = {
  codex: "Codex CLI",
  "claude-code": "Claude Code",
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
