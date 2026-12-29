import type { HarnessId } from "./harness.js";

export const HANDOFF_SCHEMA_VERSION = "handoff/v0.1" as const;

export type HandoffLocale = "zh" | "en";

export interface HandoffKeyFile {
  path: string;
  note?: string;
}

export interface HandoffPacket {
  schemaVersion: typeof HANDOFF_SCHEMA_VERSION;
  id: string;
  createdAt: string;
  source: {
    taskId: string;
    harnessId: HarnessId;
    sessionId?: string;
  };
  target?: {
    harnessId: HarnessId;
  };
  taskBrief: {
    goal: string;
    summary: string;
    decisions: string[];
    deadEnds: string[];
  };
  workspaceSnapshot: {
    repoPath: string;
    worktreePath?: string;
    branch?: string;
    headCommit?: string;
    changedFiles: string[];
    diffStat?: string;
    keyFiles: HandoffKeyFile[];
  };
  openItems: {
    blockers: string[];
    nextSteps: string[];
    handoffNote?: string;
  };
  runtimeHandles: {
    browserCdpUrl?: string;
    browserCurrentUrl?: string;
    devServerUrls: string[];
    mcpServers: string[];
  };
}

function renderList(items: string[], emptyFallback: string): string {
  if (items.length === 0) {
    return emptyFallback;
  }
  return items.map((item) => `- ${item}`).join("\n");
}

export function renderHandoffMarkdown(
  packet: HandoffPacket,
  locale: HandoffLocale = "zh",
): string {
  const isZh = locale === "zh";
  const empty = isZh ? "- （无）" : "- (none)";
  const noneText = isZh ? "（无）" : "(none)";

  const lines: string[] = [
    isZh
      ? `# 跨 Agent 交接包 (${packet.schemaVersion})`
      : `# Handoff Packet (${packet.schemaVersion})`,
    "",
    `- **${isZh ? "交接包 ID" : "Packet ID"}**: \`${packet.id}\``,
    `- **${isZh ? "生成时间" : "Created At"}**: ${packet.createdAt}`,
    `- **${isZh ? "来源 Harness" : "Source"}**: \`${packet.source.harnessId}\` (${isZh ? "任务" : "task"} \`${packet.source.taskId}\`)`,
  ];

  if (packet.target) {
    lines.push(
      `- **${isZh ? "接收 Harness" : "Target Harness"}**: \`${packet.target.harnessId}\``,
    );
  }

  lines.push(
    "",
    isZh ? "## 1. 任务摘要" : "## 1. Task Brief",
    `**${isZh ? "核心目标" : "Goal"}**: ${packet.taskBrief.goal}`,
    "",
    `**${isZh ? "当前进展" : "Progress Summary"}**: ${packet.taskBrief.summary}`,
    "",
    isZh ? "### 已确认决策" : "### Confirmed Decisions",
    renderList(packet.taskBrief.decisions, empty),
    "",
    isZh ? "### 已排除路线 / 避坑记录" : "### Dead Ends / Avoid Repeating",
    renderList(packet.taskBrief.deadEnds, empty),
    "",
    isZh ? "## 2. 工作区现场快照" : "## 2. Workspace Snapshot",
    `- **${isZh ? "仓库路径" : "Repository"}**: \`${packet.workspaceSnapshot.repoPath}\``,
  );

  if (packet.workspaceSnapshot.worktreePath) {
    lines.push(`- **Worktree**: \`${packet.workspaceSnapshot.worktreePath}\``);
  }
  if (packet.workspaceSnapshot.branch) {
    lines.push(`- **${isZh ? "当前分支" : "Branch"}**: \`${packet.workspaceSnapshot.branch}\``);
  }
  if (packet.workspaceSnapshot.headCommit) {
    lines.push(`- **HEAD**: \`${packet.workspaceSnapshot.headCommit}\``);
  }

  lines.push(
    "",
    isZh ? "### 变更文件" : "### Changed Files",
    renderList(
      packet.workspaceSnapshot.changedFiles.map((f) => `\`${f}\``),
      empty,
    ),
  );

  if (packet.workspaceSnapshot.diffStat) {
    lines.push(
      "",
      isZh ? "### Diff 统计" : "### Diff Stat",
      "```text",
      packet.workspaceSnapshot.diffStat.trim(),
      "```",
    );
  }

  if (packet.workspaceSnapshot.keyFiles.length > 0) {
    lines.push(
      "",
      isZh ? "### 关键文件索引" : "### Key File Pointers",
      ...packet.workspaceSnapshot.keyFiles.map((file) =>
        file.note ? `- \`${file.path}\` — ${file.note}` : `- \`${file.path}\``,
      ),
    );
  }

  lines.push(
    "",
    isZh ? "## 3. 待办与接力说明" : "## 3. Open Items & Next Steps",
    isZh ? "### 当前卡点" : "### Blockers",
    renderList(packet.openItems.blockers, empty),
    "",
    isZh ? "### 下一步计划" : "### Next Steps",
    renderList(packet.openItems.nextSteps, empty),
  );

  if (packet.openItems.handoffNote) {
    lines.push(
      "",
      isZh ? "### 用户交接指令" : "### User Handoff Instruction",
      `> ${packet.openItems.handoffNote}`,
    );
  }

  lines.push("", isZh ? "## 4. 共享运行现场" : "## 4. Shared Runtime Handles");
  if (packet.runtimeHandles.browserCdpUrl) {
    lines.push(
      `- **${isZh ? "共享浏览器 CDP" : "Shared Browser CDP"}**: \`${packet.runtimeHandles.browserCdpUrl}\``,
    );
  }
  if (packet.runtimeHandles.browserCurrentUrl) {
    lines.push(
      `- **${isZh ? "当前页面地址" : "Browser Current URL"}**: ${packet.runtimeHandles.browserCurrentUrl}`,
    );
  }
  lines.push(
    `- **${isZh ? "本地开发服务" : "Dev Servers"}**: ${packet.runtimeHandles.devServerUrls.length > 0 ? packet.runtimeHandles.devServerUrls.join(", ") : noneText}`,
    `- **${isZh ? "共享 MCP 服务" : "Shared MCP Servers"}**: ${packet.runtimeHandles.mcpServers.length > 0 ? packet.runtimeHandles.mcpServers.join(", ") : noneText}`,
  );

  return lines.join("\n");
}
