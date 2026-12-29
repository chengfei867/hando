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
import ArrowUpwardRoundedIcon from "@mui/icons-material/ArrowUpwardRounded";
import StopRoundedIcon from "@mui/icons-material/StopRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import PublicRoundedIcon from "@mui/icons-material/PublicRounded";
import TerminalRoundedIcon from "@mui/icons-material/TerminalRounded";
import DifferenceOutlinedIcon from "@mui/icons-material/DifferenceOutlined";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import CheckCircleOutlineRoundedIcon from "@mui/icons-material/CheckCircleOutlineRounded";
import ReportProblemOutlinedIcon from "@mui/icons-material/ReportProblemOutlined";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import ArchitectureRoundedIcon from "@mui/icons-material/ArchitectureRounded";
import RateReviewOutlinedIcon from "@mui/icons-material/RateReviewOutlined";
import OpenInFullRoundedIcon from "@mui/icons-material/OpenInFullRounded";
import CloseFullscreenRoundedIcon from "@mui/icons-material/CloseFullscreenRounded";
import WidthWideRoundedIcon from "@mui/icons-material/WidthWideRounded";
import AutoAwesomeRoundedIcon from "@mui/icons-material/AutoAwesomeRounded";
import TuneRoundedIcon from "@mui/icons-material/TuneRounded";
import PsychologyOutlinedIcon from "@mui/icons-material/PsychologyOutlined";
import DescriptionOutlinedIcon from "@mui/icons-material/DescriptionOutlined";
import CloudDownloadOutlinedIcon from "@mui/icons-material/CloudDownloadOutlined";
import SyncRoundedIcon from "@mui/icons-material/SyncRounded";
import { AnimatePresence, motion } from "framer-motion";
import type {
  BrowserStageState,
  ForkCompareGroup,
  HandoffLocale,
  HarnessDetectionResult,
  HarnessId,
  HarnessModelConfig,
  StageTab,
  TaskWorkspace,
  UnifiedEvent,
  WsClientMessage,
  WsServerMessage,
} from "@hando/protocol";
import { createHandoTheme, HARNESS_ACCENTS } from "./theme.js";
import { AgentWorkspaceTree } from "./components/AgentWorkspaceTree.js";
import { BrowserStagePane } from "./components/BrowserStagePane.js";
import { ChatMarkdown } from "./components/ChatMarkdown.js";
import { DiffStagePane, type GitSnapshotData } from "./components/DiffStagePane.js";
import { ForkCompareDialog } from "./components/ForkCompareDialog.js";
import { GuideDialog } from "./components/GuideDialog.js";
import { HandoffDialog } from "./components/HandoffDialog.js";
import { ImportSessionsDialog } from "./components/ImportSessionsDialog.js";
import { ModelSettingsDialog } from "./components/ModelSettingsDialog.js";
import { NewTaskDialog } from "./components/NewTaskDialog.js";
import { TerminalPane, type StageSizeMode } from "./components/TerminalPane.js";

type ComposerMode = "run" | "decision" | "deadEnd";

type PtyHandlers = {
  onData: (data: string) => void;
  onOpened?: (info: { command: string; cwd: string }) => void;
  onExit?: (code: number | null) => void;
};

type TimelineRenderItem =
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

