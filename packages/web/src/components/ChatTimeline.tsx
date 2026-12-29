import { memo, useEffect, useState } from "react";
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
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import PsychologyOutlinedIcon from "@mui/icons-material/PsychologyOutlined";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import SwapHorizRoundedIcon from "@mui/icons-material/SwapHorizRounded";
import CallSplitRoundedIcon from "@mui/icons-material/CallSplitRounded";
import type { HarnessModelConfig, UnifiedEvent } from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";
import { ChatMarkdown } from "./ChatMarkdown.js";

export type TimelineRenderItem =
  | { kind: "event"; event: UnifiedEvent }
  | {
      kind: "tool_group";
      id: string;
      steps: Array<{
        id: string;
        toolName: string;
        inputSummary?: string;
        outputSummary?: string;
        ok?: boolean;
      }>;
    };

export function groupTimelineEvents(events: UnifiedEvent[]): TimelineRenderItem[] {
  const result: TimelineRenderItem[] = [];
  let currentGroup: Extract<TimelineRenderItem, { kind: "tool_group" }> | null = null;

  for (const evt of events) {
    if (evt.type === "tool_call" || evt.type === "tool_result") {
      if (!currentGroup) {
        currentGroup = { kind: "tool_group", id: `tg_${evt.id}`, steps: [] };
        result.push(currentGroup);
      }
      if (evt.type === "tool_call") {
        currentGroup.steps.push({
          id: evt.id,
          toolName: evt.toolName,
          inputSummary: evt.inputSummary,
        });
      } else {
        const openStep = [...currentGroup.steps]
          .reverse()
          .find((s) => s.outputSummary === undefined);
        if (openStep) {
          openStep.outputSummary = evt.outputSummary;
          openStep.ok = evt.ok;
        } else {
          currentGroup.steps.push({
            id: evt.id,
            toolName: evt.toolName.startsWith("call_") ? "Tool" : evt.toolName,
            outputSummary: evt.outputSummary,
            ok: evt.ok,
          });
        }
      }
    } else {
      currentGroup = null;
      result.push({ kind: "event", event: evt });
    }
  }
  return result;
}

const ThinkingDisclosure = memo(function ThinkingDisclosure({
  thinking,
  streaming,
  onCopy,
  isZh,
}: {
  thinking: string;
  streaming?: boolean;
  onCopy: (text: string) => void;
  isZh: boolean;
}) {
  const [open, setOpen] = useState(Boolean(streaming));

  useEffect(() => {
    if (streaming) setOpen(true);
  }, [streaming]);

  return (
    <Box sx={{ mb: 1 }}>
      <Button
        size="small"
        color="inherit"
        onClick={() => setOpen((v) => !v)}
        startIcon={
          streaming ? (
            <CircularProgress size={12} />
          ) : (
            <PsychologyOutlinedIcon sx={{ fontSize: 15, color: "primary.main" }} />
          )
        }
        endIcon={
          <ExpandMoreRoundedIcon
            sx={{
              fontSize: 16,
              transform: open ? "rotate(180deg)" : "none",
              transition: "transform 180ms ease",
            }}
          />
        }
        sx={{
          px: 1,
          py: 0.25,
          minHeight: 28,
          fontSize: 12,
          color: "text.secondary",
          borderRadius: "8px",
          "&:hover": { bgcolor: "action.hover", color: "text.primary" },
        }}
      >
        {streaming
          ? isZh
            ? "正在深度思考…"
            : "Thinking…"
          : isZh
            ? "思考过程"
            : "Thought process"}
      </Button>
      <Collapse in={open} timeout={180} unmountOnExit>
        <Box
          sx={{
            mt: 0.5,
            pl: 2,
            py: 0.75,
            borderLeft: "2px solid",
            borderColor: "divider",
          }}
        >
          <ChatMarkdown content={thinking} onCopy={onCopy} isZh={isZh} subtle />
        </Box>
      </Collapse>
    </Box>
  );
});

const ToolGroupDisclosure = memo(function ToolGroupDisclosure({
  steps,
  isRunning,
  isZh,
}: {
  steps: Array<{
    id: string;
    toolName: string;
    inputSummary?: string;
    outputSummary?: string;
    ok?: boolean;
  }>;
  isRunning: boolean;
  isZh: boolean;
}) {
  const [open, setOpen] = useState(false);
  const uniqueTools = Array.from(new Set(steps.map((s) => s.toolName))).slice(0, 4);
  const latestTool = steps[steps.length - 1]?.toolName ?? "Tool";

  return (
    <Box sx={{ pl: 5.25 }}>
      <Button
        size="small"
        color="inherit"
        onClick={() => setOpen((v) => !v)}
        startIcon={
          isRunning ? (
            <CircularProgress size={12} />
          ) : (
            <BuildOutlinedIcon sx={{ fontSize: 14, color: "text.secondary" }} />
          )
        }
        endIcon={
          <ExpandMoreRoundedIcon
            sx={{
              fontSize: 16,
              transform: open ? "rotate(180deg)" : "none",
              transition: "transform 180ms ease",
            }}
          />
        }
        sx={{
          px: 1.25,
          py: 0.35,
          minHeight: 30,
          fontSize: 12,
          color: "text.secondary",
          borderRadius: "999px",
          bgcolor: "action.hover",
          "&:hover": { color: "text.primary" },
        }}
      >
        {isRunning
          ? isZh
            ? `正在调用工具：${latestTool}（第 ${steps.length} 步）`
            : `Running ${latestTool} (step ${steps.length})`
          : isZh
            ? `已完成 ${steps.length} 次工具调用（${uniqueTools.join("、")}）`
            : `Completed ${steps.length} tool calls (${uniqueTools.join(", ")})`}
      </Button>

      <Collapse in={open} timeout={180} unmountOnExit>
        <Stack spacing={1} sx={{ mt: 1, pl: 1.5, borderLeft: "2px solid", borderColor: "divider" }}>
          {steps.map((step, idx) => (
            <Paper
              key={step.id}
              variant="outlined"
              sx={{ p: 1.25, borderRadius: "10px", bgcolor: "action.hover" }}
            >
              <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                <Typography variant="caption" fontWeight={600}>
                  #{idx + 1} · {step.toolName}
                </Typography>
                {step.ok === false && (
                  <Chip size="small" color="error" label="Error" sx={{ height: 18, fontSize: 10 }} />
                )}
              </Stack>
              {step.inputSummary && (
                <Box
                  component="pre"
                  sx={{
                    m: 0,
                    mb: step.outputSummary ? 0.75 : 0,
                    fontSize: 11.5,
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
                    fontSize: 11.5,
                    fontFamily: '"JetBrains Mono", monospace',
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    color: "text.secondary",
                  }}
                >
                  {step.outputSummary}
                </Box>
              )}
            </Paper>
          ))}
        </Stack>
      </Collapse>
    </Box>
  );
});

