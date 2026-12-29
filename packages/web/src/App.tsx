import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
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
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import PublicRoundedIcon from "@mui/icons-material/PublicRounded";
import TerminalRoundedIcon from "@mui/icons-material/TerminalRounded";
import DifferenceOutlinedIcon from "@mui/icons-material/DifferenceOutlined";
import CheckCircleOutlineRoundedIcon from "@mui/icons-material/CheckCircleOutlineRounded";
import ReportProblemOutlinedIcon from "@mui/icons-material/ReportProblemOutlined";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import ArchitectureRoundedIcon from "@mui/icons-material/ArchitectureRounded";
import RateReviewOutlinedIcon from "@mui/icons-material/RateReviewOutlined";
import OpenInFullRoundedIcon from "@mui/icons-material/OpenInFullRounded";
import CloseFullscreenRoundedIcon from "@mui/icons-material/CloseFullscreenRounded";
import WidthWideRoundedIcon from "@mui/icons-material/WidthWideRounded";
import AutoAwesomeRoundedIcon from "@mui/icons-material/AutoAwesomeRounded";
import TuneRoundedIcon from "@mui/icons-material/TuneRounded";
import CloudDownloadOutlinedIcon from "@mui/icons-material/CloudDownloadOutlined";
import SyncRoundedIcon from "@mui/icons-material/SyncRounded";
import { motion } from "framer-motion";
import type {
  BrowserStageState,
  ChatAttachment,
  ForkCompareGroup,
  HandoffLocale,
  HarnessDetectionResult,
  HarnessId,
  HarnessModelConfig,
  QueuedPromptItem,
  StageTab,
  TaskWorkspace,
  UnifiedEvent,
  WsClientMessage,
  WsServerMessage,
} from "@hando/protocol";
import { createHandoTheme, HARNESS_ACCENTS } from "./theme.js";
import { AgentWorkspaceTree } from "./components/AgentWorkspaceTree.js";
import { BrowserStagePane } from "./components/BrowserStagePane.js";
import { ChatComposer, type ComposerMode, type DeliveryMode } from "./components/ChatComposer.js";
import { ChatTimeline, groupTimelineEvents } from "./components/ChatTimeline.js";
import { DiffStagePane, type GitSnapshotData } from "./components/DiffStagePane.js";
import { ForkCompareDialog } from "./components/ForkCompareDialog.js";
import { GuideDialog } from "./components/GuideDialog.js";
import { HandoffDialog } from "./components/HandoffDialog.js";
import { ImportSessionsDialog } from "./components/ImportSessionsDialog.js";
import { ModelSettingsDialog } from "./components/ModelSettingsDialog.js";
import { NewTaskDialog } from "./components/NewTaskDialog.js";
import { TerminalPane, type StageSizeMode } from "./components/TerminalPane.js";

type PtyHandlers = {
  onData: (data: string) => void;
  onOpened?: (info: { command: string; cwd: string }) => void;
  onExit?: (code: number | null) => void;
};

const EASE_SILK: [number, number, number, number] = [0.22, 1, 0.36, 1];
const LAST_SELECTED_TASK_KEY = "hando:lastSelectedTaskId";

function readSavedTaskId(): string {
  try {
    return window.localStorage.getItem(LAST_SELECTED_TASK_KEY) || "";
  } catch {
    return "";
  }
}

function writeSavedTaskId(taskId: string): void {
  try {
    if (taskId) {
      window.localStorage.setItem(LAST_SELECTED_TASK_KEY, taskId);
    } else {
      window.localStorage.removeItem(LAST_SELECTED_TASK_KEY);
    }
  } catch {
    // ignore private browsing / quota errors
  }
}

