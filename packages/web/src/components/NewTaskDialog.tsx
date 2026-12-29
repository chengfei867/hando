import { useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import type { HarnessDetectionResult, HarnessId } from "@hando/protocol";

interface NewTaskDialogProps {
  open: boolean;
  defaultRepoPath: string;
  harnesses: HarnessDetectionResult[];
  onClose: () => void;
  onCreate: (input: {
    title: string;
    repoPath: string;
    activeHarnessId: HarnessId;
    useWorktree: boolean;
  }) => Promise<void>;
  isZh: boolean;
}

export function NewTaskDialog({
  open,
  defaultRepoPath,
  harnesses,
  onClose,
  onCreate,
  isZh,
}: NewTaskDialogProps) {
  const [title, setTitle] = useState("");
  const [repoPath, setRepoPath] = useState(defaultRepoPath);
  const [harnessId, setHarnessId] = useState<HarnessId>("claude-code");
  const [useWorktree, setUseWorktree] = useState(true);
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      await onCreate({
        title: title.trim(),
        repoPath: repoPath.trim() || defaultRepoPath,
        activeHarnessId: harnessId,
        useWorktree,
      });
      setTitle("");
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <form onSubmit={handleSubmit}>
        <DialogTitle sx={{ fontWeight: 600 }}>
          {isZh ? "新建 Agent 任务工作区" : "New Agent Task"}
        </DialogTitle>
        <DialogContent>
          <Stack spacing={2.5} sx={{ mt: 1 }}>
            <TextField
              autoFocus
              fullWidth
              label={isZh ? "任务标题" : "Task Title"}
              placeholder={
                isZh ? "例如：重构支付回调重试逻辑并补齐单测" : "e.g. Refactor webhook retries"
              }
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />

            <TextField
              fullWidth
              label={isZh ? "本地代码仓库目录" : "Repository Directory"}
              value={repoPath}
              onChange={(e) => setRepoPath(e.target.value)}
              helperText={
                isZh ? "默认使用当前守护进程所在工作区" : "Defaults to current daemon workspace"
              }
            />

            <FormControl fullWidth>
              <InputLabel>{isZh ? "初始执行 Harness" : "Initial Harness"}</InputLabel>
              <Select
                value={harnessId}
                label={isZh ? "初始执行 Harness" : "Initial Harness"}
                onChange={(e) => setHarnessId(e.target.value as HarnessId)}
              >
                {harnesses.map((h) => (
                  <MenuItem key={h.id} value={h.id}>
                    {h.descriptor.displayName}{" "}
                    {h.installed
                      ? isZh
                        ? "（本机已安装）"
                        : "(Installed)"
                      : isZh
                        ? "（未检测到）"
                        : "(Not found)"}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>

            <FormControlLabel
              control={
                <Switch
                  checked={useWorktree}
                  onChange={(e) => setUseWorktree(e.target.checked)}
                />
              }
              label={
                <span>
                  <Typography variant="body2" fontWeight={500}>
                    {isZh ? "创建独立 Git Worktree 隔离工作区" : "Isolate in dedicated Git Worktree"}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {isZh
                      ? "多 Agent 并行改代码时互不冲突，删除任务时自动清理 Worktree"
                      : "Prevents branch conflicts when multiple agents run concurrently"}
                  </Typography>
                </span>
              }
            />
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2.5 }}>
          <Button onClick={onClose} color="inherit">
            {isZh ? "取消" : "Cancel"}
          </Button>
          <Button type="submit" variant="contained" disabled={busy || !title.trim()}>
            {busy ? (isZh ? "创建中…" : "Creating…") : isZh ? "创建任务" : "Create"}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
