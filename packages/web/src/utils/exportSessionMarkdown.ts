import type {
  HarnessModelConfig,
  PlanStepItem,
  SubagentSummary,
  TaskWorkspace,
} from "@hando/protocol";
import type {
  AssistantTurnGroup,
  TimelineRenderItem,
} from "../utils/groupTimelineEvents.js";
import { localizeDelegationPrefix, localizeSystemNotice } from "../i18n.js";
import {
  formatSubagentActivity,
  formatSubagentDuration,
  formatSubagentStatus,
} from "./subagentHelpers.js";

function formatExportTimestamp(iso?: string): string {
  const d = iso ? new Date(iso) : new Date();
  if (!Number.isFinite(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * Escapes literal `</details>` tags inside `<details>...</details>` blocks
 * so embedded tool outputs or transcripts can never prematurely terminate the outer collapsible block.
 */
export function escapeNestedDetailsClose(text: string): string {
  return text.replace(/<(\/?details\b)/gi, "&lt;$1");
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

function appendTimelineItemsMarkdown(options: {
  lines: string[];
  items: TimelineRenderItem[];
  harnessModels: HarnessModelConfig;
  getHarnessLabel: (id: string) => string;
  isZh: boolean;
}): void {
  const { lines, items, harnessModels, getHarnessLabel, isZh } = options;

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
          lines.push(escapeNestedDetailsClose(evt.content));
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
          lines.push(localizeDelegationPrefix(evt.content, isZh));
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
        lines.push(
          `> [${evt.level.toUpperCase()}] ${localizeSystemNotice(evt.message, isZh)}`,
        );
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
          const quoted = escapeNestedDetailsClose(entry.text)
            .split(/\r?\n/)
            .map((l) => `> ${l}`)
            .join("\n");
          lines.push(quoted);
          lines.push("");
        } else {
          const statusTag = entry.ok === false ? "✗" : "✓";
          const brief = escapeNestedDetailsClose(
            (entry.inputSummary ?? entry.outputSummary ?? "")
              .replace(/\s+/g, " ")
              .trim()
              .slice(0, 180),
          );
          lines.push(
            `- ${statusTag} \`${escapeNestedDetailsClose(entry.toolName)}\`${
              brief ? ` — ${brief}` : ""
            }`,
          );
        }
      }

      if (toolList.length > 0) {
        lines.push("");
      }

      if (planSteps.length > 0) {
        lines.push(`**${isZh ? "执行清单" : "Plan Steps"}**`);
        for (const step of planSteps) {
          const box = step.status === "done" ? "[x]" : "[ ]";
          lines.push(
            `- ${box} ${escapeNestedDetailsClose(step.title)} _(${step.status})_`,
          );
        }
        lines.push("");
      }

      lines.push("</details>");
      lines.push("");
    }

    if (item.replies.length > 0) {
      for (const reply of item.replies) {
        lines.push(localizeDelegationPrefix(reply.content.trim(), isZh));
        lines.push("");
      }
    }
  }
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

  appendTimelineItemsMarkdown({
    lines,
    items,
    harnessModels,
    getHarnessLabel,
    isZh,
  });

  return `${lines.join("\n").trim()}\n`;
}

export function buildSubagentReportMarkdown(options: {
  subagent: SubagentSummary;
  parentTaskTitle?: string;
  items: TimelineRenderItem[];
  harnessModels: HarnessModelConfig;
  getHarnessLabel: (id: string) => string;
  isZh: boolean;
}): string {
  const { subagent, parentTaskTitle, items, harnessModels, getHarnessLabel, isZh } =
    options;
  const roleTitle =
    subagent.role || (isZh ? "子 Agent 执行报告" : "Subagent Execution Report");
  const model = subagent.model || harnessModels[subagent.harnessId];
  const duration = formatSubagentDuration(subagent.startedAt, subagent.updatedAt);
  const activity = formatSubagentActivity(subagent, isZh);
  const exportedAt = formatExportTimestamp();
  const lines: string[] = [];

  lines.push(`# ${roleTitle}`);
  lines.push("");
  if (parentTaskTitle) {
    lines.push(`- **${isZh ? "所属主会话" : "Parent Session"}**: ${parentTaskTitle}`);
  }
  lines.push(
    `- **${isZh ? "执行 Agent" : "Harness"}**: ${getHarnessLabel(subagent.harnessId)}${
      subagent.typeName ? ` (\`${subagent.typeName}\`)` : ""
    }`,
  );
  if (model) {
    lines.push(`- **${isZh ? "模型" : "Model"}**: \`${model}\``);
  }
  lines.push(
    `- **${isZh ? "状态" : "Status"}**: ${formatSubagentStatus(subagent.status, isZh)} · Step ${
      subagent.stepCount
    }${duration ? ` · ${duration}` : ""}`,
  );
  if (activity) {
    lines.push(`- **${isZh ? "最新进展" : "Latest Activity"}**: ${activity}`);
  }
  lines.push(`- **${isZh ? "导出时间" : "Exported At"}**: ${exportedAt}`);
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push(`## ${isZh ? "子 Agent 执行轨迹" : "Execution Timeline"}`);
  lines.push("");

  appendTimelineItemsMarkdown({
    lines,
    items,
    harnessModels,
    getHarnessLabel,
    isZh,
  });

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

