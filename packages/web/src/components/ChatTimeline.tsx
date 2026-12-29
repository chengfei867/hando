import { memo, useEffect, useRef, useState } from "react";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  Dialog,
  IconButton,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import AutoAwesomeRoundedIcon from "@mui/icons-material/AutoAwesomeRounded";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import SwapHorizRoundedIcon from "@mui/icons-material/SwapHorizRounded";
import CallSplitRoundedIcon from "@mui/icons-material/CallSplitRounded";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import RadioButtonUncheckedRoundedIcon from "@mui/icons-material/RadioButtonUncheckedRounded";
import ErrorOutlineRoundedIcon from "@mui/icons-material/ErrorOutlineRounded";
import RemoveCircleOutlineRoundedIcon from "@mui/icons-material/RemoveCircleOutlineRounded";
import ChecklistRoundedIcon from "@mui/icons-material/ChecklistRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import TerminalOutlinedIcon from "@mui/icons-material/TerminalOutlined";
import GppMaybeOutlinedIcon from "@mui/icons-material/GppMaybeOutlined";
import type {
  ChatAttachment,
  HarnessId,
  HarnessModelConfig,
  PlanStepItem,
  UnifiedEvent,
} from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";
import { ChatMarkdown } from "./ChatMarkdown.js";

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
}

