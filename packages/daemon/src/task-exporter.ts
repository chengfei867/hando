import type {
  ForkCompareGroup,
  HandoffLocale,
  PlanStepItem,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";

export interface TaskArchivePayload {
  exportedAt: string;
  task: TaskWorkspace;
  events: UnifiedEvent[];
  forkGroup: ForkCompareGroup | null;
}

function escapeDetailsBodyText(raw: string): string {
  return raw
    .replace(/<(\/?)details\b([^>]*)>/gi, "&lt;$1details$2&gt;")
    .replace(/<\/details/gi, "&lt;/details");
}

export function renderTaskArchiveMarkdown(
  payload: TaskArchivePayload,
  locale: HandoffLocale = "zh",
): string {
  const { task, events, forkGroup, exportedAt } = payload;
  const isZh = locale === "zh";
  const emptyItem = isZh ? "- （无）" : "- (none)";

  let latestSteps: PlanStepItem[] | undefined;
  for (const evt of events) {
    if (evt.type === "plan_steps" && evt.steps.length > 0) {
      latestSteps = evt.steps;
    }
  }

  const lines: string[] = [
    `# ${task.title}`,
    "",
    `- **${isZh ? "任务 ID" : "Task ID"}**: \`${task.id}\``,
    `- **${isZh ? "当前 Harness" : "Active Harness"}**: \`${task.activeHarnessId}\``,
    `- **${isZh ? "状态" : "Status"}**: \`${task.status}\``,
    `- **${isZh ? "仓库路径" : "Repository"}**: \`${task.repoPath}\``,
  ];

  if (task.worktreePath) {
    lines.push(`- **Worktree**: \`${task.worktreePath}\``);
  }
  if (task.branch) {
    lines.push(`- **${isZh ? "分支" : "Branch"}**: \`${task.branch}\``);
  }
  if (forkGroup) {
    const winnerBadge =
      forkGroup.winnerTaskId === task.id
        ? isZh
          ? "（已采纳胜出方案）"
          : " (Selected Winner)"
        : "";
    lines.push(`- **${isZh ? "分叉对比组" : "Fork Compare Group"}**: \`${forkGroup.id}\`${winnerBadge}`);
  }
  lines.push(
    `- **${isZh ? "创建时间" : "Created At"}**: ${task.createdAt}`,
    `- **${isZh ? "导出时间" : "Exported At"}**: ${exportedAt}`,
    "",
    isZh ? "## 已确认决策" : "## Confirmed Decisions",
    ...(task.decisions.length > 0 ? task.decisions.map((d) => `- ${d}`) : [emptyItem]),
    "",
    isZh ? "## 已排除路线 / 避坑记录" : "## Dead Ends & Pitfalls",
    ...(task.deadEnds.length > 0 ? task.deadEnds.map((d) => `- ${d}`) : [emptyItem]),
    "",
    isZh ? "## 最新步骤清单" : "## Latest Plan Steps",
    ...(latestSteps && latestSteps.length > 0
      ? latestSteps.map(
          (step) => `- [${step.status === "done" ? "x" : " "}] \`${step.status}\` ${step.title}`,
        )
      : [emptyItem]),
    "",
    isZh ? "## 完整对话时间线" : "## Conversation Timeline",
    "",
  );

  type ToolTraceEntry =
    | { kind: "call"; toolName: string; summary: string }
    | { kind: "result"; toolName: string; ok: boolean; summary: string };

  let pendingTools: ToolTraceEntry[] = [];
  let turnNumber = 0;

  const flushPendingTools = () => {
    if (pendingTools.length === 0) return;
    const callCounts = new Map<string, number>();
    let callTotal = 0;
    for (const entry of pendingTools) {
      if (entry.kind === "call") {
        callTotal++;
        callCounts.set(entry.toolName, (callCounts.get(entry.toolName) ?? 0) + 1);
      }
    }
    const effectiveCount = callTotal > 0 ? callTotal : pendingTools.length;
    const countSummary = Array.from(callCounts.entries())
      .map(([name, cnt]) => (cnt > 1 ? `${name} ×${cnt}` : name))
      .join(isZh ? "、" : ", ");
    const summaryLabel = isZh
      ? `工具调用（共 ${effectiveCount} 次${countSummary ? `：${countSummary}` : ""}）`
      : `Tool Calls (${effectiveCount}${countSummary ? `: ${countSummary}` : ""})`;

    lines.push("<details>", `<summary>${summaryLabel}</summary>`, "");
    for (const entry of pendingTools) {
      const safeToolName = escapeDetailsBodyText(entry.toolName);
      const safeSummary = entry.summary
        ? escapeDetailsBodyText(entry.summary.replace(/\r?\n/g, " "))
        : "";
      if (entry.kind === "call") {
        lines.push(`- **CALL** \`${safeToolName}\`${safeSummary ? ` — ${safeSummary}` : ""}`);
      } else {
        const badge = entry.ok ? "OK" : "ERR";
        lines.push(
          `- **RESULT [${badge}]** \`${safeToolName}\`${safeSummary ? ` — ${safeSummary}` : ""}`,
        );
      }
    }
    lines.push("", "</details>", "");
    pendingTools = [];
  };

  if (events.length === 0) {
    lines.push(isZh ? "_（暂无对话记录）_" : "_(No conversation events yet)_", "");
    return lines.join("\n");
  }

  for (const evt of events) {
    if (evt.type === "tool_call") {
      pendingTools.push({
        kind: "call",
        toolName: evt.toolName,
        summary: evt.inputSummary,
      });
      continue;
    }

    if (evt.type === "tool_result") {
      pendingTools.push({
        kind: "result",
        toolName: evt.toolName,
        ok: evt.ok,
        summary: evt.outputSummary,
      });
      continue;
    }

    if (evt.type === "plan_steps") {
      continue;
    }

    if (evt.type === "assistant_message" && !evt.content.trim() && !evt.thinking?.trim()) {
      continue;
    }

    flushPendingTools();

    if (evt.type === "user_message") {
      turnNumber++;
      const handoffTag = evt.isHandoffPayload
        ? isZh
          ? " · `[交接上下文]`"
          : " · `[Handoff Context]`"
        : "";
      lines.push(
        isZh
          ? `### [第 ${turnNumber} 轮] 用户 · ${evt.timestamp}${handoffTag}`
          : `### [Turn ${turnNumber}] User · ${evt.timestamp}${handoffTag}`,
        "",
      );
      if (evt.content.trim()) {
        lines.push(evt.content.trim(), "");
      }
      if (evt.attachments && evt.attachments.length > 0) {
        lines.push(
          isZh
            ? `> 附件：${evt.attachments.map((a) => `\`${a.name}\``).join("、")}`
            : `> Attachments: ${evt.attachments.map((a) => `\`${a.name}\``).join(", ")}`,
          "",
        );
      }
      continue;
    }

    if (evt.type === "assistant_message") {
      if (!evt.content.trim() && !evt.thinking?.trim()) continue;
      const modelSuffix = evt.model ? ` (\`${evt.model}\`)` : "";
      lines.push(`### Assistant · \`${evt.harnessId}\`${modelSuffix} · ${evt.timestamp}`, "");
      if (evt.thinking?.trim()) {
        lines.push(
          "<details>",
          `<summary>${isZh ? "思考过程" : "Thinking Process"}</summary>`,
          "",
          escapeDetailsBodyText(evt.thinking.trim()),
          "",
          "</details>",
          "",
        );
      }
      if (evt.content.trim()) {
        lines.push(evt.content.trim(), "");
      }
      continue;
    }

    if (evt.type === "handoff_created") {
      lines.push(
        isZh
          ? `> **跨 Agent 交接 (\`${evt.packetId}\`)**：\`${evt.fromHarnessId}\` → \`${evt.toHarnessId}\` (${evt.timestamp})`
          : `> **Cross-Agent Handoff (\`${evt.packetId}\`)**: \`${evt.fromHarnessId}\` → \`${evt.toHarnessId}\` (${evt.timestamp})`,
        "",
      );
      continue;
    }

    if (evt.type === "system_notice") {
      lines.push(`> **[${evt.level.toUpperCase()}]** ${evt.message}`, "");
      continue;
    }

    if (evt.type === "approval_request") {
      lines.push(
        `> **[APPROVAL${evt.resolved ? `: ${evt.resolved.toUpperCase()}` : ""}]** ${evt.action} — ${evt.detail}`,
        "",
      );
    }
  }

  flushPendingTools();

  return lines.join("\n");
}

export const renderTaskExportMarkdown = renderTaskArchiveMarkdown;
