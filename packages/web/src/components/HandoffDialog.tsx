import { useEffect, useRef, useState } from "react";
import {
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
import type {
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
  const [useWorktree, setUseWorktree] = useState(false);
  const [handoffNote, setHandoffNote] = useState("");
  const [previewMarkdown, setPreviewMarkdown] = useState("");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const initializedForRef = useRef<string>("");

  const taskId = task?.id ?? "";
  const sourceHarnessId = task?.activeHarnessId;

  // Initialize form defaults ONLY when the dialog opens (or switches to a different task),
  // NEVER reset targetHarness/handoffMode/handoffNote when `task` updates in the background!
  useEffect(() => {
    if (!open || !taskId || !sourceHarnessId) {
      initializedForRef.current = "";
      return;
    }
    if (initializedForRef.current === taskId) return;
    initializedForRef.current = taskId;

    const alt =
      harnesses.find((h) => h.id !== sourceHarnessId && h.installed)?.id ??
      (sourceHarnessId === "codex" ? "claude-code" : "codex");
    setTargetHarness(alt);
    setHandoffMode("fork");
    setUseWorktree(false);
    setHandoffNote("");
  }, [open, taskId, sourceHarnessId, harnesses]);

  useEffect(() => {
    if (!open || !taskId || !sourceHarnessId) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      setLoadingPreview(true);
      try {
        const res = await fetch("/api/handoff/preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            taskId,
            fromHarnessId: sourceHarnessId,
            toHarnessId: targetHarness,
            handoffMode,
            handoffNote: handoffNote.trim() || undefined,
            locale,
            commit: false,
          }),
        });
        if (res.ok && active) {
          const data = (await res.json()) as { markdown: string };
          setPreviewMarkdown(data.markdown);
        }
      } finally {
        if (active) setLoadingPreview(false);
      }
    }, 180);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, taskId, sourceHarnessId, targetHarness, handoffMode, handoffNote, locale]);

  async function commitHandoff(autoRun: boolean) {
    if (!task) return;
    setSubmitting(true);
    try {
      const res = await fetch("/api/handoff/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          taskId: task.id,
          fromHarnessId: task.activeHarnessId,
          toHarnessId: targetHarness,
          handoffMode,
          useWorktree: handoffMode === "fork" ? useWorktree : false,
          handoffNote: handoffNote.trim() || undefined,
          overrideMarkdown: previewMarkdown,
          locale,
          commit: true,
          autoRun,
        }),
      });
      if (res.ok) {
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
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md">
      <DialogTitle sx={{ fontWeight: 600 }}>
        {isZh ? "跨 Agent 交接" : "Cross-Agent Handoff"}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2.25} sx={{ mt: 1 }}>
          {/* Source -> Target */}
          <Paper
            variant="outlined"
            sx={{
              p: 2,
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
              <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 0.4 }}>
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
                  {task ? getHarnessLabel(task.activeHarnessId) : "-"}
                </Typography>
              </Stack>
            </Box>

            <ArrowForwardRoundedIcon color="primary" />

            <FormControl size="small" sx={{ minWidth: 240 }}>
              <InputLabel>{isZh ? "接收 Harness" : "Target Harness"}</InputLabel>
              <Select
                value={targetHarness}
                label={isZh ? "接收 Harness" : "Target Harness"}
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

          {/* Fork vs Transfer Mode Selection */}
          <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5 }}>
            <Paper
              variant="outlined"
              onClick={() => setHandoffMode("fork")}
              sx={{
                p: 1.75,
                borderRadius: "14px",
                cursor: "pointer",
                borderWidth: handoffMode === "fork" ? 2 : 1,
                borderColor: handoffMode === "fork" ? "primary.main" : "divider",
                bgcolor:
                  handoffMode === "fork"
                    ? (t) =>
                        t.palette.mode === "dark"
                          ? "rgba(138,180,248,0.10)"
                          : "rgba(26,115,232,0.05)"
                    : "transparent",
                transition: "all 160ms ease",
              }}
            >
              <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                <CallSplitRoundedIcon
                  fontSize="small"
                  color={handoffMode === "fork" ? "primary" : "action"}
                />
                <Typography variant="subtitle2" fontWeight={600}>
                  {isZh ? "Fork 复制交接" : "Fork (Copy)"}
                </Typography>
              </Stack>
              <Typography variant="caption" color="text.secondary" sx={{ display: "block", lineHeight: 1.5 }}>
                {isZh
                  ? "保留当前 Agent 下的原 Session 不变，在目标 Agent 同工作区下复制一个新 Session 继续推进。"
                  : "Keep the original session intact and create a forked session under the target agent in the same workspace."}
              </Typography>
            </Paper>

            <Paper
              variant="outlined"
              onClick={() => setHandoffMode("transfer")}
              sx={{
                p: 1.75,
                borderRadius: "14px",
                cursor: "pointer",
                borderWidth: handoffMode === "transfer" ? 2 : 1,
                borderColor: handoffMode === "transfer" ? "primary.main" : "divider",
                bgcolor:
                  handoffMode === "transfer"
                    ? (t) =>
                        t.palette.mode === "dark"
                          ? "rgba(138,180,248,0.10)"
                          : "rgba(26,115,232,0.05)"
                    : "transparent",
                transition: "all 160ms ease",
              }}
            >
              <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                <SwapHorizRoundedIcon
                  fontSize="small"
                  color={handoffMode === "transfer" ? "primary" : "action"}
                />
                <Typography variant="subtitle2" fontWeight={600}>
                  {isZh ? "完全交接（转移）" : "Full Transfer"}
                </Typography>
              </Stack>
              <Typography variant="caption" color="text.secondary" sx={{ display: "block", lineHeight: 1.5 }}>
                {isZh
                  ? "将当前 Session 完整转移到目标 Agent 的同一工作区下，保留完整上下文历史并由其彻底接管。"
                  : "Move this session completely to the target agent's workspace with full history preserved."}
              </Typography>
            </Paper>
          </Box>

          {handoffMode === "fork" && (
            <FormControlLabel
              control={
                <Switch
                  size="small"
                  checked={useWorktree}
                  onChange={(e) => setUseWorktree(e.target.checked)}
                />
              }
              label={
                <Typography variant="body2" color="text.secondary">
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
            label={isZh ? "给下一棒的交接说明（可选）" : "Handoff Instruction (optional)"}
            placeholder={
              isZh
                ? "例如：架构和接口已确认，请接手补齐边界测试并验证浏览器流程"
                : "e.g. Architecture settled — take over tests and browser verification"
            }
            value={handoffNote}
            onChange={(e) => setHandoffNote(e.target.value)}
          />

          <Box>
            <Stack
              direction="row"
              alignItems="center"
              justifyContent="space-between"
              sx={{ mb: 1 }}
            >
              <Stack direction="row" spacing={1} alignItems="center">
                <Typography variant="subtitle2">
                  {isZh ? "自动打包的交接上下文（可直接微调）" : "Editable Handoff Packet"}
                </Typography>
                <Chip
                  size="small"
                  variant="outlined"
                  label={isZh ? "含实时 Git 快照与共享浏览器句柄" : "Live Git + Browser"}
                />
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
              value={previewMarkdown}
              onChange={(e) => setPreviewMarkdown(e.target.value)}
              InputProps={{
                sx: {
                  fontFamily: '"JetBrains Mono", monospace',
                  fontSize: 12,
                  lineHeight: 1.6,
                },
              }}
            />
          </Box>
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5, gap: 1 }}>
        <Button onClick={onClose} color="inherit">
          {isZh ? "取消" : "Cancel"}
        </Button>
        <Button
          variant="outlined"
          disabled={submitting}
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
          disabled={submitting}
          startIcon={<PlayArrowRoundedIcon />}
          onClick={() => void commitHandoff(true)}
        >
          {submitting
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