function formatExactTimestamp(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const md = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (d.getFullYear() !== now.getFullYear()) {
    return `${d.getFullYear()}-${md} ${time}`;
  }
  return `${md} ${time}`;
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
      while (i < events.length && isAssistantTurnEvent(events[i]) && events[i].harnessId === harnessId) {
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

const CompactToolRow = memo(function CompactToolRow({
  step,
}: {
  step: Extract<TraceEntry, { kind: "tool" }>;
}) {
  const [expanded, setExpanded] = useState(false);
  const hasDetail = Boolean(step.inputSummary || step.outputSummary);
  const firstLineSummary = (step.inputSummary ?? step.outputSummary ?? "")
    .replace(/\s+/g, " ")
    .trim();

  return (
    <Box>
      <Stack
        direction="row"
        spacing={0.85}
        alignItems="center"
        onClick={() => hasDetail && setExpanded((v) => !v)}
        sx={{
          py: 0.4,
          px: 0.75,
          borderRadius: "7px",
          cursor: hasDetail ? "pointer" : "default",
          transition: "background 120ms ease",
          "&:hover": hasDetail ? { bgcolor: "action.hover" } : undefined,
        }}
      >
        <Box
          sx={{
            width: 6,
            height: 6,
            borderRadius: "50%",
            flexShrink: 0,
            bgcolor: step.ok === false ? "error.main" : "success.main",
            opacity: 0.8,
          }}
        />
        <Typography
          component="span"
          sx={{
            fontSize: 11.5,
            fontWeight: 600,
            fontFamily: '"JetBrains Mono", monospace',
            color: "text.primary",
            flexShrink: 0,
          }}
        >
          {step.toolName}
        </Typography>
        {firstLineSummary && (
          <Typography
            variant="caption"
            color="text.secondary"
            noWrap
            sx={{ flex: 1, minWidth: 0, fontSize: 11.5 }}
          >
            {firstLineSummary}
          </Typography>
        )}
        {hasDetail && (
          <ChevronRightRoundedIcon
            sx={{
              fontSize: 15,
              color: "text.disabled",
              flexShrink: 0,
              transform: expanded ? "rotate(90deg)" : "none",
              transition: "transform 150ms ease",
            }}
          />
        )}
      </Stack>

      {hasDetail && (
        <Collapse in={expanded} timeout={150} unmountOnExit>
          <Box
            sx={{
              ml: 2,
              mt: 0.35,
              mb: 0.65,
              p: 1,
              borderRadius: "8px",
              bgcolor: (t) =>
                t.palette.mode === "dark" ? "rgba(255,255,255,0.035)" : "rgba(15,23,42,0.03)",
              border: "1px solid",
              borderColor: "divider",
            }}
          >
            {step.inputSummary && (
              <Box
                component="pre"
                sx={{
                  m: 0,
                  mb: step.outputSummary ? 0.75 : 0,
                  fontSize: 11,
                  fontFamily: '"JetBrains Mono", monospace',
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  color: "text.primary",
                }}
              >
                {step.inputSummary}
              </Box>
            )}
            {step.outputSummary && (
              <Box
                component="pre"
                sx={{
                  m: 0,
                  fontSize: 11,
                  fontFamily: '"JetBrains Mono", monospace',
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  color: "text.secondary",
                }}
              >
                {step.outputSummary}
              </Box>
            )}
          </Box>
        </Collapse>
      )}
    </Box>
  );
});

const PlanStepsCard = memo(function PlanStepsCard({
  steps,
  isActivelyWorking,
  isZh,
}: {
  steps: PlanStepItem[];
  isActivelyWorking: boolean;
  isZh: boolean;
}) {
  const doneCount = steps.filter((s) => s.status === "done" || s.status === "skipped").length;
  const inProgressStep = steps.find((s) => s.status === "in_progress");
  const allDone = steps.length > 0 && doneCount === steps.length;
  const userToggledRef = useRef(false);
  const [open, setOpen] = useState(!allDone && isActivelyWorking);

  useEffect(() => {
    if (userToggledRef.current) return;
    setOpen(!allDone && isActivelyWorking);
  }, [allDone, isActivelyWorking]);

  return (
    <Paper
      variant="outlined"
      sx={{
        mb: 1.25,
        borderRadius: "11px",
        borderColor: "divider",
        bgcolor: (t) =>
          t.palette.mode === "dark" ? "rgba(255,255,255,0.025)" : "rgba(248,250,253,0.9)",
        overflow: "hidden",
      }}
    >
      <Stack
        direction="row"
        alignItems="center"
        spacing={0.85}
        onClick={() => {
          userToggledRef.current = true;
          setOpen((v) => !v);
        }}
        sx={{
          px: 1.35,
          py: 0.75,
          cursor: "pointer",
          userSelect: "none",
          "&:hover": { bgcolor: "action.hover" },
        }}
      >
        {allDone ? (
          <CheckCircleRoundedIcon sx={{ fontSize: 15, color: "success.main", flexShrink: 0 }} />
        ) : inProgressStep && isActivelyWorking ? (
          <CircularProgress size={12} thickness={5} sx={{ flexShrink: 0 }} />
        ) : (
          <ChecklistRoundedIcon sx={{ fontSize: 15, color: "text.secondary", flexShrink: 0 }} />
        )}

        <Typography
          variant="caption"
          fontWeight={600}
          sx={{
            fontSize: 12,
            color: allDone ? "text.secondary" : "text.primary",
            flexShrink: 0,
          }}
        >
          {allDone
            ? isZh
              ? `已完成 ${doneCount}/${steps.length} 步骤`
              : `Completed ${doneCount}/${steps.length} steps`
            : isZh
              ? `${doneCount}/${steps.length} 步骤`
              : `${doneCount}/${steps.length} steps`}
        </Typography>

        {!open && inProgressStep && (
          <Typography
            variant="caption"
            color="text.secondary"
            noWrap
            sx={{ flex: 1, minWidth: 0, fontSize: 11.5 }}
          >
            · {inProgressStep.title}
          </Typography>
        )}
        <Box sx={{ flex: !open && inProgressStep ? 0 : 1 }} />

        <ExpandMoreRoundedIcon
          sx={{
            fontSize: 16,
            color: "text.secondary",
            transform: open ? "rotate(180deg)" : "none",
            transition: "transform 160ms ease",
          }}
        />
      </Stack>

      <Collapse in={open} timeout={170}>
        <Stack
          spacing={0.5}
          sx={{
            px: 1.5,
            pb: 1.15,
            pt: 0.25,
            borderTop: "1px solid",
            borderColor: "divider",
          }}
        >
          {steps.map((step, idx) => {
            const isActive = step.status === "in_progress";
            const isDone = step.status === "done";
            const isFailed = step.status === "failed";
            const isSkipped = step.status === "skipped";
            return (
              <Stack
                key={`${idx}-${step.title}`}
                direction="row"
                spacing={0.9}
                alignItems="center"
                sx={{ py: 0.15 }}
              >
                {isDone ? (
                  <CheckCircleRoundedIcon sx={{ fontSize: 14, color: "success.main", flexShrink: 0 }} />
                ) : isActive ? (
                  <Box
                    sx={{
                      width: 8,
                      height: 8,
                      mx: "3px",
                      borderRadius: "50%",
                      bgcolor: "warning.main",
                      boxShadow: "0 0 0 3px rgba(237,108,2,0.22)",
                      flexShrink: 0,
                    }}
                  />
                ) : isFailed ? (
                  <ErrorOutlineRoundedIcon sx={{ fontSize: 14, color: "error.main", flexShrink: 0 }} />
                ) : isSkipped ? (
                  <RemoveCircleOutlineRoundedIcon
                    sx={{ fontSize: 14, color: "text.disabled", flexShrink: 0 }}
                  />
                ) : (
                  <RadioButtonUncheckedRoundedIcon
                    sx={{ fontSize: 14, color: "text.disabled", flexShrink: 0 }}
                  />
                )}
                <Typography
                  variant="caption"
                  sx={{
                    fontSize: 12.5,
                    fontWeight: isActive ? 600 : 400,
                    color: isActive
                      ? "text.primary"
                      : isDone || isSkipped
                        ? "text.secondary"
                        : "text.secondary",
                    textDecoration: isSkipped ? "line-through" : "none",
                  }}
                >
                  {step.title}
                </Typography>
              </Stack>
            );
          })}
        </Stack>
      </Collapse>
    </Paper>
  );
});

const AssistantTurnRow = memo(function AssistantTurnRow({
  turn,
  isLatestTurn,
  isTaskRunning,
  fallbackModel,
  getHarnessLabel,
  onCopy,
  isZh,
}: {
  turn: AssistantTurnGroup;
  isLatestTurn: boolean;
  isTaskRunning: boolean;
  fallbackModel?: string;
  getHarnessLabel: (id: string) => string;
  onCopy: (text: string) => void;
  isZh: boolean;
}) {
  const acc = HARNESS_ACCENTS[turn.harnessId] ?? HARNESS_ACCENTS.custom;
  const displayModel = turn.model || fallbackModel;

  const thinkingEntries = turn.traceEntries.filter((e) => e.kind === "thinking");
  const toolEntries = turn.traceEntries.filter(
    (e): e is Extract<TraceEntry, { kind: "tool" }> => e.kind === "tool",
  );
  const hasTrace = turn.traceEntries.length > 0;
  const hasFinalReply = turn.replies.length > 0;

  // Only show live "working" spinner when the task is ACTUALLY running (in Hando or fresh live external CLI sync)
  const isActivelyWorking = isLatestTurn && (isTaskRunning || turn.streaming);

  const userToggledTraceRef = useRef(false);
  const [traceOpen, setTraceOpen] = useState(isActivelyWorking && !hasFinalReply);

  useEffect(() => {
    if (userToggledTraceRef.current) return;
    if (isActivelyWorking && !hasFinalReply) {
      setTraceOpen(true);
    } else if (!isActivelyWorking) {
      setTraceOpen(false);
    }
  }, [isActivelyWorking, hasFinalReply]);

  const latestTool = toolEntries[toolEntries.length - 1];
  const latestThinking = thinkingEntries[thinkingEntries.length - 1];

  const traceLabel = (() => {
    if (isActivelyWorking && !hasFinalReply) {
      if (turn.thinkingStreaming || (thinkingEntries.length > 0 && toolEntries.length === 0)) {
        return isZh ? "正在深度思考…" : "Thinking…";
      }
      if (latestTool) {
        const thinkPrefix =
          thinkingEntries.length > 0 ? (isZh ? "思考中 · " : "Thinking · ") : "";
        return isZh
          ? `${thinkPrefix}正在执行 ${latestTool.toolName}（已执行 ${toolEntries.length} 次工具调用）`
          : `${thinkPrefix}Running ${latestTool.toolName} (${toolEntries.length} tool calls)`;
      }
      return isZh ? "正在思考与分析…" : "Thinking & analyzing…";
    }

    const parts: string[] = [];
    if (thinkingEntries.length > 0) {
      parts.push(isZh ? "思考过程" : "Thought process");
    }
    if (toolEntries.length > 0) {
      parts.push(
        isZh
          ? `${toolEntries.length} 次工具调用`
          : `${toolEntries.length} tool ${toolEntries.length === 1 ? "call" : "calls"}`,
      );
    }
    return parts.join(" · ");
  })();

  return (
    <Stack direction="row" spacing={1.5} alignItems="flex-start">
      <Avatar
        sx={{
          width: 28,
          height: 28,
          bgcolor: acc.bg,
          color: acc.fg,
          fontSize: 11,
          fontWeight: 700,
          mt: 0.2,
          flexShrink: 0,
        }}
      >
        {acc.short}
      </Avatar>

      <Box sx={{ flex: 1, minWidth: 0 }}>
        {/* Unified Agent Turn Header */}
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.75 }}>
          <Typography variant="caption" fontWeight={600} color="text.secondary">
            {getHarnessLabel(turn.harnessId)}
          </Typography>
          {displayModel && (
            <Chip
              size="small"
              label={displayModel}
              variant="outlined"
              sx={{
                height: 20,
                fontSize: 11,
                fontFamily: '"JetBrains Mono", monospace',
                color: "text.secondary",
              }}
            />
          )}
          {(() => {
            const tsText = formatExactTimestamp(
              turn.replies[turn.replies.length - 1]?.timestamp ?? turn.timestamp,
            );
            return tsText ? (
              <Typography
                variant="caption"
                color="text.disabled"
                sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 11 }}
              >
                {tsText}
              </Typography>
            ) : null;
          })()}
          {isActivelyWorking && (
            <Stack direction="row" spacing={0.5} alignItems="center">
              <CircularProgress size={11} />
              <Typography variant="caption" color="primary" fontSize={11.5}>
                {turn.thinkingStreaming
                  ? isZh
                    ? "思考中…"
                    : "Thinking…"
                  : hasFinalReply
                    ? isZh
                      ? "回复中…"
                      : "Streaming…"
                    : isZh
                      ? "执行中…"
                      : "Working…"}
              </Typography>
            </Stack>
          )}
        </Stack>

        {/* Unified Understated Process Trace (Thinking + Tool Calls aligned under Agent header) */}
        {hasTrace && (
          <Box sx={{ mb: hasFinalReply || turn.latestPlanSteps ? 1 : 0 }}>
            <Stack
              direction="row"
              spacing={0.75}
              alignItems="center"
              onClick={() => {
                userToggledTraceRef.current = true;
                setTraceOpen((v) => !v);
              }}
              sx={{
                display: "inline-flex",
                maxWidth: "100%",
                px: 1,
                py: 0.35,
                ml: -1,
                borderRadius: "8px",
                cursor: "pointer",
                userSelect: "none",
                color: "text.secondary",
                transition: "background 140ms ease, color 140ms ease",
                "&:hover": { bgcolor: "action.hover", color: "text.primary" },
              }}
            >
              {isActivelyWorking && !hasFinalReply ? (
                <CircularProgress size={12} sx={{ flexShrink: 0 }} />
              ) : thinkingEntries.length > 0 ? (
                <AutoAwesomeRoundedIcon
                  sx={{ fontSize: 14, color: "primary.main", opacity: 0.85, flexShrink: 0 }}
                />
              ) : (
                <TerminalOutlinedIcon
                  sx={{ fontSize: 14, color: "text.secondary", flexShrink: 0 }}
                />
              )}
              <Typography variant="caption" fontWeight={500} noWrap sx={{ fontSize: 12.5 }}>
                {traceLabel}
              </Typography>
              <ChevronRightRoundedIcon
                sx={{
                  fontSize: 16,
                  flexShrink: 0,
                  transform: traceOpen ? "rotate(90deg)" : "none",
                  transition: "transform 160ms ease",
                }}
              />
            </Stack>

            <Collapse in={traceOpen} timeout={180} unmountOnExit>
              <Box
                sx={{
                  mt: 0.65,
                  pl: 1.75,
                  py: 0.5,
                  borderLeft: "2px solid",
                  borderColor: "divider",
                  maxHeight: isActivelyWorking && !hasFinalReply ? 320 : 480,
                  overflowY: "auto",
                }}
              >
                <Stack spacing={0.85}>
                  {turn.traceEntries.map((entry) =>
                    entry.kind === "thinking" ? (
                      <Box
                        key={entry.id}
                        sx={{
                          px: 1.15,
                          py: 0.75,
                          borderRadius: "9px",
                          bgcolor: (t) =>
                            t.palette.mode === "dark"
                              ? "rgba(255,255,255,0.025)"
                              : "rgba(15,23,42,0.025)",
                        }}
                      >
                        <ChatMarkdown content={entry.text} onCopy={onCopy} isZh={isZh} subtle />
                      </Box>
                    ) : (
                      <CompactToolRow key={entry.id} step={entry} />
                    ),
                  )}
                </Stack>
              </Box>
            </Collapse>

            {!traceOpen && isActivelyWorking && !hasFinalReply && latestThinking && (
              <Typography
                variant="caption"
                color="text.secondary"
                noWrap
                sx={{
                  display: "block",
                  mt: 0.35,
                  pl: 1.25,
                  borderLeft: "2px solid",
                  borderColor: "divider",
                  fontSize: 11.5,
                  opacity: 0.85,
                }}
              >
                {latestThinking.text.replace(/\s+/g, " ").slice(0, 140)}
              </Typography>
            )}
          </Box>
        )}

        {/* Live Task Steps Checklist (update_steps / TodoWrite / update_plan) */}
        {turn.latestPlanSteps && turn.latestPlanSteps.length > 0 && (
          <PlanStepsCard
            steps={turn.latestPlanSteps}
            isActivelyWorking={isActivelyWorking}
            isZh={isZh}
          />
        )}

        {/* Final Markdown Reply */}
        {turn.replies.length > 0 && (
          <Stack spacing={1.25}>
            {turn.replies.map((reply) => (
              <ChatMarkdown key={reply.id} content={reply.content} onCopy={onCopy} isZh={isZh} />
            ))}
          </Stack>
        )}
      </Box>
    </Stack>
  );
});

