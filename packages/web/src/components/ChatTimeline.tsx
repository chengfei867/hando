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
  Tooltip,
  Typography,
} from "@mui/material";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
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
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import ReplayRoundedIcon from "@mui/icons-material/ReplayRounded";
import type {
  ChatAttachment,
  HarnessModelConfig,
  PlanStepItem,
  UnifiedEvent,
} from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";
import { localizeDelegationPrefix, localizeSystemNotice } from "../i18n.js";
import { ChatMarkdown } from "./ChatMarkdown.js";
import {
  doesPlanStepsMatchQuery,
  doesTurnTraceMatchQuery,
  matchesSearchQuery,
} from "../utils/exportSessionMarkdown.js";
import {
  classifyNoticeRecovery,
  findPrecedingUserTurn,
  getStandaloneTurnFailureText,
  type PrecedingUserTurn,
} from "../utils/timelineRetryHelpers.js";
import {
  groupTimelineEvents,
  type AssistantTurnGroup,
  type TimelineRenderItem,
  type TraceEntry,
} from "../utils/groupTimelineEvents.js";

export {
  groupTimelineEvents,
  type AssistantTurnGroup,
  type TimelineRenderItem,
  type TraceEntry,
};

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

const TurnCopyIconButton = memo(function TurnCopyIconButton({
  text,
  onCopy,
  tooltip,
  copiedTooltip,
  dataRole,
  revealOnHover = false,
}: {
  text: string;
  onCopy: (text: string) => void;
  tooltip: string;
  copiedTooltip: string;
  dataRole: "assistant" | "user";
  revealOnHover?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  return (
    <Tooltip title={copied ? copiedTooltip : tooltip} enterDelay={250}>
      <IconButton
        size="small"
        data-hando-copy-turn={dataRole}
        aria-label={tooltip}
        onClick={(e) => {
          e.stopPropagation();
          onCopy(text);
          setCopied(true);
          if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
          }
          timerRef.current = window.setTimeout(() => {
            setCopied(false);
            timerRef.current = null;
          }, 1500);
        }}
        sx={{
          p: 0.4,
          borderRadius: "6px",
          color: copied ? "success.main" : "text.secondary",
          opacity: copied ? 1 : revealOnHover ? 0 : 0.55,
          transition:
            "opacity 140ms ease, color 140ms ease, background-color 140ms ease",
          ...(revealOnHover
            ? {
                ".hando-user-turn:hover &, &:focus-visible": {
                  opacity: copied ? 1 : 0.72,
                },
                "@media (hover: none)": {
                  opacity: copied ? 1 : 0.55,
                },
              }
            : null),
          "&:hover": {
            opacity: "1 !important",
            color: copied ? "success.main" : "text.primary",
            bgcolor: "action.hover",
          },
        }}
      >
        {copied ? (
          <CheckRoundedIcon sx={{ fontSize: 13.5 }} />
        ) : (
          <ContentCopyRoundedIcon sx={{ fontSize: 13.5 }} />
        )}
      </IconButton>
    </Tooltip>
  );
});

