import { useEffect, useState } from "react";
import {
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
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
import CallSplitRoundedIcon from "@mui/icons-material/CallSplitRounded";
import type {
  ForkCompareGroup,
  HarnessDetectionResult,
  HarnessId,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";

interface ForkCompareDialogProps {
  open: boolean;
  sourceTask: TaskWorkspace | null;
  harnesses: HarnessDetectionResult[];
  tasks: TaskWorkspace[];
  eventsByTask: Record<string, UnifiedEvent[]>;
  forkGroups: ForkCompareGroup[];
  onClose: () => void;
  onForkCreated: (payload: {
    group: ForkCompareGroup;
    leftTask: TaskWorkspace;
    rightTask: TaskWorkspace;
  }) => void;
  onSelectTask: (taskId: string) => void;
  getHarnessLabel: (id: HarnessId) => string;
  isZh: boolean;
}

export function ForkCompareDialog({
  open,
  sourceTask,
  harnesses,
  tasks,
  eventsByTask,
  forkGroups,
  onClose,
  onForkCreated,
  onSelectTask,
  getHarnessLabel,
  isZh,
}: ForkCompareDialogProps) {
  const [harnessA, setHarnessA] = useState<HarnessId>("claude-code");
  const [harnessB, setHarnessB] = useState<HarnessId>("codex");
  const [prompt, setPrompt] = useState("");
  const [useWorktrees, setUseWorktrees] = useState(true);
  const [busy, setBusy] = useState(false);
  const [activeGroupId, setActiveGroupId] = useState<string>("");

  useEffect(() => {
    if (open && forkGroups.length > 0 && !activeGroupId) {
      setActiveGroupId(forkGroups[0].id);
    }
  }, [open, forkGroups, activeGroupId]);

  const activeGroup = forkGroups.find((g) => g.id === activeGroupId) ?? forkGroups[0] ?? null;
  const leftTask = activeGroup ? tasks.find((t) => t.id === activeGroup.leftTaskId) : undefined;
  const rightTask = activeGroup ? tasks.find((t) => t.id === activeGroup.rightTaskId) : undefined;

  async function handleStartFork(e: React.FormEvent) {
    e.preventDefault();
    if (!prompt.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/fork-compare", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sourceTaskId: sourceTask?.id,
          prompt: prompt.trim(),
          harnessA,
          harnessB,
          useWorktrees,
          autoRun: true,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          group: ForkCompareGroup;
          leftTask: TaskWorkspace;
          rightTask: TaskWorkspace;
        };
        onForkCreated(data);
        setActiveGroupId(data.group.id);
        setPrompt("");
      }
    } finally {
      setBusy(false);
    }
  }

  function renderTaskColumn(task: TaskWorkspace | undefined, sideLabel: string) {
    if (!task) return null;
    const events = eventsByTask[task.id] ?? [];
    const lastAssistant = [...events].reverse().find((e) => e.type === "assistant_message");
    const notices = events.filter((e) => e.type === "system_notice").slice(-2);

    return (
      <Paper
        variant="outlined"
        sx={{
          flex: 1,
          p: 2,
          borderRadius: 3,
          display: "flex",
          flexDirection: "column",
          gap: 1.25,
          minWidth: 0,
        }}
      >
        <Stack direction="row" alignItems="center" justifyContent="space-between">
          <Stack direction="row" spacing={1} alignItems="center">
            <Chip size="small" color="primary" label={sideLabel} />
            <Typography variant="subtitle2" fontWeight={600}>
              {getHarnessLabel(task.activeHarnessId)}
            </Typography>
          </Stack>
          <Chip
            size="small"
            variant="outlined"
            color={
              task.status === "running"
                ? "primary"
                : task.status === "completed"
                  ? "success"
                  : task.status === "failed"
                    ? "error"
                    : "default"
            }
            label={task.status}
          />
        </Stack>

        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontFamily: '"JetBrains Mono", monospace' }}
          noWrap
        >
          {task.branch} {task.worktreePath ? `· ${task.worktreePath}` : ""}
        </Typography>

        <Box
          sx={{
            flex: 1,
            minHeight: 160,
            maxHeight: 260,
            overflow: "auto",
            p: 1.5,
            borderRadius: 2,
            bgcolor: "action.hover",
            whiteSpace: "pre-wrap",
            fontSize: 12.5,
            lineHeight: 1.6,
          }}
        >
          {lastAssistant && lastAssistant.type === "assistant_message"
            ? lastAssistant.content
            : notices.map((n) => (n.type === "system_notice" ? n.message : "")).join("\n") ||
              (isZh ? "等待输出…" : "Waiting for output…")}
        </Box>

        <Button
          size="small"
          variant="outlined"
          onClick={() => {
            onSelectTask(task.id);
            onClose();
          }}
        >
          {isZh ? "进入该任务查看完整 Diff" : "Open Task & Full Diff"}
        </Button>
      </Paper>
    );
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md">
      <DialogTitle sx={{ fontWeight: 600 }}>
        {isZh ? "分叉对比（Fork & Compare）" : "Fork & Compare"}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2.5} sx={{ mt: 1 }}>
          <form onSubmit={handleStartFork}>
            <Stack spacing={2}>
              <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
                <FormControl size="small" fullWidth>
                  <InputLabel>{isZh ? "分支 A · Harness" : "Branch A Harness"}</InputLabel>
                  <Select
                    value={harnessA}
                    label={isZh ? "分支 A · Harness" : "Branch A Harness"}
                    onChange={(e) => setHarnessA(e.target.value as HarnessId)}
                  >
                    {harnesses.map((h) => (
                      <MenuItem key={h.id} value={h.id}>
                        {h.descriptor.displayName}
                      </MenuItem>
                    ))}
                  </Select>
                </FormControl>

                <FormControl size="small" fullWidth>
                  <InputLabel>{isZh ? "分支 B · Harness" : "Branch B Harness"}</InputLabel>
                  <Select
                    value={harnessB}
                    label={isZh ? "分支 B · Harness" : "Branch B Harness"}
                    onChange={(e) => setHarnessB(e.target.value as HarnessId)}
                  >
                    {harnesses.map((h) => (
                      <MenuItem key={h.id} value={h.id}>
                        {h.descriptor.displayName}
                      </MenuItem>
                    ))}
                  </Select>
                </FormControl>
              </Stack>

              <TextField
                fullWidth
                multiline
                minRows={2}
                label={isZh ? "同一份任务指令（同时发给两个 Agent 对比效果）" : "Shared Prompt"}
                placeholder={
                  isZh
                    ? "例如：分析当前仓库结构并给出一个最简优化方案"
                    : "e.g. Inspect this repo and propose the cleanest refactor"
                }
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />

              <Stack direction="row" alignItems="center" justifyContent="space-between">
                <FormControlLabel
                  control={
                    <Switch
                      checked={useWorktrees}
                      onChange={(e) => setUseWorktrees(e.target.checked)}
                    />
                  }
                  label={
                    <Typography variant="body2">
                      {isZh ? "为 A/B 各自创建独立 Git Worktree" : "Isolate A/B in Git Worktrees"}
                    </Typography>
                  }
                />
                <Button
                  type="submit"
                  variant="contained"
                  disabled={busy || !prompt.trim()}
                  startIcon={<CallSplitRoundedIcon />}
                >
                  {busy
                    ? isZh
                      ? "并行启动中…"
                      : "Starting…"
                    : isZh
                      ? "并行分叉执行"
                      : "Start Fork & Compare"}
                </Button>
              </Stack>
            </Stack>
          </form>

          {activeGroup && (
            <>
              <Divider />
              <Stack spacing={1.5}>
                <Stack direction="row" alignItems="center" justifyContent="space-between">
                  <Typography variant="subtitle2">
                    {isZh ? "最近分叉对比结果" : "Latest Comparison"}
                  </Typography>
                  {forkGroups.length > 1 && (
                    <Select
                      size="small"
                      value={activeGroup.id}
                      onChange={(e) => setActiveGroupId(e.target.value)}
                    >
                      {forkGroups.map((g) => (
                        <MenuItem key={g.id} value={g.id}>
                          {g.prompt.slice(0, 32)}
                        </MenuItem>
                      ))}
                    </Select>
                  )}
                </Stack>
                <Stack direction={{ xs: "column", md: "row" }} spacing={2}>
                  {renderTaskColumn(leftTask, "A")}
                  {renderTaskColumn(rightTask, "B")}
                </Stack>
              </Stack>
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button onClick={onClose}>{isZh ? "关闭" : "Close"}</Button>
      </DialogActions>
    </Dialog>
  );
}
