import type { UnifiedEvent } from "@hando/protocol";
import type { TimelineRenderItem } from "./groupTimelineEvents.js";

/**
 * Walks backwards from `beforeIndex` in `TimelineRenderItem[]` to find the most recent
 * preceding non-empty `user_message` prompt text for 1-click turn retry.
 */
export function findPrecedingUserPrompt(
  items: readonly TimelineRenderItem[],
  beforeIndex: number,
): string | null {
  const start = Math.min(beforeIndex - 1, items.length - 1);
  for (let i = start; i >= 0; i--) {
    const item = items[i];
    if (item.kind === "event" && item.event.type === "user_message") {
      const trimmed = item.event.content.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return null;
}

const INTERRUPTED_NOTICE_PATTERN =
  /手动停止|执行中断|超时未完成|启动超时|主控会话终止|stopped manually|execution interrupted|timed out|terminated by parent/i;

export interface NoticeRecoveryKind {
  isErrorBanner: boolean;
  isInterruptedBanner: boolean;
}

/**
 * Classifies whether a `UnifiedEvent` renders an error or interrupted turn banner
 * eligible for 1-click `Copy Error` and/or `Retry Turn` recovery actions.
 */
export function classifyNoticeRecovery(evt: UnifiedEvent): NoticeRecoveryKind {
  if (evt.type === "system_notice" && evt.id !== "evt_welcome_1") {
    if (evt.level === "error") {
      return { isErrorBanner: true, isInterruptedBanner: false };
    }
    if (evt.level === "warn" && INTERRUPTED_NOTICE_PATTERN.test(evt.message)) {
      return { isErrorBanner: false, isInterruptedBanner: true };
    }
  }
  return { isErrorBanner: false, isInterruptedBanner: false };
}

/**
 * Detects an assistant turn that terminated in an unrecovered tool/plan failure
 * WITHOUT a trailing `system_notice` error/warn banner immediately following it
 * (for example, an imported external CLI transcript that aborted mid-tool).
 */
export function getStandaloneTurnFailureText(
  items: readonly TimelineRenderItem[],
  turnIndex: number,
  isTaskRunning: boolean,
  isZh: boolean,
): string | null {
  const item = items[turnIndex];
  if (!item || item.kind !== "assistant_turn") return null;
  if (item.streaming || item.thinkingStreaming) return null;
  if (turnIndex === items.length - 1 && isTaskRunning) return null;
  if (item.replies.length > 0) return null;

  // If the next item is already a system_notice error/interrupted banner, avoid duplicate recovery bars
  const next = items[turnIndex + 1];
  if (next && next.kind === "event" && next.event.type === "system_notice") {
    const nextRec = classifyNoticeRecovery(next.event);
    if (nextRec.isErrorBanner || nextRec.isInterruptedBanner) {
      return null;
    }
  }

  for (let i = item.traceEntries.length - 1; i >= 0; i--) {
    const entry = item.traceEntries[i];
    if (entry.kind === "tool") {
      if (entry.ok === false) {
        const detail = entry.outputSummary?.trim() || entry.inputSummary?.trim();
        return detail
          ? `${entry.toolName}: ${detail}`
          : isZh
            ? `工具调用失败：${entry.toolName}`
            : `Tool execution failed: ${entry.toolName}`;
      }
      return null;
    }
  }

  const failedStep = item.latestPlanSteps?.find((s) => s.status === "failed");
  if (failedStep) {
    return isZh
      ? `执行步骤失败：${failedStep.title}`
      : `Step failed: ${failedStep.title}`;
  }

  return null;
}