const TimelineEventRow = memo(function TimelineEventRow({
  evt,
  isLatest,
  selectedTaskId,
  getHarnessLabel,
  onCopy,
  onSelectTask,
  onPreviewImage,
  isZh,
}: {
  evt: UnifiedEvent;
  isLatest: boolean;
  selectedTaskId: string;
  getHarnessLabel: (id: string) => string;
  onCopy: (text: string) => void;
  onSelectTask: (taskId: string) => void;
  onPreviewImage: (att: ChatAttachment) => void;
  isZh: boolean;
}) {
  const perfSx = !isLatest
    ? ({ contentVisibility: "auto", containIntrinsicSize: "0 88px" } as const)
    : undefined;

  if (evt.type === "user_message") {
    const trimmed = evt.content.trim();
    const looksLikeHandoff =
      evt.isHandoffPayload ||
      trimmed.startsWith("# 跨 Agent 交接包") ||
      trimmed.startsWith("# Handoff Packet") ||
      trimmed.includes("## 4. 共享运行现场") ||
      trimmed.includes("## 4. Shared Runtime Handles");

    if (looksLikeHandoff) {
      return (
        <Accordion
          disableGutters
          elevation={0}
          sx={{
            ...perfSx,
            border: "1px solid",
            borderColor: "divider",
            borderRadius: "12px !important",
            "&::before": { display: "none" },
            bgcolor: "action.hover",
          }}
        >
          <AccordionSummary
            expandIcon={<ExpandMoreRoundedIcon sx={{ fontSize: 18 }} />}
            sx={{ minHeight: 40, "& .MuiAccordionSummary-content": { my: 0.75 } }}
          >
            <Stack direction="row" spacing={1} alignItems="center">
              <DescriptionOutlinedIcon sx={{ fontSize: 16, color: "primary.main" }} />
              <Typography variant="caption" fontWeight={600}>
                {isZh
                  ? `已注入交接上下文给 ${getHarnessLabel(evt.harnessId)}（点击展开完整交接包）`
                  : `Injected handoff context to ${getHarnessLabel(evt.harnessId)}`}
              </Typography>
              {evt.handoffPacketId && (
                <Chip
                  size="small"
                  label={evt.handoffPacketId}
                  sx={{
                    height: 20,
                    fontSize: 11,
                    fontFamily: '"JetBrains Mono", monospace',
                  }}
                />
              )}
            </Stack>
          </AccordionSummary>
          <AccordionDetails sx={{ pt: 0 }}>
            <ChatMarkdown content={evt.content} onCopy={onCopy} isZh={isZh} />
          </AccordionDetails>
        </Accordion>
      );
    }

    const attachments = evt.attachments ?? [];
    const userTsText = formatExactTimestamp(evt.timestamp);

    return (
      <Box sx={{ ...perfSx, display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
        <Paper
          elevation={0}
          sx={{
            px: 2.25,
            py: 1.35,
            maxWidth: "78%",
            minWidth: 0,
            borderRadius: "18px 18px 5px 18px",
            bgcolor: (t) => (t.palette.mode === "dark" ? "#252B36" : "#EAF2FF"),
            color: "text.primary",
          }}
        >
          {attachments.length > 0 && (
            <Stack
              direction="row"
              spacing={1}
              flexWrap="wrap"
              useFlexGap
              sx={{ mb: trimmed ? 1 : 0 }}
            >
              {attachments.map((att) => (
                <Box
                  key={att.id}
                  component="img"
                  src={att.url}
                  alt={att.name}
                  onClick={() => onPreviewImage(att)}
                  sx={{
                    maxWidth: 220,
                    maxHeight: 170,
                    borderRadius: "10px",
                    objectFit: "cover",
                    cursor: "zoom-in",
                    border: "1px solid",
                    borderColor: "divider",
                    display: "block",
                    transition: "transform 140ms ease, box-shadow 140ms ease",
                    "&:hover": {
                      transform: "scale(1.015)",
                      boxShadow: "0 6px 18px rgba(0,0,0,0.16)",
                    },
                  }}
                />
              ))}
            </Stack>
          )}
          {trimmed && (
            <Typography
              variant="body2"
              sx={{
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                wordBreak: "break-word",
                lineHeight: 1.65,
                fontSize: 14,
              }}
            >
              {evt.content}
            </Typography>
          )}
        </Paper>
        {userTsText && (
          <Typography
            variant="caption"
            color="text.disabled"
            sx={{
              mt: 0.4,
              pr: 0.5,
              fontSize: 10.5,
              fontFamily: '"JetBrains Mono", monospace',
            }}
          >
            {userTsText}
          </Typography>
        )}
      </Box>
    );
  }

  if (evt.type === "approval_request") {
    const statusColor =
      evt.resolved === "approved"
        ? "success"
        : evt.resolved === "denied"
          ? "error"
          : "warning";
    const statusLabel =
      evt.resolved === "approved"
        ? isZh
          ? "已批准"
          : "Approved"
        : evt.resolved === "denied"
          ? isZh
            ? "已拒绝"
            : "Denied"
          : isZh
            ? "请求操作授权"
            : "Approval Requested";

    return (
      <Paper
        variant="outlined"
        sx={{
          ...perfSx,
          p: 1.75,
          borderRadius: "12px",
          borderColor: (t) =>
            evt.resolved === "approved"
              ? "divider"
              : t.palette.mode === "dark"
                ? "rgba(253, 214, 99, 0.35)"
                : "rgba(176, 96, 0, 0.28)",
          bgcolor: (t) =>
            t.palette.mode === "dark" ? "rgba(253, 214, 99, 0.05)" : "#FFFDF7",
        }}
      >
        <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1}>
          <Stack direction="row" spacing={1} alignItems="center" minWidth={0}>
            <GppMaybeOutlinedIcon sx={{ fontSize: 18, color: `${statusColor}.main`, flexShrink: 0 }} />
            <Typography variant="body2" fontWeight={600} noWrap>
              {getHarnessLabel(evt.harnessId)} · {evt.action}
            </Typography>
          </Stack>
          <Chip
            size="small"
            color={statusColor}
            variant="outlined"
            label={statusLabel}
            sx={{ height: 22, fontSize: 11, flexShrink: 0 }}
          />
        </Stack>
        {evt.detail && (
          <Box
            component="pre"
            sx={{
              m: 0,
              mt: 1,
              p: 1,
              borderRadius: "8px",
              bgcolor: "action.hover",
              fontFamily: '"JetBrains Mono", monospace',
              fontSize: 11.5,
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
              color: "text.secondary",
            }}
          >
            {evt.detail}
          </Box>
        )}
      </Paper>
    );
  }

  if (evt.type === "handoff_created") {
    return (
      <Paper
        variant="outlined"
        sx={{
          ...perfSx,
          px: 2,
          py: 1.25,
          borderRadius: "12px",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 1.5,
          borderColor: (t) =>
            t.palette.mode === "dark" ? "rgba(138,180,248,0.28)" : "rgba(26,115,232,0.24)",
          bgcolor: (t) => (t.palette.mode === "dark" ? "rgba(138,180,248,0.08)" : "#F3F7FF"),
        }}
      >
        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
          {evt.mode === "fork" ? (
            <CallSplitRoundedIcon color="primary" fontSize="small" />
          ) : (
            <SwapHorizRoundedIcon color="primary" fontSize="small" />
          )}
          <Typography variant="body2" fontWeight={600}>
            {evt.mode === "fork"
              ? isZh
                ? "Fork 复制交接："
                : "Fork Handoff: "
              : isZh
                ? "完全交接："
                : "Transferred: "}
            {getHarnessLabel(evt.fromHarnessId)} → {getHarnessLabel(evt.toHarnessId)}
          </Typography>
          <Chip
            size="small"
            label={evt.packetId}
            sx={{ fontFamily: '"JetBrains Mono", monospace', height: 22 }}
          />
        </Stack>
        <Stack direction="row" spacing={0.5} alignItems="center">
          {evt.targetTaskId && evt.targetTaskId !== selectedTaskId && (
            <Button size="small" onClick={() => onSelectTask(evt.targetTaskId!)}>
              {isZh ? "跳转到副本" : "Open Fork"}
            </Button>
          )}
          {evt.markdown && (
            <Button
              size="small"
              startIcon={<ContentCopyRoundedIcon sx={{ fontSize: 14 }} />}
              onClick={() => onCopy(evt.markdown!)}
            >
              {isZh ? "复制交接包" : "Copy"}
            </Button>
          )}
        </Stack>
      </Paper>
    );
  }

  if (evt.type === "system_notice" && evt.id !== "evt_welcome_1") {
    return (
      <Alert
        severity={
          evt.level === "error" ? "error" : evt.level === "warn" ? "warning" : "info"
        }
        variant="outlined"
        sx={{ ...perfSx, borderRadius: "12px", fontSize: 13 }}
      >
        {evt.message}
      </Alert>
    );
  }

  return null;
});

const EMPTY_MATCH_SET: ReadonlySet<number> = new Set<number>();

interface ChatTimelineProps {
  items: TimelineRenderItem[];
  isTaskRunning: boolean;
  selectedTaskId: string;
  harnessModels: HarnessModelConfig;
  matchedIdxSet?: ReadonlySet<number>;
  activeMatchIdx?: number;
  getHarnessLabel: (id: string) => string;
  onCopy: (text: string) => void;
  onSelectTask: (taskId: string) => void;
  isZh: boolean;
}

export const ChatTimeline = memo(function ChatTimeline({
  items,
  isTaskRunning,
  selectedTaskId,
  harnessModels,
  matchedIdxSet = EMPTY_MATCH_SET,
  activeMatchIdx = -1,
  getHarnessLabel,
  onCopy,
  onSelectTask,
  isZh,
}: ChatTimelineProps) {
  const [previewAttachment, setPreviewAttachment] = useState<ChatAttachment | null>(null);
  const searchActive = matchedIdxSet.size > 0;

  return (
    <>
      <Stack spacing={2.5} sx={{ maxWidth: 800, width: "100%", mx: "auto" }}>
        {items.map((item, idx) => {
          if (
            item.kind === "event" &&
            item.event.type === "system_notice" &&
            item.event.id === "evt_welcome_1"
          ) {
            return null;
          }

          const isLatest = idx === items.length - 1;
          const isActiveMatch = idx === activeMatchIdx;
          const isPassiveMatch = !isActiveMatch && matchedIdxSet.has(idx);
          const itemKey = item.kind === "assistant_turn" ? item.id : item.event.id;

          return (
            <Box
              key={itemKey}
              data-timeline-idx={idx}
              sx={{
                borderRadius: "16px",
                px: 1,
                py: 0.5,
                mx: -1,
                transition: "box-shadow 180ms ease, background-color 180ms ease",
                ...(!isLatest && !searchActive
                  ? {
                      contentVisibility: "auto",
                      containIntrinsicSize:
                        item.kind === "assistant_turn" ? "0 160px" : "0 88px",
                    }
                  : undefined),
                ...(isActiveMatch
                  ? {
                      bgcolor: (t) =>
                        t.palette.mode === "dark"
                          ? "rgba(138, 180, 248, 0.08)"
                          : "rgba(26, 115, 232, 0.05)",
                      boxShadow: (t) =>
                        t.palette.mode === "dark"
                          ? "0 0 0 2px #8AB4F8, 0 8px 28px rgba(138, 180, 248, 0.20)"
                          : "0 0 0 2px #1A73E8, 0 6px 22px rgba(26, 115, 232, 0.15)",
                    }
                  : isPassiveMatch
                    ? {
                        bgcolor: (t) =>
                          t.palette.mode === "dark"
                            ? "rgba(138, 180, 248, 0.035)"
                            : "rgba(26, 115, 232, 0.025)",
                        boxShadow: (t) =>
                          t.palette.mode === "dark"
                            ? "0 0 0 1px rgba(138, 180, 248, 0.34)"
                            : "0 0 0 1px rgba(26, 115, 232, 0.28)",
                      }
                    : undefined),
              }}
            >
              {item.kind === "assistant_turn" ? (
                <AssistantTurnRow
                  turn={item}
                  isLatestTurn={isLatest}
                  isTaskRunning={isLatest ? isTaskRunning : false}
                  fallbackModel={harnessModels[item.harnessId]}
                  getHarnessLabel={getHarnessLabel}
                  onCopy={onCopy}
                  isZh={isZh}
                />
              ) : (
                <TimelineEventRow
                  evt={item.event}
                  isLatest={true}
                  selectedTaskId={selectedTaskId}
                  getHarnessLabel={getHarnessLabel}
                  onCopy={onCopy}
                  onSelectTask={onSelectTask}
                  onPreviewImage={setPreviewAttachment}
                  isZh={isZh}
                />
              )}
            </Box>
          );
        })}
      </Stack>

      <Dialog
        open={Boolean(previewAttachment)}
        onClose={() => setPreviewAttachment(null)}
        maxWidth="lg"
        slotProps={{
          paper: {
            sx: {
              borderRadius: "16px",
              overflow: "hidden",
              bgcolor: "background.paper",
              maxWidth: "90vw",
              maxHeight: "90vh",
            },
          },
        }}
      >
        {previewAttachment && (
          <Box sx={{ position: "relative", p: 1.5 }}>
            <Stack
              direction="row"
              alignItems="center"
              justifyContent="space-between"
              sx={{ mb: 1, px: 0.5 }}
            >
              <Typography variant="caption" color="text.secondary" noWrap>
                {previewAttachment.name}
              </Typography>
              <IconButton size="small" onClick={() => setPreviewAttachment(null)}>
                <CloseRoundedIcon fontSize="small" />
              </IconButton>
            </Stack>
            <Box
              component="img"
              src={previewAttachment.url}
              alt={previewAttachment.name}
              sx={{
                display: "block",
                maxWidth: "84vw",
                maxHeight: "78vh",
                objectFit: "contain",
                borderRadius: "10px",
              }}
            />
          </Box>
        )}
      </Dialog>
    </>
  );
});
