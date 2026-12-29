import type { HarnessId } from "./harness.js";

export const HANDOFF_SCHEMA_VERSION = "handoff/v0.1" as const;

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

function renderList(items: string[], emptyFallback = "- (none)"): string {
  if (items.length === 0) {
    return emptyFallback;
  }
  return items.map((item) => `- ${item}`).join("\n");
}

export function renderHandoffMarkdown(packet: HandoffPacket): string {
  const lines: string[] = [
    `# Handoff Packet (${packet.schemaVersion})`,
    "",
    `- **Packet ID**: \`${packet.id}\``,
    `- **Created At**: ${packet.createdAt}`,
    `- **Source**: \`${packet.source.harnessId}\` (task \`${packet.source.taskId}\`)`,
  ];

  if (packet.target) {
    lines.push(`- **Target Harness**: \`${packet.target.harnessId}\``);
  }

  lines.push(
    "",
    "## 1. Task Brief",
    `**Goal**: ${packet.taskBrief.goal}`,
    "",
    `**Progress Summary**: ${packet.taskBrief.summary}`,
    "",
    "### Confirmed Decisions",
    renderList(packet.taskBrief.decisions),
    "",
    "### Dead Ends / Avoid Repeating",
    renderList(packet.taskBrief.deadEnds),
    "",
    "## 2. Workspace Snapshot",
    `- **Repository**: \`${packet.workspaceSnapshot.repoPath}\``,
  );

  if (packet.workspaceSnapshot.worktreePath) {
    lines.push(`- **Worktree**: \`${packet.workspaceSnapshot.worktreePath}\``);
  }
  if (packet.workspaceSnapshot.branch) {
    lines.push(`- **Branch**: \`${packet.workspaceSnapshot.branch}\``);
  }
  if (packet.workspaceSnapshot.headCommit) {
    lines.push(`- **HEAD**: \`${packet.workspaceSnapshot.headCommit}\``);
  }

  lines.push(
    "",
    "### Changed Files",
    renderList(packet.workspaceSnapshot.changedFiles.map((f) => `\`${f}\``)),
  );

  if (packet.workspaceSnapshot.diffStat) {
    lines.push("", "### Diff Stat", "```text", packet.workspaceSnapshot.diffStat.trim(), "```");
  }

  if (packet.workspaceSnapshot.keyFiles.length > 0) {
    lines.push(
      "",
      "### Key File Pointers",
      ...packet.workspaceSnapshot.keyFiles.map((file) =>
        file.note ? `- \`${file.path}\` — ${file.note}` : `- \`${file.path}\``,
      ),
    );
  }

  lines.push(
    "",
    "## 3. Open Items & Next Steps",
    "### Blockers",
    renderList(packet.openItems.blockers),
    "",
    "### Next Steps",
    renderList(packet.openItems.nextSteps),
  );

  if (packet.openItems.handoffNote) {
    lines.push("", "### User Handoff Instruction", `> ${packet.openItems.handoffNote}`);
  }

  lines.push("", "## 4. Shared Runtime Handles");
  if (packet.runtimeHandles.browserCdpUrl) {
    lines.push(`- **Shared Browser CDP**: \`${packet.runtimeHandles.browserCdpUrl}\``);
  }
  if (packet.runtimeHandles.browserCurrentUrl) {
    lines.push(`- **Browser Current URL**: ${packet.runtimeHandles.browserCurrentUrl}`);
  }
  lines.push(
    `- **Dev Servers**: ${packet.runtimeHandles.devServerUrls.length > 0 ? packet.runtimeHandles.devServerUrls.join(", ") : "(none)"}`,
    `- **Shared MCP Servers**: ${packet.runtimeHandles.mcpServers.length > 0 ? packet.runtimeHandles.mcpServers.join(", ") : "(none)"}`,
  );

  return lines.join("\n");
}
