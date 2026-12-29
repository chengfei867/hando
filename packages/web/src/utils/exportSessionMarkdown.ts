import type { HarnessModelConfig, TaskWorkspace } from "@hando/protocol";
import type { TimelineRenderItem } from "../components/ChatTimeline.js";

function formatExportTimestamp(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  if (!Number.isFinite(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function sanitizeMarkdownFilename(title: string): string {
  const cleaned = title
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
  return `hando-${cleaned || "session"}.md`;
}

export function buildSessionMarkdown(options: {
  task: TaskWorkspace;
  items: TimelineRenderItem[];
  harnessModels: HarnessModelConfig;
  getHarnessLabel: (id: string) => string;
  isZh: boolean;
}): string {
  const { task, items, harnessModels, getHarnessLabel, isZh } = options;
  const activeHarnessName = getHarnessLabel(task.activeHarnessId);
  const configuredModel = harnessModels[task.activeHarnessId];
  const exportedAt = formatExportTimestamp();
  const lines: string[] = [];

  lines.push(`# ${task.title}`);
  lines.push("");
  lines.push(
    `- **${isZh ? "当前 Agent" : "Active Agent"}**: ${activeHarnessName}${
      configuredModel ? ` (\`${configuredModel}\`)` : ""
    }`,
  );
  lines.push(`- **${isZh ? "Git 分支" : "Branch"}**: \`${task.branch || "main"}\``);
  lines.push(
    `- **${isZh ? "工作区路径" : "Workspace"}**: \`${task.worktreePath || task.repoPath}\``,
  );
  lines.push(`- **${isZh ? "导出时间" : "Exported At"}**: ${exportedAt}`);
  lines.push("");

  if (task.decisions.length > 0) {
    lines.push(`## ${isZh ? "已确认设计决策" : "Confirmed Decisions"}`);
    lines.push("");
    for (const d of task.decisions) {
      lines.push(`- ${d}`);
    }
    lines.push("");
  }

  if (task.deadEnds.length > 0) {
    lines.push(`## ${isZh ? "避坑清单" : "Dead Ends to Avoid"}`);
    lines.push("");
    for (const de of task.deadEnds) {
      lines.push(`- ${de}`);
    }
    lines.push("");
  }

  lines.push("---");
  lines.push("");
  lines.push(`## ${isZh ? "完整对话记录" : "Conversation Transcript"}`);
  lines.push("");

  for (const item of items) {
    if (item.kind === "event") {
      const evt = item.event;
      const ts = formatExportTimestamp(evt.timestamp);

      if (evt.type === "user_message") {
        const trimmed = evt.content.trim();
        const looksLikeHandoff =
          evt.isHandoffPayload ||
          trimmed.startsWith("# 跨 Agent 交接包") ||
          trimmed.startsWith("# Handoff Packet") ||
          trimmed.includes("## 4. 共享运行现场") ||
          trimmed.includes("## 4. Shared Runtime Handles");

        if (looksLikeHandoff) {
          lines.push(
            `### ${isZh ? "交接上下文注入" : "Injected Handoff Context"} (${getHarnessLabel(
              evt.harnessId,
            )})${ts ? ` · ${ts}` : ""}`,
          );
          lines.push("");
          lines.push(
            `<details><summary>${
              isZh ? "展开完整交接上下文包" : "Expand Full Handoff Packet"
            }</summary>`,
          );
          lines.push("");
          lines.push(evt.content);
          lines.push("");
          lines.push("</details>");
          lines.push("");
          continue;
        }

        lines.push(`### ${isZh ? "用户" : "User"}${ts ? ` · ${ts}` : ""}`);
        lines.push("");
        if (evt.attachments && evt.attachments.length > 0) {
          for (const att of evt.attachments) {
            lines.push(`> [${isZh ? "图片附件" : "Image Attachment"}] \`${att.name}\``);
          }
          lines.push("");
        }
        if (trimmed) {
          lines.push(evt.content);
          lines.push("");
        }
        continue;
      }

      if (evt.type === "handoff_created") {
        const label =
          evt.mode === "fork"
            ? isZh
              ? "Fork 复制交接"
              : "Fork Handoff"
            : isZh
              ? "完全交接"
              : "Full Transfer";
        lines.push(
          `> **${label}**: ${getHarnessLabel(evt.fromHarnessId)} → ${getHarnessLabel(
            evt.toHarnessId,
          )} (\`${evt.packetId}\`)`,
        );
        lines.push("");
        continue;
      }

      if (evt.type === "approval_request") {
        lines.push(
          `> **${isZh ? "权限请求" : "Approval Request"}** (${getHarnessLabel(
            evt.harnessId,
          )} · \`${evt.action}\`): ${evt.detail || "-"}`,
        );
        lines.push("");
        continue;
      }

      if (evt.type === "system_notice" && evt.id !== "evt_welcome_1") {
        lines.push(`> [${evt.level.toUpperCase()}] ${evt.message}`);
        lines.push("");
      }
      continue;
    }

    // Assistant turn
    const turnTs = formatExportTimestamp(
      item.replies[item.replies.length - 1]?.timestamp ?? item.timestamp,
    );
    const turnModel = item.model || harnessModels[item.harnessId];
    lines.push(
      `### ${getHarnessLabel(item.harnessId)}${turnModel ? ` (\`${turnModel}\`)` : ""}${
        turnTs ? ` · ${turnTs}` : ""
      }`,
    );
    lines.push("");

    const thinkingList = item.traceEntries.filter((e) => e.kind === "thinking");
    const toolList = item.traceEntries.filter((e) => e.kind === "tool");
    const planSteps = item.latestPlanSteps ?? [];

    if (thinkingList.length > 0 || toolList.length > 0 || planSteps.length > 0) {
      const summaryBadges: string[] = [];
      if (thinkingList.length > 0) {
        summaryBadges.push(isZh ? "思考过程" : "Thought process");
      }
      if (toolList.length > 0) {
        summaryBadges.push(
          isZh
            ? `${toolList.length} 次工具调用`
            : `${toolList.length} tool ${toolList.length === 1 ? "call" : "calls"}`,
        );
      }
      if (planSteps.length > 0) {
        summaryBadges.push(isZh ? `${planSteps.length} 项步骤` : `${planSteps.length} steps`);
      }

      lines.push(
        `<details><summary>${isZh ? "思考与工具轨迹" : "Thinking & Tool Trace"} (${summaryBadges.join(
          " · ",
        )})</summary>`,
      );
      lines.push("");

      for (const entry of item.traceEntries) {
        if (entry.kind === "thinking") {
          const quoted = entry.text
            .split(/\r?\n/)
            .map((l) => `> ${l}`)
            .join("\n");
          lines.push(quoted);
          lines.push("");
        } else {
          const statusTag = entry.ok === false ? "✗" : "✓";
          const brief = (entry.inputSummary ?? entry.outputSummary ?? "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 180);
          lines.push(`- ${statusTag} \`${entry.toolName}\`${brief ? ` — ${brief}` : ""}`);
        }
      }

      if (toolList.length > 0) {
        lines.push("");
      }

      if (planSteps.length > 0) {
        lines.push(`**${isZh ? "执行清单" : "Plan Steps"}**`);
        for (const step of planSteps) {
          const box = step.status === "done" ? "[x]" : "[ ]";
          lines.push(`- ${box} ${step.title} _(${step.status})_`);
        }
        lines.push("");
      }

      lines.push("</details>");
      lines.push("");
    }

    if (item.replies.length > 0) {
      for (const reply of item.replies) {
        lines.push(reply.content.trim());
        lines.push("");
      }
    }
  }

  return `${lines.join("\n").trim()}\n`;
}