const CompactToolRow = memo(function CompactToolRow({
  step,
  autoExpand = false,
}: {
  step: Extract<TraceEntry, { kind: "tool" }>;
  autoExpand?: boolean;
}) {
  const [expanded, setExpanded] = useState(autoExpand);
  const hasDetail = Boolean(step.inputSummary || step.outputSummary);
  const firstLineSummary = (step.inputSummary ?? step.outputSummary ?? "")
    .replace(/\s+/g, " ")
    .trim();

  useEffect(() => {
    if (autoExpand && hasDetail) {
      setExpanded(true);
    }
  }, [autoExpand, hasDetail]);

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
  forceExpand = false,
  isZh,
}: {
  steps: PlanStepItem[];
  isActivelyWorking: boolean;
  forceExpand?: boolean;
  isZh: boolean;
}) {
  const doneCount = steps.filter((s) => s.status === "done" || s.status === "skipped").length;
  const inProgressStep = steps.find((s) => s.status === "in_progress");
  const allDone = steps.length > 0 && doneCount === steps.length;
  const userToggledRef = useRef(false);
  const [open, setOpen] = useState((!allDone && isActivelyWorking) || forceExpand);

  useEffect(() => {
    if (forceExpand) {
      setOpen(true);
      return;
    }
    if (userToggledRef.current) return;
    setOpen(!allDone && isActivelyWorking);
  }, [allDone, isActivelyWorking, forceExpand]);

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
  searchHitInTrace = false,
  searchHitInPlan = false,
  traceMatchQuery = "",
  standaloneFailureText = null,
  precedingUserTurn = null,
  getHarnessLabel,
  onCopy,
  onRetryPrompt,
  isZh,
}: {
  turn: AssistantTurnGroup;
  isLatestTurn: boolean;
  isTaskRunning: boolean;
  fallbackModel?: string;
  searchHitInTrace?: boolean;
  searchHitInPlan?: boolean;
  traceMatchQuery?: string;
  standaloneFailureText?: string | null;
  precedingUserTurn?: PrecedingUserTurn | null;
  getHarnessLabel: (id: string) => string;
  onCopy: (text: string) => void;
  onRetryPrompt?: (promptText: string, attachments?: ChatAttachment[]) => void;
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
  const [traceOpen, setTraceOpen] = useState(
    (isActivelyWorking && !hasFinalReply) || searchHitInTrace,
  );

  useEffect(() => {
    if (searchHitInTrace) {
      setTraceOpen(true);
      return;
    }
    if (userToggledTraceRef.current) return;
    if (isActivelyWorking && !hasFinalReply) {
      setTraceOpen(true);
    } else if (!isActivelyWorking) {
      setTraceOpen(false);
    }
  }, [isActivelyWorking, hasFinalReply, searchHitInTrace]);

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
              {searchHitInTrace && (
                <Chip
                  size="small"
                  color="primary"
                  variant="outlined"
                  icon={<SearchRoundedIcon sx={{ fontSize: "12px !important" }} />}
                  label={isZh ? "命中工具/思考轨迹" : "Matched in trace"}
                  sx={{
                    height: 19,
                    fontSize: 10.5,
                    fontWeight: 600,
                    "& .MuiChip-label": { px: 0.65 },
                  }}
                />
              )}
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
                      <CompactToolRow
                        key={entry.id}
                        step={entry}
                        autoExpand={Boolean(
                          searchHitInTrace &&
                            traceMatchQuery &&
                            matchesSearchQuery(
                              `${entry.inputSummary ?? ""} ${entry.outputSummary ?? ""}`,
                              traceMatchQuery,
                            ),
                        )}
                      />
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
            forceExpand={searchHitInPlan}
            isZh={isZh}
          />
        )}

        {/* Final Markdown Reply */}
        {turn.replies.length > 0 && (() => {
          const combinedReplyMarkdown = turn.replies
            .map((reply) => localizeDelegationPrefix(reply.content, isZh))
            .filter((text) => text.trim().length > 0)
            .join("\n\n");

          return (
            <>
              <Stack spacing={1.25}>
                {turn.replies.map((reply) => (
                  <ChatMarkdown
                    key={reply.id}
                    content={localizeDelegationPrefix(reply.content, isZh)}
                    onCopy={onCopy}
                    isZh={isZh}
                  />
                ))}
              </Stack>
              {Boolean(onCopy) && combinedReplyMarkdown.trim().length > 0 && (
                <Box sx={{ mt: 0.4, ml: -0.4, display: "flex", alignItems: "center" }}>
                  <TurnCopyIconButton
                    text={combinedReplyMarkdown}
                    onCopy={onCopy}
                    tooltip={isZh ? "复制回复" : "Copy reply"}
                    copiedTooltip={isZh ? "已复制" : "Copied"}
                    dataRole="assistant"
                  />
                </Box>
              )}
            </>
          );
        })()}

        {/* Standalone recovery banner for imported turns ending in tool/step failure without a system_notice */}
        {standaloneFailureText && (
          <Alert
            severity="error"
            variant="outlined"
            action={
              <Stack
                direction="row"
                spacing={0.6}
                alignItems="center"
                sx={{ flexShrink: 0, ml: 0.5 }}
              >
                <Button
                  size="small"
                  color="inherit"
                  startIcon={<ContentCopyRoundedIcon sx={{ fontSize: "13.5px !important" }} />}
                  onClick={() => onCopy(standaloneFailureText)}
                  sx={{
                    height: 25,
                    px: 1,
                    borderRadius: "8px",
                    fontSize: 11.5,
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                    opacity: 0.88,
                    "&:hover": { opacity: 1, bgcolor: "action.hover" },
                  }}
                >
                  {isZh ? "复制报错" : "Copy Error"}
                </Button>
                {onRetryPrompt && precedingUserTurn && !isTaskRunning && (
                  <Button
                    size="small"
                    color="error"
                    variant="outlined"
                    startIcon={<ReplayRoundedIcon sx={{ fontSize: "14px !important" }} />}
                    onClick={() =>
                      onRetryPrompt(precedingUserTurn.prompt, precedingUserTurn.attachments)
                    }
                    sx={{
                      height: 25,
                      px: 1.05,
                      borderRadius: "8px",
                      fontSize: 11.5,
                      fontWeight: 600,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {isZh ? "重试本轮" : "Retry Turn"}
                  </Button>
                )}
              </Stack>
            }
            sx={{
              mt: 1,
              borderRadius: "12px",
              fontSize: 12.5,
              alignItems: "center",
              "& .MuiAlert-action": { pt: 0, alignItems: "center" },
            }}
          >
            <Typography
              variant="caption"
              sx={{
                fontSize: 12.5,
                display: "-webkit-box",
                WebkitLineClamp: 2,
                WebkitBoxOrient: "vertical",
                overflow: "hidden",
              }}
            >
              {standaloneFailureText}
            </Typography>
          </Alert>
        )}
      </Box>
    </Stack>
  );
});

