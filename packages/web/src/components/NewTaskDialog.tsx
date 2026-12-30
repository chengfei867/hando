import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  Stack,
  Switch,
  Typography,
} from "@mui/material";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import AutoAwesomeRoundedIcon from "@mui/icons-material/AutoAwesomeRounded";
import type { HarnessDetectionResult, HarnessId, HarnessModelConfig } from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";
import { DirectoryPickerDialog } from "./DirectoryPickerDialog.js";

function folderBaseName(p: string): string {
  const parts = p.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || p;
}

interface NewTaskDialogProps {
  open: boolean;
  defaultRepoPath: string;
  defaultHarnessId?: HarnessId;
  harnesses: HarnessDetectionResult[];
  harnessModels: HarnessModelConfig;
  recentWorkspaces: string[];
  onClose: () => void;
  onCreate: (input: {
    title?: string;
    repoPath: string;
    activeHarnessId: HarnessId;
    useWorktree: boolean;
  }) => Promise<void>;
  isZh: boolean;
}

export function NewTaskDialog({
  open,
  defaultRepoPath,
  defaultHarnessId,
  harnesses,
  harnessModels,
  recentWorkspaces,
  onClose,
  onCreate,
  isZh,
}: NewTaskDialogProps) {
  const installedHarnesses = harnesses.filter((h) => h.installed);
  const availableHarnesses = installedHarnesses.length > 0 ? installedHarnesses : harnesses;

  const [repoPath, setRepoPath] = useState(defaultRepoPath);
  const [harnessId, setHarnessId] = useState<HarnessId>(
    defaultHarnessId ?? availableHarnesses[0]?.id ?? "codex",
  );
  const [useWorktree, setUseWorktree] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  // Only initialize draft defaults when open transitions false -> true
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setRepoPath(defaultRepoPath);
      const preferred =
        defaultHarnessId && availableHarnesses.some((h) => h.id === defaultHarnessId)
          ? defaultHarnessId
          : (availableHarnesses[0]?.id ?? "codex");
      setHarnessId(preferred);
      setSubmitError(null);
    }
    wasOpenRef.current = open;
  }, [open, defaultRepoPath, defaultHarnessId, availableHarnesses]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setSubmitError(null);
    try {
      await onCreate({
        title: "",
        repoPath: repoPath.trim() || defaultRepoPath,
        activeHarnessId: harnessId,
        useWorktree,
      });
      setUseWorktree(false);
      onClose();
    } catch (err) {
      setSubmitError(
        err instanceof Error && err.message
          ? err.message
          : isZh
            ? "创建会话失败，请检查工作区路径或守护进程连接。"
            : "Failed to create session. Please check workspace path or daemon status.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Dialog open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="sm">
        <form onSubmit={handleSubmit}>
          <DialogTitle component="div" sx={{ pb: 0.75 }}>
            <Typography variant="h6" fontWeight={700} fontSize={18}>
              {isZh ? "新建 Agent Session" : "New Agent Session"}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
              {isZh
                ? "选择已接入的 Agent 与本地工作区目录，立即开始新的协作会话。"
                : "Choose an installed agent and local workspace folder to begin."}
            </Typography>
          </DialogTitle>

          <DialogContent sx={{ pt: 2 }}>
            <Stack spacing={2.5}>
              {submitError && (
                <Alert severity="error" variant="outlined" sx={{ borderRadius: "10px", fontSize: 12.5 }}>
                  {submitError}
                </Alert>
              )}

              {/* 1. Workspace Directory with Click-to-Pick Modal + Quick Recent Folders */}
              <Box>
                <Typography variant="caption" fontWeight={600} color="text.secondary" sx={{ mb: 0.75, display: "block" }}>
                  {isZh ? "所属工作区 / 本地项目目录" : "Workspace Directory"}
                </Typography>
                <Paper
                  variant="outlined"
                  onClick={() => setPickerOpen(true)}
                  sx={{
                    px: 1.5,
                    py: 1.1,
                    borderRadius: "10px",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1.5,
                    bgcolor: "action.hover",
                    transition: "all 160ms ease",
                    "&:hover": {
                      borderColor: "primary.main",
                      bgcolor: "background.paper",
                    },
                  }}
                >
                  <Stack direction="row" spacing={1.25} alignItems="center" minWidth={0}>
                    <FolderOpenRoundedIcon color="primary" fontSize="small" />
                    <Box minWidth={0}>
                      <Typography
                        variant="body2"
                        fontWeight={600}
                        noWrap
                        sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 12.5 }}
                      >
                        {repoPath || defaultRepoPath}
                      </Typography>
                    </Box>
                  </Stack>
                  <Button
                    size="small"
                    variant="outlined"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPickerOpen(true);
                    }}
                    sx={{ flexShrink: 0, height: 28, fontSize: 12 }}
                  >
                    {isZh ? "选择目录" : "Browse"}
                  </Button>
                </Paper>
                {recentWorkspaces.length > 1 && (
                  <Stack direction="row" spacing={0.65} flexWrap="wrap" useFlexGap sx={{ mt: 0.9 }}>
                    {recentWorkspaces.slice(0, 6).map((ws) => {
                      const active = (repoPath || defaultRepoPath) === ws;
                      return (
                        <Chip
                          key={ws}
                          size="small"
                          clickable
                          icon={<FolderOutlinedIcon sx={{ fontSize: "13px !important" }} />}
                          label={folderBaseName(ws)}
                          color={active ? "primary" : "default"}
                          variant={active ? "filled" : "outlined"}
                          onClick={() => setRepoPath(ws)}
                          sx={{ height: 23, fontSize: 11.5 }}
                        />
                      );
                    })}
                  </Stack>
                )}
              </Box>

              {/* 3. Visual Harness Selector Cards */}
              <Box>
                <Typography variant="caption" fontWeight={600} color="text.secondary" sx={{ mb: 0.85, display: "block" }}>
                  {isZh ? "选择所属 Agent Harness" : "Select Agent Harness"}
                </Typography>
                <Box
                  sx={{
                    display: "grid",
                    gridTemplateColumns: { xs: "1fr", sm: "repeat(3, 1fr)" },
                    gap: 1.25,
                  }}
                >
                  {availableHarnesses.map((h) => {
                    const selected = h.id === harnessId;
                    const acc = HARNESS_ACCENTS[h.id] ?? HARNESS_ACCENTS.custom;
                    const modelText = harnessModels[h.id] || h.defaultModel;

                    return (
                      <Paper
                        key={h.id}
                        variant="outlined"
                        onClick={() => setHarnessId(h.id)}
                        sx={{
                          p: 1.5,
                          borderRadius: "12px",
                          cursor: "pointer",
                          position: "relative",
                          borderWidth: selected ? 2 : 1,
                          borderColor: selected ? "primary.main" : "divider",
                          bgcolor: selected
                            ? (t) =>
                                t.palette.mode === "dark"
                                  ? "rgba(138,180,248,0.12)"
                                  : "#EEF4FF"
                            : "background.paper",
                          transition: "all 160ms cubic-bezier(0.22, 1, 0.36, 1)",
                          "&:hover": {
                            borderColor: "primary.main",
                            transform: "translateY(-1px)",
                          },
                        }}
                      >
                        {selected && (
                          <CheckCircleRoundedIcon
                            color="primary"
                            sx={{ position: "absolute", top: 8, right: 8, fontSize: 16 }}
                          />
                        )}
                        <Stack spacing={0.75}>
                          <Avatar
                            sx={{
                              width: 28,
                              height: 28,
                              bgcolor: acc.bg,
                              color: acc.fg,
                              fontSize: 11,
                              fontWeight: 700,
                            }}
                          >
                            {acc.short}
                          </Avatar>
                          <Typography variant="subtitle2" fontWeight={650} noWrap>
                            {h.descriptor.displayName}
                          </Typography>
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            noWrap
                            sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 11 }}
                          >
                            {modelText || h.descriptor.vendor}
                          </Typography>
                        </Stack>
                      </Paper>
                    );
                  })}
                </Box>
              </Box>

              {/* 4. Git Worktree toggle card */}
              <Paper
                variant="outlined"
                onClick={() => setUseWorktree((v) => !v)}
                sx={{
                  px: 1.75,
                  py: 1.25,
                  borderRadius: "12px",
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 2,
                  bgcolor: "action.hover",
                }}
              >
                <Stack direction="row" spacing={1.25} alignItems="center">
                  <AccountTreeOutlinedIcon color={useWorktree ? "primary" : "action"} fontSize="small" />
                  <Box>
                    <Typography variant="body2" fontWeight={600}>
                      {isZh ? "独立 Git Worktree 分支隔离" : "Isolate in Git Worktree"}
                    </Typography>
                    <Typography variant="caption" color="text.secondary">
                      {isZh
                        ? "多 Agent 并行修改同一仓库时互不冲突，删除会话时自动清理"
                        : "Prevents conflicts when multiple agents edit the same repo"}
                    </Typography>
                  </Box>
                </Stack>
                <Switch
                  checked={useWorktree}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setUseWorktree(e.target.checked)}
                />
              </Paper>

              <Stack direction="row" spacing={0.75} alignItems="center" sx={{ px: 0.5 }}>
                <AutoAwesomeRoundedIcon sx={{ fontSize: 14, color: "primary.main", opacity: 0.85 }} />
                <Typography variant="caption" color="text.secondary" sx={{ fontSize: 11.5 }}>
                  {isZh
                    ? "无需手填标题，发送首条消息后将由 AI 自动生成会话标题（支持左侧双击随时改名）。"
                    : "No manual title needed — AI will automatically title this session from your first message."}
                </Typography>
              </Stack>
            </Stack>
          </DialogContent>

          <DialogActions sx={{ px: 3, pb: 2.5, pt: 1 }}>
            <Button onClick={onClose} color="inherit" disabled={busy}>
              {isZh ? "取消" : "Cancel"}
            </Button>
            <Button type="submit" variant="contained" disabled={busy} sx={{ px: 2.5 }}>
              {busy ? (isZh ? "创建中…" : "Creating…") : isZh ? "创建会话" : "Create Session"}
            </Button>
          </DialogActions>
        </form>
      </Dialog>

      <DirectoryPickerDialog
        open={pickerOpen}
        initialPath={repoPath || defaultRepoPath}
        recentWorkspaces={recentWorkspaces}
        onClose={() => setPickerOpen(false)}
        onSelect={(selectedPath) => setRepoPath(selectedPath)}
        isZh={isZh}
      />
    </>
  );
}