export function matchesSearchQuery(haystack: string, rawQuery: string): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query || !haystack) return false;
  const lower = haystack.toLowerCase();
  if (lower.includes(query)) return true;
  if (!query.includes(" ")) return false;
  const tokens = query.split(/\s+/).filter(Boolean);
  return tokens.length > 1 && tokens.every((tk) => lower.includes(tk));
}

export function doesTurnTraceMatchQuery(
  turn: AssistantTurnGroup,
  rawQuery: string,
): boolean {
  const query = rawQuery.trim();
  if (!query) return false;
  for (const t of turn.traceEntries) {
    if (t.kind === "thinking" && matchesSearchQuery(t.text, query)) {
      return true;
    }
    if (t.kind === "tool") {
      const combined = `${t.toolName} ${t.inputSummary ?? ""} ${t.outputSummary ?? ""}`;
      if (matchesSearchQuery(combined, query)) {
        return true;
      }
    }
  }
  return false;
}

export function doesPlanStepsMatchQuery(
  steps: readonly PlanStepItem[] | undefined,
  rawQuery: string,
): boolean {
  const query = rawQuery.trim();
  if (!query || !steps || steps.length === 0) return false;
  return steps.some((s) => matchesSearchQuery(s.title, query));
}

/**
 * Fast case-insensitive matcher across groupedTimeline items (user messages,
 * assistant replies, thinking blocks, tool names/summaries, plan steps, and handoff packets).
 */
export function matchTimelineItems(items: TimelineRenderItem[], rawQuery: string): number[] {
  const query = rawQuery.trim();
  if (!query) return [];

  const matched: number[] = [];
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    if (item.kind === "assistant_turn") {
      let hit = false;
      for (const r of item.replies) {
        if (matchesSearchQuery(r.content, query)) {
          hit = true;
          break;
        }
      }
      if (!hit) {
        hit = doesTurnTraceMatchQuery(item, query);
      }
      if (!hit) {
        hit = doesPlanStepsMatchQuery(item.latestPlanSteps, query);
      }
      if (hit) matched.push(idx);
      continue;
    }

    const evt = item.event;
    if (evt.type === "user_message") {
      const attNames = evt.attachments?.map((a) => a.name).join(" ") ?? "";
      if (matchesSearchQuery(`${evt.content} ${attNames}`, query)) {
        matched.push(idx);
      }
    } else if (evt.type === "handoff_created") {
      const hay = `${evt.packetId} ${evt.fromHarnessId} ${evt.toHarnessId} ${evt.markdown ?? ""}`;
      if (matchesSearchQuery(hay, query)) matched.push(idx);
    } else if (evt.type === "approval_request") {
      const hay = `${evt.action} ${evt.detail}`;
      if (matchesSearchQuery(hay, query)) matched.push(idx);
    } else if (evt.type === "system_notice" && evt.id !== "evt_welcome_1") {
      if (
        matchesSearchQuery(evt.message, query) ||
        matchesSearchQuery(localizeSystemNotice(evt.message, false), query)
      ) {
        matched.push(idx);
      }
    }
  }

  return matched;
}

export function doesTimelineContainEventId(
  items: readonly TimelineRenderItem[],
  targetEventId: string | undefined,
): boolean {
  const cleanId = targetEventId?.trim();
  if (!cleanId) return false;
  return items.some((item) => doesTimelineItemOwnEventId(item, cleanId));
}

function doesTimelineItemOwnEventId(
  item: TimelineRenderItem,
  targetEventId: string,
): boolean {
  if (!targetEventId) return false;
  if (item.kind !== "assistant_turn") {
    return item.event.id === targetEventId;
  }
  return (
    item.id === `turn_${targetEventId}` ||
    item.replies.some((r) => r.id === targetEventId) ||
    item.traceEntries.some(
      (t) => t.id === targetEventId || t.id === `${targetEventId}_think`,
    ) ||
    Boolean(item.sourceEventIds?.includes(targetEventId))
  );
}