const TimelineEventRow = memo(function TimelineEventRow({
  evt,
  isLatest,
  isTaskRunning = false,
  selectedTaskId,
  searchHitInHandoff = false,
  precedingUserTurn = null,
  getHarnessLabel,
  onCopy,
  onSelectTask,
  onPreviewImage,
  onRetryPrompt,
  onRewindToEvent,
  isZh,
}: {
  evt: UnifiedEvent;
  isLatest: boolean;
  isTaskRunning?: boolean;
  selectedTaskId: string;
  searchHitInHandoff?: boolean;
  precedingUserTurn?: PrecedingUserTurn | null;
  getHarnessLabel: (id: string) => string;
  onCopy: (text: string) => void;
  onSelectTask: (taskId: string) => void;
  onPreviewImage: (att: ChatAttachment) => void;
  onRetryPrompt?: (promptText: string, attachments?: ChatAttachment[]) => void;
  onRewindToEvent?: (eventId: string) => void;
  isZh: boolean;
}) {
  const [handoffExpanded, setHandoffExpanded] = useState(searchHitInHandoff);

  useEffect(() => {
    if (searchHitInHandoff) {
      setHandoffExpanded(true);
    }
  }, [searchHitInHandoff]);

  const perfSx = !isLatest
    ? ({ contentVisibility: "auto", containIntrinsicSize: "0 88px" } as const)
    : undefined;

  if (evt.type === "user_message") {
    const displayContent = localizeDelegationPrefix(evt.content, isZh);
    const trimmed = displayContent.trim();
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
          expanded={handoffExpanded}
          onChange={(_, exp) => setHandoffExpanded(exp)}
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
            <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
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
              {searchHitInHandoff && (
                <Chip
                  size="small"
                  color="primary"
                  variant="outlined"
                  icon={<SearchRoundedIcon sx={{ fontSize: "12px !important" }} />}
                  label={isZh ? "命中交接包" : "Matched in trace"}
                  sx={{
                    height: 19,
                    fontSize: 10.5,
                    fontWeight: 600,
                    "& .MuiChip-label": { px: 0.65 },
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
      <Box
        className="hando-user-turn"
        sx={{ ...perfSx, display: "flex", flexDirection: "column", alignItems: "flex-end" }}
      >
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
              {displayContent}
            </Typography>
          )}
        </Paper>
        {(userTsText || (Boolean(onCopy) && Boolean(trimmed)) || Boolean(onRewindToEvent)) && (
          <Stack
            direction="row"
            spacing={0.4}
            alignItems="center"
            sx={{ mt: 0.3, pr: 0.5, minHeight: 22 }}
          >
            {onRewindToEvent && (
              <Tooltip
                enterDelay={220}
                title={
                  isTaskRunning
                    ? isZh
                      ? "暂停当前执行并撤回此轮及后续对话（不污染上下文）"
                      : "Stop active run & rewind before this message (clean context)"
                    : isZh
                      ? "撤回此轮及后续对话，退回输入框重新编辑（不污染上下文）"
                      : "Rewind to before this message & edit in composer (clean context)"
                }
              >
                <Button
                  size="small"
                  color="inherit"
                  data-hando-rewind-event={evt.id}
                  startIcon={<ReplayRoundedIcon sx={{ fontSize: "12.5px !important" }} />}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRewindToEvent(evt.id);
                  }}
                  sx={{
                    height: 20,
                    px: 0.75,
                    minWidth: 0,
                    borderRadius: "6px",
                    fontSize: 11,
                    fontWeight: 500,
                    color: "text.secondary",
                    opacity: 0,
                    transition:
                      "opacity 140ms ease, color 140ms ease, background-color 140ms ease",
                    ".hando-user-turn:hover &, &:focus-visible": {
                      opacity: 0.78,
                    },
                    "@media (hover: none)": {
                      opacity: 0.65,
                    },
                    "& .MuiButton-startIcon": { mr: 0.35, ml: 0 },
                    "&:hover": {
                      opacity: "1 !important",
                      color: "primary.main",
                      bgcolor: "action.hover",
                    },
                  }}
                >
                  {isZh ? "回退" : "Rewind"}
                </Button>
              </Tooltip>
            )}
            {Boolean(onCopy) && Boolean(trimmed) && (
              <TurnCopyIconButton
                text={displayContent}
                onCopy={onCopy}
                tooltip={isZh ? "复制消息" : "Copy message"}
                copiedTooltip={isZh ? "已复制" : "Copied"}
                dataRole="user"
                revealOnHover
              />
            )}
            {userTsText && (
              <Typography
                variant="caption"
                color="text.disabled"
                sx={{
                  fontSize: 10.5,
                  fontFamily: '"JetBrains Mono", monospace',
                }}
              >
                {userTsText}
              </Typography>
            )}
          </Stack>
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
    const localizedMessage = localizeSystemNotice(evt.message, isZh);
    const { isErrorBanner, isInterruptedBanner } = classifyNoticeRecovery(evt);
    const canRetry = Boolean(
      (isErrorBanner || isInterruptedBanner) &&
        onRetryPrompt &&
        precedingUserTurn &&
        !isTaskRunning,
    );

    return (
      <Alert
        severity={
          evt.level === "error" ? "error" : evt.level === "warn" ? "warning" : "info"
        }
        variant="outlined"
        action={
          isErrorBanner || canRetry ? (
            <Stack
              direction="row"
              spacing={0.6}
              alignItems="center"
              sx={{ flexShrink: 0, ml: 0.5 }}
            >
              {isErrorBanner && (
                <Button
                  size="small"
                  color="inherit"
                  startIcon={<ContentCopyRoundedIcon sx={{ fontSize: "13.5px !important" }} />}
                  onClick={() => onCopy(localizedMessage)}
                  sx={{
                    height: 25,
                    px: 1,
                    borderRadius: "8px",
                    fontSize: 11.5,
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                    opacity: 0.88,
                    "&:hover": { opacity: 1, bgcolor: "action.hover" },
                  }}
                >
                  {isZh ? "复制报错" : "Copy Error"}
                </Button>
              )}
              {canRetry && (
                <Button
                  size="small"
                  color={isErrorBanner ? "error" : "warning"}
                  variant="outlined"
                  startIcon={<ReplayRoundedIcon sx={{ fontSize: "14px !important" }} />}
                  onClick={() =>
                    onRetryPrompt!(precedingUserTurn!.prompt, precedingUserTurn!.attachments)
                  }
                  sx={{
                    height: 25,
                    px: 1.05,
                    borderRadius: "8px",
                    fontSize: 11.5,
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                  }}
                >
                  {isZh ? "重试本轮" : "Retry Turn"}
                </Button>
              )}
            </Stack>
          ) : undefined
        }
        sx={{
          ...perfSx,
          borderRadius: "12px",
          fontSize: 13,
          alignItems: "center",
          "& .MuiAlert-action": { pt: 0, alignItems: "center" },
        }}
      >
        {localizedMessage}
      </Alert>
    );
  }

  return null;
});

const EMPTY_MATCH_SET: ReadonlySet<number> = new Set<number>();

interface ChatTimelineProps {
  items: TimelineRenderItem[];
  isTaskRunning?: boolean;
  selectedTaskId: string;
  harnessModels: HarnessModelConfig;
  matchedIdxSet?: ReadonlySet<number>;
  activeMatchIdx?: number;
  searchQuery?: string;
  getHarnessLabel: (id: string) => string;
  onCopy: (text: string) => void;
  onSelectTask: (taskId: string) => void;
  onRetryPrompt?: (promptText: string, attachments?: ChatAttachment[]) => void;
  onRewindToEvent?: (eventId: string) => void;
  isZh: boolean;
}

export const ChatTimeline = memo(function ChatTimeline({
  items,
  isTaskRunning = false,
  selectedTaskId,
  harnessModels,
  matchedIdxSet = EMPTY_MATCH_SET,
  activeMatchIdx = -1,
  searchQuery = "",
  getHarnessLabel,
  onCopy,
  onSelectTask,
  onRetryPrompt,
  onRewindToEvent,
  isZh,
}: ChatTimelineProps) {
  const [previewAttachment, setPreviewAttachment] = useState<ChatAttachment | null>(null);
  const searchActive = matchedIdxSet.size > 0;
  const normalizedQuery = searchActive ? searchQuery.trim().toLowerCase() : "";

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
                (() => {
                  const standaloneErr = getStandaloneTurnFailureText(
                    items,
                    idx,
                    isTaskRunning,
                    isZh,
                  );
                  return (
                    <AssistantTurnRow
                      turn={item}
                      isLatestTurn={isLatest}
                      isTaskRunning={isLatest ? isTaskRunning : false}
                      fallbackModel={harnessModels[item.harnessId]}
                      searchHitInTrace={
                        Boolean(normalizedQuery) &&
                        (isActiveMatch || isPassiveMatch) &&
                        doesTurnTraceMatchQuery(item, normalizedQuery)
                      }
                      searchHitInPlan={
                        Boolean(normalizedQuery) &&
                        (isActiveMatch || isPassiveMatch) &&
                        doesPlanStepsMatchQuery(item.latestPlanSteps, normalizedQuery)
                      }
                      traceMatchQuery={
                        normalizedQuery && (isActiveMatch || isPassiveMatch)
                          ? normalizedQuery
                          : ""
                      }
                      standaloneFailureText={standaloneErr}
                      precedingUserTurn={
                        standaloneErr && onRetryPrompt
                          ? findPrecedingUserTurn(items, idx)
                          : null
                      }
                      getHarnessLabel={getHarnessLabel}
                      onCopy={onCopy}
                      onRetryPrompt={onRetryPrompt}
                      isZh={isZh}
                    />
                  );
                })()
              ) : (
                <TimelineEventRow
                  evt={item.event}
                  isLatest={true}
                  isTaskRunning={isTaskRunning}
                  selectedTaskId={selectedTaskId}
                  searchHitInHandoff={
                    Boolean(normalizedQuery) &&
                    (isActiveMatch || isPassiveMatch) &&
                    item.event.type === "user_message" &&
                    matchesSearchQuery(item.event.content, normalizedQuery)
                  }
                  precedingUserTurn={
                    item.event.type === "system_notice" && onRetryPrompt
                      ? findPrecedingUserTurn(items, idx)
                      : null
                  }
                  getHarnessLabel={getHarnessLabel}
                  onCopy={onCopy}
                  onSelectTask={onSelectTask}
                  onPreviewImage={setPreviewAttachment}
                  onRetryPrompt={onRetryPrompt}
                  onRewindToEvent={onRewindToEvent}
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