export function downloadSessionMarkdown(filename: string, markdown: string): void {
  const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1200);
}

/**
 * Fast case-insensitive matcher across groupedTimeline items (user messages,
 * assistant replies, thinking blocks, tool names/summaries, plan steps, and handoff packets).
 */
export function matchTimelineItems(items: TimelineRenderItem[], rawQuery: string): number[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];

  const matched: number[] = [];
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    if (item.kind === "assistant_turn") {
      let hit = false;
      for (const r of item.replies) {
        if (r.content.toLowerCase().includes(query)) {
          hit = true;
          break;
        }
      }
      if (!hit) {
        for (const t of item.traceEntries) {
          if (t.kind === "thinking" && t.text.toLowerCase().includes(query)) {
            hit = true;
            break;
          }
          if (
            t.kind === "tool" &&
            (t.toolName.toLowerCase().includes(query) ||
              (t.inputSummary && t.inputSummary.toLowerCase().includes(query)) ||
              (t.outputSummary && t.outputSummary.toLowerCase().includes(query)))
          ) {
            hit = true;
            break;
          }
        }
      }
      if (!hit && item.latestPlanSteps) {
        hit = item.latestPlanSteps.some((s) => s.title.toLowerCase().includes(query));
      }
      if (hit) matched.push(idx);
      continue;
    }

    const evt = item.event;
    if (evt.type === "user_message") {
      if (
        evt.content.toLowerCase().includes(query) ||
        evt.attachments?.some((a) => a.name.toLowerCase().includes(query))
      ) {
        matched.push(idx);
      }
    } else if (evt.type === "handoff_created") {
      const hay = `${evt.packetId} ${evt.fromHarnessId} ${evt.toHarnessId} ${evt.markdown ?? ""}`.toLowerCase();
      if (hay.includes(query)) matched.push(idx);
    } else if (evt.type === "approval_request") {
      const hay = `${evt.action} ${evt.detail}`.toLowerCase();
      if (hay.includes(query)) matched.push(idx);
    } else if (evt.type === "system_notice" && evt.id !== "evt_welcome_1") {
      if (evt.message.toLowerCase().includes(query)) matched.push(idx);
    }
  }

  return matched;
}
