import { useEffect, useMemo, useRef, useState } from "react";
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
  Divider,
  FormControl,
  FormControlLabel,
  MenuItem,
  Paper,
  Select,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import CallSplitRoundedIcon from "@mui/icons-material/CallSplitRounded";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import ChatBubbleOutlineRoundedIcon from "@mui/icons-material/ChatBubbleOutlineRounded";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import HistoryRoundedIcon from "@mui/icons-material/HistoryRounded";
import type {
  ForkCompareGroup,
  HarnessDetectionResult,
  HarnessId,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";
import { formatTaskStatus } from "../i18n.js";
import { DirectoryPickerDialog } from "./DirectoryPickerDialog.js";

interface ForkCompareDialogProps {
  open: boolean;
  sourceTask: TaskWorkspace | null;
  initialGroupId?: string;
  defaultRepoPath: string;
  recentWorkspaces: string[];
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
  onOpenArena?: (groupId: string) => void;
  onSelectTask: (taskId: string) => void;
  getHarnessLabel: (id: HarnessId) => string;
  isZh: boolean;
}

function folderLabel(repoPath: string): string {
  const parts = repoPath.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || repoPath;
}

function HarnessOptionRow({ id, label }: { id: HarnessId; label: string }) {
  const acc = HARNESS_ACCENTS[id] ?? HARNESS_ACCENTS.custom;
  return (
    <Stack direction="row" spacing={1} alignItems="center" minWidth={0}>
      <Avatar
        sx={{
          width: 20,
          height: 20,
          bgcolor: acc.bg,
          color: acc.fg,
          fontSize: 9.5,
          fontWeight: 700,
          flexShrink: 0,
        }}
      >
        {acc.short}
      </Avatar>
      <Typography variant="body2" noWrap>
        {label}
      </Typography>
    </Stack>
  );
}

export function ForkCompareDialog({
  open,
  sourceTask,
  initialGroupId,
  defaultRepoPath,
  recentWorkspaces,
  harnesses,
  tasks,
  eventsByTask,
  forkGroups,
  onClose,
  onForkCreated,
  onOpenArena,
  onSelectTask,
  getHarnessLabel,
  isZh,
}: ForkCompareDialogProps) {
  const installedHarnesses = useMemo(() => harnesses.filter((h) => h.installed), [harnesses]);
  const availableHarnesses = installedHarnesses.length > 0 ? installedHarnesses : harnesses;

  const [contextMode, setContextMode] = useState<"none" | "session">("session");
  const [srcHarnessId, setSrcHarnessId] = useState<HarnessId>(
    sourceTask?.activeHarnessId ?? availableHarnesses[0]?.id ?? "codex",
  );
  const [srcWorkspace, setSrcWorkspace] = useState<string>(sourceTask?.repoPath ?? defaultRepoPath);
  const [srcSessionId, setSrcSessionId] = useState<string>(sourceTask?.id ?? "");

  const [freshRepoPath, setFreshRepoPath] = useState<string>(defaultRepoPath);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [harnessA, setHarnessA] = useState<HarnessId>(availableHarnesses[0]?.id ?? "claude-code");
  const [harnessB, setHarnessB] = useState<HarnessId>(
    availableHarnesses[1]?.id ?? availableHarnesses[0]?.id ?? "codex",
  );
  const [prompt, setPrompt] = useState("");
  const [useWorktrees, setUseWorktrees] = useState(true);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [activeGroupId, setActiveGroupId] = useState<string>("");
  const wasOpenRef = useRef(false);

  // Cascading Level 1 -> Level 2 -> Level 3 options
  const workspacesForSrcHarness = useMemo(() => {
    const set = new Set<string>();
    for (const t of tasks) {
      if (t.activeHarnessId === srcHarnessId) set.add(t.repoPath);
    }
    return Array.from(set);
  }, [tasks, srcHarnessId]);

  const sessionsForSrcWorkspace = useMemo(
    () =>
      tasks.filter((t) => t.activeHarnessId === srcHarnessId && t.repoPath === srcWorkspace),
    [tasks, srcHarnessId, srcWorkspace],
  );

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setSubmitError(null);
      if (initialGroupId) {
        setActiveGroupId(initialGroupId);
      } else if (forkGroups.length > 0 && !activeGroupId) {
        setActiveGroupId(forkGroups[0].id);
      }

      if (sourceTask) {
        setContextMode("session");
        setSrcHarnessId(sourceTask.activeHarnessId);
        setSrcWorkspace(sourceTask.repoPath);
        setSrcSessionId(sourceTask.id);
        setFreshRepoPath(sourceTask.repoPath);
      } else {
        setContextMode("none");
        setFreshRepoPath(defaultRepoPath);
      }

      if (availableHarnesses.length >= 2) {
        setHarnessA(availableHarnesses[0].id);
        setHarnessB(availableHarnesses[1].id);
      }
    }
    wasOpenRef.current = open;
  }, [open, initialGroupId, sourceTask, defaultRepoPath, availableHarnesses, forkGroups, activeGroupId]);

  // Keep cascading level 2 & 3 valid when level 1 changes
  useEffect(() => {
    if (workspacesForSrcHarness.length === 0) {
      setSrcWorkspace("");
      setSrcSessionId("");
      return;
    }
    if (!workspacesForSrcHarness.includes(srcWorkspace)) {
      const nextWs = workspacesForSrcHarness[0];
      setSrcWorkspace(nextWs);
      const firstSess = tasks.find(
        (t) => t.activeHarnessId === srcHarnessId && t.repoPath === nextWs,
      );
      setSrcSessionId(firstSess?.id ?? "");
    }
  }, [srcHarnessId, workspacesForSrcHarness, srcWorkspace, tasks]);

  useEffect(() => {
    if (sessionsForSrcWorkspace.length === 0) {
      setSrcSessionId("");
      return;
    }
    if (!sessionsForSrcWorkspace.some((s) => s.id === srcSessionId)) {
      setSrcSessionId(sessionsForSrcWorkspace[0].id);
    }
  }, [sessionsForSrcWorkspace, srcSessionId]);

  const activeGroup = forkGroups.find((g) => g.id === activeGroupId) ?? forkGroups[0] ?? null;
  const leftTask = activeGroup ? tasks.find((t) => t.id === activeGroup.leftTaskId) : undefined;
  const rightTask = activeGroup ? tasks.find((t) => t.id === activeGroup.rightTaskId) : undefined;

  async function handleStartFork(e: React.FormEvent) {
    e.preventDefault();
    if (!prompt.trim()) return;
    setBusy(true);
    setSubmitError(null);
    try {
      const res = await fetch("/api/fork-compare", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sourceTaskId: contextMode === "session" && srcSessionId ? srcSessionId : null,
          repoPath: contextMode === "none" ? freshRepoPath : undefined,
          prompt: prompt.trim(),
          harnessA,
          harnessB,
          useWorktrees,
          autoRun: true,
          locale: isZh ? "zh" : "en",
        }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setSubmitError(
          err.error || (isZh ? "启动分叉对比失败，请检查工作区路径。" : "Failed to start Fork & Compare."),
        );
        return;
      }
      const data = (await res.json()) as {
        group: ForkCompareGroup;
        leftTask: TaskWorkspace;
        rightTask: TaskWorkspace;
      };
      onForkCreated(data);
      setActiveGroupId(data.group.id);
      setPrompt("");
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : isZh
            ? "启动分叉对比失败，请检查守护进程连接。"
            : "Failed to start Fork & Compare.",
      );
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
          borderRadius: "14px",
          display: "flex",
          flexDirection: "column",
          gap: 1.25,
          minWidth: 0,
        }}
      >
        <Stack direction="row" alignItems="center" justifyContent="space-between">
          <Stack direction="row" spacing={1} alignItems="center">
            <Chip size="small" color="primary" label={sideLabel} />
            <HarnessOptionRow
              id={task.activeHarnessId}
              label={getHarnessLabel(task.activeHarnessId)}
            />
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
                    : task.status === "waiting_approval" || task.status === "blocked"
                      ? "warning"
                      : "default"
            }
            label={formatTaskStatus(task.status, isZh)}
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
            minHeight: 150,
            maxHeight: 240,
            overflow: "auto",
            p: 1.5,
            borderRadius: "10px",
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
          {isZh ? "切到左侧查看完整对话与 Diff" : "Open Session & Full Diff"}
        </Button>
      </Paper>
    );
  }

  return (
    <>
      <Dialog open={open} onClose={onClose} fullWidth maxWidth="md">
        <DialogTitle component="div" sx={{ pb: 0.75 }}>
          <Typography variant="h6" fontWeight={700} fontSize={18}>
            {isZh ? "分叉对比（Fork & Compare）" : "Fork & Compare"}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
            {isZh
              ? "可从空白上下文开始，或按「Harness → 工作区 → 会话」精确指定一个源会话继承上下文，双分支并行解题。"
              : "Start fresh or pick a base session via Harness → Workspace → Session to compare two agents."}
          </Typography>
        </DialogTitle>

        <DialogContent sx={{ pt: "16px !important" }}>
          <Stack spacing={2.25}>
            <form onSubmit={handleStartFork}>
              <Stack spacing={2}>
                {submitError && (
                  <Alert severity="error" variant="outlined" sx={{ borderRadius: "10px", fontSize: 12.5 }}>
                    {submitError}
                  </Alert>
                )}

                {/* Context Mode Switcher Cards */}
                <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.25 }}>
                  <Paper
                    variant="outlined"
                    onClick={() => setContextMode("session")}
                    sx={{
                      px: 1.75,
                      py: 1.25,
                      borderRadius: "12px",
                      cursor: "pointer",
                      borderWidth: contextMode === "session" ? 2 : 1,
                      borderColor: contextMode === "session" ? "primary.main" : "divider",
                      bgcolor:
                        contextMode === "session"
                          ? (t) =>
                              t.palette.mode === "dark"
                                ? "rgba(138,180,248,0.10)"
                                : "#EEF4FF"
                          : "transparent",
                    }}
                  >
                    <Stack direction="row" spacing={1} alignItems="center">
                      <HistoryRoundedIcon
                        fontSize="small"
                        color={contextMode === "session" ? "primary" : "action"}
                      />
                      <Box>
                        <Typography variant="subtitle2" fontWeight={600}>
                          {isZh ? "基于已有 Session" : "Fork from Existing Session"}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {isZh ? "按层级选定会话并继承上下文" : "Inherit context via 3-step picker"}
                        </Typography>
                      </Box>
                    </Stack>
                  </Paper>

                  <Paper
                    variant="outlined"
                    onClick={() => setContextMode("none")}
                    sx={{
                      px: 1.75,
                      py: 1.25,
                      borderRadius: "12px",
                      cursor: "pointer",
                      borderWidth: contextMode === "none" ? 2 : 1,
                      borderColor: contextMode === "none" ? "primary.main" : "divider",
                      bgcolor:
                        contextMode === "none"
                          ? (t) =>
                              t.palette.mode === "dark"
                                ? "rgba(138,180,248,0.10)"
                                : "#EEF4FF"
                          : "transparent",
                    }}
                  >
                    <Stack direction="row" spacing={1} alignItems="center">
                      <AutoAwesomeOutlinedIcon
                        fontSize="small"
                        color={contextMode === "none" ? "primary" : "action"}
                      />
                      <Box>
                        <Typography variant="subtitle2" fontWeight={600}>
                          {isZh ? "无上下文（全新对比）" : "Fresh Context"}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {isZh ? "直接针对选定项目目录对比" : "Compare directly on a workspace"}
                        </Typography>
                      </Box>
                    </Stack>
                  </Paper>
                </Box>

                {/* Cascading 3-Step Selector: Harness -> Workspace -> Session */}
                {contextMode === "session" ? (
                  <Paper
                    variant="outlined"
                    sx={{
                      p: 1.75,
                      borderRadius: "14px",
                      bgcolor: (t) =>
                        t.palette.mode === "dark" ? "rgba(255,255,255,0.02)" : "#FAFBFD",
                    }}
                  >
                    <Box
                      sx={{
                        display: "grid",
                        gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr 1.4fr" },
                        gap: 1.25,
                      }}
                    >
                      <Box>
                        <Typography
                          variant="caption"
                          fontWeight={600}
                          color="text.secondary"
                          sx={{ mb: 0.6, display: "block" }}
                        >
                          {isZh ? "1. 选择来源 Harness" : "1. Source Harness"}
                        </Typography>
                        <FormControl size="small" fullWidth>
                          <Select
                            value={srcHarnessId}
                            onChange={(e) => setSrcHarnessId(e.target.value as HarnessId)}
                            sx={{ borderRadius: "10px", bgcolor: "background.paper" }}
                            renderValue={(val) => (
                              <HarnessOptionRow
                                id={val as HarnessId}
                                label={getHarnessLabel(val as HarnessId)}
                              />
                            )}
                          >
                            {availableHarnesses.map((h) => (
                              <MenuItem key={h.id} value={h.id}>
                                <HarnessOptionRow id={h.id} label={h.descriptor.displayName} />
                              </MenuItem>
                            ))}
                          </Select>
                        </FormControl>
                      </Box>

                      <Box>
                        <Typography
                          variant="caption"
                          fontWeight={600}
                          color="text.secondary"
                          sx={{ mb: 0.6, display: "block" }}
                        >
                          {isZh ? "2. 选择对应目录" : "2. Workspace"}
                        </Typography>
                        <FormControl size="small" fullWidth disabled={workspacesForSrcHarness.length === 0}>
                          <Select
                            value={srcWorkspace}
                            onChange={(e) => setSrcWorkspace(e.target.value)}
                            sx={{ borderRadius: "10px", bgcolor: "background.paper" }}
                            displayEmpty
                            renderValue={(val) => (
                              <Stack direction="row" spacing={0.85} alignItems="center" minWidth={0}>
                                <FolderOutlinedIcon sx={{ fontSize: 16, color: "text.secondary" }} />
                                <Typography variant="body2" noWrap>
                                  {val ? folderLabel(String(val)) : isZh ? "无可用目录" : "None"}
                                </Typography>
                              </Stack>
                            )}
                          >
                            {workspacesForSrcHarness.map((ws) => (
                              <MenuItem key={ws} value={ws}>
                                <Stack direction="row" spacing={1} alignItems="center" minWidth={0}>
                                  <FolderOutlinedIcon sx={{ fontSize: 16, color: "text.secondary" }} />
                                  <Box minWidth={0}>
                                    <Typography variant="body2" fontWeight={500} noWrap>
                                      {folderLabel(ws)}
                                    </Typography>
                                    <Typography
                                      variant="caption"
                                      color="text.secondary"
                                      noWrap
                                      sx={{ display: "block", fontSize: 10.5 }}
                                    >
                                      {ws}
                                    </Typography>
                                  </Box>
                                </Stack>
                              </MenuItem>
                            ))}
                          </Select>
                        </FormControl>
                      </Box>

                      <Box>
                        <Typography
                          variant="caption"
                          fontWeight={600}
                          color="text.secondary"
                          sx={{ mb: 0.6, display: "block" }}
                        >
                          {isZh ? "3. 选择具体对话" : "3. Session"}
                        </Typography>
                        <FormControl size="small" fullWidth disabled={sessionsForSrcWorkspace.length === 0}>
                          <Select
                            value={srcSessionId}
                            onChange={(e) => setSrcSessionId(e.target.value)}
                            sx={{ borderRadius: "10px", bgcolor: "background.paper" }}
                            displayEmpty
                            renderValue={(val) => {
                              const found = sessionsForSrcWorkspace.find((s) => s.id === val);
                              return (
                                <Stack direction="row" spacing={0.85} alignItems="center" minWidth={0}>
                                  <ChatBubbleOutlineRoundedIcon
                                    sx={{ fontSize: 15, color: "primary.main", flexShrink: 0 }}
                                  />
                                  <Typography variant="body2" noWrap>
                                    {found ? found.title : isZh ? "无可用对话" : "No session"}
                                  </Typography>
                                </Stack>
                              );
                            }}
                          >
                            {sessionsForSrcWorkspace.map((sess) => (
                              <MenuItem key={sess.id} value={sess.id}>
                                <Stack direction="row" spacing={1} alignItems="center" minWidth={0}>
                                  <ChatBubbleOutlineRoundedIcon
                                    sx={{ fontSize: 15, color: "text.secondary", flexShrink: 0 }}
                                  />
                                  <Typography variant="body2" noWrap>
                                    {sess.title}
                                  </Typography>
                                </Stack>
                              </MenuItem>
                            ))}
                          </Select>
                        </FormControl>
                      </Box>
                    </Box>
                  </Paper>
                ) : (
                  <Paper
                    variant="outlined"
                    onClick={() => setPickerOpen(true)}
                    sx={{
                      px: 1.5,
                      py: 1,
                      borderRadius: "12px",
                      cursor: "pointer",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      bgcolor: "action.hover",
                    }}
                  >
                    <Stack direction="row" spacing={1} alignItems="center" minWidth={0}>
                      <FolderOpenRoundedIcon fontSize="small" color="primary" />
                      <Typography
                        variant="body2"
                        noWrap
                        sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 12.5 }}
                      >
                        {freshRepoPath}
                      </Typography>
                    </Stack>
                    <Button size="small" variant="outlined" sx={{ height: 28, fontSize: 12 }}>
                      {isZh ? "选择工作区" : "Browse"}
                    </Button>
                  </Paper>
                )}

                {/* Branch A & B Harness Pickers with Branded Icons */}
                <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" }, gap: 1.5 }}>
                  <Box>
                    <Typography
                      variant="caption"
                      fontWeight={600}
                      color="text.secondary"
                      sx={{ mb: 0.6, display: "block" }}
                    >
                      {isZh ? "分支 A · 执行 Agent" : "Branch A · Agent"}
                    </Typography>
                    <FormControl size="small" fullWidth>
                      <Select
                        value={harnessA}
                        onChange={(e) => setHarnessA(e.target.value as HarnessId)}
                        sx={{ borderRadius: "10px" }}
                        renderValue={(val) => (
                          <HarnessOptionRow
                            id={val as HarnessId}
                            label={getHarnessLabel(val as HarnessId)}
                          />
                        )}
                      >
                        {availableHarnesses.map((h) => (
                          <MenuItem key={h.id} value={h.id}>
                            <HarnessOptionRow id={h.id} label={h.descriptor.displayName} />
                          </MenuItem>
                        ))}
                      </Select>
                    </FormControl>
                  </Box>

                  <Box>
                    <Typography
                      variant="caption"
                      fontWeight={600}
                      color="text.secondary"
                      sx={{ mb: 0.6, display: "block" }}
                    >
                      {isZh ? "分支 B · 执行 Agent" : "Branch B · Agent"}
                    </Typography>
                    <FormControl size="small" fullWidth>
                      <Select
                        value={harnessB}
                        onChange={(e) => setHarnessB(e.target.value as HarnessId)}
                        sx={{ borderRadius: "10px" }}
                        renderValue={(val) => (
                          <HarnessOptionRow
                            id={val as HarnessId}
                            label={getHarnessLabel(val as HarnessId)}
                          />
                        )}
                      >
                        {availableHarnesses.map((h) => (
                          <MenuItem key={h.id} value={h.id}>
                            <HarnessOptionRow id={h.id} label={h.descriptor.displayName} />
                          </MenuItem>
                        ))}
                      </Select>
                    </FormControl>
                  </Box>
                </Box>

                <Box>
                  <Typography
                    variant="caption"
                    fontWeight={600}
                    color="text.secondary"
                    sx={{ mb: 0.6, display: "block" }}
                  >
                    {isZh ? "对比任务指令（同时发给 A 与 B 并行执行）" : "Shared Prompt"}
                  </Typography>
                  <TextField
                    fullWidth
                    multiline
                    minRows={2}
                    size="small"
                    placeholder={
                      isZh
                        ? "例如：分析当前仓库结构并给出一个最简优化方案"
                        : "e.g. Inspect this repo and propose the cleanest refactor"
                    }
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    sx={{ "& .MuiOutlinedInput-root": { borderRadius: "10px" } }}
                  />
                </Box>

                <Stack direction="row" alignItems="center" justifyContent="space-between">
                  <FormControlLabel
                    control={
                      <Switch
                        size="small"
                        checked={useWorktrees}
                        onChange={(e) => setUseWorktrees(e.target.checked)}
                      />
                    }
                    label={
                      <Typography variant="body2">
                        {isZh ? "为 A/B 各自切出独立 Git Worktree" : "Isolate A/B in Git Worktrees"}
                      </Typography>
                    }
                  />
                  <Button
                    type="submit"
                    variant="contained"
                    disabled={busy || !prompt.trim()}
                    startIcon={<CallSplitRoundedIcon />}
                    sx={{ px: 2.25 }}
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
                  <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1}>
                    <Typography variant="subtitle2">
                      {isZh ? "已有分叉对比组（可进入主画布双栏竞技场并排审阅）" : "Existing Fork Comparisons"}
                    </Typography>
                    <Stack direction="row" spacing={1} alignItems="center">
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
                      {onOpenArena && (
                        <Button
                          size="small"
                          variant="outlined"
                          startIcon={<CallSplitRoundedIcon />}
                          onClick={() => {
                            onOpenArena(activeGroup.id);
                            onClose();
                          }}
                        >
                          {isZh ? "进入双栏竞技场" : "Open Arena"}
                        </Button>
                      )}
                    </Stack>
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
        <DialogActions sx={{ px: 3, pb: 2.25 }}>
          <Button onClick={onClose}>{isZh ? "关闭" : "Close"}</Button>
        </DialogActions>
      </Dialog>

      <DirectoryPickerDialog
        open={pickerOpen}
        initialPath={freshRepoPath}
        recentWorkspaces={recentWorkspaces}
        onClose={() => setPickerOpen(false)}
        onSelect={(p) => setFreshRepoPath(p)}
        isZh={isZh}
      />
    </>
  );
}
