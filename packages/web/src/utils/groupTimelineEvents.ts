import type { HarnessId, PlanStepItem, UnifiedEvent } from "@hando/protocol";

export type TraceEntry =
  | {
      kind: "thinking";
      id: string;
      text: string;
      streaming?: boolean;
    }
  | {
      kind: "tool";
      id: string;
      toolName: string;
      inputSummary?: string;
      outputSummary?: string;
      ok?: boolean;
    };

export interface AssistantTurnGroup {
  kind: "assistant_turn";
  id: string;
  harnessId: HarnessId;
  model?: string;
  timestamp?: string;
  streaming: boolean;
  thinkingStreaming: boolean;
  traceEntries: TraceEntry[];
  latestPlanSteps?: PlanStepItem[];
  replies: Array<{ id: string; content: string; timestamp?: string; streaming?: boolean }>;
  sourceEventIds?: string[];
}

export type TimelineRenderItem =
  | { kind: "event"; event: UnifiedEvent }
  | AssistantTurnGroup;

function isAssistantTurnEvent(evt: UnifiedEvent): boolean {
  return (
    evt.type === "assistant_message" ||
    evt.type === "tool_call" ||
    evt.type === "tool_result" ||
    evt.type === "plan_steps"
  );
}

const MAX_TURN_CACHE_ENTRIES = 600;
const turnGroupCache = new Map<
  string,
  { events: UnifiedEvent[]; group: AssistantTurnGroup }
>();
const eventWrapperCache = new WeakMap<UnifiedEvent, { kind: "event"; event: UnifiedEvent }>();

function buildAssistantTurnGroup(turnEvents: UnifiedEvent[]): AssistantTurnGroup {
  const first = turnEvents[0];
  const turn: AssistantTurnGroup = {
    kind: "assistant_turn",
    id: `turn_${first.id}`,
    harnessId: first.harnessId,
    timestamp: first.timestamp,
    streaming: false,
    thinkingStreaming: false,
    traceEntries: [],
    replies: [],
    sourceEventIds: turnEvents.map((e) => e.id),
  };

  for (const evt of turnEvents) {
    if (evt.timestamp) {
      turn.timestamp = evt.timestamp;
    }

    if (evt.type === "assistant_message") {
      if (evt.model) turn.model = evt.model;
      if (evt.streaming) turn.streaming = true;
      if (evt.thinkingStreaming) turn.thinkingStreaming = true;

      if (evt.thinking?.trim()) {
        turn.traceEntries.push({
          kind: "thinking",
          id: `${evt.id}_think`,
          text: evt.thinking.trim(),
          streaming: evt.thinkingStreaming,
        });
      }
      if (evt.content.trim()) {
        turn.replies.push({
          id: evt.id,
          content: evt.content,
          timestamp: evt.timestamp,
          streaming: evt.streaming,
        });
      }
    } else if (evt.type === "tool_call") {
      turn.traceEntries.push({
        kind: "tool",
        id: evt.id,
        toolName: evt.toolName,
        inputSummary: evt.inputSummary,
      });
    } else if (evt.type === "tool_result") {
      let openTool: Extract<TraceEntry, { kind: "tool" }> | undefined;
      for (let k = turn.traceEntries.length - 1; k >= 0; k--) {
        const entry = turn.traceEntries[k];
        if (entry.kind === "tool" && entry.outputSummary === undefined) {
          openTool = entry;
          break;
        }
      }
      if (openTool) {
        openTool.outputSummary = evt.outputSummary;
        openTool.ok = evt.ok;
      } else {
        turn.traceEntries.push({
          kind: "tool",
          id: evt.id,
          toolName: evt.toolName.startsWith("call_") ? "Tool" : evt.toolName,
          outputSummary: evt.outputSummary,
          ok: evt.ok,
        });
      }
    } else if (evt.type === "plan_steps") {
      turn.latestPlanSteps = evt.steps;
    }
  }

  return turn;
}

/**
 * Industry-standard turn-level grouping (Claude.ai / Cursor / Gemini style)
 * with per-turn reference memoization: unchanged historical turns preserve exact
 * object identity (`===`) across 60fps streaming chunks so React.memo skips them in O(1).
 */
export function groupTimelineEvents(events: UnifiedEvent[]): TimelineRenderItem[] {
  const result: TimelineRenderItem[] = [];
  let i = 0;

  while (i < events.length) {
    const evt = events[i];
    if (isAssistantTurnEvent(evt)) {
      const start = i;
      const harnessId = evt.harnessId;
      i += 1;
      while (
        i < events.length &&
        isAssistantTurnEvent(events[i]) &&
        events[i].harnessId === harnessId
      ) {
        i += 1;
      }
      const turnEvents = events.slice(start, i);
      const cacheKey = `${evt.taskId}::${evt.id}`;
      const cached = turnGroupCache.get(cacheKey);
      if (
        cached &&
        cached.events.length === turnEvents.length &&
        cached.events.every((prevEvt, idx) => prevEvt === turnEvents[idx])
      ) {
        result.push(cached.group);
      } else {
        const group = buildAssistantTurnGroup(turnEvents);
        if (turnGroupCache.size >= MAX_TURN_CACHE_ENTRIES) {
          const oldestKey = turnGroupCache.keys().next().value;
          if (oldestKey !== undefined) turnGroupCache.delete(oldestKey);
        }
        turnGroupCache.set(cacheKey, { events: turnEvents, group });
        result.push(group);
      }
    } else {
      let wrapped = eventWrapperCache.get(evt);
      if (!wrapped) {
        wrapped = { kind: "event", event: evt };
        eventWrapperCache.set(evt, wrapped);
      }
      result.push(wrapped);
      i += 1;
    }
  }

  return result;
}