function groupTimelineEvents(events: UnifiedEvent[]): TimelineRenderItem[] {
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
        // Pair with latest open tool_call step if available so raw call_xxx UUIDs stay hidden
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

function ThinkingDisclosure({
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
}

function ToolGroupDisclosure({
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
}

const EASE_SILK: [number, number, number, number] = [0.22, 1, 0.36, 1];

export function App() {
  const [locale, setLocale] = useState<HandoffLocale>("zh");
  const [themeMode, setThemeMode] = useState<PaletteMode>("light");
  const isZh = locale === "zh";
  const theme = useMemo(() => createHandoTheme(themeMode), [themeMode]);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [stageOpen, setStageOpen] = useState(true);
  const [stageSize, setStageSize] = useState<StageSizeMode>("side");
  const [stageTab, setStageTab] = useState<StageTab>("browser");
  const [terminalAutoLaunchSignal, setTerminalAutoLaunchSignal] = useState(0);

  const [harnesses, setHarnesses] = useState<HarnessDetectionResult[]>([]);
  const [harnessModels, setHarnessModels] = useState<HarnessModelConfig>({});
  const [tasks, setTasks] = useState<TaskWorkspace[]>([]);
  const [eventsByTask, setEventsByTask] = useState<Record<string, UnifiedEvent[]>>({});
  const [forkGroups, setForkGroups] = useState<ForkCompareGroup[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string>("");
  const [workspaceRoot, setWorkspaceRoot] = useState<string>("");
  const [browser, setBrowser] = useState<BrowserStageState | null>(null);
  const [latestFrame, setLatestFrame] = useState<{
    data: string;
    width: number;
    height: number;
  } | null>(null);
  const [gitSnapshot, setGitSnapshot] = useState<GitSnapshotData | null>(null);
  const [daemonError, setDaemonError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [syncStateByTask, setSyncStateByTask] = useState<
    Record<string, { watching: boolean; syncedAt?: string }>
  >({});
  const [manualSyncing, setManualSyncing] = useState(false);
  const [scanningHarnesses, setScanningHarnesses] = useState(false);

  const [composerMode, setComposerMode] = useState<ComposerMode>("run");
  const [composerText, setComposerText] = useState("");
  const [composerFocused, setComposerFocused] = useState(false);
  const [harnessMenuAnchor, setHarnessMenuAnchor] = useState<HTMLElement | null>(null);

  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const [newTaskPreset, setNewTaskPreset] = useState<{
    harnessId?: HarnessId;
    repoPath?: string;
  }>({});
  const [importOpen, setImportOpen] = useState(false);
  const [expandAllSignal, setExpandAllSignal] = useState(0);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [forkOpen, setForkOpen] = useState(false);
  const [forkFocusGroupId, setForkFocusGroupId] = useState<string | undefined>(undefined);
  const [modelSettingsOpen, setModelSettingsOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [expandedNotes, setExpandedNotes] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const ptyListenersRef = useRef<Map<string, PtyHandlers>>(new Map());
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const chatBottomRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const isZhRef = useRef(isZh);
  isZhRef.current = isZh;

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) ?? tasks[0] ?? null,
    [tasks, selectedTaskId],
  );

  const currentEvents = useMemo(
    () => (selectedTask ? (eventsByTask[selectedTask.id] ?? []) : []),
    [eventsByTask, selectedTask],
  );

  const groupedTimeline = useMemo(() => groupTimelineEvents(currentEvents), [currentEvents]);

  const recentWorkspaces = useMemo(() => {
    const set = new Set<string>();
    if (workspaceRoot) set.add(workspaceRoot);
    for (const t of tasks) {
      if (t.repoPath) set.add(t.repoPath);
    }
    return Array.from(set);
  }, [tasks, workspaceRoot]);

  const hasConversation = useMemo(
    () =>
      currentEvents.some(
        (e) =>
          e.type === "user_message" ||
          e.type === "assistant_message" ||
          e.type === "handoff_created" ||
          e.type === "tool_call",
      ),
    [currentEvents],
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
        const hData = (await hRes.json()) as {
          harnesses: HarnessDetectionResult[];
          harnessModels?: HarnessModelConfig;
        };
        const tData = (await tRes.json()) as {
          tasks: TaskWorkspace[];
          eventsByTask?: Record<string, UnifiedEvent[]>;
          forkGroups?: ForkCompareGroup[];
          harnessModels?: HarnessModelConfig;
        };
        const bData = (await bRes.json()) as { browser: BrowserStageState };

        setWorkspaceRoot(healthData.workspaceRoot);
        setHarnesses(hData.harnesses);
        setHarnessModels(hData.harnessModels ?? tData.harnessModels ?? {});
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
          setToast(isZhRef.current ? `已探测到 ${count} 个可用 Harness` : `Detected ${count} harnesses`);
        }
      } catch (err) {
        setDaemonError(err instanceof Error ? err.message : "Daemon offline");
      } finally {
        setScanningHarnesses(false);
      }
    },
    [loadGitSnapshot],
  );

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (selectedTask) {
      void loadGitSnapshot(selectedTask.worktreePath || selectedTask.repoPath);
    }
  }, [selectedTask?.id, selectedTask?.worktreePath, selectedTask?.repoPath, loadGitSnapshot]);

  // Esc exits fullscreen stage smoothly
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && stageSize === "fullscreen") {
        setStageSize("side");
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [stageSize]);

  // WebSocket live event stream
  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | undefined;

    function connect() {
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        setDaemonError(null);
        setWsConnected(true);
      };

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

        if (msg.type === "models_updated") {
          setHarnessModels(msg.harnessModels);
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

        if (msg.type === "task_events_synced") {
          setEventsByTask((prev) => ({ ...prev, [msg.taskId]: msg.events }));
          setSyncStateByTask((prev) => ({
            ...prev,
            [msg.taskId]: { watching: msg.watching, syncedAt: msg.syncedAt },
          }));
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
                  ? {
                      ...e,
                      content: msg.content,
                      thinking: msg.thinking ?? e.thinking,
                      thinkingStreaming: msg.thinkingStreaming ?? e.thinkingStreaming,
                      model: msg.model ?? e.model,
                      streaming: msg.streaming,
                    }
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
        setWsConnected(false);
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 1800);
        }
      };
    }

    connect();
    return () => {
      closed = true;
      setWsConnected(false);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, [loadGitSnapshot]);

  // On-demand live sync: ONLY watch the currently open imported session; never watch unopened sessions
  useEffect(() => {
    if (!wsConnected) return;
    const taskId = selectedTask?.id;
    const sourcePath = selectedTask?.importedFrom?.sourcePath;

    if (taskId && sourcePath) {
      sendWs({ type: "session_watch", taskId });
      return () => {
        sendWs({ type: "session_unwatch", taskId });
      };
    }

    sendWs({ type: "session_unwatch" });
    return undefined;
  }, [selectedTask?.id, selectedTask?.importedFrom?.sourcePath, wsConnected, sendWs]);

  const lastEventSig = useMemo(() => {
    const last = currentEvents[currentEvents.length - 1];
    if (!last) return "empty";
    const bodyLen =
      last.type === "assistant_message"
        ? `${last.content.length}:${last.thinking?.length ?? 0}`
        : last.type === "user_message"
          ? `${last.content.length}`
          : "";
    return `${currentEvents.length}:${last.id}:${bodyLen}`;
  }, [currentEvents]);

  useEffect(() => {
    shouldAutoScrollRef.current = true;
    chatBottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [selectedTask?.id]);

  useEffect(() => {
    if (shouldAutoScrollRef.current) {
      chatBottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [lastEventSig]);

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

  async function dispatchPrompt(promptText: string) {
    if (!selectedTask || !promptText.trim()) return;
    const res = await fetch(`/api/tasks/${encodeURIComponent(selectedTask.id)}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: promptText.trim(),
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

    await dispatchPrompt(text);
  }

  async function handleStopRun() {
    if (!selectedTask) return;
    await fetch(`/api/tasks/${encodeURIComponent(selectedTask.id)}/stop`, { method: "POST" });
  }

  async function handleManualSync(taskId: string) {
    if (manualSyncing) return;
    setManualSyncing(true);
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/sync`, { method: "POST" });
      if (res.ok) {
        const data = (await res.json()) as {
          events: UnifiedEvent[];
          syncedAt: string;
          watching: boolean;
          changed: boolean;
          sourceAvailable: boolean;
        };
        setEventsByTask((prev) => ({ ...prev, [taskId]: data.events }));
        setSyncStateByTask((prev) => ({
          ...prev,
          [taskId]: {
            watching: data.sourceAvailable && (data.watching || wsConnected),
            syncedAt: data.syncedAt,
          },
        }));
        setToast(
          !data.sourceAvailable
            ? isZh
              ? "原 CLI 会话文件已不存在"
              : "Source transcript file no longer exists"
            : data.changed
              ? isZh
                ? "已同步最新 CLI 对话进展"
                : "Synced latest CLI progress"
              : isZh
                ? "当前已是最新进展"
                : "Already up to date",
        );
      }
    } finally {
      setManualSyncing(false);
    }
  }

  async function handleSaveModels(nextModels: HarnessModelConfig) {
    const res = await fetch("/api/models", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ harnessModels: nextModels }),
    });
    if (res.ok) {
      const data = (await res.json()) as { harnessModels: HarnessModelConfig };
      setHarnessModels(data.harnessModels);
      setToast(isZh ? "各 Agent 模型配置已保存" : "Model settings saved");
    }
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
  const activeAccent =
    HARNESS_ACCENTS[selectedTask?.activeHarnessId ?? "claude-code"] ?? HARNESS_ACCENTS.custom;

  const starterCards = [
    {
      icon: <ArchitectureRoundedIcon fontSize="small" />,
      title: isZh ? "梳理架构并给出优化建议" : "Inspect repo architecture",
      desc: isZh ? "让当前 Agent 快速理解目录结构与改进点" : "Analyze modules and propose clean improvements",
      onClick: () =>
        void dispatchPrompt(
          isZh
            ? "请快速梳理当前仓库的核心目录结构，并指出最值得优先优化的 3 个工程点。"
            : "Summarize this repository architecture and highlight the top 3 engineering improvements.",
        ),
    },
    {
      icon: <RateReviewOutlinedIcon fontSize="small" />,
      title: isZh ? "审查近期 Git 代码变更" : "Review recent Git changes",
      desc: isZh ? "排查潜在缺陷、边界条件与测试缺口" : "Audit current diff for risks and missing tests",
      onClick: () =>
        void dispatchPrompt(
          isZh
            ? "请检查当前仓库最近的 Git 改动，做一次简洁严谨的 Code Review 并指出潜在风险。"
            : "Inspect the current Git diff and perform a concise code review.",
        ),
    },
    {
      icon: <TerminalRoundedIcon fontSize="small" />,
      title: isZh ? "在宽屏交互终端运行 Harness" : "Launch wide interactive PTY",
      desc: isZh ? "原生运行 Claude / Codex / agy / dsh 完整 TUI" : "Run full native TUI with zero bottom clipping",
      onClick: () => {
        setStageOpen(true);
        setStageTab("terminal");
        handleStageSizeChange("wide");
        setTerminalAutoLaunchSignal((v) => v + 1);
      },
    },
    {
      icon: <PublicRoundedIcon fontSize="small" />,
      title: isZh ? "启动共享浏览器舞台" : "Launch shared browser stage",
      desc: isZh ? "持久化 Chromium + 随时人工接管登录与调试" : "Persistent Chromium with instant human takeover",
      onClick: async () => {
        setStageOpen(true);
        setStageTab("browser");
        const res = await fetch("/api/stage/browser/start", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ url: browser?.currentUrl || "https://example.com" }),
        });
        if (res.ok) {
          const data = (await res.json()) as { browser: BrowserStageState };
          setBrowser(data.browser);
        }
      },
    },
  ];

  const handleStageSizeChange = useCallback((next: StageSizeMode) => {
    setStageSize(next);
    if (next === "wide" && window.innerWidth < 1600) {
      setSidebarOpen(false);
    }
  }, []);

  const computedStageWidth =
    stageSize === "fullscreen" ? "100%" : stageSize === "wide" ? "58%" : "476px";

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
          sx={{ px: 1.5, height: 56, justifyContent: "center" }}
        >
          <Toolbar disableGutters sx={{ minHeight: 52, gap: 1 }}>
            <Tooltip title={sidebarOpen ? (isZh ? "收起左侧栏" : "Collapse sidebar") : isZh ? "展开左侧栏" : "Expand sidebar"}>
              <IconButton onClick={() => setSidebarOpen((v) => !v)} size="small">
                <MenuRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>

            <Stack direction="row" spacing={0.9} alignItems="center" sx={{ mr: 1 }}>
              <Box
                sx={{
                  width: 22,
                  height: 22,
                  borderRadius: "7px",
                  background: "linear-gradient(135deg, #1A73E8 0%, #4285F4 60%, #34A853 100%)",
                  display: "grid",
                  placeItems: "center",
                }}
              >
                <AutoAwesomeRoundedIcon sx={{ fontSize: 13, color: "#fff" }} />
              </Box>
              <Typography variant="subtitle1" sx={{ fontWeight: 700, letterSpacing: "-0.02em" }}>
                Hando
              </Typography>
            </Stack>

            {selectedTask && (
              <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0 }}>
                <Typography
                  variant="body2"
                  color="text.secondary"
                  noWrap
                  sx={{ maxWidth: 240, display: { xs: "none", sm: "block" } }}
                >
                  {selectedTask.title}
                </Typography>

                <Chip
                  size="small"
                  avatar={
                    <Avatar
                      sx={{
                        bgcolor: `${activeAccent.bg} !important`,
                        color: `${activeAccent.fg} !important`,
                        fontSize: "10px !important",
                        fontWeight: 700,
                      }}
                    >
                      {activeAccent.short}
                    </Avatar>
                  }
                  label={getHarnessLabel(selectedTask.activeHarnessId)}
                  deleteIcon={<KeyboardArrowDownRoundedIcon />}
                  onDelete={(e) => setHarnessMenuAnchor(e.currentTarget as HTMLElement)}
                  onClick={(e) => setHarnessMenuAnchor(e.currentTarget)}
                  variant="outlined"
                  sx={{
                    bgcolor: "background.paper",
                    borderColor: "divider",
                    height: 28,
                  }}
                />

                <Tooltip title={isZh ? "配置各个 Agent 的真实模型型号" : "Configure per-agent model"}>
                  <Chip
                    size="small"
                    icon={<TuneRoundedIcon sx={{ fontSize: "14px !important" }} />}
                    label={
                      harnessModels[selectedTask.activeHarnessId]
                        ? harnessModels[selectedTask.activeHarnessId]
                        : (() => {
                            const detectedDefault = harnesses.find(
                              (h) => h.id === selectedTask.activeHarnessId,
                            )?.defaultModel;
                            return detectedDefault
                              ? `${isZh ? "默认" : "Default"}: ${detectedDefault}`
                              : isZh
                                ? "模型：默认"
                                : "Model: Default";
                          })()
                    }
                    onClick={() => setModelSettingsOpen(true)}
                    variant="outlined"
                    sx={{
                      bgcolor: "background.paper",
                      borderColor: "divider",
                      height: 28,
                      fontFamily: '"JetBrains Mono", monospace',
                      fontSize: 11.5,
                    }}
                  />
                </Tooltip>

                {selectedTask.importedFrom && (() => {
                  const syncInfo = syncStateByTask[selectedTask.id];
                  const isWatching = syncInfo?.watching;
                  const lastSyncLabel = syncInfo?.syncedAt
                    ? new Date(syncInfo.syncedAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                        second: "2-digit",
                      })
                    : "";
                  const tooltipText = isZh
                    ? `${
                        isWatching === false
                          ? "未找到源会话文件（停止监听）"
                          : "按需实时同步中（仅打开此会话时监听 CLI 进展），点击立即刷新"
                      }${lastSyncLabel ? ` · 上次同步 ${lastSyncLabel}` : ""}\n${selectedTask.importedFrom.sourcePath}`
                    : `${
                        isWatching === false
                          ? "Source transcript missing"
                          : "Live-syncing CLI progress while open (click to refresh)"
                      }${lastSyncLabel ? ` · ${lastSyncLabel}` : ""}\n${selectedTask.importedFrom.sourcePath}`;

                  return (
                    <Tooltip
                      title={
                        <Box sx={{ whiteSpace: "pre-line", fontSize: 11.5 }}>{tooltipText}</Box>
                      }
                    >
                      <Chip
                        size="small"
                        clickable
                        onClick={() => void handleManualSync(selectedTask.id)}
                        icon={
                          manualSyncing ? (
                            <CircularProgress size={11} sx={{ ml: "6px !important" }} />
                          ) : isWatching === false ? (
                            <SyncRoundedIcon sx={{ fontSize: "14px !important" }} />
                          ) : (
                            <Box
                              sx={{
                                width: 7,
                                height: 7,
                                ml: "8px !important",
                                borderRadius: "50%",
                                bgcolor: isWatching ? "#1E8E3E" : "warning.main",
                                boxShadow: isWatching
                                  ? "0 0 0 3px rgba(30, 142, 62, 0.2)"
                                  : "none",
                                "@keyframes handoLivePulse": {
                                  "0%, 100%": { opacity: 1, transform: "scale(1)" },
                                  "50%": { opacity: 0.45, transform: "scale(0.85)" },
                                },
                                animation: isWatching
                                  ? "handoLivePulse 2s ease-in-out infinite"
                                  : "none",
                              }}
                            />
                          )
                        }
                        label={
                          isWatching === false
                            ? isZh
                              ? "源文件离线"
                              : "Source offline"
                            : isWatching
                              ? isZh
                                ? "实时同步"
                                : "Live sync"
                              : isZh
                                ? "同步中…"
                                : "Syncing…"
                        }
                        variant="outlined"
                        sx={{
                          height: 26,
                          fontSize: 11.5,
                          fontWeight: 500,
                          borderColor: isWatching
                            ? (t) =>
                                t.palette.mode === "dark"
                                  ? "rgba(52, 168, 83, 0.35)"
                                  : "rgba(30, 142, 62, 0.28)"
                            : "divider",
                          bgcolor: isWatching
                            ? (t) =>
                                t.palette.mode === "dark"
                                  ? "rgba(52, 168, 83, 0.12)"
                                  : "rgba(30, 142, 62, 0.06)"
                            : "background.paper",
                          color: isWatching ? "success.main" : "text.secondary",
                        }}
                      />
                    </Tooltip>
                  );
                })()}
              </Stack>
            )}

            <Box sx={{ flex: 1 }} />

            {daemonError && (
              <Chip size="small" color="error" label={isZh ? "控制面离线" : "Daemon Offline"} />
            )}

            <Button
              size="small"
              variant="outlined"
              startIcon={<SwapHorizRoundedIcon />}
              disabled={!selectedTask}
              onClick={() => setHandoffOpen(true)}
              sx={{
                px: 1.75,
                height: 34,
                borderRadius: "999px",
                borderColor: (t) =>
                  t.palette.mode === "dark" ? "rgba(138,180,248,0.35)" : "rgba(26,115,232,0.28)",
                bgcolor: (t) =>
                  t.palette.mode === "dark" ? "rgba(138,180,248,0.10)" : "#EDF3FE",
                color: "primary.main",
                fontWeight: 600,
                "&:hover": {
                  bgcolor: (t) =>
                    t.palette.mode === "dark" ? "rgba(138,180,248,0.18)" : "#DCE9FD",
                  borderColor: "primary.main",
                },
              }}
            >
              {isZh ? "跨 Agent 交接" : "Handoff"}
            </Button>

            <Tooltip title={isZh ? "分叉对比（双 Agent 并行解题）" : "Fork & Compare"}>
              <IconButton size="small" onClick={() => setForkOpen(true)}>
                <CallSplitRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>

            <Tooltip
              title={
                stageOpen
                  ? isZh
                    ? "收起右侧舞台"
                    : "Hide stage"
                  : isZh
                    ? "展开右侧舞台"
                    : "Show stage"
              }
            >
              <IconButton
                size="small"
                color={stageOpen ? "primary" : "default"}
                onClick={() => {
                  if (stageOpen && stageSize === "fullscreen") {
                    setStageSize("side");
                  } else {
                    setStageOpen((v) => !v);
                  }
                }}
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
              sx={{ minWidth: 38, px: 0.75, fontSize: 12, color: "text.secondary" }}
            >
              {isZh ? "EN" : "中"}
            </Button>

            <Tooltip
              title={
                themeMode === "light"
                  ? isZh
                    ? "切换到深色模式"
                    : "Dark mode"
                  : isZh
                    ? "切换到浅色模式"
                    : "Light mode"
              }
            >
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
          slotProps={{ paper: { sx: { borderRadius: "14px", mt: 0.75, minWidth: 200 } } }}
        >
          {harnesses
            .filter((h) => h.installed)
            .map((h) => {
              const acc = HARNESS_ACCENTS[h.id] ?? HARNESS_ACCENTS.custom;
              return (
                <MenuItem
                  key={h.id}
                  selected={h.id === selectedTask?.activeHarnessId}
                  onClick={() => void handleSwitchHarness(h.id)}
                >
                  <Stack direction="row" spacing={1.25} alignItems="center" sx={{ width: "100%" }}>
                    <Avatar
                      sx={{
                        width: 22,
                        height: 22,
                        fontSize: 10,
                        fontWeight: 700,
                        bgcolor: acc.bg,
                        color: acc.fg,
                      }}
                    >
                      {acc.short}
                    </Avatar>
                    <Typography variant="body2" sx={{ flex: 1 }}>
                      {h.descriptor.displayName}
                    </Typography>
                    <Box
                      sx={{
                        width: 7,
                        height: 7,
                        borderRadius: "50%",
                        bgcolor: "success.main",
                      }}
                    />
                  </Stack>
                </MenuItem>
              );
            })}
        </Menu>

        {/* Main 3-region studio layout with silky Framer Motion transitions */}
        <Box
          sx={{
            flex: 1,
            display: "flex",
            minHeight: 0,
            px: 1.5,
            pb: 1.5,
            gap: 1.5,
            position: "relative",
          }}
        >
          <AnimatePresence initial={false}>
            {sidebarOpen && stageSize !== "fullscreen" && (
              <motion.aside
                key="sidebar"
                initial={{ width: 0, opacity: 0 }}
                animate={{ width: 268, opacity: 1 }}
                exit={{ width: 0, opacity: 0 }}
                transition={{ duration: 0.24, ease: EASE_SILK }}
                style={{
                  flexShrink: 0,
                  overflow: "hidden",
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                <Box
                  sx={{
                    width: 268,
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    minHeight: 0,
                    py: 0.25,
                  }}
                >
                  {/* Clean two-action tonal header: New Session + One-Click Import */}
                  <Stack direction="row" spacing={1} sx={{ mb: 1.75 }}>
                    <Button
                      startIcon={<AddRoundedIcon />}
                      onClick={() => {
                        setNewTaskPreset({
                          harnessId: selectedTask?.activeHarnessId,
                          repoPath: selectedTask?.repoPath || workspaceRoot,
                        });
                        setNewTaskOpen(true);
                      }}
                      sx={{
                        flex: 1,
                        py: 0.9,
                        px: 1.5,
                        borderRadius: "12px",
                        fontWeight: 600,
                        fontSize: 13,
                        bgcolor: (t) =>
                          t.palette.mode === "dark" ? "rgba(138,180,248,0.14)" : "#E3EEFF",
                        color: (t) => (t.palette.mode === "dark" ? "#A8C7FA" : "#0B57D0"),
                        "&:hover": {
                          bgcolor: (t) =>
                            t.palette.mode === "dark" ? "rgba(138,180,248,0.22)" : "#D3E3FD",
                        },
                      }}
                    >
                      {isZh ? "新建" : "New"}
                    </Button>

                    <Button
                      variant="outlined"
                      startIcon={<CloudDownloadOutlinedIcon sx={{ fontSize: 17 }} />}
                      onClick={() => setImportOpen(true)}
                      sx={{
                        flex: 1,
                        py: 0.9,
                        px: 1.25,
                        borderRadius: "12px",
                        fontWeight: 600,
                        fontSize: 13,
                        borderColor: "divider",
                        bgcolor: "background.paper",
                        color: "text.primary",
                        "&:hover": {
                          borderColor: "primary.main",
                          bgcolor: "action.hover",
                        },
                      }}
                    >
                      {isZh ? "一键导入" : "Import"}
                    </Button>
                  </Stack>

                  <AgentWorkspaceTree
                    harnesses={harnesses}
                    harnessModels={harnessModels}
                    tasks={tasks}
                    forkGroups={forkGroups}
                    selectedTaskId={selectedTask?.id ?? ""}
                    scanningHarnesses={scanningHarnesses}
                    expandAllSignal={expandAllSignal}
                    onSelectTask={(id) => setSelectedTaskId(id)}
                    onDeleteTask={(id) => void handleDeleteTask(id)}
                    onNewTaskForWorkspace={(harnessId, repoPath) => {
                      setNewTaskPreset({ harnessId, repoPath: repoPath ?? workspaceRoot });
                      setNewTaskOpen(true);
                    }}
                    onOpenForkGroup={(groupId) => {
                      setForkFocusGroupId(groupId);
                      setForkOpen(true);
                    }}
                    onOpenModelSettings={() => setModelSettingsOpen(true)}
                    onRefreshHarnesses={() => void loadAll(true)}
                    isZh={isZh}
                  />
                </Box>
              </motion.aside>
            )}
          </AnimatePresence>

          {/* Main Serene Conversation Canvas */}
          {stageSize !== "fullscreen" && (
            <Paper
              elevation={0}
              sx={{
                flex: 1,
                minWidth: 0,
                borderRadius: "18px",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
                border: "1px solid",
                borderColor: "divider",
                boxShadow: (t) =>
                  t.palette.mode === "dark"
                    ? "0 4px 24px rgba(0,0,0,0.28)"
                    : "0 1px 2px rgba(15,23,42,0.03), 0 8px 28px rgba(15,23,42,0.04)",
                transition: "all 280ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            >
              {isTaskRunning && <LinearProgress sx={{ height: 2.5 }} />}

              {noteCount > 0 && selectedTask && (
                <Box sx={{ px: 3, pt: 1 }}>
                  <Button
                    size="small"
                    color="inherit"
                    endIcon={
                      <ExpandMoreRoundedIcon
                        sx={{
                          transform: expandedNotes ? "rotate(180deg)" : "none",
                          transition: "transform 200ms cubic-bezier(0.22, 1, 0.36, 1)",
                        }}
                      />
                    }
                    onClick={() => setExpandedNotes((v) => !v)}
                    sx={{ fontSize: 12, color: "text.secondary" }}
                  >
                    {isZh
                      ? `已沉淀交接上下文：${selectedTask.decisions.length} 条决策 · ${selectedTask.deadEnds.length} 条避坑`
                      : `Context notes: ${selectedTask.decisions.length} decisions · ${selectedTask.deadEnds.length} dead ends`}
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

              {/* Scrollable conversation OR elegant animated Hero Empty State */}
              <Box
                ref={chatScrollRef}
                onScroll={() => {
                  const el = chatScrollRef.current;
                  if (!el) return;
                  shouldAutoScrollRef.current =
                    el.scrollHeight - el.scrollTop - el.clientHeight < 140;
                }}
                sx={{
                  flex: 1,
                  minHeight: 0,
                  overflowY: "auto",
                  px: { xs: 2.5, md: 4 },
                  py: 3,
                  display: "flex",
                  flexDirection: "column",
                }}
              >
                {!hasConversation ? (
                  <Box
                    sx={{
                      flex: 1,
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "center",
                      alignItems: "center",
                      maxWidth: 680,
                      width: "100%",
                      mx: "auto",
                      py: 2,
                    }}
                  >
                    <motion.div
                      initial={{ opacity: 0, y: 12 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.42, ease: EASE_SILK }}
                      style={{ textAlign: "center", marginBottom: 28 }}
                    >
                      <Box
                        sx={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 1,
                          px: 1.5,
                          py: 0.5,
                          mb: 2,
                          borderRadius: "999px",
                          bgcolor: (t) =>
                            t.palette.mode === "dark"
                              ? "rgba(138,180,248,0.10)"
                              : "rgba(26,115,232,0.07)",
                          color: "primary.main",
                          fontSize: 12,
                          fontWeight: 600,
                        }}
                      >
                        <Box
                          sx={{
                            width: 7,
                            height: 7,
                            borderRadius: "50%",
                            bgcolor: activeAccent.bg,
                          }}
                        />
                        <span>
                          {selectedTask
                            ? `${getHarnessLabel(selectedTask.activeHarnessId)} · ${selectedTask.branch ?? "main"}`
                            : "Hando"}
                        </span>
                      </Box>

                      <Typography
                        variant="h4"
                        sx={{
                          fontWeight: 700,
                          fontSize: { xs: "1.45rem", md: "1.75rem" },
                          letterSpacing: "-0.025em",
                          mb: 1,
                          background: (t) =>
                            t.palette.mode === "dark"
                              ? "linear-gradient(120deg, #F4F6FA 10%, #8AB4F8 100%)"
                              : "linear-gradient(120deg, #1F2329 20%, #1A73E8 100%)",
                          WebkitBackgroundClip: "text",
                          WebkitTextFillColor: "transparent",
                        }}
                      >
                        {isZh ? "今天想让哪位 Agent 先上场？" : "Which agent should take the lead?"}
                      </Typography>

                      <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 480, mx: "auto" }}>
                        {isZh
                          ? "统一调度 Codex、Claude Code、Antigravity 与 DeepSeek Harness，随时一键无损交接上下文与共享浏览器现场。"
                          : "Orchestrate Codex, Claude Code, Antigravity, and DeepSeek Harness with lossless handoffs and a shared browser stage."}
                      </Typography>
                    </motion.div>

                    <Box
                      sx={{
                        display: "grid",
                        gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
                        gap: 1.5,
                        width: "100%",
                      }}
                    >
                      {starterCards.map((card, idx) => (
                        <motion.div
                          key={card.title}
                          initial={{ opacity: 0, y: 14 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ duration: 0.36, delay: 0.06 * idx, ease: EASE_SILK }}
                          whileHover={{ y: -2 }}
                          whileTap={{ scale: 0.99 }}
                        >
                          <Paper
                            variant="outlined"
                            onClick={card.onClick}
                            sx={{
                              p: 2,
                              height: "100%",
                              borderRadius: "14px",
                              cursor: "pointer",
                              borderColor: "divider",
                              bgcolor: (t) =>
                                t.palette.mode === "dark"
                                  ? "rgba(255,255,255,0.025)"
                                  : "#FAFBFD",
                              transition:
                                "border-color 180ms ease, background-color 180ms ease, box-shadow 180ms ease",
                              "&:hover": {
                                borderColor: "primary.main",
                                bgcolor: "background.paper",
                                boxShadow: (t) =>
                                  t.palette.mode === "dark"
                                    ? "0 8px 24px rgba(0,0,0,0.35)"
                                    : "0 8px 24px rgba(26,115,232,0.08)",
                              },
                            }}
                          >
                            <Stack direction="row" spacing={1.25} alignItems="flex-start">
                              <Box
                                sx={{
                                  width: 34,
                                  height: 34,
                                  borderRadius: "10px",
                                  flexShrink: 0,
                                  display: "grid",
                                  placeItems: "center",
                                  bgcolor: (t) =>
                                    t.palette.mode === "dark"
                                      ? "rgba(138,180,248,0.12)"
                                      : "#EAF2FF",
                                  color: "primary.main",
                                }}
                              >
                                {card.icon}
                              </Box>
                              <Box minWidth={0}>
                                <Typography variant="subtitle2" fontWeight={600} sx={{ mb: 0.35 }}>
                                  {card.title}
                                </Typography>
                                <Typography
                                  variant="caption"
                                  color="text.secondary"
                                  sx={{ display: "block", lineHeight: 1.5 }}
                                >
                                  {card.desc}
                                </Typography>
                              </Box>
                            </Stack>
                          </Paper>
                        </motion.div>
                      ))}
                    </Box>
                  </Box>
                ) : (
                  <Stack spacing={2.25} sx={{ maxWidth: 800, width: "100%", mx: "auto" }}>
                    <AnimatePresence initial={false}>
                      {groupedTimeline.map((item, idx) => {
                        if (item.kind === "tool_group") {
                          const isLatestToolGroup =
                            isTaskRunning && idx === groupedTimeline.length - 1;
                          return (
                            <motion.div
                              key={item.id}
                              initial={{ opacity: 0, y: 4 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ duration: 0.18, ease: EASE_SILK }}
                            >
                              <ToolGroupDisclosure
                                steps={item.steps}
                                isRunning={isLatestToolGroup}
                                isZh={isZh}
                              />
                            </motion.div>
                          );
                        }

                        const evt = item.event;
                        if (evt.type === "user_message") {
                          const trimmed = evt.content.trim();
                          const looksLikeHandoff =
                            evt.isHandoffPayload ||
                            trimmed.startsWith("# 跨 Agent 交接包") ||
                            trimmed.startsWith("# Handoff Packet") ||
                            trimmed.includes("## 4. 共享运行现场");

                          if (looksLikeHandoff) {
                            return (
                              <motion.div
                                key={evt.id}
                                initial={{ opacity: 0, y: 8 }}
                                animate={{ opacity: 1, y: 0 }}
                                transition={{ duration: 0.22, ease: EASE_SILK }}
                              >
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
                                      <DescriptionOutlinedIcon
                                        sx={{ fontSize: 16, color: "primary.main" }}
                                      />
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
                                    <ChatMarkdown
                                      content={evt.content}
                                      onCopy={(text) => void copyText(text)}
                                      isZh={isZh}
                                    />
                                  </AccordionDetails>
                                </Accordion>
                              </motion.div>
                            );
                          }

                          return (
                            <motion.div
                              key={evt.id}
                              initial={{ opacity: 0, y: 10 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ duration: 0.24, ease: EASE_SILK }}
                              style={{ display: "flex", justifyContent: "flex-end" }}
                            >
                              <Paper
                                elevation={0}
                                sx={{
                                  px: 2.25,
                                  py: 1.35,
                                  maxWidth: "78%",
                                  borderRadius: "18px 18px 5px 18px",
                                  bgcolor: (t) =>
                                    t.palette.mode === "dark" ? "#252B36" : "#EAF2FF",
                                  color: "text.primary",
                                }}
                              >
                                <Typography
                                  variant="body2"
                                  sx={{ whiteSpace: "pre-wrap", lineHeight: 1.65, fontSize: 14 }}
                                >
                                  {evt.content}
                                </Typography>
                              </Paper>
                            </motion.div>
                          );
                        }

                        if (evt.type === "assistant_message") {
                          const acc = HARNESS_ACCENTS[evt.harnessId] ?? HARNESS_ACCENTS.custom;
                          const displayModel = evt.model || harnessModels[evt.harnessId];
                          return (
                            <motion.div
                              key={evt.id}
                              initial={{ opacity: 0, y: 10 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ duration: 0.26, ease: EASE_SILK }}
                            >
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
                                      onCopy={(text) => void copyText(text)}
                                      isZh={isZh}
                                    />
                                  )}

                                  {evt.content && (
                                    <ChatMarkdown
                                      content={evt.content}
                                      onCopy={(text) => void copyText(text)}
                                      isZh={isZh}
                                    />
                                  )}
                                </Box>
                              </Stack>
                            </motion.div>
                          );
                        }

                        if (evt.type === "handoff_created") {
                          return (
                            <motion.div
                              key={evt.id}
                              initial={{ opacity: 0, scale: 0.98 }}
                              animate={{ opacity: 1, scale: 1 }}
                              transition={{ duration: 0.28, ease: EASE_SILK }}
                            >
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
                                    t.palette.mode === "dark"
                                      ? "rgba(138,180,248,0.28)"
                                      : "rgba(26,115,232,0.24)",
                                  bgcolor: (t) =>
                                    t.palette.mode === "dark"
                                      ? "rgba(138,180,248,0.08)"
                                      : "#F3F7FF",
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
                                    {getHarnessLabel(evt.fromHarnessId)} →{" "}
                                    {getHarnessLabel(evt.toHarnessId)}
                                  </Typography>
                                  <Chip
                                    size="small"
                                    label={evt.packetId}
                                    sx={{ fontFamily: '"JetBrains Mono", monospace', height: 22 }}
                                  />
                                </Stack>
                                <Stack direction="row" spacing={0.5} alignItems="center">
                                  {evt.targetTaskId && evt.targetTaskId !== selectedTask?.id && (
                                    <Button
                                      size="small"
                                      onClick={() => setSelectedTaskId(evt.targetTaskId!)}
                                    >
                                      {isZh ? "跳转到副本" : "Open Fork"}
                                    </Button>
                                  )}
                                  {evt.markdown && (
                                    <Button
                                      size="small"
                                      startIcon={<ContentCopyRoundedIcon sx={{ fontSize: 14 }} />}
                                      onClick={() => void copyText(evt.markdown!)}
                                    >
                                      {isZh ? "复制交接包" : "Copy"}
                                    </Button>
                                  )}
                                </Stack>
                              </Paper>
                            </motion.div>
                          );
                        }

                        if (evt.type === "system_notice" && evt.id !== "evt_welcome_1") {
                          return (
                            <motion.div
                              key={evt.id}
                              initial={{ opacity: 0, y: 6 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ duration: 0.2 }}
                            >
                              <Alert
                                severity={
                                  evt.level === "error"
                                    ? "error"
                                    : evt.level === "warn"
                                      ? "warning"
                                      : "info"
                                }
                                variant="outlined"
                                sx={{ borderRadius: "12px", fontSize: 13 }}
                              >
                                {evt.message}
                              </Alert>
                            </motion.div>
                          );
                        }

                        return null;
                      })}
                    </AnimatePresence>
                    <div ref={chatBottomRef} />
                  </Stack>
                )}
              </Box>

              {/* Floating Gemini-inspired refined composer */}
              <Box sx={{ px: { xs: 2, md: 4 }, pb: 2.5, pt: 1 }}>
                <Paper
                  component="form"
                  onSubmit={handleComposerSubmit}
                  elevation={0}
                  sx={{
                    maxWidth: 800,
                    mx: "auto",
                    borderRadius: "18px",
                    p: 1.25,
                    pl: 2,
                    bgcolor: (t) => (t.palette.mode === "dark" ? "#20232A" : "#F8FAFD"),
                    border: "1px solid",
                    borderColor: composerFocused ? "primary.main" : "divider",
                    boxShadow: composerFocused
                      ? (t) =>
                          t.palette.mode === "dark"
                            ? "0 0 0 3px rgba(138,180,248,0.16)"
                            : "0 0 0 3px rgba(26,115,232,0.12), 0 6px 20px rgba(15,23,42,0.06)"
                      : (t) =>
                          t.palette.mode === "dark"
                            ? "0 4px 16px rgba(0,0,0,0.22)"
                            : "0 2px 12px rgba(15,23,42,0.04)",
                    transition: "all 200ms cubic-bezier(0.22, 1, 0.36, 1)",
                  }}
                >
                  <InputBase
                    fullWidth
                    multiline
                    maxRows={6}
                    value={composerText}
                    onFocus={() => setComposerFocused(true)}
                    onBlur={() => setComposerFocused(false)}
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
                          ? "记录一条已确认的设计决策，交接时自动打包…"
                          : "Record a confirmed decision…"
                        : composerMode === "deadEnd"
                          ? isZh
                            ? "记录一条已排除的踩坑路线，避免下一棒重复试错…"
                            : "Record a dead end to avoid…"
                          : isZh
                            ? `给 ${selectedTask ? getHarnessLabel(selectedTask.activeHarnessId) : "Agent"} 发指令（Enter 发送，Shift+Enter 换行）…`
                            : `Message ${selectedTask ? getHarnessLabel(selectedTask.activeHarnessId) : "Agent"}…`
                    }
                    sx={{ fontSize: 14, py: 0.75 }}
                  />

                  <Stack
                    direction="row"
                    alignItems="center"
                    justifyContent="space-between"
                    flexWrap="wrap"
                    useFlexGap
                    spacing={0.75}
                    sx={{ mt: 0.75 }}
                  >
                    <Stack direction="row" spacing={0.5} alignItems="center" flexWrap="wrap" useFlexGap>
                      {(
                        [
                          { id: "run", label: isZh ? "执行指令" : "Run" },
                          { id: "decision", label: isZh ? "+ 决策" : "+ Decision" },
                          { id: "deadEnd", label: isZh ? "+ 避坑" : "+ Dead End" },
                        ] as const
                      ).map((m) => {
                        const active = composerMode === m.id;
                        return (
                          <Button
                            key={m.id}
                            size="small"
                            onClick={() => setComposerMode(m.id)}
                            sx={{
                              minWidth: 0,
                              px: 1.2,
                              py: 0.35,
                              fontSize: 12,
                              whiteSpace: "nowrap",
                              flexShrink: 0,
                              borderRadius: "999px",
                              color: active ? "primary.main" : "text.secondary",
                              bgcolor: active
                                ? (t) =>
                                    t.palette.mode === "dark"
                                      ? "rgba(138,180,248,0.16)"
                                      : "#E4EEFF"
                                : "transparent",
                              "&:hover": {
                                bgcolor: active
                                  ? (t) =>
                                      t.palette.mode === "dark"
                                        ? "rgba(138,180,248,0.22)"
                                        : "#D6E6FF"
                                  : "action.hover",
                              },
                            }}
                          >
                            {m.label}
                          </Button>
                        );
                      })}
                    </Stack>

                    <Stack direction="row" spacing={0.75} alignItems="center" flexShrink={0}>
                      <Button
                        size="small"
                        color="inherit"
                        startIcon={<TerminalRoundedIcon sx={{ fontSize: 15 }} />}
                        onClick={() => {
                          setStageOpen(true);
                          setStageTab("terminal");
                          if (stageSize === "side") handleStageSizeChange("wide");
                        }}
                        sx={{
                          fontSize: 12,
                          color: "text.secondary",
                          px: 1.1,
                          whiteSpace: "nowrap",
                          flexShrink: 0,
                        }}
                      >
                        {isZh ? "展开终端" : "Terminal"}
                      </Button>

                      {isTaskRunning ? (
                        <Tooltip title={isZh ? "停止执行" : "Stop"}>
                          <IconButton
                            size="small"
                            color="error"
                            onClick={() => void handleStopRun()}
                            sx={{
                              width: 34,
                              height: 34,
                              bgcolor: "rgba(217,48,37,0.12)",
                            }}
                          >
                            <StopRoundedIcon fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      ) : (
                        <motion.div whileTap={{ scale: 0.9 }}>
                          <IconButton
                            type="submit"
                            size="small"
                            disabled={!composerText.trim() || !selectedTask}
                            sx={{
                              width: 34,
                              height: 34,
                              borderRadius: "50%",
                              bgcolor: composerText.trim() ? "primary.main" : "action.disabledBackground",
                              color: composerText.trim() ? "primary.contrastText" : "text.disabled",
                              transition: "all 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                              "&:hover": {
                                bgcolor: composerText.trim() ? "primary.dark" : "action.disabledBackground",
                              },
                            }}
                          >
                            <ArrowUpwardRoundedIcon fontSize="small" />
                          </IconButton>
                        </motion.div>
                      )}
                    </Stack>
                  </Stack>
                </Paper>
              </Box>
            </Paper>
          )}

          {/* Collapsible & Smoothly Expandable Right Stage Card */}
          <AnimatePresence initial={false}>
            {stageOpen && (
              <motion.section
                key="stage"
                initial={{ opacity: 0, x: 18 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 18 }}
                transition={{ duration: 0.28, ease: EASE_SILK }}
                style={{
                  width: computedStageWidth,
                  flexShrink: 0,
                  minWidth: 0,
                  display: "flex",
                  flexDirection: "column",
                  transition: "width 300ms cubic-bezier(0.22, 1, 0.36, 1)",
                }}
              >
                <Paper
                  elevation={0}
                  sx={{
                    flex: 1,
                    minHeight: 0,
                    borderRadius: "18px",
                    display: "flex",
                    flexDirection: "column",
                    overflow: "hidden",
                    border: "1px solid",
                    borderColor: "divider",
                    boxShadow: (t) =>
                      t.palette.mode === "dark"
                        ? "0 4px 24px rgba(0,0,0,0.28)"
                        : "0 1px 2px rgba(15,23,42,0.03), 0 8px 28px rgba(15,23,42,0.04)",
                  }}
                >
                  <Box
                    sx={{
                      display: "flex",
                      alignItems: "center",
                      borderBottom: "1px solid",
                      borderColor: "divider",
                      pr: 1,
                    }}
                  >
                    <Tabs
                      value={stageTab}
                      onChange={(_, v: StageTab) => setStageTab(v)}
                      sx={{
                        flex: 1,
                        minHeight: 46,
                        "& .MuiTab-root": {
                          minHeight: 46,
                          fontSize: 13,
                          px: 1.5,
                        },
                      }}
                    >
                      <Tab
                        value="browser"
                        icon={<PublicRoundedIcon sx={{ fontSize: 16 }} />}
                        iconPosition="start"
                        label={isZh ? "共享浏览器" : "Browser"}
                      />
                      <Tab
                        value="terminal"
                        icon={<TerminalRoundedIcon sx={{ fontSize: 16 }} />}
                        iconPosition="start"
                        label={isZh ? "交互终端" : "Terminal"}
                      />
                      <Tab
                        value="diff"
                        icon={<DifferenceOutlinedIcon sx={{ fontSize: 16 }} />}
                        iconPosition="start"
                        label={isZh ? "代码变更" : "Diff"}
                      />
                    </Tabs>

                    <Stack direction="row" spacing={0.25} alignItems="center">
                      <Tooltip
                        title={
                          stageSize === "wide"
                            ? isZh
                              ? "标准宽度"
                              : "Standard width"
                            : isZh
                              ? "宽屏展开"
                              : "Wide panel"
                        }
                      >
                        <IconButton
                          size="small"
                          color={stageSize === "wide" ? "primary" : "default"}
                          onClick={() =>
                            handleStageSizeChange(stageSize === "wide" ? "side" : "wide")
                          }
                        >
                          <WidthWideRoundedIcon sx={{ fontSize: 18 }} />
                        </IconButton>
                      </Tooltip>
                      <Tooltip
                        title={
                          stageSize === "fullscreen"
                            ? isZh
                              ? "退出全屏 (Esc)"
                              : "Exit fullscreen"
                            : isZh
                              ? "全屏展开"
                              : "Fullscreen"
                        }
                      >
                        <IconButton
                          size="small"
                          color={stageSize === "fullscreen" ? "primary" : "default"}
                          onClick={() =>
                            handleStageSizeChange(stageSize === "fullscreen" ? "side" : "fullscreen")
                          }
                        >
                          {stageSize === "fullscreen" ? (
                            <CloseFullscreenRoundedIcon sx={{ fontSize: 17 }} />
                          ) : (
                            <OpenInFullRoundedIcon sx={{ fontSize: 17 }} />
                          )}
                        </IconButton>
                      </Tooltip>
                    </Stack>
                  </Box>

                  <Box sx={{ flex: 1, minHeight: 0, p: 1.75, display: "flex", flexDirection: "column" }}>
                    {stageTab === "browser" && (
                      <BrowserStagePane
                        browser={
                          browser
                            ? {
                                ...browser,
                                attachedHarnessId:
                                  selectedTask?.activeHarnessId ?? browser.attachedHarnessId,
                              }
                            : null
                        }
                        latestFrame={latestFrame}
                        stageSize={stageSize}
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
                        stageSize={stageSize}
                        onChangeStageSize={handleStageSizeChange}
                        autoLaunchSignal={terminalAutoLaunchSignal}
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
              </motion.section>
            )}
          </AnimatePresence>
        </Box>

        <NewTaskDialog
          open={newTaskOpen}
          defaultRepoPath={newTaskPreset.repoPath || workspaceRoot}
          defaultHarnessId={newTaskPreset.harnessId}
          harnesses={harnesses}
          harnessModels={harnessModels}
          recentWorkspaces={recentWorkspaces}
          onClose={() => setNewTaskOpen(false)}
          onCreate={handleCreateTask}
          isZh={isZh}
        />

        <ImportSessionsDialog
          open={importOpen}
          onClose={() => setImportOpen(false)}
          onImported={({ importedCount, skippedCount, tasks: newTasks, eventsByTask: newEvents }) => {
            if (newTasks.length > 0) {
              setTasks((prev) => {
                const existingIds = new Set(prev.map((t) => t.id));
                const deduped = newTasks.filter((t) => !existingIds.has(t.id));
                return [...deduped, ...prev];
              });
              setEventsByTask((prev) => ({ ...prev, ...newEvents }));
              setSelectedTaskId(newTasks[0].id);
            }
            // Point 4: Immediately refresh full task list and auto-expand all agents & workspaces
            setExpandAllSignal((v) => v + 1);
            void loadAll(false);
            setToast(
              isZh
                ? `已导入 ${importedCount} 条历史 Session${skippedCount > 0 ? `（跳过 ${skippedCount} 条已存在）` : ""}`
                : `Imported ${importedCount} sessions`,
            );
          }}
          getHarnessLabel={getHarnessLabel}
          isZh={isZh}
        />

        <HandoffDialog
          open={handoffOpen}
          task={selectedTask}
          harnesses={harnesses}
          locale={locale}
          onClose={() => setHandoffOpen(false)}
          onCommitted={({ mode, toHarnessId, targetTask, targetEvents, autoRun }) => {
            if (mode === "fork" && targetTask) {
              setTasks((prev) => [targetTask, ...prev.filter((t) => t.id !== targetTask.id)]);
              if (targetEvents) {
                setEventsByTask((prev) => ({ ...prev, [targetTask.id]: targetEvents }));
              }
              setSelectedTaskId(targetTask.id);
            }
            setToast(
              mode === "fork"
                ? autoRun
                  ? isZh
                    ? `已 Fork 复制到 ${getHarnessLabel(toHarnessId)} 并启动执行`
                    : `Forked to ${getHarnessLabel(toHarnessId)} and started`
                  : isZh
                    ? `已 Fork 复制到 ${getHarnessLabel(toHarnessId)} 同工作区（原会话保留）`
                    : `Forked to ${getHarnessLabel(toHarnessId)}`
                : autoRun
                  ? isZh
                    ? `已完全交接给 ${getHarnessLabel(toHarnessId)} 并启动执行`
                    : `Transferred and started ${getHarnessLabel(toHarnessId)}`
                  : isZh
                    ? `已完全交接转移至 ${getHarnessLabel(toHarnessId)}`
                    : `Transferred to ${getHarnessLabel(toHarnessId)}`,
            );
          }}
          onCopy={(text) => void copyText(text)}
          getHarnessLabel={getHarnessLabel}
        />

        <ForkCompareDialog
          open={forkOpen}
          sourceTask={selectedTask}
          initialGroupId={forkFocusGroupId}
          defaultRepoPath={workspaceRoot}
          recentWorkspaces={recentWorkspaces}
          harnesses={harnesses}
          tasks={tasks}
          eventsByTask={eventsByTask}
          forkGroups={forkGroups}
          onClose={() => {
            setForkOpen(false);
            setForkFocusGroupId(undefined);
          }}
          onForkCreated={({ group, leftTask, rightTask }) => {
            setForkGroups((prev) => [group, ...prev]);
            setTasks((prev) => [
              leftTask,
              rightTask,
              ...prev.filter((t) => t.id !== leftTask.id && t.id !== rightTask.id),
            ]);
            setExpandAllSignal((v) => v + 1);
            setToast(isZh ? "已并行启动双分支分叉对比，并同步至左侧会话树" : "Fork & Compare started");
          }}
          onSelectTask={(id) => setSelectedTaskId(id)}
          getHarnessLabel={getHarnessLabel}
          isZh={isZh}
        />

        <ModelSettingsDialog
          open={modelSettingsOpen}
          harnesses={harnesses}
          harnessModels={harnessModels}
          refreshing={scanningHarnesses}
          onRefreshModels={() => void loadAll(true)}
          onClose={() => setModelSettingsOpen(false)}
          onSave={handleSaveModels}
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