const TimelineEventRow = memo(function TimelineEventRow({
  evt,
  selectedTaskId,
  fallbackModel,
  getHarnessLabel,
  onCopy,
  onSelectTask,
  isZh,
}: {
  evt: UnifiedEvent;
  selectedTaskId: string;
  fallbackModel?: string;
  getHarnessLabel: (id: string) => string;
  onCopy: (text: string) => void;
  onSelectTask: (taskId: string) => void;
  isZh: boolean;
}) {
  if (evt.type === "user_message") {
    const trimmed = evt.content.trim();
    const looksLikeHandoff =
      evt.isHandoffPayload ||
      trimmed.startsWith("# 跨 Agent 交接包") ||
      trimmed.startsWith("# Handoff Packet") ||
      trimmed.includes("## 4. 共享运行现场");

    if (looksLikeHandoff) {
      return (
        <Accordion
          disableGutters
          elevation={0}
          sx={{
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

    return (
      <Box sx={{ display: "flex", justifyContent: "flex-end" }}>
        <Paper
          elevation={0}
          sx={{
            px: 2.25,
            py: 1.35,
            maxWidth: "78%",
            borderRadius: "18px 18px 5px 18px",
            bgcolor: (t) => (t.palette.mode === "dark" ? "#252B36" : "#EAF2FF"),
            color: "text.primary",
          }}
        >
          <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", lineHeight: 1.65, fontSize: 14 }}>
            {evt.content}
          </Typography>
        </Paper>
      </Box>
    );
  }

  if (evt.type === "assistant_message") {
    const acc = HARNESS_ACCENTS[evt.harnessId] ?? HARNESS_ACCENTS.custom;
    const displayModel = evt.model || fallbackModel;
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
            mt: 0.3,
          }}
        >
          {acc.short}
        </Avatar>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.75 }}>
            <Typography variant="caption" fontWeight={600} color="text.secondary">
              {getHarnessLabel(evt.harnessId)}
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
            {evt.streaming && (
              <Stack direction="row" spacing={0.5} alignItems="center">
                <CircularProgress size={11} />
                <Typography variant="caption" color="primary">
                  {evt.thinkingStreaming
                    ? isZh
                      ? "思考中…"
                      : "Thinking…"
                    : isZh
                      ? "回复中…"
                      : "Streaming…"}
                </Typography>
              </Stack>
            )}
          </Stack>

          {evt.thinking && (
            <ThinkingDisclosure
              thinking={evt.thinking}
              streaming={evt.thinkingStreaming}
              onCopy={onCopy}
              isZh={isZh}
            />
          )}

          {evt.content && <ChatMarkdown content={evt.content} onCopy={onCopy} isZh={isZh} />}
        </Box>
      </Stack>
    );
  }

  if (evt.type === "handoff_created") {
    return (
      <Paper
        variant="outlined"
        sx={{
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
        sx={{ borderRadius: "12px", fontSize: 13 }}
      >
        {evt.message}
      </Alert>
    );
  }

  return null;
});

interface ChatTimelineProps {
  items: TimelineRenderItem[];
  isTaskRunning: boolean;
  selectedTaskId: string;
  harnessModels: HarnessModelConfig;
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
  getHarnessLabel,
  onCopy,
  onSelectTask,
  isZh,
}: ChatTimelineProps) {
  return (
    <Stack spacing={2.25} sx={{ maxWidth: 800, width: "100%", mx: "auto" }}>
      {items.map((item, idx) => {
        if (item.kind === "tool_group") {
          const isLatestToolGroup = isTaskRunning && idx === items.length - 1;
          return (
            <ToolGroupDisclosure
              key={item.id}
              steps={item.steps}
              isRunning={isLatestToolGroup}
              isZh={isZh}
            />
          );
        }

        const evt = item.event;
        return (
          <TimelineEventRow
            key={evt.id}
            evt={evt}
            selectedTaskId={selectedTaskId}
            fallbackModel={harnessModels[evt.harnessId]}
            getHarnessLabel={getHarnessLabel}
            onCopy={onCopy}
            onSelectTask={onSelectTask}
            isZh={isZh}
          />
        );
      })}
    </Stack>
  );
});
