import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  AppBar,
  Avatar,
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  CssBaseline,
  Divider,
  IconButton,
  InputBase,
  LinearProgress,
  List,
  ListItemButton,
  ListItemText,
  Menu,
  MenuItem,
  Paper,
  Snackbar,
  Stack,
  Tab,
  Tabs,
  ThemeProvider,
  Toolbar,
  Tooltip,
  Typography,
  type PaletteMode,
} from "@mui/material";
import MenuRoundedIcon from "@mui/icons-material/MenuRounded";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import SwapHorizRoundedIcon from "@mui/icons-material/SwapHorizRounded";
import CallSplitRoundedIcon from "@mui/icons-material/CallSplitRounded";
import ViewSidebarOutlinedIcon from "@mui/icons-material/ViewSidebarOutlined";
import HelpOutlineRoundedIcon from "@mui/icons-material/HelpOutlineRounded";
import LightModeOutlinedIcon from "@mui/icons-material/LightModeOutlined";
import DarkModeOutlinedIcon from "@mui/icons-material/DarkModeOutlined";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import SendRoundedIcon from "@mui/icons-material/SendRounded";
import StopRoundedIcon from "@mui/icons-material/StopRounded";
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import PublicRoundedIcon from "@mui/icons-material/PublicRounded";
import TerminalRoundedIcon from "@mui/icons-material/TerminalRounded";
import DifferenceOutlinedIcon from "@mui/icons-material/DifferenceOutlined";
import SmartToyOutlinedIcon from "@mui/icons-material/SmartToyOutlined";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import CheckCircleOutlineRoundedIcon from "@mui/icons-material/CheckCircleOutlineRounded";
import ReportProblemOutlinedIcon from "@mui/icons-material/ReportProblemOutlined";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import type {
  BrowserStageState,
  ForkCompareGroup,
  HandoffLocale,
  HarnessDetectionResult,
  HarnessId,
  StageTab,
  TaskWorkspace,
  UnifiedEvent,
  WsClientMessage,
  WsServerMessage,
} from "@hando/protocol";
import { createHandoTheme } from "./theme.js";
import { BrowserStagePane } from "./components/BrowserStagePane.js";
import { DiffStagePane, type GitSnapshotData } from "./components/DiffStagePane.js";
import { ForkCompareDialog } from "./components/ForkCompareDialog.js";
import { GuideDialog } from "./components/GuideDialog.js";
import { HandoffDialog } from "./components/HandoffDialog.js";
import { NewTaskDialog } from "./components/NewTaskDialog.js";
import { TerminalPane } from "./components/TerminalPane.js";

type ComposerMode = "run" | "decision" | "deadEnd";

type PtyHandlers = {
  onData: (data: string) => void;
  onOpened?: (info: { command: string; cwd: string }) => void;
  onExit?: (code: number | null) => void;
};

