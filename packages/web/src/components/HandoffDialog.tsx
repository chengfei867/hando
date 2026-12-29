import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  InputLabel,
  LinearProgress,
  MenuItem,
  Paper,
  Select,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import SwapHorizRoundedIcon from "@mui/icons-material/SwapHorizRounded";
import CallSplitRoundedIcon from "@mui/icons-material/CallSplitRounded";
import AutoAwesomeRoundedIcon from "@mui/icons-material/AutoAwesomeRounded";
import HistoryEduRoundedIcon from "@mui/icons-material/HistoryEduRounded";
import BoltRoundedIcon from "@mui/icons-material/BoltRounded";
import CheckCircleOutlineRoundedIcon from "@mui/icons-material/CheckCircleOutlineRounded";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import StopRoundedIcon from "@mui/icons-material/StopRounded";
import RestartAltRoundedIcon from "@mui/icons-material/RestartAltRounded";
import type {
  HandoffContextStrategy,
  HandoffLocale,
  HandoffPacket,
  HandoffTransferMode,
  HarnessDetectionResult,
  HarnessId,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";

interface HandoffDialogProps {
  open: boolean;
  task: TaskWorkspace | null;
  harnesses: HarnessDetectionResult[];
  locale: HandoffLocale;
  onClose: () => void;
  onCommitted: (result: {
    packet: HandoffPacket;
    markdown: string;
    mode: HandoffTransferMode;
    toHarnessId: HarnessId;
    targetTask?: TaskWorkspace;
    targetEvents?: UnifiedEvent[];
    autoRun: boolean;
  }) => void;
  onCopy: (text: string) => void;
  getHarnessLabel: (id: HarnessId) => string;
}

function formatKb(chars?: number): string {
  if (!chars || chars <= 0) return "";
  return chars >= 1024 ? `${(chars / 1024).toFixed(1)} KB` : `${chars} B`;
}

function buildPreviewSignature(params: {
  taskId: string;
  sourceHarnessId?: HarnessId;
  targetHarness: HarnessId;
  handoffMode: HandoffTransferMode;
  strategy: HandoffContextStrategy;
  summaryMarkdown?: string;
  note: string;
  locale: HandoffLocale;
}): string {
  return JSON.stringify(params);
}

export function HandoffDialog({
  open,
  task,
  harnesses,
  locale,
  onClose,
  onCommitted,
  onCopy,
  getHarnessLabel,
}: HandoffDialogProps) {
  const isZh = locale === "zh";
  const [targetHarness, setTargetHarness] = useState<HarnessId>("codex");
  const [handoffMode, setHandoffMode] = useState<HandoffTransferMode>("fork");
  const [strategy, setStrategy] = useState<HandoffContextStrategy>("source_summary");
  const [useWorktree, setUseWorktree] = useState(false);
  const [handoffNote, setHandoffNote] = useState("");
  const [previewMarkdown, setPreviewMarkdown] = useState("");
  const [latestAutoMarkdown, setLatestAutoMarkdown] = useState("");
  const [userEditedPreview, setUserEditedPreview] = useState(false);
  const userEditedPreviewRef = useRef(false);
  userEditedPreviewRef.current = userEditedPreview;

  const [historyMeta, setHistoryMeta] = useState<{
    filePath?: string;
    turnCount?: number;
    charCount?: number;
  }>({});
  const [sourceSummary, setSourceSummary] = useState<{
    markdown: string;
    durationMs: number;
    usedNativeSession: boolean;
    model?: string;
  } | null>(null);
  const [summarizing, setSummarizing] = useState(false);
  const [summarizeElapsedSec, setSummarizeElapsedSec] = useState(0);
  const [summarizeError, setSummarizeError] = useState<string | null>(null);
  const [commitError, setCommitError] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const initializedForRef = useRef<string>("");
  const summarizeAbortRef = useRef<AbortController | null>(null);
  const lastFetchedPreviewSigRef = useRef<string>("");

  const taskId = task?.id ?? "";
  const sourceHarnessId = task?.activeHarnessId;
  const sourceLabel = sourceHarnessId ? getHarnessLabel(sourceHarnessId) : "-";

  const abortRunningSummary = useCallback(() => {
    if (summarizeAbortRef.current) {
      summarizeAbortRef.current.abort();
      summarizeAbortRef.current = null;
    }
  }, []);

  // Abort any in-flight source summary whenever dialog closes
  useEffect(() => {
    if (!open) {
      abortRunningSummary();
      initializedForRef.current = "";
    }
  }, [open, abortRunningSummary]);

  // Cleanup on unmount
  useEffect(() => () => abortRunningSummary(), [abortRunningSummary]);

  // Initialize form defaults ONLY when opening or switching to a different task,
  // preserving all user selections while background task_updated events arrive.
  useEffect(() => {
    if (!open || !taskId || !sourceHarnessId) {
      return;
    }
    if (initializedForRef.current === taskId) return;
    initializedForRef.current = taskId;

    const alt =
      harnesses.find((h) => h.id !== sourceHarnessId && h.installed)?.id ??
      (sourceHarnessId === "codex" ? "claude-code" : "codex");
    setTargetHarness(alt);
    setHandoffMode("fork");
    setStrategy("source_summary");
    setUseWorktree(false);
    setHandoffNote("");
    setSourceSummary(null);
    setSummarizeError(null);
    setCommitError(null);
    setHistoryMeta({});
    setUserEditedPreview(false);
    userEditedPreviewRef.current = false;
    lastFetchedPreviewSigRef.current = "";
  }, [open, taskId, sourceHarnessId, harnesses]);

  // Live elapsed timer while Source Agent is generating a deep handoff summary
  useEffect(() => {
    if (!summarizing) {
      setSummarizeElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = window.setInterval(() => {
      setSummarizeElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 500);
    return () => window.clearInterval(timer);
  }, [summarizing]);

  // Refresh handoff markdown preview whenever key parameters change,
  // skipping duplicate calls after /api/handoff/summarize and protecting user manual edits.
  useEffect(() => {
    if (!open || !taskId || !sourceHarnessId) return;

    const summaryMd = strategy === "source_summary" ? sourceSummary?.markdown : undefined;
    const sig = buildPreviewSignature({
      taskId,
      sourceHarnessId,
      targetHarness,
      handoffMode,
      strategy,
      summaryMarkdown: summaryMd,
      note: handoffNote.trim(),
      locale,
    });

    if (sig === lastFetchedPreviewSigRef.current) {
      return;
    }

    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoadingPreview(true);
      try {
        const res = await fetch("/api/handoff/preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            taskId,
            fromHarnessId: sourceHarnessId,
            toHarnessId: targetHarness,
            handoffMode,
            strategy,
            sourceSummaryMarkdown: summaryMd,
            handoffNote: handoffNote.trim() || undefined,
            locale,
            commit: false,
          }),
        });
        if (res.ok && active) {
          const data = (await res.json()) as {
            markdown: string;
            historyFilePath?: string;
            historyTurnCount?: number;
            historyCharCount?: number;
          };
          lastFetchedPreviewSigRef.current = sig;
          setLatestAutoMarkdown(data.markdown);
          if (!userEditedPreviewRef.current) {
            setPreviewMarkdown(data.markdown);
          }
          setHistoryMeta({
            filePath: data.historyFilePath,
            turnCount: data.historyTurnCount,
            charCount: data.historyCharCount,
          });
        }
      } catch {
        // ignore aborted preview fetch
      } finally {
        if (active) setLoadingPreview(false);
      }
    }, 180);

    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    open,
    taskId,
    sourceHarnessId,
    targetHarness,
    handoffMode,
    strategy,
    sourceSummary?.markdown,
    handoffNote,
    locale,
  ]);

  async function runSourceSummary(): Promise<{
    ok: boolean;
    aborted?: boolean;
    markdown?: string;
    summaryMarkdown?: string;
  }> {
    if (!taskId || !sourceHarnessId) return { ok: false };
    abortRunningSummary();
    const controller = new AbortController();
    summarizeAbortRef.current = controller;

    setSummarizing(true);
    setSummarizeError(null);
    setCommitError(null);
    try {
      const res = await fetch("/api/handoff/summarize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          taskId,
          fromHarnessId: sourceHarnessId,
          toHarnessId: targetHarness,
          handoffMode,
          handoffNote: handoffNote.trim() || undefined,
          locale,
        }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        summaryMarkdown?: string;
        markdown?: string;
        model?: string;
        durationMs?: number;
        usedNativeSession?: boolean;
        historyFilePath?: string;
        historyTurnCount?: number;
        historyCharCount?: number;
        error?: string;
      };
      if (controller.signal.aborted) {
        return { ok: false, aborted: true };
      }
      if (data.historyFilePath) {
        setHistoryMeta({
          filePath: data.historyFilePath,
          turnCount: data.historyTurnCount,
          charCount: data.historyCharCount,
        });
      }
      if (!data.ok || !data.summaryMarkdown) {
        setSummarizeError(
          data.error ||
            (isZh
              ? "原 Agent 生成总结失败，可一键切换为「新 Agent 自主消化」模式。"
              : "Source agent summary failed. You can switch to Target Self-Digest mode."),
        );
        return { ok: false };
      }

      if (data.markdown) {
        // Record signature BEFORE setSourceSummary so the preview useEffect skips a redundant request!
        lastFetchedPreviewSigRef.current = buildPreviewSignature({
          taskId,
          sourceHarnessId,
          targetHarness,
          handoffMode,
          strategy: "source_summary",
          summaryMarkdown: data.summaryMarkdown,
          note: handoffNote.trim(),
          locale,
        });
        setLatestAutoMarkdown(data.markdown);
        if (!userEditedPreviewRef.current) {
          setPreviewMarkdown(data.markdown);
        }
      }

      setSourceSummary({
        markdown: data.summaryMarkdown,
        durationMs: data.durationMs ?? 0,
        usedNativeSession: Boolean(data.usedNativeSession),
        model: data.model,
      });
      return {
        ok: true,
        markdown: data.markdown,
        summaryMarkdown: data.summaryMarkdown,
      };
    } catch (err) {
      if (
        controller.signal.aborted ||
        (err instanceof DOMException && err.name === "AbortError")
      ) {
        return { ok: false, aborted: true };
      }
      setSummarizeError(
        err instanceof Error
          ? err.message
          : isZh
            ? "请求原 Agent 生成总结失败"
            : "Failed to request source summary",
      );
      return { ok: false };
    } finally {
      if (summarizeAbortRef.current === controller) {
        summarizeAbortRef.current = null;
      }
      setSummarizing(false);
    }
  }

  async function commitHandoff(autoRun: boolean) {
    if (!task) return;
    setSubmitting(true);
    setCommitError(null);
    try {
      let effectiveMarkdown = previewMarkdown;
      let effectiveSummary = strategy === "source_summary" ? sourceSummary?.markdown : undefined;

      // If user chose "Source Agent Summary" and clicked commit directly without clicking
      // "Generate Summary" first (and did not hand-author their own override), generate the summary first.
      if (strategy === "source_summary" && !effectiveSummary && !userEditedPreviewRef.current) {
        const gen = await runSourceSummary();
        if (!gen.ok) {
          return;
        }
        effectiveSummary = gen.summaryMarkdown;
        if (gen.markdown && !userEditedPreviewRef.current) {
          effectiveMarkdown = gen.markdown;
        }
      }

      const res = await fetch("/api/handoff/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          taskId: task.id,
          fromHarnessId: task.activeHarnessId,
          toHarnessId: targetHarness,
          handoffMode,
          strategy,
          sourceSummaryMarkdown: effectiveSummary,
          useWorktree: handoffMode === "fork" ? useWorktree : false,
          handoffNote: handoffNote.trim() || undefined,
          overrideMarkdown: effectiveMarkdown,
          locale,
          commit: true,
          autoRun,
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setCommitError(
          err.error || (isZh ? "执行交接失败，请稍后重试。" : "Handoff failed. Please retry."),
        );
        return;
      }
      const data = (await res.json()) as {
        packet: HandoffPacket;
        markdown: string;
        mode: HandoffTransferMode;
        targetTask?: TaskWorkspace;
        targetEvents?: UnifiedEvent[];
      };
      onCommitted({
        packet: data.packet,
        markdown: data.markdown,
        mode: data.mode,
        toHarnessId: targetHarness,
        targetTask: data.targetTask,
        targetEvents: data.targetEvents,
        autoRun,
      });
      onClose();
    } catch (err) {
      setCommitError(
        err instanceof Error
          ? err.message
          : isZh
            ? "执行交接失败，请检查守护进程连接。"
            : "Handoff failed. Please check daemon connection.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  function handleSelectStrategy(nextStrategy: HandoffContextStrategy) {
    if (submitting) return;
    if (summarizing && nextStrategy !== "source_summary") {
      abortRunningSummary();
    }
    setStrategy(nextStrategy);
    setSummarizeError(null);
  }

  function handleDialogClose() {
    if (submitting) return;
    abortRunningSummary();
    onClose();
  }

  const strategyCards: Array<{
    id: HandoffContextStrategy;
    icon: React.ReactNode;
    title: string;
    badge: string;
    desc: string;
  }> = [
    {
      id: "source_summary",
      icon: <AutoAwesomeRoundedIcon sx={{ fontSize: 17 }} />,
      title: isZh ? "原 Agent 深度总结" : "Source Agent Summary",
      badge: isZh ? "推荐 · 高保真" : "Recommended",
      desc: isZh
        ? `先让 ${sourceLabel} 续接原会话总结进展与避坑，再交给下一棒`
        : `Have ${sourceLabel} write a structured handoff doc from its full session`,
    },
    {
      id: "target_digest",
      icon: <HistoryEduRoundedIcon sx={{ fontSize: 17 }} />,
      title: isZh ? "新 Agent 自主消化" : "Target Self-Digest",
      badge: isZh ? "原 Agent 没额度可用" : "No source quota",
      desc: isZh
        ? "导出完整清洗历史文件，由新 Agent 通读总结并核对代码后接手"
        : "Export denoised full transcript so the target agent reads and takes over",
    },
    {
      id: "quick_snapshot",
      icon: <BoltRoundedIcon sx={{ fontSize: 17 }} />,
      title: isZh ? "快速快照" : "Quick Snapshot",
      badge: isZh ? "0 Token · 秒出" : "Instant · 0 tok",
      desc: isZh
        ? "轻量规则摘要 + 实时 Git 快照（附完整历史路径按需翻阅）"
        : "Fast summary + live git snapshot with history file reference",
    },
  ];

  const busy = submitting || summarizing;

  return (
    <Dialog open={open} onClose={submitting ? undefined : handleDialogClose} fullWidth maxWidth="md">
      <DialogTitle sx={{ fontWeight: 600 }}>
        {isZh ? "跨 Agent 交接" : "Cross-Agent Handoff"}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 0.75 }}>
          {commitError && (
            <Alert severity="error" variant="outlined" sx={{ borderRadius: "12px", fontSize: 12.5 }}>
              {commitError}
            </Alert>
          )}

          {/* Source -> Target */}
          <Paper
            variant="outlined"
            sx={{
              p: 1.75,
              borderRadius: "14px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 2,
              bgcolor: "action.hover",
            }}
          >
            <Box>
              <Typography variant="caption" color="text.secondary">
                {isZh ? "当前来源 Harness" : "Source Harness"}
              </Typography>
              <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 0.35 }}>
                {task && (() => {
                  const acc = HARNESS_ACCENTS[task.activeHarnessId] ?? HARNESS_ACCENTS.custom;
                  return (
                    <Avatar
                      sx={{
                        width: 22,
                        height: 22,
                        bgcolor: acc.bg,
                        color: acc.fg,
                        fontSize: 10,
                        fontWeight: 700,
                      }}
                    >
                      {acc.short}
                    </Avatar>
                  );
                })()}
                <Typography variant="subtitle1" fontWeight={600}>
                  {sourceLabel}
                </Typography>
              </Stack>
            </Box>

            <ArrowForwardRoundedIcon color="primary" />

            <FormControl size="small" sx={{ minWidth: 240 }}>
              <InputLabel>{isZh ? "接收 Harness" : "Target Harness"}</InputLabel>
              <Select
                value={targetHarness}
                label={isZh ? "接收 Harness" : "Target Harness"}
                disabled={busy}
                onChange={(e) => setTargetHarness(e.target.value as HarnessId)}
                renderValue={(val) => {
                  const acc = HARNESS_ACCENTS[val as HarnessId] ?? HARNESS_ACCENTS.custom;
                  return (
                    <Stack direction="row" spacing={1} alignItems="center">
                      <Avatar
                        sx={{
                          width: 20,
                          height: 20,
                          bgcolor: acc.bg,
                          color: acc.fg,
                          fontSize: 9.5,
                          fontWeight: 700,
                        }}
                      >
                        {acc.short}
                      </Avatar>
                      <Typography variant="body2">{getHarnessLabel(val as HarnessId)}</Typography>
                    </Stack>
                  );
                }}
              >
                {harnesses
                  .filter((h) => h.installed)
                  .map((h) => {
                    const acc = HARNESS_ACCENTS[h.id] ?? HARNESS_ACCENTS.custom;
                    return (
                      <MenuItem key={h.id} value={h.id}>
                        <Stack direction="row" spacing={1} alignItems="center">
                          <Avatar
                            sx={{
                              width: 20,
                              height: 20,
                              bgcolor: acc.bg,
                              color: acc.fg,
                              fontSize: 9.5,
                              fontWeight: 700,
                            }}
                          >
                            {acc.short}
                          </Avatar>
                          <Typography variant="body2">{h.descriptor.displayName}</Typography>
                        </Stack>
                      </MenuItem>
                    );
                  })}
              </Select>
            </FormControl>
          </Paper>

          {/* 3-Mode Context Handoff Strategy */}
          <Box>
            <Typography
              variant="caption"
              fontWeight={600}
              color="text.secondary"
              sx={{ display: "block", mb: 0.9 }}
            >
              {isZh ? "上下文交接方式" : "Context Handoff Strategy"}
            </Typography>
            <Box
              sx={{
                display: "grid",
                gridTemplateColumns: { xs: "1fr", sm: "repeat(3, 1fr)" },
                gap: 1.25,
              }}
            >
              {strategyCards.map((card) => {
                const active = strategy === card.id;
                return (
                  <Paper
                    key={card.id}
                    variant="outlined"
                    onClick={() => handleSelectStrategy(card.id)}
                    sx={{
                      p: 1.4,
                      borderRadius: "13px",
                      cursor: submitting ? "default" : "pointer",
                      borderWidth: active ? 2 : 1,
                      borderColor: active ? "primary.main" : "divider",
                      bgcolor: active
                        ? (t) =>
                            t.palette.mode === "dark"
                              ? "rgba(138,180,248,0.10)"
                              : "rgba(26,115,232,0.05)"
                        : "transparent",
                      transition: "border-color 150ms ease, background-color 150ms ease",
                    }}
                  >
                    <Stack direction="row" spacing={0.75} alignItems="center" sx={{ mb: 0.55 }}>
                      <Box sx={{ color: active ? "primary.main" : "text.secondary", display: "flex" }}>
                        {card.icon}
                      </Box>
                      <Typography variant="subtitle2" fontWeight={600} fontSize={13} noWrap>
                        {card.title}
                      </Typography>
                    </Stack>
                    <Chip
                      size="small"
                      label={card.badge}
                      variant={active ? "filled" : "outlined"}
                      color={active ? "primary" : "default"}
                      sx={{
                        height: 19,
                        fontSize: 10.5,
                        mb: 0.65,
                        "& .MuiChip-label": { px: 0.75 },
                      }}
                    />
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      sx={{ display: "block", lineHeight: 1.45, fontSize: 11.5 }}
                    >
                      {card.desc}
                    </Typography>
                  </Paper>
                );
              })}
            </Box>
          </Box>

          {/* Fork vs Transfer Mode Selection */}
          <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.25 }}>
            <Paper
              variant="outlined"
              onClick={() => !busy && setHandoffMode("fork")}
              sx={{
                p: 1.5,
                borderRadius: "13px",
                cursor: busy ? "default" : "pointer",
                borderWidth: handoffMode === "fork" ? 2 : 1,
                borderColor: handoffMode === "fork" ? "primary.main" : "divider",
                bgcolor:
                  handoffMode === "fork"
                    ? (t) =>
                        t.palette.mode === "dark"
                          ? "rgba(138,180,248,0.10)"
                          : "rgba(26,115,232,0.05)"
                    : "transparent",
                transition: "all 150ms ease",
              }}
            >
              <Stack direction="row" spacing={0.85} alignItems="center" sx={{ mb: 0.35 }}>
                <CallSplitRoundedIcon
                  fontSize="small"
                  color={handoffMode === "fork" ? "primary" : "action"}
                />
                <Typography variant="subtitle2" fontWeight={600} fontSize={13}>
                  {isZh ? "Fork 复制交接" : "Fork (Copy)"}
                </Typography>
              </Stack>
              <Typography variant="caption" color="text.secondary" sx={{ display: "block", lineHeight: 1.45 }}>
                {isZh
                  ? "保留原 Agent 下的 Session 不变，在目标 Agent 同工作区下复制新 Session 推进。"
                  : "Keep the original session intact and create a forked session under the target agent."}
              </Typography>
            </Paper>

            <Paper
              variant="outlined"
              onClick={() => !busy && setHandoffMode("transfer")}
              sx={{
                p: 1.5,
                borderRadius: "13px",
                cursor: busy ? "default" : "pointer",
                borderWidth: handoffMode === "transfer" ? 2 : 1,
                borderColor: handoffMode === "transfer" ? "primary.main" : "divider",
                bgcolor:
                  handoffMode === "transfer"
                    ? (t) =>
                        t.palette.mode === "dark"
                          ? "rgba(138,180,248,0.10)"
                          : "rgba(26,115,232,0.05)"
                    : "transparent",
                transition: "all 150ms ease",
              }}
            >
              <Stack direction="row" spacing={0.85} alignItems="center" sx={{ mb: 0.35 }}>
                <SwapHorizRoundedIcon
                  fontSize="small"
                  color={handoffMode === "transfer" ? "primary" : "action"}
                />
                <Typography variant="subtitle2" fontWeight={600} fontSize={13}>
                  {isZh ? "完全交接（转移）" : "Full Transfer"}
                </Typography>
              </Stack>
              <Typography variant="caption" color="text.secondary" sx={{ display: "block", lineHeight: 1.45 }}>
                {isZh
                  ? "将当前 Session 完整转移到目标 Agent 同工作区下，保留全部历史并由其接管。"
                  : "Move this session completely to the target agent's workspace with full history."}
              </Typography>
            </Paper>
          </Box>

          {handoffMode === "fork" && (
            <FormControlLabel
              sx={{ my: -0.5 }}
              control={
                <Switch
                  size="small"
                  disabled={busy}
                  checked={useWorktree}
                  onChange={(e) => setUseWorktree(e.target.checked)}
                />
              }
              label={
                <Typography variant="body2" color="text.secondary" fontSize={13}>
                  {isZh
                    ? "为复制出的新 Session 同时切出独立 Git Worktree（并行修改不冲突）"
                    : "Isolate the forked session in its own Git Worktree"}
                </Typography>
              }
            />
          )}

          <TextField
            fullWidth
            size="small"
            disabled={busy}
            label={isZh ? "给下一棒的交接说明（可选）" : "Handoff Instruction (optional)"}
            placeholder={
              isZh
                ? "例如：架构和接口已确认，请接手补齐边界测试并验证浏览器流程"
                : "e.g. Architecture settled — take over tests and browser verification"
            }
            value={handoffNote}
            onChange={(e) => setHandoffNote(e.target.value)}
          />

          {/* Strategy-specific action banner for Source Agent Summary */}
          {strategy === "source_summary" && (
            <Paper
              variant="outlined"
              sx={{
                p: 1.35,
                borderRadius: "12px",
                borderColor: sourceSummary ? "success.main" : "divider",
                bgcolor: (t) =>
                  sourceSummary
                    ? t.palette.mode === "dark"
                      ? "rgba(52,168,83,0.10)"
                      : "rgba(30,142,62,0.05)"
                    : t.palette.mode === "dark"
                      ? "rgba(138,180,248,0.06)"
                      : "#F5F9FF",
              }}
            >
              <Stack
                direction="row"
                alignItems="center"
                justifyContent="space-between"
                spacing={1.5}
                flexWrap="wrap"
                useFlexGap
              >
                <Stack direction="row" spacing={1} alignItems="center" sx={{ flex: 1, minWidth: 0 }}>
                  {summarizing ? (
                    <CircularProgress size={16} />
                  ) : sourceSummary ? (
                    <CheckCircleOutlineRoundedIcon sx={{ fontSize: 18, color: "success.main" }} />
                  ) : (
                    <AutoAwesomeRoundedIcon sx={{ fontSize: 18, color: "primary.main" }} />
                  )}
                  <Typography variant="body2" fontSize={12.5} color="text.primary">
                    {summarizing
                      ? isZh
                        ? `正在调用 ${sourceLabel} 基于原会话生成深度交接文档…（${summarizeElapsedSec}s）`
                        : `Generating handoff brief with ${sourceLabel}… (${summarizeElapsedSec}s)`
                      : sourceSummary
                        ? isZh
                          ? `已由 ${sourceLabel} 生成深度交接文档（${(sourceSummary.durationMs / 1000).toFixed(1)}s · ${
                              sourceSummary.usedNativeSession ? "原会话完整上下文" : "清洗历史"
                            }），下方可直接审阅微调`
                          : `Generated by ${sourceLabel} in ${(sourceSummary.durationMs / 1000).toFixed(1)}s — review or edit below`
                        : isZh
                          ? `点击右侧按钮先由 ${sourceLabel} 生成并预览深度交接文档，或直接点右下角交接按钮自动生成并交接`
                          : `Generate a deep summary with ${sourceLabel} to review first, or commit directly to generate & hand off`}
                  </Typography>
                </Stack>

                {summarizing ? (
                  <Button
                    size="small"
                    color="error"
                    variant="outlined"
                    disabled={submitting}
                    startIcon={<StopRoundedIcon sx={{ fontSize: 15 }} />}
                    onClick={abortRunningSummary}
                    sx={{ borderRadius: "999px", whiteSpace: "nowrap", fontSize: 12 }}
                  >
                    {isZh ? "取消总结" : "Cancel"}
                  </Button>
                ) : (
                  <Button
                    size="small"
                    variant={sourceSummary ? "outlined" : "contained"}
                    disableElevation
                    disabled={busy}
                    startIcon={sourceSummary ? <RefreshRoundedIcon /> : <AutoAwesomeRoundedIcon />}
                    onClick={() => {
                      // Explicit user regeneration resets manual edit lock so fresh summary populates preview
                      setUserEditedPreview(false);
                      userEditedPreviewRef.current = false;
                      void runSourceSummary();
                    }}
                    sx={{ borderRadius: "999px", whiteSpace: "nowrap", fontSize: 12 }}
                  >
                    {sourceSummary
                      ? isZh
                        ? "重新总结"
                        : "Regenerate"
                      : isZh
                        ? `由 ${sourceLabel} 生成总结`
                        : `Summarize with ${sourceLabel}`}
                  </Button>
                )}
              </Stack>
              {summarizing && <LinearProgress sx={{ mt: 1, borderRadius: 2, height: 3 }} />}
            </Paper>
          )}

          {summarizeError && (
            <Alert
              severity="warning"
              variant="outlined"
              sx={{ borderRadius: "12px", fontSize: 12.5 }}
              action={
                <Button
                  size="small"
                  color="inherit"
                  onClick={() => handleSelectStrategy("target_digest")}
                  sx={{ whiteSpace: "nowrap", fontWeight: 600 }}
                >
                  {isZh ? "改用新 Agent 消化历史" : "Switch to Self-Digest"}
                </Button>
              }
            >
              {summarizeError}
            </Alert>
          )}

          <Box>
            <Stack
              direction="row"
              alignItems="center"
              justifyContent="space-between"
              sx={{ mb: 1 }}
            >
              <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                <Typography variant="subtitle2">
                  {isZh ? "交接上下文预览（可直接微调）" : "Editable Handoff Packet"}
                </Typography>
                <Chip
                  size="small"
                  variant="outlined"
                  label={
                    historyMeta.turnCount
                      ? isZh
                        ? `含实时 Git 快照 · 已导出 ${historyMeta.turnCount} 轮清洗历史${
                            historyMeta.charCount ? ` (${formatKb(historyMeta.charCount)})` : ""
                          }`
                        : `Live Git · ${historyMeta.turnCount} turns exported`
                      : isZh
                        ? "含实时 Git 快照与共享浏览器句柄"
                        : "Live Git + Browser"
                  }
                />
                {userEditedPreview && (
                  <Chip
                    size="small"
                    color="primary"
                    variant="outlined"
                    icon={<RestartAltRoundedIcon sx={{ fontSize: "14px !important" }} />}
                    label={isZh ? "已手动修改（点击恢复自动预览）" : "Edited (Click to reset)"}
                    onClick={() => {
                      setUserEditedPreview(false);
                      userEditedPreviewRef.current = false;
                      if (latestAutoMarkdown) {
                        setPreviewMarkdown(latestAutoMarkdown);
                      }
                    }}
                    sx={{ height: 22, fontSize: 11 }}
                  />
                )}
                <Box
                  sx={{
                    width: 16,
                    height: 16,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    opacity: loadingPreview ? 1 : 0,
                    transition: "opacity 150ms ease",
                  }}
                >
                  {loadingPreview && <CircularProgress size={13} />}
                </Box>
              </Stack>

              <Button
                size="small"
                startIcon={<ContentCopyRoundedIcon />}
                onClick={() => onCopy(previewMarkdown)}
                disabled={!previewMarkdown}
              >
                {isZh ? "复制" : "Copy"}
              </Button>
            </Stack>

            <TextField
              fullWidth
              multiline
              minRows={8}
              maxRows={14}
              disabled={summarizing}
              value={previewMarkdown}
              onChange={(e) => {
                setPreviewMarkdown(e.target.value);
                if (!userEditedPreviewRef.current) {
                  setUserEditedPreview(true);
                  userEditedPreviewRef.current = true;
                }
              }}
              slotProps={{
                input: {
                  sx: {
                    fontFamily: '"JetBrains Mono", monospace',
                    fontSize: 12,
                    lineHeight: 1.6,
                  },
                },
              }}
            />
          </Box>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5, gap: 1 }}>
        <Button onClick={handleDialogClose} color="inherit" disabled={submitting}>
          {isZh ? "取消" : "Cancel"}
        </Button>
        <Button
          variant="outlined"
          disabled={busy}
          startIcon={
            handoffMode === "fork" ? <CallSplitRoundedIcon /> : <SwapHorizRoundedIcon />
          }
          onClick={() => void commitHandoff(false)}
        >
          {handoffMode === "fork"
            ? isZh
              ? "仅 Fork 复制过去"
              : "Fork Only"
            : isZh
              ? "仅完全交接过去"
              : "Transfer Only"}
        </Button>
        <Button
          variant="contained"
          disabled={busy}
          startIcon={busy ? <CircularProgress size={15} color="inherit" /> : <PlayArrowRoundedIcon />}
          onClick={() => void commitHandoff(true)}
        >
          {summarizing
            ? isZh
              ? `原 Agent 总结中 (${summarizeElapsedSec}s)…`
              : `Summarizing (${summarizeElapsedSec}s)…`
            : submitting
              ? isZh
                ? "交接中…"
                : "Handing off…"
              : handoffMode === "fork"
                ? isZh
                  ? "Fork 并立即让目标 Agent 执行"
                  : "Fork & Run Now"
                : isZh
                  ? "完全交接并立即执行"
                  : "Transfer & Run Now"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