export function App() {
  const [locale, setLocale] = useState<HandoffLocale>("zh");
  const [themeMode, setThemeMode] = useState<PaletteMode>("light");
  const isZh = locale === "zh";
  const theme = useMemo(() => createHandoTheme(themeMode), [themeMode]);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [stageOpen, setStageOpen] = useState(false);
  const [hasOpenedStage, setHasOpenedStage] = useState(false);
  const [stageSize, setStageSize] = useState<StageSizeMode>("side");
  const [stageTab, setStageTab] = useState<StageTab>("browser");
  const [terminalAutoLaunchSignal, setTerminalAutoLaunchSignal] = useState(0);

  const [harnesses, setHarnesses] = useState<HarnessDetectionResult[]>([]);
  const [harnessModels, setHarnessModels] = useState<HarnessModelConfig>({});
  const [tasks, setTasks] = useState<TaskWorkspace[]>([]);
  const [eventsByTask, setEventsByTask] = useState<Record<string, UnifiedEvent[]>>({});
  const [queuedByTask, setQueuedByTask] = useState<Record<string, QueuedPromptItem[]>>({});
  const [forkGroups, setForkGroups] = useState<ForkCompareGroup[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string>(() => readSavedTaskId());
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
          e.type === "tool_call" ||
          e.type === "plan_steps",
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
          queuedByTask?: Record<string, QueuedPromptItem[]>;
          forkGroups?: ForkCompareGroup[];
          harnessModels?: HarnessModelConfig;
        };
        const bData = (await bRes.json()) as { browser: BrowserStageState };

        setWorkspaceRoot(healthData.workspaceRoot);
        setHarnesses(hData.harnesses);
        setHarnessModels(hData.harnessModels ?? tData.harnessModels ?? {});
        setTasks(tData.tasks);
        setEventsByTask(tData.eventsByTask ?? {});
        setQueuedByTask(tData.queuedByTask ?? {});
        setForkGroups(tData.forkGroups ?? []);
        const savedId = readSavedTaskId();
        setSelectedTaskId((prev) => {
          const preferred = prev || savedId;
          if (preferred && tData.tasks.some((t) => t.id === preferred)) {
            return preferred;
          }
          return tData.tasks[0]?.id || "";
        });
        setBrowser(bData.browser);
        setDaemonError(null);

        const activeTask =
          (savedId ? tData.tasks.find((t) => t.id === savedId) : undefined) ?? tData.tasks[0];
        if (activeTask) {
          await loadGitSnapshot(activeTask.worktreePath || activeTask.repoPath);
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
    if (stageOpen) {
      setHasOpenedStage(true);
    }
  }, [stageOpen]);

  useEffect(() => {
    if (selectedTask?.id) {
      writeSavedTaskId(selectedTask.id);
    }
  }, [selectedTask?.id]);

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

        if (msg.type === "task_queue_updated") {
          setQueuedByTask((prev) => ({ ...prev, [msg.taskId]: msg.queue }));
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
          ? `${last.content.length}:${last.attachments?.length ?? 0}`
          : last.type === "plan_steps"
            ? last.steps.map((s) => `${s.status}:${s.title}`).join("|")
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

  const handleSelectTask = useCallback((id: string) => {
    setSelectedTaskId(id);
  }, []);

  const handleRenameTask = useCallback(async (taskId: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, title: trimmed } : t)));
    const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: trimmed }),
    });
    if (res.ok) {
      const data = (await res.json()) as { task: TaskWorkspace };
      setTasks((prev) => prev.map((t) => (t.id === data.task.id ? data.task : t)));
      setToast(isZhRef.current ? "会话标题已更新" : "Session renamed");
    }
  }, []);

  const handleDeleteTask = useCallback(
    async (taskId: string) => {
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
      if (res.ok) {
        setTasks((prev) => {
          const next = prev.filter((t) => t.id !== taskId);
          setSelectedTaskId((curr) => (curr === taskId ? (next[0]?.id ?? "") : curr));
          return next;
        });
        setToast(isZhRef.current ? "任务已删除" : "Task deleted");
      }
    },
    [],
  );

  const handleNewTaskForWorkspace = useCallback(
    (harnessId: HarnessId, repoPath?: string) => {
      setNewTaskPreset({ harnessId, repoPath: repoPath ?? workspaceRoot });
      setNewTaskOpen(true);
    },
    [workspaceRoot],
  );

  const handleOpenForkGroup = useCallback((groupId: string) => {
    setForkFocusGroupId(groupId);
    setForkOpen(true);
  }, []);

  const handleOpenModelSettings = useCallback(() => {
    setModelSettingsOpen(true);
  }, []);

  const handleRefreshHarnesses = useCallback(() => {
    void loadAll(true);
  }, [loadAll]);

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

  const dispatchPrompt = useCallback(
    async (
      promptText: string,
      attachments?: ChatAttachment[],
      deliveryMode?: DeliveryMode,
    ) => {
      if (!selectedTask || (!promptText.trim() && !attachments?.length)) return;
      const res = await fetch(`/api/tasks/${encodeURIComponent(selectedTask.id)}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prompt: promptText.trim(),
          attachments: attachments?.length ? attachments : undefined,
          harnessId: selectedTask.activeHarnessId,
          deliveryMode,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          started: boolean;
          queued?: boolean;
          interrupted?: boolean;
          queue?: QueuedPromptItem[];
          error?: string;
        };
        if (Array.isArray(data.queue)) {
          setQueuedByTask((prev) => ({ ...prev, [selectedTask.id]: data.queue! }));
        }
        if (data.queued) {
          setToast(
            isZhRef.current
              ? "已加入待发送队列，当前轮结束后自动执行"
              : "Added to follow-up queue",
          );
        } else if (data.interrupted) {
          setToast(
            isZhRef.current
              ? "已打断当前执行，正在立即发送补充指令…"
              : "Interrupting current run to send follow-up…",
          );
        } else if (!data.started && data.error) {
          setToast(data.error);
        }
      }
    },
    [selectedTask],
  );

  const handleComposerSubmit = useCallback(
    async (
      mode: ComposerMode,
      text: string,
      attachments?: ChatAttachment[],
      deliveryMode?: DeliveryMode,
    ) => {
      if (!selectedTask || (!text.trim() && !attachments?.length)) return;
      const trimmed = text.trim();

      if ((mode === "decision" || mode === "deadEnd") && trimmed) {
        const patch =
          mode === "decision"
            ? { decisions: [...selectedTask.decisions, trimmed] }
            : { deadEnds: [...selectedTask.deadEnds, trimmed] };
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
            mode === "decision"
              ? isZhRef.current
                ? "已记入任务决策（交接时自动打包）"
                : "Decision recorded"
              : isZhRef.current
                ? "已记入避坑清单（交接时自动打包）"
                : "Dead end recorded",
          );
        }
        return;
      }

      await dispatchPrompt(trimmed, attachments, deliveryMode);
    },
    [selectedTask, dispatchPrompt],
  );

  const handleRemoveQueued = useCallback(
    async (queueId: string) => {
      if (!selectedTask) return;
      const res = await fetch(
        `/api/tasks/${encodeURIComponent(selectedTask.id)}/queue/${encodeURIComponent(queueId)}`,
        { method: "DELETE" },
      );
      if (res.ok) {
        const data = (await res.json()) as { queue: QueuedPromptItem[] };
        setQueuedByTask((prev) => ({ ...prev, [selectedTask.id]: data.queue }));
      }
    },
    [selectedTask],
  );

  const handleSendQueuedNow = useCallback(
    async (queueId: string) => {
      if (!selectedTask) return;
      const res = await fetch(
        `/api/tasks/${encodeURIComponent(selectedTask.id)}/queue/${encodeURIComponent(queueId)}/send-now`,
        { method: "POST" },
      );
      if (res.ok) {
        const data = (await res.json()) as {
          interrupted?: boolean;
          queue: QueuedPromptItem[];
        };
        setQueuedByTask((prev) => ({ ...prev, [selectedTask.id]: data.queue }));
        if (data.interrupted) {
          setToast(
            isZhRef.current
              ? "已打断当前执行，正在立即发送该待发消息…"
              : "Interrupted current run and sending queued message…",
          );
        }
      }
    },
    [selectedTask],
  );

  const handleStopRun = useCallback(async () => {
    if (!selectedTask) return;
    await fetch(`/api/tasks/${encodeURIComponent(selectedTask.id)}/stop`, { method: "POST" });
  }, [selectedTask]);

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

  const copyText = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // ignore
    }
    setToast(isZhRef.current ? "已复制到剪贴板" : "Copied to clipboard");
  }, []);

  const handleStageSizeChange = useCallback((next: StageSizeMode) => {
    setStageSize(next);
    if (next === "wide" && window.innerWidth < 1600) {
      setSidebarOpen(false);
    }
  }, []);

  const handleOpenTerminalFromComposer = useCallback(() => {
    setStageOpen(true);
    setStageTab("terminal");
    setStageSize((curr) => {
      if (curr === "side") {
        if (window.innerWidth < 1600) setSidebarOpen(false);
        return "wide";
      }
      return curr;
    });
  }, []);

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
                    ? "收起右侧浏览器 / 终端面板"
                    : "Hide browser / terminal stage"
                  : isZh
                    ? "展开右侧浏览器 / 终端 / 代码变更面板"
                    : "Show browser / terminal / diff stage"
              }
            >
              <Button
                size="small"
                variant="outlined"
                startIcon={<ViewSidebarOutlinedIcon sx={{ fontSize: "16px !important" }} />}
                onClick={() => {
                  if (stageOpen && stageSize === "fullscreen") {
                    setStageSize("side");
                  } else {
                    setStageOpen((v) => !v);
                  }
                }}
                sx={{
                  px: 1.35,
                  height: 32,
                  borderRadius: "999px",
                  fontSize: 12.5,
                  fontWeight: 500,
                  borderColor: stageOpen ? "primary.main" : "divider",
                  color: stageOpen ? "primary.main" : "text.secondary",
                  bgcolor: stageOpen
                    ? (t) =>
                        t.palette.mode === "dark"
                          ? "rgba(138,180,248,0.12)"
                          : "rgba(26,115,232,0.06)"
                    : "background.paper",
                  "&:hover": {
                    borderColor: "primary.main",
                    color: "primary.main",
                  },
                }}
              >
                {isZh ? (stageOpen ? "收起舞台" : "浏览器 / 终端") : stageOpen ? "Hide Stage" : "Stage"}
              </Button>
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

        {/* Main 3-region studio layout with unified width+margin transitions (zero center snap) */}
        <Box
          sx={{
            flex: 1,
            display: "flex",
            minHeight: 0,
            px: 1.5,
            pb: 1.5,
            position: "relative",
            overflow: "hidden",
          }}
        >
          {/* Left Sidebar Wrapper — stays mounted and smoothly animates width + right margin in lockstep */}
          {(() => {
            const showSidebar = sidebarOpen && stageSize !== "fullscreen";
            return (
              <Box
                component="aside"
                aria-hidden={!showSidebar}
                sx={{
                  width: showSidebar ? 268 : 0,
                  mr: showSidebar ? 1.5 : 0,
                  flexShrink: 0,
                  overflow: "hidden",
                  display: "flex",
                  flexDirection: "column",
                  transition:
                    "width 280ms cubic-bezier(0.22, 1, 0.36, 1), margin-right 280ms cubic-bezier(0.22, 1, 0.36, 1)",
                  willChange: "width, margin-right",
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
                    opacity: showSidebar ? 1 : 0,
                    transform: showSidebar ? "translateX(0)" : "translateX(-14px)",
                    pointerEvents: showSidebar ? "auto" : "none",
                    transition:
                      "opacity 200ms ease, transform 280ms cubic-bezier(0.22, 1, 0.36, 1)",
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
                    onSelectTask={handleSelectTask}
                    onRenameTask={handleRenameTask}
                    onDeleteTask={handleDeleteTask}
                    onNewTaskForWorkspace={handleNewTaskForWorkspace}
                    onOpenForkGroup={handleOpenForkGroup}
                    onOpenModelSettings={handleOpenModelSettings}
                    onRefreshHarnesses={handleRefreshHarnesses}
                    isZh={isZh}
                  />
                </Box>
              </Box>
            );
          })()}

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
                  <>
                    <ChatTimeline
                      items={groupedTimeline}
                      isTaskRunning={isTaskRunning}
                      selectedTaskId={selectedTask?.id ?? ""}
                      harnessModels={harnessModels}
                      getHarnessLabel={getHarnessLabel}
                      onCopy={copyText}
                      onSelectTask={handleSelectTask}
                      isZh={isZh}
                    />
                    <div ref={chatBottomRef} />
                  </>
                )}
              </Box>

              {/* Isolated Gemini-inspired composer (zero lag on typing, supports image paste/drop & mid-run queue/interrupt) */}
              <ChatComposer
                disabled={!selectedTask}
                isTaskRunning={isTaskRunning}
                harnessLabel={
                  selectedTask ? getHarnessLabel(selectedTask.activeHarnessId) : "Agent"
                }
                queuedItems={selectedTask ? (queuedByTask[selectedTask.id] ?? []) : []}
                isZh={isZh}
                onSubmit={handleComposerSubmit}
                onStopRun={handleStopRun}
                onRemoveQueued={handleRemoveQueued}
                onSendQueuedNow={handleSendQueuedNow}
                onOpenTerminal={handleOpenTerminalFromComposer}
                onNotify={setToast}
              />
            </Paper>
          )}

          {/* Collapsible & Smoothly Expandable Right Stage Card — animated width + margin, zero jump */}
          <Box
            component="section"
            aria-hidden={!stageOpen}
            sx={{
              width: stageOpen ? computedStageWidth : stageSize === "side" ? "0px" : "0%",
              ml: stageOpen && stageSize !== "fullscreen" ? 1.5 : 0,
              flexShrink: 0,
              minWidth: 0,
              overflow: "hidden",
              display: "flex",
              flexDirection: "column",
              transition:
                "width 300ms cubic-bezier(0.22, 1, 0.36, 1), margin-left 300ms cubic-bezier(0.22, 1, 0.36, 1)",
              willChange: "width, margin-left",
            }}
          >
            {hasOpenedStage && (
              <Paper
                elevation={0}
                sx={{
                  flex: 1,
                  minHeight: 0,
                  width: "100%",
                  minWidth: stageSize === "fullscreen" ? "100%" : 420,
                  borderRadius: "18px",
                  display: "flex",
                  flexDirection: "column",
                  overflow: "hidden",
                  border: "1px solid",
                  borderColor: "divider",
                  opacity: stageOpen ? 1 : 0,
                  transform: stageOpen ? "translateX(0)" : "translateX(16px)",
                  pointerEvents: stageOpen ? "auto" : "none",
                  transition:
                    "opacity 220ms ease, transform 300ms cubic-bezier(0.22, 1, 0.36, 1)",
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
                      <Tooltip title={isZh ? "收起右侧舞台" : "Collapse stage"}>
                        <IconButton
                          size="small"
                          onClick={() => {
                            setStageSize("side");
                            setStageOpen(false);
                          }}
                        >
                          <ChevronRightRoundedIcon sx={{ fontSize: 20 }} />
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
            )}
          </Box>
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