export function App() {
  const [locale, setLocale] = useState<HandoffLocale>("zh");
  const [themeMode, setThemeMode] = useState<PaletteMode>("light");
  const isZh = locale === "zh";
  const theme = useMemo(() => createHandoTheme(themeMode), [themeMode]);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [stageOpen, setStageOpen] = useState(true);
  const [stageTab, setStageTab] = useState<StageTab>("browser");

  const [harnesses, setHarnesses] = useState<HarnessDetectionResult[]>([]);
  const [tasks, setTasks] = useState<TaskWorkspace[]>([]);
  const [eventsByTask, setEventsByTask] = useState<Record<string, UnifiedEvent[]>>({});
  const [forkGroups, setForkGroups] = useState<ForkCompareGroup[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string>("");
  const [workspaceRoot, setWorkspaceRoot] = useState<string>("");
  const [browser, setBrowser] = useState<BrowserStageState | null>(null);
  const [latestFrame, setLatestFrame] = useState<{ data: string; width: number; height: number } | null>(
    null,
  );
  const [gitSnapshot, setGitSnapshot] = useState<GitSnapshotData | null>(null);
  const [daemonError, setDaemonError] = useState<string | null>(null);
  const [scanningHarnesses, setScanningHarnesses] = useState(false);

  const [composerMode, setComposerMode] = useState<ComposerMode>("run");
  const [composerText, setComposerText] = useState("");
  const [harnessMenuAnchor, setHarnessMenuAnchor] = useState<HTMLElement | null>(null);

  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [forkOpen, setForkOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [expandedNotes, setExpandedNotes] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const ptyListenersRef = useRef<Map<string, PtyHandlers>>(new Map());
  const chatBottomRef = useRef<HTMLDivElement | null>(null);

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) ?? tasks[0] ?? null,
    [tasks, selectedTaskId],
  );

  const currentEvents = useMemo(
    () => (selectedTask ? (eventsByTask[selectedTask.id] ?? []) : []),
    [eventsByTask, selectedTask],
  );

  const harnessLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of harnesses) map.set(h.id, h.descriptor.displayName);
    return map;
  }, [harnesses]);

  const getHarnessLabel = useCallback(
    (id: string) => harnessLabelMap.get(id) ?? id,
    [harnessLabelMap],
  );

  const sendWs = useCallback((msg: WsClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

  const subscribePty = useCallback((sessionId: string, handlers: PtyHandlers) => {
    ptyListenersRef.current.set(sessionId, handlers);
    return () => {
      ptyListenersRef.current.delete(sessionId);
    };
  }, []);

  const loadGitSnapshot = useCallback(async (repoPath?: string) => {
    try {
      const qs = repoPath ? `?path=${encodeURIComponent(repoPath)}` : "";
      const res = await fetch(`/api/workspace/git${qs}`);
      if (res.ok) {
        const data = (await res.json()) as { git: GitSnapshotData };
        setGitSnapshot(data.git);
      }
    } catch {
      // handled globally
    }
  }, []);

  const loadAll = useCallback(
    async (refreshHarnesses = false) => {
      setScanningHarnesses(true);
      try {
        const [healthRes, hRes, tRes, bRes] = await Promise.all([
          fetch("/api/health"),
          fetch(`/api/harnesses${refreshHarnesses ? "?refresh=1" : ""}`),
          fetch("/api/tasks"),
          fetch("/api/stage/browser"),
        ]);
        if (!healthRes.ok || !hRes.ok || !tRes.ok || !bRes.ok) {
          throw new Error("Daemon API unavailable");
        }
        const healthData = (await healthRes.json()) as { workspaceRoot: string };
        const hData = (await hRes.json()) as { harnesses: HarnessDetectionResult[] };
        const tData = (await tRes.json()) as {
          tasks: TaskWorkspace[];
          eventsByTask?: Record<string, UnifiedEvent[]>;
          forkGroups?: ForkCompareGroup[];
        };
        const bData = (await bRes.json()) as { browser: BrowserStageState };

        setWorkspaceRoot(healthData.workspaceRoot);
        setHarnesses(hData.harnesses);
        setTasks(tData.tasks);
        setEventsByTask(tData.eventsByTask ?? {});
        setForkGroups(tData.forkGroups ?? []);
        setSelectedTaskId((prev) => prev || tData.tasks[0]?.id || "");
        setBrowser(bData.browser);
        setDaemonError(null);

        const firstTask = tData.tasks[0];
        if (firstTask) {
          await loadGitSnapshot(firstTask.worktreePath || firstTask.repoPath);
        }

        if (refreshHarnesses) {
          const count = hData.harnesses.filter((h) => h.installed).length;
          setToast(isZh ? `已探测到 ${count} 个可用 Harness` : `Detected ${count} harnesses`);
        }
      } catch (err) {
        setDaemonError(err instanceof Error ? err.message : "Daemon offline");
      } finally {
        setScanningHarnesses(false);
      }
    },
    [loadGitSnapshot, isZh],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (selectedTask) {
      void loadGitSnapshot(selectedTask.worktreePath || selectedTask.repoPath);
    }
  }, [selectedTask?.id, selectedTask?.worktreePath, selectedTask?.repoPath, loadGitSnapshot]);

  // Real-time WebSocket connection for streaming output, browser frames, and PTY
  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | undefined;

    function connect() {
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onmessage = (evt) => {
        let msg: WsServerMessage;
        try {
          msg = JSON.parse(String(evt.data)) as WsServerMessage;
        } catch {
          return;
        }

        if (msg.type === "task_updated") {
          setTasks((prev) => {
            const exists = prev.some((t) => t.id === msg.task.id);
            return exists
              ? prev.map((t) => (t.id === msg.task.id ? msg.task : t))
              : [msg.task, ...prev];
          });
          if (msg.task.status === "completed") {
            void loadGitSnapshot(msg.task.worktreePath || msg.task.repoPath);
          }
          return;
        }

        if (msg.type === "task_event") {
          setEventsByTask((prev) => {
            const list = prev[msg.taskId] ?? [];
            if (list.some((e) => e.id === msg.event.id)) return prev;
            return { ...prev, [msg.taskId]: [...list, msg.event] };
          });
          return;
        }

        if (msg.type === "task_event_patch") {
          setEventsByTask((prev) => {
            const list = prev[msg.taskId];
            if (!list) return prev;
            return {
              ...prev,
              [msg.taskId]: list.map((e) =>
                e.id === msg.eventId && e.type === "assistant_message"
                  ? { ...e, content: msg.content, streaming: msg.streaming }
                  : e,
              ),
            };
          });
          return;
        }

        if (msg.type === "browser_state") {
          setBrowser(msg.browser);
          return;
        }

        if (msg.type === "browser_frame") {
          setLatestFrame({ data: msg.data, width: msg.width, height: msg.height });
          return;
        }

        if (msg.type === "pty_opened") {
          ptyListenersRef.current.get(msg.sessionId)?.onOpened?.({
            command: msg.command,
            cwd: msg.cwd,
          });
          return;
        }

        if (msg.type === "pty_data") {
          ptyListenersRef.current.get(msg.sessionId)?.onData(msg.data);
          return;
        }

        if (msg.type === "pty_exit") {
          ptyListenersRef.current.get(msg.sessionId)?.onExit?.(msg.exitCode);
        }
      };

      ws.onclose = () => {
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 1800);
        }
      };
    }

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [loadGitSnapshot]);

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [currentEvents.length]);

  useEffect(() => {
    document.documentElement.lang = isZh ? "zh-CN" : "en";
  }, [isZh]);

  async function handleCreateTask(input: {
    title: string;
    repoPath: string;
    activeHarnessId: HarnessId;
    useWorktree: boolean;
  }) {
    const res = await fetch("/api/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (res.ok) {
      const data = (await res.json()) as { task: TaskWorkspace; events: UnifiedEvent[] };
      setTasks((prev) => [data.task, ...prev.filter((t) => t.id !== data.task.id)]);
      setEventsByTask((prev) => ({ ...prev, [data.task.id]: data.events }));
      setSelectedTaskId(data.task.id);
      setToast(isZh ? `已创建任务「${data.task.title}」` : `Created "${data.task.title}"`);
    }
  }

  async function handleDeleteTask(taskId: string) {
    const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
    if (res.ok) {
      setTasks((prev) => {
        const next = prev.filter((t) => t.id !== taskId);
        if (selectedTaskId === taskId) {
          setSelectedTaskId(next[0]?.id ?? "");
        }
        return next;
      });
      setToast(isZh ? "任务已删除" : "Task deleted");
    }
  }

  async function handleSwitchHarness(nextHarnessId: HarnessId) {
    setHarnessMenuAnchor(null);
    if (!selectedTask || selectedTask.activeHarnessId === nextHarnessId) return;
    const res = await fetch(`/api/tasks/${encodeURIComponent(selectedTask.id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ activeHarnessId: nextHarnessId }),
    });
    if (res.ok) {
      const data = (await res.json()) as { task: TaskWorkspace };
      setTasks((prev) => prev.map((t) => (t.id === data.task.id ? data.task : t)));
      setToast(
        isZh
          ? `已切换当前 Harness 为 ${getHarnessLabel(nextHarnessId)}`
          : `Switched to ${getHarnessLabel(nextHarnessId)}`,
      );
    }
  }

  async function handleComposerSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    if (!selectedTask || !composerText.trim()) return;
    const text = composerText.trim();
    setComposerText("");

    if (composerMode === "decision" || composerMode === "deadEnd") {
      const patch =
        composerMode === "decision"
          ? { decisions: [...selectedTask.decisions, text] }
          : { deadEnds: [...selectedTask.deadEnds, text] };
      const res = await fetch(`/api/tasks/${encodeURIComponent(selectedTask.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const data = (await res.json()) as { task: TaskWorkspace };
        setTasks((prev) => prev.map((t) => (t.id === data.task.id ? data.task : t)));
        setExpandedNotes(true);
        setToast(
          composerMode === "decision"
            ? isZh
              ? "已记入任务决策（交接时自动打包）"
              : "Decision recorded"
            : isZh
              ? "已记入避坑清单（交接时自动打包）"
              : "Dead end recorded",
        );
      }
      return;
    }

    const res = await fetch(`/api/tasks/${encodeURIComponent(selectedTask.id)}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: text,
        harnessId: selectedTask.activeHarnessId,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { started: boolean; error?: string };
      if (!data.started && data.error) {
        setToast(data.error);
      }
    }
  }

  async function handleStopRun() {
    if (!selectedTask) return;
    await fetch(`/api/tasks/${encodeURIComponent(selectedTask.id)}/stop`, { method: "POST" });
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // ignore
    }
    setToast(isZh ? "已复制到剪贴板" : "Copied to clipboard");
  }

  const isTaskRunning = selectedTask?.status === "running";
  const noteCount = (selectedTask?.decisions.length ?? 0) + (selectedTask?.deadEnds.length ?? 0);

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />

      <Box
        sx={{
          display: "flex",
          flexDirection: "column",
          height: "100vh",
          bgcolor: "background.default",
        }}
      >
        <AppBar
          position="static"
          elevation={0}
          color="transparent"
          sx={{
            px: 1.5,
            height: 60,
            justifyContent: "center",
          }}
        >
          <Toolbar disableGutters sx={{ minHeight: 56, gap: 1.25 }}>
            <IconButton onClick={() => setSidebarOpen((v) => !v)} size="small">
              <MenuRoundedIcon />
            </IconButton>

            <Typography
              variant="h6"
              sx={{
                fontWeight: 700,
                letterSpacing: "-0.02em",
                mr: 1,
                color: "text.primary",
              }}
            >
              Hando
            </Typography>

            {selectedTask && (
              <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0 }}>
                <Typography
                  variant="body2"
                  color="text.secondary"
                  noWrap
                  sx={{ maxWidth: 260, display: { xs: "none", sm: "block" } }}
                >
                  {selectedTask.title}
                </Typography>

                <Chip
                  size="small"
                  label={getHarnessLabel(selectedTask.activeHarnessId)}
                  deleteIcon={<KeyboardArrowDownRoundedIcon />}
                  onDelete={(e) => setHarnessMenuAnchor(e.currentTarget as HTMLElement)}
                  onClick={(e) => setHarnessMenuAnchor(e.currentTarget)}
                  color="primary"
                  variant="outlined"
                />
              </Stack>
            )}

            <Box sx={{ flex: 1 }} />

            {daemonError && (
              <Chip
                size="small"
                color="error"
                label={isZh ? "控制面离线" : "Daemon Offline"}
              />
            )}

            <Button
              size="small"
              variant="contained"
              startIcon={<SwapHorizRoundedIcon />}
              disabled={!selectedTask}
              onClick={() => setHandoffOpen(true)}
              sx={{ px: 2 }}
            >
              {isZh ? "跨 Agent 交接" : "Handoff"}
            </Button>

            <Tooltip title={isZh ? "分叉对比（双 Agent 并行解题）" : "Fork & Compare"}>
              <IconButton size="small" onClick={() => setForkOpen(true)}>
                <CallSplitRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>

            <Tooltip title={stageOpen ? (isZh ? "收起右侧舞台" : "Hide stage") : isZh ? "展开右侧舞台" : "Show stage"}>
              <IconButton
                size="small"
                color={stageOpen ? "primary" : "default"}
                onClick={() => setStageOpen((v) => !v)}
              >
                <ViewSidebarOutlinedIcon fontSize="small" />
              </IconButton>
            </Tooltip>

            <Tooltip title={isZh ? "使用指南" : "Quick Guide"}>
              <IconButton size="small" onClick={() => setGuideOpen(true)}>
                <HelpOutlineRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>

            <Button
              size="small"
              color="inherit"
              onClick={() => setLocale((v) => (v === "zh" ? "en" : "zh"))}
              sx={{ minWidth: 44, px: 1, fontSize: 12.5 }}
            >
              {isZh ? "EN" : "中"}
            </Button>

            <Tooltip title={themeMode === "light" ? (isZh ? "深色模式" : "Dark mode") : isZh ? "浅色模式" : "Light mode"}>
              <IconButton
                size="small"
                onClick={() => setThemeMode((v) => (v === "light" ? "dark" : "light"))}
              >
                {themeMode === "light" ? (
                  <DarkModeOutlinedIcon fontSize="small" />
                ) : (
                  <LightModeOutlinedIcon fontSize="small" />
                )}
              </IconButton>
            </Tooltip>
          </Toolbar>
        </AppBar>

        <Menu
          anchorEl={harnessMenuAnchor}
          open={Boolean(harnessMenuAnchor)}
          onClose={() => setHarnessMenuAnchor(null)}
        >
          {harnesses.map((h) => (
            <MenuItem
              key={h.id}
              selected={h.id === selectedTask?.activeHarnessId}
              onClick={() => void handleSwitchHarness(h.id)}
            >
              <Stack direction="row" spacing={1} alignItems="center" sx={{ width: "100%" }}>
                <Box
                  sx={{
                    width: 8,
                    height: 8,
                    borderRadius: "50%",
                    bgcolor: h.installed ? "success.main" : "text.disabled",
                  }}
                />
                <Typography variant="body2">{h.descriptor.displayName}</Typography>
              </Stack>
            </MenuItem>
          ))}
        </Menu>

        <Box
          sx={{
            flex: 1,
            display: "flex",
            minHeight: 0,
            px: 1.5,
            pb: 1.5,
            gap: 1.5,
          }}
        >
          {sidebarOpen && (
            <Box
              sx={{
                width: 256,
                flexShrink: 0,
                display: "flex",
                flexDirection: "column",
                minHeight: 0,
                py: 0.5,
              }}
            >
              <Button
                variant="contained"
                startIcon={<AddRoundedIcon />}
                onClick={() => setNewTaskOpen(true)}
                sx={{ mb: 2, py: 1.1, justifyContent: "flex-start", px: 2.25 }}
              >
                {isZh ? "新建任务" : "New Task"}
              </Button>

              <Typography
                variant="caption"
                color="text.secondary"
                sx={{ px: 1.25, mb: 0.5, fontWeight: 600 }}
              >
                {isZh ? "任务列表" : "Tasks"}
              </Typography>

              <List dense sx={{ flex: 1, overflowY: "auto", px: 0.25 }}>
                {tasks.map((task) => {
                  const selected = task.id === selectedTask?.id;
                  return (
                    <ListItemButton
                      key={task.id}
                      selected={selected}
                      onClick={() => setSelectedTaskId(task.id)}
                      sx={{
                        borderRadius: 3,
                        mb: 0.5,
                        pr: 1,
                        "& .delete-btn": { opacity: 0, transition: "opacity 150ms" },
                        "&:hover .delete-btn": { opacity: 0.7 },
                      }}
                    >
                      <ListItemText
                        primary={
                          <Stack direction="row" spacing={0.75} alignItems="center">
                            {task.status === "running" && <CircularProgress size={12} />}
                            <Typography variant="body2" fontWeight={selected ? 600 : 500} noWrap>
                              {task.title}
                            </Typography>
                          </Stack>
                        }
                        secondary={
                          <Typography variant="caption" color="text.secondary" noWrap>
                            {getHarnessLabel(task.activeHarnessId)} · {task.branch ?? "main"}
                          </Typography>
                        }
                      />
                      {tasks.length > 1 && (
                        <IconButton
                          className="delete-btn"
                          size="small"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteTask(task.id);
                          }}
                        >
                          <DeleteOutlineRoundedIcon sx={{ fontSize: 16 }} />
                        </IconButton>
                      )}
                    </ListItemButton>
                  );
                })}
              </List>

              <Divider sx={{ my: 1.25 }} />

              <Stack
                direction="row"
                alignItems="center"
                justifyContent="space-between"
                sx={{ px: 1.25, mb: 0.5 }}
              >
                <Typography variant="caption" color="text.secondary" fontWeight={600}>
                  {isZh ? "本机 Harness" : "Local Harnesses"}
                </Typography>
                <IconButton
                  size="small"
                  disabled={scanningHarnesses}
                  onClick={() => void loadAll(true)}
                >
                  <RefreshRoundedIcon sx={{ fontSize: 15 }} />
                </IconButton>
              </Stack>

              <Stack spacing={0.25} sx={{ px: 0.5 }}>
                {harnesses.map((h) => (
                  <Tooltip
                    key={h.id}
                    placement="right"
                    title={
                      h.installed
                        ? `${h.binaryPath} (${h.detectedTransports.join(", ")})`
                        : isZh
                          ? `未检测到 (${h.descriptor.binaries.join(" / ")})`
                          : `Not found (${h.descriptor.binaries.join(" / ")})`
                    }
                  >
                    <Stack
                      direction="row"
                      alignItems="center"
                      justifyContent="space-between"
                      sx={{
                        px: 1,
                        py: 0.65,
                        borderRadius: 2,
                        "&:hover": { bgcolor: "action.hover" },
                      }}
                    >
                      <Stack direction="row" spacing={1} alignItems="center" minWidth={0}>
                        <Box
                          sx={{
                            width: 7,
                            height: 7,
                            borderRadius: "50%",
                            flexShrink: 0,
                            bgcolor: h.installed ? "success.main" : "text.disabled",
                          }}
                        />
                        <Typography variant="body2" fontSize={12.5} noWrap>
                          {h.descriptor.displayName}
                        </Typography>
                      </Stack>
                      <Typography variant="caption" color="text.secondary" fontSize={11}>
                        {h.installed ? (isZh ? "就绪" : "Ready") : "-"}
                      </Typography>
                    </Stack>
                  </Tooltip>
                ))}
              </Stack>
            </Box>
          )}

          {/* Main serene conversation & execution card */}
          <Paper
            elevation={0}
            sx={{
              flex: 1,
              minWidth: 0,
              borderRadius: 6,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              border: "1px solid",
              borderColor: "divider",
            }}
          >
            {isTaskRunning && <LinearProgress />}

            {noteCount > 0 && selectedTask && (
              <Box sx={{ px: 3, pt: 1.25 }}>
                <Button
                  size="small"
                  color="inherit"
                  endIcon={
                    <ExpandMoreRoundedIcon
                      sx={{
                        transform: expandedNotes ? "rotate(180deg)" : "none",
                        transition: "transform 180ms",
                      }}
                    />
                  }
                  onClick={() => setExpandedNotes((v) => !v)}
                  sx={{ fontSize: 12, color: "text.secondary" }}
                >
                  {isZh
                    ? `交接上下文摘要：${selectedTask.decisions.length} 条决策 · ${selectedTask.deadEnds.length} 条避坑点`
                    : `Handoff context: ${selectedTask.decisions.length} decisions · ${selectedTask.deadEnds.length} dead ends`}
                </Button>
                <Collapse in={expandedNotes}>
                  <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap sx={{ py: 1 }}>
                    {selectedTask.decisions.map((d, i) => (
                      <Chip
                        key={`d-${i}`}
                        size="small"
                        color="success"
                        variant="outlined"
                        icon={<CheckCircleOutlineRoundedIcon />}
                        label={d}
                      />
                    ))}
                    {selectedTask.deadEnds.map((d, i) => (
                      <Chip
                        key={`e-${i}`}
                        size="small"
                        color="warning"
                        variant="outlined"
                        icon={<ReportProblemOutlinedIcon />}
                        label={d}
                      />
                    ))}
                  </Stack>
                </Collapse>
                <Divider />
              </Box>
            )}

            <Box
              sx={{
                flex: 1,
                overflowY: "auto",
                px: { xs: 2, md: 4 },
                py: 3,
              }}
            >
              <Stack spacing={2.25} sx={{ maxWidth: 820, mx: "auto" }}>
                {currentEvents.map((evt) => {
                  if (evt.type === "user_message") {
                    return (
                      <Box key={evt.id} sx={{ display: "flex", justifyContent: "flex-end" }}>
                        <Paper
                          elevation={0}
                          sx={{
                            px: 2.25,
                            py: 1.4,
                            maxWidth: "78%",
                            borderRadius: "20px 20px 6px 20px",
                            bgcolor: (t) =>
                              t.palette.mode === "dark" ? "#282A2C" : "#E8F0FE",
                            color: "text.primary",
                          }}
                        >
                          <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", lineHeight: 1.65 }}>
                            {evt.content}
                          </Typography>
                        </Paper>
                      </Box>
                    );
                  }

                  if (evt.type === "assistant_message") {
                    return (
                      <Stack key={evt.id} direction="row" spacing={1.5} alignItems="flex-start">
                        <Avatar
                          sx={{
                            width: 30,
                            height: 30,
                            bgcolor: "primary.main",
                            color: "primary.contrastText",
                            mt: 0.25,
                          }}
                        >
                          <SmartToyOutlinedIcon sx={{ fontSize: 17 }} />
                        </Avatar>
                        <Box sx={{ flex: 1, minWidth: 0 }}>
                          <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                            <Typography variant="caption" fontWeight={600} color="text.secondary">
                              {getHarnessLabel(evt.harnessId)}
                            </Typography>
                            {evt.streaming && <CircularProgress size={11} />}
                          </Stack>
                          <Typography
                            variant="body2"
                            sx={{
                              whiteSpace: "pre-wrap",
                              wordBreak: "break-word",
                              lineHeight: 1.75,
                              fontSize: 14,
                            }}
                          >
                            {evt.content}
                          </Typography>
                        </Box>
                      </Stack>
                    );
                  }

                  if (evt.type === "tool_call" || evt.type === "tool_result") {
                    return (
                      <Accordion
                        key={evt.id}
                        disableGutters
                        elevation={0}
                        sx={{
                          border: "1px solid",
                          borderColor: "divider",
                          borderRadius: "14px !important",
                          "&::before": { display: "none" },
                          bgcolor: "action.hover",
                        }}
                      >
                        <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />} sx={{ minHeight: 40 }}>
                          <Stack direction="row" spacing={1} alignItems="center">
                            <BuildOutlinedIcon sx={{ fontSize: 15, color: "text.secondary" }} />
                            <Typography variant="caption" fontWeight={600}>
                              {evt.type === "tool_call"
                                ? `${isZh ? "调用工具" : "Tool"}: ${evt.toolName}`
                                : `${isZh ? "工具结果" : "Result"}: ${evt.toolName}`}
                            </Typography>
                          </Stack>
                        </AccordionSummary>
                        <AccordionDetails sx={{ pt: 0 }}>
                          <Box
                            component="pre"
                            sx={{
                              m: 0,
                              fontSize: 12,
                              fontFamily: '"JetBrains Mono", monospace',
                              whiteSpace: "pre-wrap",
                              wordBreak: "break-word",
                              color: "text.secondary",
                            }}
                          >
                            {evt.type === "tool_call" ? evt.inputSummary : evt.outputSummary}
                          </Box>
                        </AccordionDetails>
                      </Accordion>
                    );
                  }

                  if (evt.type === "handoff_created") {
                    return (
                      <Paper
                        key={evt.id}
                        variant="outlined"
                        sx={{
                          px: 2,
                          py: 1.25,
                          borderRadius: 3,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 1.5,
                          bgcolor: "action.hover",
                        }}
                      >
                        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                          <SwapHorizRoundedIcon color="primary" fontSize="small" />
                          <Typography variant="body2" fontWeight={500}>
                            {isZh ? "已完成跨 Agent 交接：" : "Handed off: "}
                            {getHarnessLabel(evt.fromHarnessId)} → {getHarnessLabel(evt.toHarnessId)}
                          </Typography>
                          <Chip
                            size="small"
                            label={evt.packetId}
                            sx={{ fontFamily: '"JetBrains Mono", monospace' }}
                          />
                        </Stack>
                        {evt.markdown && (
                          <Button
                            size="small"
                            startIcon={<ContentCopyRoundedIcon sx={{ fontSize: 14 }} />}
                            onClick={() => void copyText(evt.markdown!)}
                          >
                            {isZh ? "复制交接包" : "Copy"}
                          </Button>
                        )}
                      </Paper>
                    );
                  }

                  if (evt.type === "system_notice") {
                    return (
                      <Alert
                        key={evt.id}
                        severity={evt.level === "error" ? "error" : evt.level === "warn" ? "warning" : "info"}
                        variant="outlined"
                        sx={{ borderRadius: 3, fontSize: 13 }}
                      >
                        {evt.message}
                      </Alert>
                    );
                  }

                  return null;
                })}
                <div ref={chatBottomRef} />
              </Stack>
            </Box>

            {/* Clean Gemini-style rounded composer */}
            <Box sx={{ px: { xs: 2, md: 4 }, pb: 2.5, pt: 1 }}>
              <Paper
                component="form"
                onSubmit={handleComposerSubmit}
                elevation={0}
                sx={{
                  maxWidth: 820,
                  mx: "auto",
                  borderRadius: 6,
                  p: 1.25,
                  pl: 2.25,
                  bgcolor: (t) => (t.palette.mode === "dark" ? "#282A2C" : "#F0F4F9"),
                  border: "1px solid",
                  borderColor: "divider",
                }}
              >
                <InputBase
                  fullWidth
                  multiline
                  maxRows={6}
                  value={composerText}
                  onChange={(e) => setComposerText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleComposerSubmit();
                    }
                  }}
                  placeholder={
                    composerMode === "decision"
                      ? isZh
                        ? "记录一条已确认的设计决策，交接时自动带入…"
                        : "Record a confirmed decision…"
                      : composerMode === "deadEnd"
                        ? isZh
                          ? "记录一条已排除的踩坑路线，避免下一棒重复试错…"
                          : "Record a dead end to avoid…"
                        : isZh
                          ? `输入任务指令发送给 ${selectedTask ? getHarnessLabel(selectedTask.activeHarnessId) : "Agent"}（Enter 发送，Shift+Enter 换行）…`
                          : `Message ${selectedTask ? getHarnessLabel(selectedTask.activeHarnessId) : "Agent"}…`
                  }
                  sx={{ fontSize: 14, py: 0.75 }}
                />

                <Stack
                  direction="row"
                  alignItems="center"
                  justifyContent="space-between"
                  sx={{ mt: 0.75 }}
                >
                  <Stack direction="row" spacing={0.75} alignItems="center">
                    <Chip
                      size="small"
                      label={isZh ? "发给 Agent" : "Run Agent"}
                      color={composerMode === "run" ? "primary" : "default"}
                      variant={composerMode === "run" ? "filled" : "outlined"}
                      onClick={() => setComposerMode("run")}
                    />
                    <Chip
                      size="small"
                      label={isZh ? "+ 决策" : "+ Decision"}
                      color={composerMode === "decision" ? "success" : "default"}
                      variant={composerMode === "decision" ? "filled" : "outlined"}
                      onClick={() => setComposerMode("decision")}
                    />
                    <Chip
                      size="small"
                      label={isZh ? "+ 避坑" : "+ Dead End"}
                      color={composerMode === "deadEnd" ? "warning" : "default"}
                      variant={composerMode === "deadEnd" ? "filled" : "outlined"}
                      onClick={() => setComposerMode("deadEnd")}
                    />
                  </Stack>

                  <Stack direction="row" spacing={1} alignItems="center">
                    <Button
                      size="small"
                      color="inherit"
                      startIcon={<TerminalRoundedIcon sx={{ fontSize: 16 }} />}
                      onClick={() => {
                        setStageOpen(true);
                        setStageTab("terminal");
                      }}
                      sx={{ fontSize: 12, color: "text.secondary" }}
                    >
                      {isZh ? "终端运行" : "PTY"}
                    </Button>

                    {isTaskRunning ? (
                      <Tooltip title={isZh ? "停止执行" : "Stop"}>
                        <IconButton color="error" onClick={() => void handleStopRun()}>
                          <StopRoundedIcon />
                        </IconButton>
                      </Tooltip>
                    ) : (
                      <IconButton
                        type="submit"
                        color="primary"
                        disabled={!composerText.trim() || !selectedTask}
                        sx={{
                          bgcolor: composerText.trim() ? "primary.main" : "transparent",
                          color: composerText.trim() ? "primary.contrastText" : "text.disabled",
                          "&:hover": {
                            bgcolor: composerText.trim() ? "primary.dark" : "transparent",
                          },
                        }}
                      >
                        <SendRoundedIcon fontSize="small" />
                      </IconButton>
                    )}
                  </Stack>
                </Stack>
              </Paper>
            </Box>
          </Paper>

          {/* Collapsible Right Interactive Stage Card */}
          {stageOpen && (
            <Paper
              elevation={0}
              sx={{
                width: { xs: 360, lg: 480 },
                flexShrink: 0,
                borderRadius: 6,
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
                border: "1px solid",
                borderColor: "divider",
              }}
            >
              <Tabs
                value={stageTab}
                onChange={(_, v: StageTab) => setStageTab(v)}
                variant="fullWidth"
                sx={{ borderBottom: "1px solid", borderColor: "divider", minHeight: 48 }}
              >
                <Tab
                  value="browser"
                  icon={<PublicRoundedIcon sx={{ fontSize: 17 }} />}
                  iconPosition="start"
                  label={isZh ? "共享浏览器" : "Browser"}
                  sx={{ minHeight: 48, fontSize: 13 }}
                />
                <Tab
                  value="terminal"
                  icon={<TerminalRoundedIcon sx={{ fontSize: 17 }} />}
                  iconPosition="start"
                  label={isZh ? "交互终端" : "Terminal"}
                  sx={{ minHeight: 48, fontSize: 13 }}
                />
                <Tab
                  value="diff"
                  icon={<DifferenceOutlinedIcon sx={{ fontSize: 17 }} />}
                  iconPosition="start"
                  label={isZh ? "代码变更" : "Diff"}
                  sx={{ minHeight: 48, fontSize: 13 }}
                />
              </Tabs>

              <Box sx={{ flex: 1, minHeight: 0, p: 2 }}>
                {stageTab === "browser" && (
                  <BrowserStagePane
                    browser={browser}
                    latestFrame={latestFrame}
                    sendWs={sendWs}
                    onStart={async (url) => {
                      const res = await fetch("/api/stage/browser/start", {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ url }),
                      });
                      if (res.ok) {
                        const data = (await res.json()) as { browser: BrowserStageState };
                        setBrowser(data.browser);
                      }
                    }}
                    onStop={async () => {
                      const res = await fetch("/api/stage/browser/stop", { method: "POST" });
                      if (res.ok) {
                        const data = (await res.json()) as { browser: BrowserStageState };
                        setBrowser(data.browser);
                        setLatestFrame(null);
                      }
                    }}
                    onNavigate={async (url) => {
                      const res = await fetch("/api/stage/browser/navigate", {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ url }),
                      });
                      if (res.ok) {
                        const data = (await res.json()) as { browser: BrowserStageState };
                        setBrowser(data.browser);
                      }
                    }}
                    onPageAction={async (action) => {
                      const res = await fetch("/api/stage/browser/action", {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ action }),
                      });
                      if (res.ok) {
                        const data = (await res.json()) as { browser: BrowserStageState };
                        setBrowser(data.browser);
                      }
                    }}
                    onToggleTakeover={async () => {
                      if (!browser) return;
                      const nextMode = browser.takeoverMode === "human" ? "agent" : "human";
                      const res = await fetch("/api/stage/browser/mode", {
                        method: "POST",
                        headers: { "content-type": "application/json" },
                        body: JSON.stringify({ takeoverMode: nextMode }),
                      });
                      if (res.ok) {
                        const data = (await res.json()) as { browser: BrowserStageState };
                        setBrowser(data.browser);
                        setToast(
                          nextMode === "human"
                            ? isZh
                              ? "已进入人工接管模式"
                              : "Human takeover active"
                            : isZh
                              ? "已将共享浏览器交还给 Agent"
                              : "Handed back to agent",
                        );
                      }
                    }}
                    onCopy={(text) => void copyText(text)}
                    getHarnessLabel={getHarnessLabel}
                    isZh={isZh}
                  />
                )}

                {stageTab === "terminal" && selectedTask && (
                  <TerminalPane
                    taskId={selectedTask.id}
                    cwd={selectedTask.worktreePath || selectedTask.repoPath}
                    activeHarnessId={selectedTask.activeHarnessId}
                    harnesses={harnesses}
                    sendWs={sendWs}
                    subscribePty={subscribePty}
                    isZh={isZh}
                  />
                )}

                {stageTab === "diff" && (
                  <DiffStagePane
                    git={gitSnapshot}
                    worktreePath={selectedTask?.worktreePath}
                    onRefresh={() =>
                      void loadGitSnapshot(selectedTask?.worktreePath || selectedTask?.repoPath)
                    }
                    isZh={isZh}
                  />
                )}
              </Box>
            </Paper>
          )}
        </Box>

        <NewTaskDialog
          open={newTaskOpen}
          defaultRepoPath={workspaceRoot}
          harnesses={harnesses}
          onClose={() => setNewTaskOpen(false)}
          onCreate={handleCreateTask}
          isZh={isZh}
        />

        <HandoffDialog
          open={handoffOpen}
          task={selectedTask}
          harnesses={harnesses}
          locale={locale}
          onClose={() => setHandoffOpen(false)}
          onCommitted={({ toHarnessId, autoRun }) => {
            setToast(
              autoRun
                ? isZh
                  ? `已交接给 ${getHarnessLabel(toHarnessId)} 并启动执行`
                  : `Handed off and started ${getHarnessLabel(toHarnessId)}`
                : isZh
                  ? `交接包已保存，当前已切换至 ${getHarnessLabel(toHarnessId)}`
                  : `Switched to ${getHarnessLabel(toHarnessId)}`,
            );
          }}
          onCopy={(text) => void copyText(text)}
          getHarnessLabel={getHarnessLabel}
        />

        <ForkCompareDialog
          open={forkOpen}
          sourceTask={selectedTask}
          harnesses={harnesses}
          tasks={tasks}
          eventsByTask={eventsByTask}
          forkGroups={forkGroups}
          onClose={() => setForkOpen(false)}
          onForkCreated={({ group, leftTask, rightTask }) => {
            setForkGroups((prev) => [group, ...prev]);
            setTasks((prev) => [leftTask, rightTask, ...prev]);
            setToast(isZh ? "已并行启动双分支分叉对比" : "Fork & Compare started");
          }}
          onSelectTask={(id) => setSelectedTaskId(id)}
          getHarnessLabel={getHarnessLabel}
          isZh={isZh}
        />

        <GuideDialog open={guideOpen} onClose={() => setGuideOpen(false)} isZh={isZh} />

        <Snackbar
          open={Boolean(toast)}
          autoHideDuration={2600}
          onClose={() => setToast(null)}
          message={toast}
          anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
        />
      </Box>
    </ThemeProvider>
  );
}