/**
 * Resolves the best effective timeline search query and 0-based match ordinal when jumping
 * from a cross-session `CrossTaskSearchHit` into `ChatTimeline`.
 * Handles multi-token cross-context queries (`<repo/branch/title> + <message>`) and multi-hit sessions.
 */
export function resolveTimelineSearchJump(
  items: TimelineRenderItem[],
  rawQuery: string,
  targetEventId?: string,
  snippetMatchText?: string,
): { effectiveQuery: string; ordinal: number } {
  const cleanRaw = rawQuery.trim();
  const cleanSnippet = snippetMatchText?.trim() ?? "";
  const cleanTargetId = targetEventId?.trim() || undefined;
  const targetItemIdx = cleanTargetId
    ? items.findIndex((item) => doesTimelineItemOwnEventId(item, cleanTargetId))
    : -1;

  let effectiveQuery = cleanRaw;
  let matchedIndices = effectiveQuery ? matchTimelineItems(items, effectiveQuery) : [];

  if (matchedIndices.length === 0) {
    if (cleanSnippet) {
      const snippetMatched = matchTimelineItems(items, cleanSnippet);
      if (
        snippetMatched.length > 0 &&
        (targetItemIdx < 0 || snippetMatched.includes(targetItemIdx))
      ) {
        effectiveQuery = cleanSnippet;
        matchedIndices = snippetMatched;
      }
    }

    if (matchedIndices.length === 0 && cleanRaw) {
      const tokens = cleanRaw.split(/\s+/).filter(Boolean);
      if (targetItemIdx >= 0) {
        const targetItem = [items[targetItemIdx]];
        const targetTokens = tokens.filter(
          (tk) => matchTimelineItems(targetItem, tk).length > 0,
        );
        if (targetTokens.length > 0) {
          const joined = targetTokens.join(" ");
          const joinedMatches = matchTimelineItems(items, joined);
          if (joinedMatches.length > 0) {
            effectiveQuery = joined;
            matchedIndices = joinedMatches;
          }
        }
      }

      if (matchedIndices.length === 0 && tokens.length > 1) {
        const anyMatchingTokens = tokens.filter(
          (tk) => matchTimelineItems(items, tk).length > 0,
        );
        if (anyMatchingTokens.length > 0) {
          const joined = anyMatchingTokens.join(" ");
          const joinedMatches = matchTimelineItems(items, joined);
          if (joinedMatches.length > 0) {
            effectiveQuery = joined;
            matchedIndices = joinedMatches;
          } else {
            effectiveQuery = anyMatchingTokens[0];
            matchedIndices = matchTimelineItems(items, effectiveQuery);
          }
        }
      }

      if (matchedIndices.length === 0 && cleanSnippet) {
        const snippetMatched = matchTimelineItems(items, cleanSnippet);
        if (snippetMatched.length > 0) {
          effectiveQuery = cleanSnippet;
          matchedIndices = snippetMatched;
        }
      }
    }
  } else if (targetItemIdx >= 0 && !matchedIndices.includes(targetItemIdx)) {
    // Raw query matched an earlier turn, while this specific hit points to another turn via snippet/token
    if (cleanSnippet) {
      const snippetMatched = matchTimelineItems(items, cleanSnippet);
      if (snippetMatched.includes(targetItemIdx)) {
        effectiveQuery = cleanSnippet;
        matchedIndices = snippetMatched;
      }
    }
    if (!matchedIndices.includes(targetItemIdx) && cleanRaw.includes(" ")) {
      const targetItem = [items[targetItemIdx]];
      const targetTokens = cleanRaw
        .split(/\s+/)
        .filter((tk) => Boolean(tk) && matchTimelineItems(targetItem, tk).length > 0);
      if (targetTokens.length > 0) {
        const joined = targetTokens.join(" ");
        const joinedMatches = matchTimelineItems(items, joined);
        if (joinedMatches.includes(targetItemIdx)) {
          effectiveQuery = joined;
          matchedIndices = joinedMatches;
        }
      }
    }
  }

  let ordinal = 0;
  if (targetItemIdx >= 0 && matchedIndices.length > 0) {
    const foundOrdinal = matchedIndices.indexOf(targetItemIdx);
    if (foundOrdinal >= 0) {
      ordinal = foundOrdinal;
    }
  }

  return {
    effectiveQuery: effectiveQuery || cleanSnippet || cleanRaw,
    ordinal,
  };
}
