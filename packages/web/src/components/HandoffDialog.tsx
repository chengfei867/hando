import { useEffect, useState } from "react";
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import SwapHorizRoundedIcon from "@mui/icons-material/SwapHorizRounded";
import type {
  HandoffLocale,
  HandoffPacket,
  HarnessDetectionResult,
  HarnessId,
  TaskWorkspace,
} from "@hando/protocol";

interface HandoffDialogProps {
  open: boolean;
  task: TaskWorkspace | null;
  harnesses: HarnessDetectionResult[];
  locale: HandoffLocale;
  onClose: () => void;
  onCommitted: (result: {
    packet: HandoffPacket;
    markdown: string;
    toHarnessId: HarnessId;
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
  const [handoffNote, setHandoffNote] = useState("");
  const [previewMarkdown, setPreviewMarkdown] = useState("");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open || !task) return;
    const alt = harnesses.find((h) => h.id !== task.activeHarnessId && h.installed)?.id
      ?? (task.activeHarnessId === "codex" ? "claude-code" : "codex");
    setTargetHarness(alt);
    setHandoffNote("");
  }, [open, task, harnesses]);

  useEffect(() => {
    if (!open || !task) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      setLoadingPreview(true);
      try {
        const res = await fetch("/api/handoff/preview", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            taskId: task.id,
            fromHarnessId: task.activeHarnessId,
            toHarnessId: targetHarness,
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
  }, [open, task, targetHarness, handoffNote, locale]);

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
          handoffNote: handoffNote.trim() || undefined,
          overrideMarkdown: previewMarkdown,
          locale,
          commit: true,
          autoRun,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { packet: HandoffPacket; markdown: string };
        onCommitted({
          packet: data.packet,
          markdown: data.markdown,
          toHarnessId: targetHarness,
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
        {isZh ? "跨 Agent 无损交接（handoff/v0.1）" : "Cross-Agent Handoff (handoff/v0.1)"}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} sx={{ mt: 1 }}>
          <Paper
            variant="outlined"
            sx={{
              p: 2,
              borderRadius: 3,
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
              <Typography variant="subtitle1" fontWeight={600}>
                {task ? getHarnessLabel(task.activeHarnessId) : "-"}
              </Typography>
            </Box>

            <ArrowForwardRoundedIcon color="primary" />

            <FormControl size="small" sx={{ minWidth: 240 }}>
              <InputLabel>{isZh ? "接收 Harness" : "Target Harness"}</InputLabel>
              <Select
                value={targetHarness}
                label={isZh ? "接收 Harness" : "Target Harness"}
                onChange={(e) => setTargetHarness(e.target.value as HarnessId)}
              >
                {harnesses.map((h) => (
                  <MenuItem key={h.id} value={h.id}>
                    {h.descriptor.displayName}{" "}
                    {h.installed
                      ? isZh
                        ? "（已安装）"
                        : "(Ready)"
                      : isZh
                        ? "（未检测到）"
                        : "(Missing)"}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Paper>

          <TextField
            fullWidth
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
                  {isZh ? "自动打包的交接上下文（发送前可直接微调）" : "Editable Handoff Packet"}
                </Typography>
                {loadingPreview && <CircularProgress size={14} />}
                <Chip
                  size="small"
                  variant="outlined"
                  label={isZh ? "含实时 Git 快照与共享浏览器句柄" : "Live Git + Browser Handles"}
                />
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
              minRows={10}
              maxRows={16}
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
          startIcon={<SwapHorizRoundedIcon />}
          onClick={() => void commitHandoff(false)}
        >
          {isZh ? "保存交接包并切换" : "Save & Switch"}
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
            : isZh
              ? "交接并立即让目标 Agent 执行"
              : "Handoff & Run Now"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
