import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import CodeRoundedIcon from "@mui/icons-material/CodeRounded";
import CheckCircleOutlineRoundedIcon from "@mui/icons-material/CheckCircleOutlineRounded";
import ReportProblemOutlinedIcon from "@mui/icons-material/ReportProblemOutlined";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import ArrowDownwardRoundedIcon from "@mui/icons-material/ArrowDownwardRounded";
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
import SpeedRoundedIcon from "@mui/icons-material/SpeedRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import FileDownloadOutlinedIcon from "@mui/icons-material/FileDownloadOutlined";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import DataObjectRoundedIcon from "@mui/icons-material/DataObjectRounded";
import KeyboardRoundedIcon from "@mui/icons-material/KeyboardRounded";
import type {
  BrowserStageState,
  ChatAttachment,
  ForkCompareGroup,
  HandoffLocale,
  HarnessDetectionResult,
  HarnessId,
  HarnessModelConfig,
  HarnessQuotaSnapshot,
  PromptTemplate,
  PromptTemplateCategory,
  QueuedPromptItem,
  StageTab,
  SubagentSummary,
  TaskWorkspace,
  UnifiedEvent,
  WsClientMessage,
  WsServerMessage,
} from "@hando/protocol";
import { createHandoTheme, HARNESS_ACCENTS } from "./theme.js";
import { FALLBACK_HARNESS_LABELS, localizeQuotaSnapshot } from "./i18n.js";
import { AgentWorkspaceTree, type EffectiveTaskStatus } from "./components/AgentWorkspaceTree.js";
import type { BrowserFramePayload } from "./components/BrowserStagePane.js";
import { ChatComposer, type ComposerMode, type DeliveryMode } from "./components/ChatComposer.js";
import { ChatSearchBar } from "./components/ChatSearchBar.js";
import { ChatTimeline, groupTimelineEvents } from "./components/ChatTimeline.js";
import type { GitSnapshotData } from "./components/DiffStagePane.js";
import type { FileOpenRequest } from "./components/FileExplorerStagePane.js";
import { QuotaPopover, getQuotaColor } from "./components/QuotaPopover.js";
import { PanelErrorBoundary } from "./components/PanelErrorBoundary.js";
import { WorkbenchOverviewCard } from "./components/WorkbenchOverviewCard.js";
import type { CrossTaskSearchHit } from "./utils/crossTaskSearchHelpers.js";
import { FileLinkContext } from "./utils/fileLinkContext.js";
import {
  isEditableElement,
  isImeComposing,
  isMacPlatform,
} from "./utils/keyboardHelpers.js";
import { interpolatePromptTemplate } from "./utils/slashHelpers.js";
import {
  mergeWithBuiltinTemplates,
  normalizeSlashCommand,
} from "./components/SlashTemplateMenu.js";
import { SubagentActivityBar } from "./components/SubagentActivityBar.js";
import type { SubagentSyncedPayload } from "./components/SubagentInspectorDrawer.js";
import type { StageSizeMode } from "./components/TerminalPane.js";
import {
  buildSessionMarkdown,
  doesTimelineContainEventId,
  downloadSessionMarkdown,
  matchTimelineItems,
  resolveTimelineSearchJump,
  sanitizeMarkdownFilename,
} from "./utils/exportSessionMarkdown.js";
import {
  getTaskSessionWatchKey,
  hasActiveSubagent,
  mergeSubagentSummary,
  rebindPromotedSubagentId,
  shouldWatchTaskSession,
  summarizeSubagents,
} from "./utils/subagentHelpers.js";

const LazyTerminalPane = lazy(() =>
  import("./components/TerminalPane.js").then((m) => ({ default: m.TerminalPane })),
);
const LazyBrowserStagePane = lazy(() =>
  import("./components/BrowserStagePane.js").then((m) => ({ default: m.BrowserStagePane })),
);
const LazyDiffStagePane = lazy(() =>
  import("./components/DiffStagePane.js").then((m) => ({ default: m.DiffStagePane })),
);
const LazyFileExplorerStagePane = lazy(() =>
  import("./components/FileExplorerStagePane.js").then((m) => ({
    default: m.FileExplorerStagePane,
  })),
);
const LazyForkArenaView = lazy(() =>
  import("./components/ForkArenaView.js").then((m) => ({ default: m.ForkArenaView })),
);
const LazyHandoffDialog = lazy(() =>
  import("./components/HandoffDialog.js").then((m) => ({ default: m.HandoffDialog })),
);
const LazyForkCompareDialog = lazy(() =>
  import("./components/ForkCompareDialog.js").then((m) => ({ default: m.ForkCompareDialog })),
);
const LazyImportSessionsDialog = lazy(() =>
  import("./components/ImportSessionsDialog.js").then((m) => ({
    default: m.ImportSessionsDialog,
  })),
);
const LazyNewTaskDialog = lazy(() =>
  import("./components/NewTaskDialog.js").then((m) => ({ default: m.NewTaskDialog })),
);
const LazyModelSettingsDialog = lazy(() =>
  import("./components/ModelSettingsDialog.js").then((m) => ({ default: m.ModelSettingsDialog })),
);
const LazyCommandPaletteDialog = lazy(() =>
  import("./components/CommandPaletteDialog.js").then((m) => ({
    default: m.CommandPaletteDialog,
  })),
);
const LazyGuideDialog = lazy(() =>
  import("./components/GuideDialog.js").then((m) => ({ default: m.GuideDialog })),
);
const LazyShortcutsDialog = lazy(() =>
  import("./components/ShortcutsDialog.js").then((m) => ({
    default: m.ShortcutsDialog,
  })),
);
const LazySubagentInspectorDrawer = lazy(() =>
  import("./components/SubagentInspectorDrawer.js").then((m) => ({
    default: m.SubagentInspectorDrawer,
  })),
);

type PtyHandlers = {
  onData: (data: string) => void;
  onOpened?: (info: { command: string; cwd: string }) => void;
  onExit?: (code: number | null) => void;
};

const LAST_SELECTED_TASK_KEY = "hando:lastSelectedTaskId";
const UNREAD_COMPLETED_KEY = "hando:unreadCompletedTasks";
const THEME_MODE_KEY = "hando:themeMode";
const LOCALE_KEY = "hando:locale";
const CUSTOM_TEMPLATES_FALLBACK_KEY = "hando:customPromptTemplatesFallback";

const EMPTY_EVENTS: UnifiedEvent[] = [];
const EMPTY_QUEUE: QueuedPromptItem[] = [];
const EMPTY_SUBAGENTS: SubagentSummary[] = [];
const EMPTY_MATCH_INDICES: number[] = [];
const EMPTY_MATCH_SET: ReadonlySet<number> = new Set<number>();

function isNetworkFetchError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = err.message || "";
  return (
    msg.includes("Failed to fetch") ||
    msg.includes("Load failed") ||
    msg.includes("NetworkError")
  );
}

function readFallbackCustomTemplates(): PromptTemplate[] {
  try {
    const raw = window.localStorage.getItem(CUSTOM_TEMPLATES_FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as PromptTemplate[]) : [];
  } catch {
    return [];
  }
}

function writeFallbackCustomTemplates(templates: PromptTemplate[]): void {
  try {
    const customs = templates.filter((t) => !t.isBuiltin);
    window.localStorage.setItem(CUSTOM_TEMPLATES_FALLBACK_KEY, JSON.stringify(customs));
  } catch {
    // ignore
  }
}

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

function readSavedThemeMode(): PaletteMode {
  try {
    const raw = window.localStorage.getItem(THEME_MODE_KEY);
    return raw === "dark" || raw === "light" ? raw : "light";
  } catch {
    return "light";
  }
}

function readSavedLocale(): HandoffLocale {
  try {
    const raw = window.localStorage.getItem(LOCALE_KEY);
    return raw === "en" || raw === "zh" ? raw : "zh";
  } catch {
    return "zh";
  }
}

function readUnreadCompleted(): Record<string, boolean> {
  try {
    const raw = window.localStorage.getItem(UNREAD_COMPLETED_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, boolean>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeUnreadCompleted(map: Record<string, boolean>): void {
  try {
    window.localStorage.setItem(UNREAD_COMPLETED_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

function shallowEqualRecord<T>(a: Record<string, T>, b: Record<string, T>): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || a[k] !== b[k]) return false;
  }
  return true;
}

function equalSet<T>(a: Set<T>, b: Set<T>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

/**
 * Safely merge server task event snapshots with live client streaming events
 * so WS reconnect or session imports never overwrite in-flight streaming chunks.
 */
function mergeTaskEvents(
  existing: UnifiedEvent[] | undefined,
  incoming: UnifiedEvent[] | undefined,
): UnifiedEvent[] {
  if (!existing || existing.length === 0) return incoming ?? EMPTY_EVENTS;
  if (!incoming || incoming.length === 0) return existing;

  const existingById = new Map<string, UnifiedEvent>();
  for (const evt of existing) {
    existingById.set(evt.id, evt);
  }

  const seen = new Set<string>();
  const merged: UnifiedEvent[] = [];

  for (const inc of incoming) {
    seen.add(inc.id);
    const local = existingById.get(inc.id);
    if (local && local.type === "assistant_message" && inc.type === "assistant_message") {
      // Preserve whichever has fuller content if a live WS patch raced ahead of HTTP snapshot
      const preferLocalContent = local.content.length > inc.content.length;
      const preferLocalThinking = (local.thinking?.length ?? 0) > (inc.thinking?.length ?? 0);
      if (!preferLocalContent && !preferLocalThinking && local.streaming === inc.streaming) {
        merged.push(local);
      } else {
        merged.push({
          ...inc,
          content: preferLocalContent ? local.content : inc.content,
          thinking: preferLocalThinking ? local.thinking : (inc.thinking ?? local.thinking),
          streaming: inc.streaming === false ? false : (local.streaming ?? inc.streaming),
          thinkingStreaming:
            inc.thinkingStreaming === false
              ? false
              : (local.thinkingStreaming ?? inc.thinkingStreaming),
        });
      }
    } else {
      merged.push(local ?? inc);
    }
  }

  for (const local of existing) {
    if (!seen.has(local.id)) {
      merged.push(local);
    }
  }

  if (merged.length === existing.length && merged.every((item, idx) => item === existing[idx])) {
    return existing;
  }
  return merged;
}

function mergeAllTaskEvents(
  prev: Record<string, UnifiedEvent[]>,
  incomingMap: Record<string, UnifiedEvent[]>,
  validTaskIds?: Set<string>,
): Record<string, UnifiedEvent[]> {
  const next: Record<string, UnifiedEvent[]> = {};
  const allIds = new Set([...Object.keys(prev), ...Object.keys(incomingMap)]);
  for (const id of allIds) {
    if (validTaskIds && !validTaskIds.has(id)) continue;
    next[id] = mergeTaskEvents(prev[id], incomingMap[id]);
  }
  return next;
}

export function App() {
  const [locale, setLocale] = useState<HandoffLocale>(() => readSavedLocale());
  const [themeMode, setThemeMode] = useState<PaletteMode>(() => readSavedThemeMode());
  const isZh = locale === "zh";
  const theme = useMemo(() => createHandoTheme(themeMode), [themeMode]);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [stageOpen, setStageOpen] = useState(false);
  const [hasOpenedStage, setHasOpenedStage] = useState(false);
  const [hasOpenedTerminal, setHasOpenedTerminal] = useState(false);
  const [hasOpenedFiles, setHasOpenedFiles] = useState(false);
  const [stageSize, setStageSize] = useState<StageSizeMode>("side");
  const [stageTab, setStageTab] = useState<StageTab>("browser");
  const [terminalAutoLaunchSignal, setTerminalAutoLaunchSignal] = useState(0);
  const fileOpenSeqRef = useRef(0);
  const [fileOpenRequest, setFileOpenRequest] = useState<FileOpenRequest | null>(null);
  const commitOpenSeqRef = useRef(0);
  const [commitOpenRequest, setCommitOpenRequest] = useState<{
    sha: string;
    seq: number;
  } | null>(null);

  const [harnesses, setHarnesses] = useState<HarnessDetectionResult[]>([]);
  const [harnessModels, setHarnessModels] = useState<HarnessModelConfig>({});
  const [quotas, setQuotas] = useState<Record<string, HarnessQuotaSnapshot>>({});
  const [refreshingQuotas, setRefreshingQuotas] = useState(false);
  const [refreshingQuotaHarnessId, setRefreshingQuotaHarnessId] = useState<HarnessId | null>(null);
  const [quotaAnchor, setQuotaAnchor] = useState<HTMLElement | null>(null);
  const [statusTick, setStatusTick] = useState(0);
  const [unreadCompleted, setUnreadCompleted] = useState<Record<string, boolean>>(() =>
    readUnreadCompleted(),
  );
  const prevRunningIdsRef = useRef<Set<string>>(new Set());
  const selectedTaskIdRef = useRef<string>("");
  const tasksRef = useRef<TaskWorkspace[]>([]);
  const [tasks, setTasks] = useState<TaskWorkspace[]>([]);
  tasksRef.current = tasks;
  const [eventsByTask, setEventsByTask] = useState<Record<string, UnifiedEvent[]>>({});
  const eventsByTaskRef = useRef<Record<string, UnifiedEvent[]>>({});
  eventsByTaskRef.current = eventsByTask;
  const [queuedByTask, setQueuedByTask] = useState<Record<string, QueuedPromptItem[]>>({});
  const [subagentsByTask, setSubagentsByTask] = useState<Record<string, SubagentSummary[]>>({});
  const [inspectorState, setInspectorState] = useState<{
    taskId: string;
    subagentId: string;
  } | null>(null);
  const [subagentExpandSignal, setSubagentExpandSignal] = useState(0);
  const [forkGroups, setForkGroups] = useState<ForkCompareGroup[]>([]);
  const forkGroupsRef = useRef<ForkCompareGroup[]>([]);
  forkGroupsRef.current = forkGroups;
  const [activeArenaGroupId, setActiveArenaGroupId] = useState<string | null>(null);
  const [arenaStageSide, setArenaStageSide] = useState<"A" | "B">("A");
  const arenaStageSideRef = useRef<"A" | "B">("A");
  arenaStageSideRef.current = arenaStageSide;
  const [overviewOpen, setOverviewOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const composerDraftSeqRef = useRef(0);
  const [composerDraftSignal, setComposerDraftSignal] = useState<
    { seq: number; text: string; append?: boolean } | undefined
  >(undefined);
  const [selectedTaskId, setSelectedTaskId] = useState<string>(() => readSavedTaskId());
  const [workspaceRoot, setWorkspaceRoot] = useState<string>("");
  const [browser, setBrowser] = useState<BrowserStageState | null>(null);
  const [gitSnapshot, setGitSnapshot] = useState<GitSnapshotData | null>(null);
  const [daemonError, setDaemonError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [wsReconnecting, setWsReconnecting] = useState(false);
  const [syncStateByTask, setSyncStateByTask] = useState<
    Record<string, { watching: boolean; syncedAt?: string }>
  >({});
  const [syncingTaskIds, setSyncingTaskIds] = useState<Record<string, boolean>>({});
  const syncingTaskIdsRef = useRef<Record<string, boolean>>({});
  syncingTaskIdsRef.current = syncingTaskIds;
  const [scanningHarnesses, setScanningHarnesses] = useState(false);

  const harnessChipRef = useRef<HTMLDivElement | null>(null);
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
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandPaletteFocusSignal, setCommandPaletteFocusSignal] = useState(0);
  const pendingSearchJumpRef = useRef<{
    taskId: string;
    query: string;
    eventId?: string;
    snippetMatchText?: string;
    expandNotes?: boolean;
  } | null>(null);
  const pendingSearchEventTargetRef = useRef<{
    taskId: string;
    rawQuery: string;
    eventId: string;
    snippetMatchText?: string;
    hadInitialMatch?: boolean;
  } | null>(null);
  const [promptTemplates, setPromptTemplates] = useState<PromptTemplate[]>(() =>
    mergeWithBuiltinTemplates(readFallbackCustomTemplates()),
  );
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState("");
  const [chatSearchOrdinal, setChatSearchOrdinal] = useState(0);
  const [chatSearchFocusSignal, setChatSearchFocusSignal] = useState(0);
  const [searchStepTick, setSearchStepTick] = useState(0);
  const [exportMenuAnchor, setExportMenuAnchor] = useState<HTMLElement | null>(null);
  const [expandedNotes, setExpandedNotes] = useState(false);
  const [showScrollBottomBtn, setShowScrollBottomBtn] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const ptyListenersRef = useRef<Map<string, PtyHandlers>>(new Map());
  const latestBrowserFrameRef = useRef<BrowserFramePayload | null>(null);
  const browserFrameListenersRef = useRef<Set<(frame: BrowserFramePayload | null) => void>>(
    new Set(),
  );
  const subagentSyncCacheRef = useRef<Map<string, SubagentSyncedPayload>>(new Map());
  const subagentSyncListenersRef = useRef<Set<(payload: SubagentSyncedPayload) => void>>(
    new Set(),
  );
  const gitReqSeqRef = useRef(0);
  const subagentsReqSeqRef = useRef(0);
  const activeArenaGroupRef = useRef<ForkCompareGroup | null>(null);
  const stageTaskIdRef = useRef<string>("");
  const prevSubagentsByTaskRef = useRef<Record<string, SubagentSummary[]>>({});
  const sidebarRef = useRef<HTMLElement | null>(null);
  const stageSectionRef = useRef<HTMLElement | null>(null);

  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const shouldAutoScrollRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const scrollRafRef = useRef(0);
  const isZhRef = useRef(isZh);
  isZhRef.current = isZh;

  const publishBrowserFrame = useCallback((frame: BrowserFramePayload | null) => {
    latestBrowserFrameRef.current = frame;
    for (const listener of browserFrameListenersRef.current) {
      listener(frame);
    }
  }, []);

  const subscribeBrowserFrame = useCallback(
    (listener: (frame: BrowserFramePayload | null) => void) => {
      browserFrameListenersRef.current.add(listener);
      if (latestBrowserFrameRef.current) {
        listener(latestBrowserFrameRef.current);
      }
      return () => {
        browserFrameListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const publishSubagentSync = useCallback((payload: SubagentSyncedPayload) => {
    const cache = subagentSyncCacheRef.current;
    const key = `${payload.taskId}::${payload.subagentId}`;
    if (cache.has(key)) {
      cache.delete(key);
    } else if (cache.size >= 24) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(key, payload);
    for (const listener of subagentSyncListenersRef.current) {
      listener(payload);
    }
  }, []);

  const subscribeSubagentSync = useCallback(
    (listener: (payload: SubagentSyncedPayload) => void) => {
      subagentSyncListenersRef.current.add(listener);
      return () => {
        subagentSyncListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const getCachedSubagentSync = useCallback((taskId: string, subagentId: string) => {
    return subagentSyncCacheRef.current.get(`${taskId}::${subagentId}`);
  }, []);

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) ?? tasks[0] ?? null,
    [tasks, selectedTaskId],
  );

  const activeArenaGroup = useMemo(
    () =>
      activeArenaGroupId
        ? (forkGroups.find((g) => g.id === activeArenaGroupId) ?? null)
        : null,
    [activeArenaGroupId, forkGroups],
  );

  const stageTask = useMemo(() => {
    if (activeArenaGroup) {
      const preferredId =
        arenaStageSide === "B"
          ? activeArenaGroup.rightTaskId
          : activeArenaGroup.leftTaskId;
      const fallbackId =
        activeArenaGroup.winnerTaskId ||
        activeArenaGroup.leftTaskId ||
        activeArenaGroup.rightTaskId;
      return (
        tasks.find((t) => t.id === preferredId) ??
        tasks.find((t) => t.id === fallbackId) ??
        selectedTask
      );
    }
    return selectedTask;
  }, [activeArenaGroup, arenaStageSide, tasks, selectedTask]);

  activeArenaGroupRef.current = activeArenaGroup;
  stageTaskIdRef.current = stageTask?.id ?? "";

  const currentEvents = useMemo(
    () => (selectedTask ? (eventsByTask[selectedTask.id] ?? EMPTY_EVENTS) : EMPTY_EVENTS),
    [eventsByTask, selectedTask],
  );

  const currentSubagents = useMemo(
    () => (selectedTask ? (subagentsByTask[selectedTask.id] ?? EMPTY_SUBAGENTS) : EMPTY_SUBAGENTS),
    [subagentsByTask, selectedTask],
  );

  const currentSubagentSummary = useMemo(
    () => summarizeSubagents(currentSubagents),
    [currentSubagents],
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
          e.type === "approval_request" ||
          e.type === "tool_call" ||
          e.type === "plan_steps" ||
          (e.type === "system_notice" && e.id !== "evt_welcome_1"),
      ),
    [currentEvents],
  );

  const paletteTargetTask = overviewOpen
    ? selectedTask
    : activeArenaGroup
      ? stageTask
      : selectedTask;

  const paletteTargetEvents = useMemo(
    () =>
      paletteTargetTask
        ? (eventsByTask[paletteTargetTask.id] ?? EMPTY_EVENTS)
        : EMPTY_EVENTS,
    [eventsByTask, paletteTargetTask],
  );

  const paletteHasConversation = useMemo(
    () =>
      paletteTargetEvents.some(
        (e) =>
          e.type === "user_message" ||
          e.type === "assistant_message" ||
          e.type === "handoff_created" ||
          e.type === "approval_request" ||
          e.type === "tool_call" ||
          e.type === "plan_steps" ||
          (e.type === "system_notice" && e.id !== "evt_welcome_1"),
      ),
    [paletteTargetEvents],
  );

  const harnessLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of harnesses) map.set(h.id, h.descriptor.displayName);
    return map;
  }, [harnesses]);

  const getHarnessLabel = useCallback(
    (id: string) => harnessLabelMap.get(id) ?? FALLBACK_HARNESS_LABELS[id] ?? id,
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

  // Sequence-guarded Git snapshot loader: stale late responses from another task/repo are discarded
  const loadGitSnapshot = useCallback(async (repoPath?: string) => {
    const reqSeq = ++gitReqSeqRef.current;
    try {
      const qs = repoPath ? `?path=${encodeURIComponent(repoPath)}` : "";
      const res = await fetch(`/api/workspace/git${qs}`);
      if (res.ok && reqSeq === gitReqSeqRef.current) {
        const data = (await res.json()) as { git: GitSnapshotData };
        if (reqSeq === gitReqSeqRef.current) {
          setGitSnapshot(data.git);
        }
      }
    } catch {
      // handled globally
    }
  }, []);

  // Sequence-guarded Subagent list loader for active task
  const loadTaskSubagents = useCallback(async (taskId: string) => {
    const reqSeq = ++subagentsReqSeqRef.current;
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/subagents`);
      if (!res.ok || reqSeq !== subagentsReqSeqRef.current) return;
      const data = (await res.json()) as {
        taskId?: string;
        subagents?: SubagentSummary[];
      };
      if (
        reqSeq === subagentsReqSeqRef.current &&
        (!data.taskId || data.taskId === taskId) &&
        Array.isArray(data.subagents)
      ) {
        setSubagentsByTask((prev) => ({
          ...prev,
          [taskId]: data.subagents!,
        }));
      }
    } catch {
      // ignore transient errors
    }
  }, []);

  // Dedicated harness/model probe refresh — NEVER touches tasks or overwrites streaming eventsByTask!
  const refreshHarnessesOnly = useCallback(async () => {
    setScanningHarnesses(true);
    try {
      const res = await fetch("/api/harnesses?refresh=1");
      if (!res.ok) {
        throw new Error("Failed to scan harnesses");
      }
      const hData = (await res.json()) as {
        harnesses: HarnessDetectionResult[];
        harnessModels?: HarnessModelConfig;
      };
      setHarnesses(hData.harnesses);
      if (hData.harnessModels) {
        setHarnessModels(hData.harnessModels);
      }
      setDaemonError(null);
      const count = hData.harnesses.filter((h) => h.installed).length;
      setToast(
        isZhRef.current ? `已探测到 ${count} 个可用 Harness` : `Detected ${count} harnesses`,
      );
    } catch {
      setToast(
        isZhRef.current
          ? "重新探测 Harness 失败，请检查守护进程状态"
          : "Failed to rescan harnesses",
      );
    } finally {
      setScanningHarnesses(false);
    }
  }, []);

  const loadAll = useCallback(async () => {
    setScanningHarnesses(true);
    try {
      const [healthRes, hRes, tRes, bRes] = await Promise.all([
        fetch("/api/health"),
        fetch("/api/harnesses"),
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
        subagentsByTask?: Record<string, SubagentSummary[]>;
        forkGroups?: ForkCompareGroup[];
        harnessModels?: HarnessModelConfig;
      };
      const bData = (await bRes.json()) as { browser: BrowserStageState };

      setWorkspaceRoot(healthData.workspaceRoot);
      setHarnesses(hData.harnesses);
      setHarnessModels(hData.harnessModels ?? tData.harnessModels ?? {});
      setTasks(tData.tasks);
      const validIds = new Set(tData.tasks.map((t) => t.id));
      setEventsByTask((prev) => mergeAllTaskEvents(prev, tData.eventsByTask ?? {}, validIds));
      setQueuedByTask(tData.queuedByTask ?? {});
      setSubagentsByTask(tData.subagentsByTask ?? {});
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
    } catch (err) {
      setDaemonError(err instanceof Error ? err.message : "Daemon offline");
    } finally {
      setScanningHarnesses(false);
    }
  }, [loadGitSnapshot]);

  const fetchQuotas = useCallback(async (refresh = false, harnessId?: HarnessId) => {
    if (harnessId) {
      setRefreshingQuotaHarnessId(harnessId);
    } else {
      setRefreshingQuotas(true);
    }
    try {
      const params = new URLSearchParams();
      if (refresh) params.set("refresh", "1");
      if (harnessId) params.set("harnessId", harnessId);
      const qs = params.toString() ? `?${params.toString()}` : "";
      const res = await fetch(`/api/quotas${qs}`);
      if (res.ok) {
        const data = (await res.json()) as { quotas: Record<string, HarnessQuotaSnapshot> };
        setQuotas(data.quotas ?? {});
        if (refresh) {
          setToast(isZhRef.current ? "已刷新最新剩余额度" : "Quotas refreshed");
        }
      }
    } catch {
      // ignore transient offline errors
    } finally {
      if (harnessId) {
        setRefreshingQuotaHarnessId(null);
      } else {
        setRefreshingQuotas(false);
      }
    }
  }, []);

  const fetchPromptTemplates = useCallback(async () => {
    try {
      const res = await fetch("/api/prompt-templates");
      if (!res.ok) return;
      const raw = (await res.json()) as { templates?: PromptTemplate[] } | PromptTemplate[];
      const list = Array.isArray(raw) ? raw : (raw.templates ?? []);
      if (list.length > 0) {
        const merged = mergeWithBuiltinTemplates(list);
        setPromptTemplates(merged);
        writeFallbackCustomTemplates(merged);
      }
    } catch {
      // Fall back seamlessly to BUILTIN_PROMPT_TEMPLATES + cached custom templates
    }
  }, []);

  const handleCreatePromptTemplate = useCallback(
    async (input: {
      slash: string;
      title: string;
      description?: string;
      content: string;
      category: PromptTemplateCategory;
    }) => {
      const cleanSlash = `/${normalizeSlashCommand(input.slash)}`;
      try {
        const res = await fetch("/api/prompt-templates", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...input, slash: cleanSlash }),
        });

        if (res.ok) {
          const data = (await res.json()) as {
            template?: PromptTemplate;
            templates?: PromptTemplate[];
          };
          setPromptTemplates((prev) => {
            const next = data.templates
              ? mergeWithBuiltinTemplates(data.templates)
              : data.template
                ? mergeWithBuiltinTemplates([...prev, data.template])
                : prev;
            writeFallbackCustomTemplates(next);
            return next;
          });
          setToast(
            isZhRef.current
              ? `已保存快捷指令模板 ${cleanSlash}`
              : `Saved prompt template ${cleanSlash}`,
          );
          return;
        }

        if (res.status !== 404) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(
            err.error ||
              (isZhRef.current ? "保存自定义模板失败" : "Failed to save prompt template"),
          );
        }
      } catch (err) {
        if (err instanceof Error && !isNetworkFetchError(err)) {
          throw err;
        }
      }

      // Local fallback if daemon endpoint is not yet reloaded
      const now = new Date().toISOString();
      const localTpl: PromptTemplate = {
        id: `custom_${Date.now()}`,
        slash: cleanSlash,
        title: input.title,
        description: input.description,
        content: input.content,
        category: input.category,
        isBuiltin: false,
        createdAt: now,
        updatedAt: now,
      };
      setPromptTemplates((prev) => {
        const next = mergeWithBuiltinTemplates([...prev, localTpl]);
        writeFallbackCustomTemplates(next);
        return next;
      });
      setToast(
        isZhRef.current
          ? `已保存快捷指令模板 ${cleanSlash}`
          : `Saved prompt template ${cleanSlash}`,
      );
    },
    [],
  );

  const handleDeletePromptTemplate = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/prompt-templates/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          templates?: PromptTemplate[];
        };
        setPromptTemplates((prev) => {
          const next = data.templates
            ? mergeWithBuiltinTemplates(data.templates)
            : prev.filter((t) => t.id !== id);
          writeFallbackCustomTemplates(next);
          return next;
        });
        setToast(isZhRef.current ? "已删除自定义模板" : "Custom template deleted");
        return;
      }

      if (res.status !== 404) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        setToast(
          err.error ||
            (isZhRef.current ? "删除自定义模板失败" : "Failed to delete custom template"),
        );
        return;
      }
    } catch (err) {
      if (!isNetworkFetchError(err)) {
        setToast(
          err instanceof Error
            ? err.message
            : isZhRef.current
              ? "删除自定义模板失败"
              : "Failed to delete custom template",
        );
        return;
      }
      // Network offline / fallback mode: fall through to local removal
    }

    setPromptTemplates((prev) => {
      const next = prev.filter((t) => t.id !== id);
      writeFallbackCustomTemplates(next);
      return next;
    });
    setToast(isZhRef.current ? "已删除自定义模板" : "Custom template deleted");
  }, []);

  useEffect(() => {
    void loadAll();
    void fetchQuotas(false);
    void fetchPromptTemplates();
  }, [loadAll, fetchQuotas, fetchPromptTemplates]);

  useEffect(() => {
    if (stageOpen) {
      setHasOpenedStage(true);
    }
  }, [stageOpen]);

  useEffect(() => {
    if ((stageOpen && stageTab === "terminal") || terminalAutoLaunchSignal > 0) {
      setHasOpenedTerminal(true);
    }
  }, [stageOpen, stageTab, terminalAutoLaunchSignal]);

  useEffect(() => {
    if ((stageOpen && stageTab === "files") || fileOpenRequest !== null) {
      setHasOpenedFiles(true);
    }
  }, [stageOpen, stageTab, fileOpenRequest]);

  useEffect(() => {
    if (activeArenaGroupId && !activeArenaGroup) {
      setActiveArenaGroupId(null);
    }
  }, [activeArenaGroupId, activeArenaGroup]);

  // Seamlessly rebind SubagentInspectorDrawer when a temporary placeholder subagent ID
  // (e.g. `pending_4_0` or `codex_sub_1_role`) promotes to its real transcript UUID
  useEffect(() => {
    const prevMap = prevSubagentsByTaskRef.current;
    if (inspectorState) {
      const prevList = prevMap[inspectorState.taskId] ?? EMPTY_SUBAGENTS;
      const nextList = subagentsByTask[inspectorState.taskId];
      if (
        nextList &&
        nextList.length > 0 &&
        !nextList.some((s) => s.id === inspectorState.subagentId) &&
        (prevList !== nextList ||
          prevList.some((s) => s.id === inspectorState.subagentId) ||
          /^(?:pending_|codex_sub_)/.test(inspectorState.subagentId))
      ) {
        const reboundId = rebindPromotedSubagentId(
          prevList,
          nextList,
          inspectorState.subagentId,
        );
        if (reboundId && reboundId !== inspectorState.subagentId) {
          setInspectorState((curr) =>
            curr &&
            curr.taskId === inspectorState.taskId &&
            curr.subagentId === inspectorState.subagentId
              ? { ...curr, subagentId: reboundId }
              : curr,
          );
        }
      }
    }
    prevSubagentsByTaskRef.current = subagentsByTask;
  }, [subagentsByTask, inspectorState]);

  const showSidebar = sidebarOpen && stageSize !== "fullscreen";

  useEffect(() => {
    if (!showSidebar) {
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        sidebarRef.current &&
        sidebarRef.current.contains(active)
      ) {
        active.blur?.();
      }
    }
  }, [showSidebar]);

  useEffect(() => {
    if (!stageOpen) {
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        stageSectionRef.current &&
        stageSectionRef.current.contains(active)
      ) {
        active.blur?.();
      }
    }
  }, [stageOpen]);

  useEffect(() => {
    selectedTaskIdRef.current = selectedTask?.id ?? "";
    writeSavedTaskId(selectedTask?.id ?? "");
  }, [selectedTask?.id]);

  useEffect(() => {
    writeUnreadCompleted(unreadCompleted);
  }, [unreadCompleted]);

  // Persist themeMode and sync document root attributes
  useEffect(() => {
    try {
      window.localStorage.setItem(THEME_MODE_KEY, themeMode);
    } catch {
      // ignore
    }
    const bg = themeMode === "dark" ? "#0F1115" : "#F4F6FA";
    document.documentElement.setAttribute("data-hando-theme", themeMode);
    document.documentElement.style.backgroundColor = bg;
    document.documentElement.style.colorScheme = themeMode;
    if (document.body) {
      document.body.style.backgroundColor = bg;
    }
  }, [themeMode]);

  // Persist locale and sync document.title + html[lang]
  useEffect(() => {
    try {
      window.localStorage.setItem(LOCALE_KEY, locale);
    } catch {
      // ignore
    }
    document.documentElement.lang = isZh ? "zh-CN" : "en-US";
    document.title = isZh
      ? "Hando — 多 Agent 协同与交接工作台"
      : "Hando — Multi-Agent Orchestration & Handoff Workbench";
  }, [locale, isZh]);

  useEffect(() => {
    if (stageTask) {
      void loadGitSnapshot(stageTask.worktreePath || stageTask.repoPath);
    } else {
      gitReqSeqRef.current += 1;
      setGitSnapshot(null);
    }
  }, [stageTask?.id, stageTask?.worktreePath, stageTask?.repoPath, loadGitSnapshot]);

  // Esc exits fullscreen stage ONLY when no Dialog / Menu / Popover / Modal is open
  const hasOverlayOpen =
    newTaskOpen ||
    importOpen ||
    handoffOpen ||
    forkOpen ||
    modelSettingsOpen ||
    guideOpen ||
    shortcutsOpen ||
    commandPaletteOpen ||
    Boolean(inspectorState) ||
    Boolean(quotaAnchor) ||
    Boolean(harnessMenuAnchor) ||
    Boolean(exportMenuAnchor);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (isImeComposing(e)) return;
      if (e.key !== "Escape" || stageSize !== "fullscreen" || e.defaultPrevented) return;
      if (hasOverlayOpen) return;
      if (document.querySelector(".MuiModal-root:not([aria-hidden='true'])")) return;
      setStageSize("side");
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [stageSize, hasOverlayOpen]);

  // Global keyboard shortcuts: Cmd/Ctrl+K (Command Palette), Cmd/Ctrl+F (In-Session Search), and ? (Shortcuts Cheat-Sheet)
  useEffect(() => {
    function onGlobalShortcut(e: KeyboardEvent) {
      if (e.repeat || isImeComposing(e)) return;

      const targetEl =
        e.target instanceof Element
          ? e.target
          : document.activeElement instanceof Element
            ? document.activeElement
            : null;
      const inXterm = Boolean(targetEl?.closest(".xterm"));
      const isMac = isMacPlatform();
      const key = e.key.toLowerCase();

      // Global `?` shortcut (no Cmd/Ctrl/Alt modifier, outside inputs / xterm / open modals)
      if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key === "?") {
        if (isEditableElement(e.target) || isEditableElement(document.activeElement)) {
          return;
        }
        if (shortcutsOpen) {
          e.preventDefault();
          setShortcutsOpen(false);
          return;
        }
        if (
          hasOverlayOpen ||
          document.querySelector(".MuiModal-root:not([aria-hidden='true'])")
        ) {
          return;
        }
        e.preventDefault();
        setShortcutsOpen(true);
        return;
      }

      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;

      // Platform-safe Command Palette trigger:
      // - Cmd+K works everywhere
      // - Ctrl+K never hijacks `.xterm` on any OS, nor Cocoa Ctrl+K inside macOS editable inputs
      const inEditable =
        isEditableElement(e.target) || isEditableElement(document.activeElement);
      const isPaletteKey =
        key === "k" &&
        !e.shiftKey &&
        ((e.metaKey && !e.ctrlKey) ||
          (e.ctrlKey && !e.metaKey && !inXterm && !(isMac && inEditable)));

      if (isPaletteKey) {
        e.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
        return;
      }

      // Global cross-session full-text search: Cmd+Shift+F / Ctrl+Shift+F
      const isGlobalSearchKey =
        key === "f" &&
        e.shiftKey &&
        ((e.metaKey && !e.ctrlKey) || (e.ctrlKey && !e.metaKey && !inXterm));

      if (isGlobalSearchKey) {
        e.preventDefault();
        setCommandPaletteOpen(true);
        setCommandPaletteFocusSignal((v) => v + 1);
        return;
      }

      if (key === "f" && !e.shiftKey) {
        if (inXterm) {
          return;
        }
        if (
          hasOverlayOpen ||
          document.querySelector(".MuiModal-root:not([aria-hidden='true'])")
        ) {
          return;
        }
        if (
          stageSize === "fullscreen" ||
          activeArenaGroup ||
          overviewOpen ||
          !selectedTask ||
          !hasConversation
        ) {
          return;
        }
        e.preventDefault();
        setChatSearchOpen(true);
        setChatSearchFocusSignal((v) => v + 1);
      }
    }
    window.addEventListener("keydown", onGlobalShortcut);
    return () => window.removeEventListener("keydown", onGlobalShortcut);
  }, [
    hasOverlayOpen,
    shortcutsOpen,
    stageSize,
    activeArenaGroup,
    overviewOpen,
    selectedTask,
    hasConversation,
  ]);

  // WebSocket live event stream with StrictMode-clean deferred connect, exponential backoff, and reconnect catch-up
  useEffect(() => {
    let closed = false;
    let hasConnectedOnce = false;
    let reconnectAttempt = 0;
    let reconnectTimer: number | undefined;

    function connect() {
      if (closed) return;
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        if (closed) {
          try {
            ws.close();
          } catch {
            // ignore
          }
          return;
        }
        const isReconnect = hasConnectedOnce;
        hasConnectedOnce = true;
        reconnectAttempt = 0;

        setDaemonError(null);
        setWsConnected(true);
        setWsReconnecting(false);

        // Keep harness descriptors fresh after daemon restarts or Vite HMR
        void fetch("/api/harnesses")
          .then((r) => (r.ok ? r.json() : null))
          .then(
            (
              data: {
                harnesses?: HarnessDetectionResult[];
                harnessModels?: HarnessModelConfig;
              } | null,
            ) => {
              if (closed) return;
              if (data?.harnesses) setHarnesses(data.harnesses);
              if (data?.harnessModels) setHarnessModels(data.harnessModels);
            },
          )
          .catch(() => {});

        // Compensate missed task updates, streaming completions, and quota updates after a disconnect window
        if (isReconnect) {
          void fetch("/api/tasks")
            .then((r) => (r.ok ? r.json() : null))
            .then(
              (
                tData: {
                  tasks?: TaskWorkspace[];
                  eventsByTask?: Record<string, UnifiedEvent[]>;
                  queuedByTask?: Record<string, QueuedPromptItem[]>;
                  subagentsByTask?: Record<string, SubagentSummary[]>;
                  forkGroups?: ForkCompareGroup[];
                } | null,
              ) => {
                if (closed || !tData?.tasks) return;
                setTasks(tData.tasks);
                const validIds = new Set(tData.tasks.map((t) => t.id));
                if (tData.eventsByTask) {
                  setEventsByTask((prev) =>
                    mergeAllTaskEvents(prev, tData.eventsByTask!, validIds),
                  );
                }
                if (tData.queuedByTask) setQueuedByTask(tData.queuedByTask);
                if (tData.subagentsByTask) setSubagentsByTask(tData.subagentsByTask);
                if (tData.forkGroups) setForkGroups(tData.forkGroups);
                const currTask = tData.tasks.find((t) => t.id === selectedTaskIdRef.current);
                if (currTask) {
                  void loadGitSnapshot(currTask.worktreePath || currTask.repoPath);
                  if (shouldWatchTaskSession(currTask)) {
                    void loadTaskSubagents(currTask.id);
                  }
                }
              },
            )
            .catch(() => {});

          void fetch("/api/quotas")
            .then((r) => (r.ok ? r.json() : null))
            .then((qData: { quotas?: Record<string, HarnessQuotaSnapshot> } | null) => {
              if (!closed && qData?.quotas) {
                setQuotas(qData.quotas);
              }
            })
            .catch(() => {});

          void fetchPromptTemplates();
        }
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
          const arenaGrp = activeArenaGroupRef.current;
          if (arenaGrp) {
            if (
              msg.task.status !== "running" &&
              (msg.task.id === arenaGrp.leftTaskId || msg.task.id === arenaGrp.rightTaskId)
            ) {
              const currStageTask =
                msg.task.id === stageTaskIdRef.current
                  ? msg.task
                  : tasksRef.current.find((t) => t.id === stageTaskIdRef.current);
              if (currStageTask) {
                void loadGitSnapshot(currStageTask.worktreePath || currStageTask.repoPath);
              }
            }
          } else if (
            msg.task.status === "completed" &&
            msg.task.id === selectedTaskIdRef.current
          ) {
            void loadGitSnapshot(msg.task.worktreePath || msg.task.repoPath);
          }
          return;
        }

        if (msg.type === "fork_group_updated") {
          setForkGroups((prev) => {
            const exists = prev.some((g) => g.id === msg.group.id);
            return exists
              ? prev.map((g) => (g.id === msg.group.id ? msg.group : g))
              : [msg.group, ...prev];
          });
          return;
        }

        if (msg.type === "prompt_templates_updated") {
          const merged = mergeWithBuiltinTemplates(msg.templates);
          setPromptTemplates(merged);
          writeFallbackCustomTemplates(merged);
          return;
        }

        if (msg.type === "models_updated") {
          setHarnessModels(msg.harnessModels);
          return;
        }

        if (msg.type === "quotas_updated") {
          setQuotas(msg.quotas);
          return;
        }

        if (msg.type === "task_event") {
          setEventsByTask((prev) => {
            const list = prev[msg.taskId] ?? EMPTY_EVENTS;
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

        if (msg.type === "task_subagents_updated") {
          setSubagentsByTask((prev) => ({
            ...prev,
            [msg.taskId]: msg.subagents,
          }));
          return;
        }

        if (msg.type === "subagent_events_synced") {
          publishSubagentSync({
            taskId: msg.taskId,
            subagentId: msg.subagentId,
            subagent: msg.subagent,
            events: msg.events,
            syncedAt: msg.syncedAt,
            watching: msg.watching,
          });
          setSubagentsByTask((prev) => {
            const curr = prev[msg.taskId];
            const merged = mergeSubagentSummary(curr, msg.subagent);
            return merged === curr ? prev : { ...prev, [msg.taskId]: merged };
          });
          return;
        }

        if (msg.type === "task_queue_updated") {
          setQueuedByTask((prev) => ({ ...prev, [msg.taskId]: msg.queue }));
          return;
        }

        if (msg.type === "task_event_patch") {
          setEventsByTask((prev) => {
            const list = prev[msg.taskId] ?? EMPTY_EVENTS;
            const exists = list.some(
              (e) => e.id === msg.eventId && e.type === "assistant_message",
            );
            if (!exists) {
              const harnessId =
                tasksRef.current.find((t) => t.id === msg.taskId)?.activeHarnessId ?? "agy";
              const recovered: UnifiedEvent = {
                id: msg.eventId,
                taskId: msg.taskId,
                harnessId,
                timestamp: new Date().toISOString(),
                type: "assistant_message",
                content: msg.content,
                thinking: msg.thinking,
                thinkingStreaming: msg.thinkingStreaming,
                model: msg.model,
                streaming: msg.streaming,
              };
              return { ...prev, [msg.taskId]: [...list, recovered] };
            }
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
          publishBrowserFrame({ data: msg.data, width: msg.width, height: msg.height });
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
        if (closed) return;
        setWsConnected(false);
        if (hasConnectedOnce) {
          setWsReconnecting(true);
        }
        // Exponential backoff: 1s -> 2s -> 4s -> 8s
        const delayMs = Math.min(8000, 1000 * 2 ** reconnectAttempt);
        reconnectAttempt = Math.min(reconnectAttempt + 1, 4);
        reconnectTimer = window.setTimeout(connect, delayMs);
      };
    }

    // Defer connection via setTimeout(0) so React 19 StrictMode's synchronous mount->unmount
    // clears initTimer cleanly without ever closing a CONNECTING WebSocket!
    const initTimer = window.setTimeout(connect, 0);

    return () => {
      closed = true;
      window.clearTimeout(initTimer);
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) {
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        if (ws.readyState === WebSocket.OPEN) {
          ws.close();
        } else if (ws.readyState === WebSocket.CONNECTING) {
          ws.onopen = () => {
            try {
              ws.close();
            } catch {
              // ignore
            }
          };
        }
      }
      setWsConnected(false);
    };
  }, [
    loadGitSnapshot,
    loadTaskSubagents,
    publishBrowserFrame,
    publishSubagentSync,
    fetchPromptTemplates,
  ]);

  const selectedSessionWatchKey = useMemo(
    () => getTaskSessionWatchKey(selectedTask),
    [selectedTask],
  );

  // Refresh subagent list whenever switching to an imported or harness-tracked session
  useEffect(() => {
    if (!selectedTask || !selectedSessionWatchKey) {
      subagentsReqSeqRef.current += 1;
      return;
    }
    void loadTaskSubagents(selectedTask.id);
  }, [selectedTask?.id, selectedSessionWatchKey, loadTaskSubagents]);

  // On-demand live sync: watch the active session when it is imported OR has live harnessSessions (e.g. agy/codex/claude)
  useEffect(() => {
    if (!wsConnected) return;
    const taskId = selectedTask?.id;

    if (taskId && selectedSessionWatchKey) {
      sendWs({ type: "session_watch", taskId });
      return () => {
        sendWs({ type: "session_unwatch", taskId });
      };
    }

    sendWs({ type: "session_unwatch" });
    return undefined;
  }, [selectedTask?.id, selectedSessionWatchKey, wsConnected, sendWs]);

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

  const scrollToBottom = useCallback((smooth = false) => {
    const el = chatScrollRef.current;
    if (!el) return;
    shouldAutoScrollRef.current = true;
    setShowScrollBottomBtn(false);
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
      lastScrollTopRef.current = el.scrollTop;
    }
  }, []);

  useEffect(() => {
    const pendingJump = pendingSearchJumpRef.current;
    if (selectedTask?.id && pendingJump && pendingJump.taskId === selectedTask.id) {
      pendingSearchJumpRef.current = null;
      if (pendingJump.expandNotes) {
        setExpandedNotes(true);
      }
      shouldAutoScrollRef.current = false;
      setShowScrollBottomBtn(false);
      if (pendingJump.query) {
        const resolved = resolveTimelineSearchJump(
          groupedTimeline,
          pendingJump.query,
          pendingJump.eventId,
          pendingJump.snippetMatchText,
        );
        const matchedNow = matchTimelineItems(groupedTimeline, resolved.effectiveQuery);
        const hasTargetEvent = pendingJump.eventId
          ? doesTimelineContainEventId(groupedTimeline, pendingJump.eventId)
          : true;
        if (pendingJump.eventId && (!hasTargetEvent || matchedNow.length === 0)) {
          pendingSearchEventTargetRef.current = {
            taskId: selectedTask.id,
            rawQuery: pendingJump.query,
            eventId: pendingJump.eventId,
            snippetMatchText: pendingJump.snippetMatchText,
            hadInitialMatch: matchedNow.length > 0,
          };
        } else {
          pendingSearchEventTargetRef.current = null;
        }
        setChatSearchQuery(resolved.effectiveQuery);
        setChatSearchOrdinal(resolved.ordinal);
      } else {
        pendingSearchEventTargetRef.current = null;
        setChatSearchQuery("");
        setChatSearchOrdinal(0);
      }
      setChatSearchOpen(true);
      setChatSearchFocusSignal((v) => v + 1);
      setSearchStepTick((v) => v + 1);
      return;
    }

    pendingSearchEventTargetRef.current = null;
    setChatSearchOpen(false);
    setChatSearchQuery("");
    setChatSearchOrdinal(0);
    shouldAutoScrollRef.current = true;
    setShowScrollBottomBtn(false);
    cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(() => {
      const el = chatScrollRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
      }
    });
    return () => cancelAnimationFrame(scrollRafRef.current);
  }, [selectedTask?.id]);

  // If a cross-session jump targeted an imported session whose full transcript arrived via `task_events_synced`, snap once loaded
  useEffect(() => {
    const target = pendingSearchEventTargetRef.current;
    if (!target || !chatSearchOpen || selectedTask?.id !== target.taskId) return;
    const hasTargetEvent = doesTimelineContainEventId(groupedTimeline, target.eventId);
    const resolved = resolveTimelineSearchJump(
      groupedTimeline,
      target.rawQuery,
      target.eventId,
      target.snippetMatchText,
    );
    const matchedNow = matchTimelineItems(groupedTimeline, resolved.effectiveQuery);
    if (hasTargetEvent) {
      pendingSearchEventTargetRef.current = null;
      if (matchedNow.length > 0) {
        shouldAutoScrollRef.current = false;
        setChatSearchQuery(resolved.effectiveQuery);
        setChatSearchOrdinal(resolved.ordinal);
        setSearchStepTick((v) => v + 1);
      }
    } else if (!target.hadInitialMatch && matchedNow.length > 0) {
      target.hadInitialMatch = true;
      shouldAutoScrollRef.current = false;
      setChatSearchQuery(resolved.effectiveQuery);
      setChatSearchOrdinal(resolved.ordinal);
      setSearchStepTick((v) => v + 1);
    }
  }, [groupedTimeline, selectedTask?.id, chatSearchOpen]);

  // In-session message search matching & smooth centered scrolling
  const matchedTimelineIndices = useMemo(
    () =>
      chatSearchOpen && chatSearchQuery.trim()
        ? matchTimelineItems(groupedTimeline, chatSearchQuery)
        : EMPTY_MATCH_INDICES,
    [chatSearchOpen, groupedTimeline, chatSearchQuery],
  );

  const matchedIdxSet = useMemo<ReadonlySet<number>>(
    () =>
      matchedTimelineIndices.length > 0
        ? new Set(matchedTimelineIndices)
        : EMPTY_MATCH_SET,
    [matchedTimelineIndices],
  );

  const safeSearchOrdinal =
    matchedTimelineIndices.length > 0
      ? Math.min(chatSearchOrdinal, matchedTimelineIndices.length - 1)
      : 0;

  const activeMatchTimelineIdx =
    matchedTimelineIndices.length > 0 ? matchedTimelineIndices[safeSearchOrdinal] : -1;

  const handleChatSearchQueryChange = useCallback((nextQuery: string) => {
    pendingSearchEventTargetRef.current = null;
    setChatSearchQuery(nextQuery);
    setChatSearchOrdinal(0);
  }, []);

  useEffect(() => {
    if (!chatSearchOpen || activeMatchTimelineIdx < 0) return;
    shouldAutoScrollRef.current = false;
    const raf = window.requestAnimationFrame(() => {
      const container = chatScrollRef.current;
      if (!container) return;
      const target = container.querySelector<HTMLElement>(
        `[data-timeline-idx="${activeMatchTimelineIdx}"]`,
      );
      target?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [chatSearchOpen, activeMatchTimelineIdx, searchStepTick]);

  const handlePrevSearchMatch = useCallback(() => {
    pendingSearchEventTargetRef.current = null;
    if (matchedTimelineIndices.length === 0) return;
    setChatSearchOrdinal(
      (prev) => (prev - 1 + matchedTimelineIndices.length) % matchedTimelineIndices.length,
    );
    setSearchStepTick((v) => v + 1);
  }, [matchedTimelineIndices.length]);

  const handleNextSearchMatch = useCallback(() => {
    pendingSearchEventTargetRef.current = null;
    if (matchedTimelineIndices.length === 0) return;
    setChatSearchOrdinal((prev) => (prev + 1) % matchedTimelineIndices.length);
    setSearchStepTick((v) => v + 1);
  }, [matchedTimelineIndices.length]);

  const handleCloseChatSearch = useCallback(() => {
    pendingSearchEventTargetRef.current = null;
    setChatSearchOpen(false);
    setChatSearchQuery("");
    setChatSearchOrdinal(0);
  }, []);

  const handleExportSessionMarkdown = useCallback(() => {
    setExportMenuAnchor(null);
    if (!paletteTargetTask) return;
    const targetItems =
      paletteTargetTask.id === selectedTask?.id
        ? groupedTimeline
        : groupTimelineEvents(paletteTargetEvents);
    const md = buildSessionMarkdown({
      task: paletteTargetTask,
      items: targetItems,
      harnessModels,
      getHarnessLabel,
      isZh,
    });
    const filename = sanitizeMarkdownFilename(paletteTargetTask.title);
    downloadSessionMarkdown(filename, md);
    setToast(isZh ? `已导出 ${filename}` : `Exported ${filename}`);
  }, [
    paletteTargetTask,
    selectedTask?.id,
    groupedTimeline,
    paletteTargetEvents,
    harnessModels,
    getHarnessLabel,
    isZh,
  ]);

  const handleCopySessionMarkdown = useCallback(async () => {
    setExportMenuAnchor(null);
    if (!paletteTargetTask) return;
    const targetItems =
      paletteTargetTask.id === selectedTask?.id
        ? groupedTimeline
        : groupTimelineEvents(paletteTargetEvents);
    const md = buildSessionMarkdown({
      task: paletteTargetTask,
      items: targetItems,
      harnessModels,
      getHarnessLabel,
      isZh,
    });
    try {
      await navigator.clipboard.writeText(md);
    } catch {
      // ignore
    }
    setToast(
      isZh ? "已复制完整对话 Markdown 到剪贴板" : "Copied conversation Markdown to clipboard",
    );
  }, [
    paletteTargetTask,
    selectedTask?.id,
    groupedTimeline,
    paletteTargetEvents,
    harnessModels,
    getHarnessLabel,
    isZh,
  ]);

  const handleExportSessionJson = useCallback(async () => {
    setExportMenuAnchor(null);
    if (!paletteTargetTask) return;
    const filename = `hando-${paletteTargetTask.id}.json`;
    try {
      const res = await fetch(
        `/api/tasks/${encodeURIComponent(paletteTargetTask.id)}/export?format=json`,
      );
      let jsonText: string;
      if (res.ok) {
        jsonText = await res.text();
      } else {
        jsonText = JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            task: paletteTargetTask,
            events: eventsByTask[paletteTargetTask.id] ?? EMPTY_EVENTS,
          },
          null,
          2,
        );
      }
      const blob = new Blob([jsonText], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.style.display = "none";
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 1200);
      setToast(isZh ? `已下载完整归档 ${filename}` : `Downloaded ${filename}`);
    } catch {
      setToast(isZh ? "导出 JSON 归档失败" : "Failed to export JSON archive");
    }
  }, [paletteTargetTask, eventsByTask, isZh]);

  const handleApplyPromptTemplateFromPalette = useCallback(
    (rawContent: string) => {
      setStageSize((curr) => (curr === "fullscreen" ? "side" : curr));
      setOverviewOpen(false);
      let targetTask = selectedTask;
      const currArena = activeArenaGroupRef.current;
      if (currArena) {
        const preferredId =
          arenaStageSideRef.current === "B"
            ? currArena.rightTaskId || currArena.leftTaskId
            : currArena.winnerTaskId || currArena.leftTaskId;
        if (preferredId) {
          setSelectedTaskId(preferredId);
          targetTask = tasksRef.current.find((t) => t.id === preferredId) ?? selectedTask;
        }
        setActiveArenaGroupId(null);
      }
      const interpolated = interpolatePromptTemplate(rawContent, {
        branch: gitSnapshot?.branch || targetTask?.branch,
        workspace: targetTask
          ? targetTask.worktreePath || targetTask.repoPath
          : workspaceRoot,
        changedFiles: gitSnapshot?.changedFiles,
        isZh,
      });
      setComposerDraftSignal({
        seq: ++composerDraftSeqRef.current,
        text: interpolated,
      });
    },
    [gitSnapshot?.branch, gitSnapshot?.changedFiles, selectedTask, workspaceRoot, isZh],
  );

  const handleOpenOverview = useCallback(() => {
    setInspectorState(null);
    setActiveArenaGroupId(null);
    setOverviewOpen(true);
  }, []);

  // Jitter-free rAF auto-scroll during 60fps streaming
  useEffect(() => {
    if (!shouldAutoScrollRef.current) return;
    cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(() => {
      const el = chatScrollRef.current;
      if (el && shouldAutoScrollRef.current) {
        el.scrollTop = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
        setShowScrollBottomBtn(false);
      }
    });
    return () => cancelAnimationFrame(scrollRafRef.current);
  }, [lastEventSig]);

  const handleChatScroll = useCallback(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    const prevTop = lastScrollTopRef.current;
    const currTop = el.scrollTop;
    lastScrollTopRef.current = currTop;

    const distFromBottom = el.scrollHeight - currTop - el.clientHeight;
    if (currTop < prevTop - 4 && distFromBottom > 48) {
      shouldAutoScrollRef.current = false;
    } else if (distFromBottom < 56) {
      shouldAutoScrollRef.current = true;
    }

    const shouldShow = distFromBottom > 220;
    setShowScrollBottomBtn((prev) => (prev === shouldShow ? prev : shouldShow));
  }, []);

  const handleChatWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (e.deltaY < 0) {
      shouldAutoScrollRef.current = false;
    }
  }, []);

  async function handleCreateTask(input: {
    title: string;
    repoPath: string;
    activeHarnessId: HarnessId;
    useWorktree: boolean;
  }) {
    const res = await fetch("/api/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...input, locale }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(
        err.error || (isZh ? "创建会话失败，请重试" : "Failed to create session"),
      );
    }
    const data = (await res.json()) as { task: TaskWorkspace; events: UnifiedEvent[] };
    setTasks((prev) => [data.task, ...prev.filter((t) => t.id !== data.task.id)]);
    setEventsByTask((prev) => ({ ...prev, [data.task.id]: data.events }));
    setOverviewOpen(false);
    setActiveArenaGroupId(null);
    setSelectedTaskId(data.task.id);
    setToast(isZh ? `已创建任务「${data.task.title}」` : `Created "${data.task.title}"`);
  }

  const handleSelectTask = useCallback((id: string) => {
    pendingSearchJumpRef.current = null;
    pendingSearchEventTargetRef.current = null;
    setOverviewOpen(false);
    setActiveArenaGroupId(null);
    setSelectedTaskId(id);
    setInspectorState((prev) => (prev && prev.taskId !== id ? null : prev));
    setUnreadCompleted((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const handleJumpToSearchHit = useCallback(
    (hit: CrossTaskSearchHit, rawQuery: string) => {
      const cleanQuery = rawQuery.trim();
      const snippetMatchText =
        Number.isFinite(hit.matchIndex) &&
        Number.isFinite(hit.matchLength) &&
        hit.matchIndex >= 0 &&
        hit.matchLength > 0 &&
        hit.matchIndex < hit.snippet.length
          ? hit.snippet
              .slice(
                hit.matchIndex,
                Math.min(hit.snippet.length, hit.matchIndex + hit.matchLength),
              )
              .trim() || undefined
          : undefined;

      setOverviewOpen(false);
      setActiveArenaGroupId(null);
      setUnreadCompleted((prev) => {
        if (!prev[hit.taskId]) return prev;
        const next = { ...prev };
        delete next[hit.taskId];
        return next;
      });

      if (hit.matchKind === "subagent" && hit.subagentId) {
        pendingSearchJumpRef.current = null;
        pendingSearchEventTargetRef.current = null;
        setSelectedTaskId(hit.taskId);
        setInspectorState({ taskId: hit.taskId, subagentId: hit.subagentId });
        return;
      }

      setInspectorState(null);
      const shouldExpandNotes =
        hit.matchKind === "decision" || hit.matchKind === "dead_end";
      if (shouldExpandNotes) {
        setExpandedNotes(true);
      }

      if (selectedTaskIdRef.current === hit.taskId) {
        pendingSearchJumpRef.current = null;
        setSelectedTaskId(hit.taskId);
        if (cleanQuery) {
          const targetItems = groupTimelineEvents(
            eventsByTaskRef.current[hit.taskId] ?? EMPTY_EVENTS,
          );
          const resolved = resolveTimelineSearchJump(
            targetItems,
            cleanQuery,
            hit.eventId,
            snippetMatchText,
          );
          const matchedNow = matchTimelineItems(targetItems, resolved.effectiveQuery);
          const hasTargetEvent = hit.eventId
            ? doesTimelineContainEventId(targetItems, hit.eventId)
            : true;
          if (hit.eventId && (!hasTargetEvent || matchedNow.length === 0)) {
            pendingSearchEventTargetRef.current = {
              taskId: hit.taskId,
              rawQuery: cleanQuery,
              eventId: hit.eventId,
              snippetMatchText,
              hadInitialMatch: matchedNow.length > 0,
            };
          } else {
            pendingSearchEventTargetRef.current = null;
          }
          shouldAutoScrollRef.current = false;
          setChatSearchQuery(resolved.effectiveQuery);
          setChatSearchOrdinal(resolved.ordinal);
          setChatSearchOpen(true);
          setChatSearchFocusSignal((v) => v + 1);
          setSearchStepTick((v) => v + 1);
        } else {
          pendingSearchEventTargetRef.current = null;
        }
      } else {
        pendingSearchJumpRef.current = cleanQuery
          ? {
              taskId: hit.taskId,
              query: cleanQuery,
              eventId: hit.eventId,
              snippetMatchText,
              expandNotes: shouldExpandNotes,
            }
          : null;
        setSelectedTaskId(hit.taskId);
      }
    },
    [],
  );

  // Unified client state cleanup + explicit PTY shutdown for single & batch session deletions
  const purgeTasksFromClientState = useCallback(
    (deletedIds: Iterable<string>) => {
      const deletedSet = new Set(deletedIds);
      if (deletedSet.size === 0) return;

      for (const id of deletedSet) {
        sendWs({ type: "pty_close", sessionId: `pty_${id}` });
        prevRunningIdsRef.current.delete(id);
      }

      setTasks((prev) => {
        const next = prev.filter((t) => !deletedSet.has(t.id));
        setSelectedTaskId((curr) => (deletedSet.has(curr) ? (next[0]?.id ?? "") : curr));
        return next;
      });
      setEventsByTask((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of deletedSet) {
          if (id in next) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setQueuedByTask((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of deletedSet) {
          if (id in next) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setSyncStateByTask((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of deletedSet) {
          if (id in next) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setUnreadCompleted((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of deletedSet) {
          if (id in next) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setSyncingTaskIds((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of deletedSet) {
          if (id in next) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setSubagentsByTask((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of deletedSet) {
          if (id in next) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      for (const cacheKey of Array.from(subagentSyncCacheRef.current.keys())) {
        const prefix = cacheKey.split("::")[0];
        if (deletedSet.has(prefix)) {
          subagentSyncCacheRef.current.delete(cacheKey);
        }
      }
      setInspectorState((prev) => (prev && deletedSet.has(prev.taskId) ? null : prev));
      setForkGroups((prev) =>
        prev
          .filter((g) => !deletedSet.has(g.leftTaskId) && !deletedSet.has(g.rightTaskId))
          .map((g) => ({
            ...g,
            sourceTaskId:
              g.sourceTaskId && deletedSet.has(g.sourceTaskId) ? undefined : g.sourceTaskId,
            winnerTaskId:
              g.winnerTaskId && deletedSet.has(g.winnerTaskId) ? undefined : g.winnerTaskId,
          })),
      );
    },
    [sendWs],
  );

  const handleBatchDeleteTasks = useCallback(
    async (taskIds: string[]) => {
      if (taskIds.length === 0) return;
      const res = await fetch("/api/tasks/batch-delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ taskIds }),
      });
      if (res.ok) {
        const data = (await res.json()) as { deletedIds: string[] };
        purgeTasksFromClientState(data.deletedIds);
        setToast(
          isZhRef.current
            ? `已清理 ${data.deletedIds.length} 条会话`
            : `Deleted ${data.deletedIds.length} sessions`,
        );
      }
    },
    [purgeTasksFromClientState],
  );

  const handleRenameTask = useCallback(async (taskId: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    const prevTitle = tasksRef.current.find((t) => t.id === taskId)?.title;
    setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, title: trimmed } : t)));
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: trimmed }),
      });
      if (!res.ok) {
        throw new Error("Rename failed");
      }
      const data = (await res.json()) as { task: TaskWorkspace };
      setTasks((prev) => prev.map((t) => (t.id === data.task.id ? data.task : t)));
      setToast(isZhRef.current ? "会话标题已更新" : "Session renamed");
    } catch {
      if (prevTitle !== undefined) {
        setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, title: prevTitle } : t)));
      }
      setToast(isZhRef.current ? "重命名失败，已恢复原标题" : "Rename failed, reverted");
    }
  }, []);

  const handleTogglePinTask = useCallback(async (taskId: string) => {
    const current = tasksRef.current.find((t) => t.id === taskId);
    if (!current) return;
    const prevPinned = Boolean(current.pinned);
    const nextPinned = !prevPinned;
    setTasks((prev) =>
      prev.map((t) => (t.id === taskId ? { ...t, pinned: nextPinned } : t)),
    );
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pinned: nextPinned }),
      });
      if (!res.ok) {
        throw new Error("Toggle pin failed");
      }
      const data = (await res.json()) as { task: TaskWorkspace };
      setTasks((prev) => prev.map((t) => (t.id === data.task.id ? data.task : t)));
      setToast(
        nextPinned
          ? isZhRef.current
            ? "已置顶会话"
            : "Session pinned"
          : isZhRef.current
            ? "已取消置顶"
            : "Session unpinned",
      );
    } catch {
      setTasks((prev) =>
        prev.map((t) => (t.id === taskId ? { ...t, pinned: prevPinned } : t)),
      );
      setToast(
        isZhRef.current ? "更新置顶状态失败" : "Failed to update pin status",
      );
    }
  }, []);

  const handleDeleteTask = useCallback(
    async (taskId: string) => {
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, { method: "DELETE" });
      if (res.ok) {
        purgeTasksFromClientState([taskId]);
        setToast(isZhRef.current ? "任务已删除" : "Task deleted");
      }
    },
    [purgeTasksFromClientState],
  );

  const handleNewTaskForWorkspace = useCallback(
    (harnessId: HarnessId, repoPath?: string) => {
      setNewTaskPreset({ harnessId, repoPath: repoPath ?? workspaceRoot });
      setNewTaskOpen(true);
    },
    [workspaceRoot],
  );

  const handleOpenForkGroup = useCallback((groupId: string) => {
    setInspectorState(null);
    setOverviewOpen(false);
    const grp = forkGroupsRef.current.find((g) => g.id === groupId);
    setArenaStageSide(grp && grp.winnerTaskId === grp.rightTaskId ? "B" : "A");
    setActiveArenaGroupId(groupId);
  }, []);

  const handleInspectArenaBranchDiff = useCallback((side: "A" | "B") => {
    setArenaStageSide(side);
    setHasOpenedStage(true);
    setStageOpen(true);
    setStageTab("diff");
  }, []);

  const handleInspectSubagent = useCallback((taskId: string, subagentId: string) => {
    if (!taskId || !subagentId) return;
    setInspectorState({ taskId, subagentId });
  }, []);

  const handleExitArena = useCallback(() => {
    setActiveArenaGroupId(null);
  }, []);

  const handleStopTaskById = useCallback(async (taskId: string) => {
    if (!taskId) return;
    await fetch(`/api/tasks/${encodeURIComponent(taskId)}/stop`, { method: "POST" });
  }, []);

  const handlePickArenaWinner = useCallback(
    async (
      groupId: string,
      winnerTaskId: string,
      cleanupLoserWorktree: boolean,
      enterSessionAfter: boolean,
    ) => {
      try {
        const res = await fetch(
          `/api/fork-compare/${encodeURIComponent(groupId)}/pick-winner`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ winnerTaskId, cleanupLoserWorktree }),
          },
        );
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(err.error || `HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          group: ForkCompareGroup;
          winnerTask?: TaskWorkspace;
        };
        setForkGroups((prev) =>
          prev.map((g) => (g.id === data.group.id ? data.group : g)),
        );
        if (cleanupLoserWorktree) {
          const loserId =
            winnerTaskId === data.group.leftTaskId
              ? data.group.rightTaskId
              : data.group.leftTaskId;
          setTasks((prev) =>
            prev.map((t) =>
              t.id === loserId ? { ...t, worktreePath: undefined } : t,
            ),
          );
        }
        if (enterSessionAfter) {
          setActiveArenaGroupId(null);
          setSelectedTaskId(winnerTaskId);
          setToast(
            isZhRef.current
              ? "🏆 已采纳胜出方案并进入该会话"
              : "🏆 Winner picked — opened winning session",
          );
        } else {
          setToast(
            cleanupLoserWorktree
              ? isZhRef.current
                ? "🏆 已采纳胜出方案，并清理另一分支临时 Worktree"
                : "🏆 Winner picked & cleaned up other worktree"
              : isZhRef.current
                ? "🏆 已标记为胜出方案"
                : "🏆 Marked as winning solution",
          );
        }
      } catch (err) {
        setToast(
          err instanceof Error
            ? err.message
            : isZhRef.current
              ? "采纳胜出方案失败"
              : "Failed to pick winner",
        );
      }
    },
    [],
  );

  const handleArenaBroadcastPrompt = useCallback(
    async (
      leftTaskId: string | undefined,
      rightTaskId: string | undefined,
      promptText: string,
      deliveryMode?: DeliveryMode,
    ) => {
      const trimmed = promptText.trim();
      if (!trimmed) return;
      const targetIds = [leftTaskId, rightTaskId].filter((id): id is string => Boolean(id));
      if (targetIds.length === 0) return;

      const results = await Promise.allSettled(
        targetIds.map(async (tid) => {
          const tObj = tasksRef.current.find((x) => x.id === tid);
          const res = await fetch(`/api/tasks/${encodeURIComponent(tid)}/run`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              prompt: trimmed,
              harnessId: tObj?.activeHarnessId,
              deliveryMode,
            }),
          });
          if (res.ok) {
            const data = (await res.json()) as { queue?: QueuedPromptItem[] };
            if (Array.isArray(data.queue)) {
              setQueuedByTask((prev) => ({ ...prev, [tid]: data.queue! }));
            }
          }
          return res.ok;
        }),
      );

      const okCount = results.filter((r) => r.status === "fulfilled" && r.value).length;
      setToast(
        isZhRef.current
          ? `已向 ${okCount} 个对比分支同步广播追问指令`
          : `Broadcasted follow-up to ${okCount} branch(es)`,
      );
    },
    [],
  );

  const handleConsumeExternalDraft = useCallback((seq: number) => {
    setComposerDraftSignal((curr) => (curr?.seq === seq ? undefined : curr));
  }, []);

  const handleRequestAgentReview = useCallback((promptText: string) => {
    setStageSize((curr) => (curr === "fullscreen" ? "side" : curr));
    setOverviewOpen(false);
    const currArena = activeArenaGroupRef.current;
    if (currArena) {
      const grp = forkGroupsRef.current.find((g) => g.id === currArena.id) ?? currArena;
      const preferredId =
        arenaStageSideRef.current === "B"
          ? grp.rightTaskId || grp.leftTaskId
          : grp.winnerTaskId || grp.leftTaskId;
      if (preferredId) {
        setSelectedTaskId(preferredId);
      }
      setActiveArenaGroupId(null);
    }
    setComposerDraftSignal({
      seq: ++composerDraftSeqRef.current,
      text: promptText,
    });
    setToast(
      isZhRef.current
        ? "已填入审查指令，确认后按 Enter 即可发送"
        : "Review prompt inserted into composer — press Enter to send",
    );
  }, []);

  const handleOpenFileLink = useCallback(
    (targetPath: string, startLine?: number, endLine?: number) => {
      if (!targetPath) return;
      setInspectorState(null);
      setHasOpenedStage(true);
      setHasOpenedFiles(true);
      setStageOpen(true);
      setStageTab("files");
      setFileOpenRequest({
        seq: ++fileOpenSeqRef.current,
        targetPath,
        startLine,
        endLine,
      });
    },
    [],
  );

  const handleOpenCommitSha = useCallback((sha: string) => {
    const cleanSha = sha.trim().toLowerCase();
    if (!cleanSha) return;
    setInspectorState(null);
    setHasOpenedStage(true);
    setStageOpen(true);
    setStageTab("diff");
    setCommitOpenRequest({
      sha: cleanSha,
      seq: ++commitOpenSeqRef.current,
    });
  }, []);

  const handleConsumeCommitOpenRequest = useCallback((seq: number) => {
    setCommitOpenRequest((curr) => (curr?.seq === seq ? null : curr));
  }, []);

  const fileLinkContextValue = useMemo(
    () => ({
      onOpenFileLink: handleOpenFileLink,
      onOpenCommitSha: handleOpenCommitSha,
    }),
    [handleOpenFileLink, handleOpenCommitSha],
  );

  const handleCiteFileInChat = useCallback((citationText: string) => {
    setStageSize((curr) => (curr === "fullscreen" ? "side" : curr));
    setOverviewOpen(false);
    const currArena = activeArenaGroupRef.current;
    if (currArena) {
      const grp = forkGroupsRef.current.find((g) => g.id === currArena.id) ?? currArena;
      const preferredId =
        arenaStageSideRef.current === "B"
          ? grp.rightTaskId || grp.leftTaskId
          : grp.winnerTaskId || grp.leftTaskId;
      if (preferredId) {
        setSelectedTaskId(preferredId);
      }
      setActiveArenaGroupId(null);
    }
    setComposerDraftSignal({
      seq: ++composerDraftSeqRef.current,
      text: citationText,
      append: true,
    });
    setToast(
      isZhRef.current
        ? `已引用 ${citationText} 到输入框`
        : `Cited ${citationText} in composer`,
    );
  }, []);

  const handleOpenModelSettings = useCallback(() => {
    setModelSettingsOpen(true);
  }, []);

  const handleRefreshHarnesses = useCallback(() => {
    void refreshHarnessesOnly();
  }, [refreshHarnessesOnly]);

  async function handleSwitchHarness(nextHarnessId: HarnessId) {
    setHarnessMenuAnchor(null);
    const target = paletteTargetTask;
    if (!target || target.activeHarnessId === nextHarnessId) return;
    const res = await fetch(`/api/tasks/${encodeURIComponent(target.id)}`, {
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
      const targetTask = tasksRef.current.find((t) => t.id === selectedTaskIdRef.current);
      if (!targetTask || (!promptText.trim() && !attachments?.length)) return;
      const res = await fetch(`/api/tasks/${encodeURIComponent(targetTask.id)}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prompt: promptText.trim(),
          attachments: attachments?.length ? attachments : undefined,
          harnessId: targetTask.activeHarnessId,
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
          setQueuedByTask((prev) => ({ ...prev, [targetTask.id]: data.queue! }));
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
    [],
  );

  const handleComposerSubmit = useCallback(
    async (
      mode: ComposerMode,
      text: string,
      attachments?: ChatAttachment[],
      deliveryMode?: DeliveryMode,
    ) => {
      const targetTask = tasksRef.current.find((t) => t.id === selectedTaskIdRef.current);
      if (!targetTask || (!text.trim() && !attachments?.length)) return;
      const trimmed = text.trim();

      if ((mode === "decision" || mode === "deadEnd") && trimmed) {
        // Always read latest tasksRef.current and update optimistically so back-to-back entries never drop
        const prevDecisions = targetTask.decisions;
        const prevDeadEnds = targetTask.deadEnds;
        const patch =
          mode === "decision"
            ? { decisions: [...prevDecisions, trimmed] }
            : { deadEnds: [...prevDeadEnds, trimmed] };

        const optimistic: TaskWorkspace = { ...targetTask, ...patch };
        tasksRef.current = tasksRef.current.map((t) => (t.id === targetTask.id ? optimistic : t));
        setTasks(tasksRef.current);
        setExpandedNotes(true);

        try {
          const res = await fetch(`/api/tasks/${encodeURIComponent(targetTask.id)}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(patch),
          });
          if (!res.ok) throw new Error("Failed to save note");
          const data = (await res.json()) as { task: TaskWorkspace };
          setTasks((prev) => prev.map((t) => (t.id === data.task.id ? data.task : t)));
          setToast(
            mode === "decision"
              ? isZhRef.current
                ? "已记入任务决策（交接时自动打包）"
                : "Decision recorded"
              : isZhRef.current
                ? "已记入避坑清单（交接时自动打包）"
                : "Dead end recorded",
          );
        } catch {
          setTasks((prev) =>
            prev.map((t) =>
              t.id === targetTask.id
                ? { ...t, decisions: prevDecisions, deadEnds: prevDeadEnds }
                : t,
            ),
          );
          setToast(isZhRef.current ? "保存记录失败" : "Failed to save note");
        }
        return;
      }

      await dispatchPrompt(trimmed, attachments, deliveryMode);
    },
    [dispatchPrompt],
  );

  const handleRetryTurnPrompt = useCallback(
    (promptText: string, attachments?: ChatAttachment[]) => {
      void handleComposerSubmit("run", promptText, attachments);
    },
    [handleComposerSubmit],
  );

  const handleRemoveNote = useCallback(
    async (taskId: string, kind: "decision" | "deadEnd", index: number) => {
      const targetTask = tasksRef.current.find((t) => t.id === taskId);
      if (!targetTask) return;
      const prevDecisions = targetTask.decisions;
      const prevDeadEnds = targetTask.deadEnds;
      const patch =
        kind === "decision"
          ? { decisions: prevDecisions.filter((_, i) => i !== index) }
          : { deadEnds: prevDeadEnds.filter((_, i) => i !== index) };

      const optimistic: TaskWorkspace = { ...targetTask, ...patch };
      tasksRef.current = tasksRef.current.map((t) => (t.id === taskId ? optimistic : t));
      setTasks(tasksRef.current);

      try {
        const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (!res.ok) throw new Error("Failed to remove note");
        const data = (await res.json()) as { task: TaskWorkspace };
        setTasks((prev) => prev.map((t) => (t.id === data.task.id ? data.task : t)));
        setToast(
          kind === "decision"
            ? isZhRef.current
              ? "已移除该条决策"
              : "Decision removed"
            : isZhRef.current
              ? "已移除该条避坑记录"
              : "Dead end removed",
        );
      } catch {
        setTasks((prev) =>
          prev.map((t) =>
            t.id === taskId ? { ...t, decisions: prevDecisions, deadEnds: prevDeadEnds } : t,
          ),
        );
        setToast(isZhRef.current ? "移除失败" : "Failed to remove note");
      }
    },
    [],
  );

  const handleRemoveQueued = useCallback(async (queueId: string) => {
    const taskId = selectedTaskIdRef.current;
    if (!taskId) return;
    const res = await fetch(
      `/api/tasks/${encodeURIComponent(taskId)}/queue/${encodeURIComponent(queueId)}`,
      { method: "DELETE" },
    );
    if (res.ok) {
      const data = (await res.json()) as { queue: QueuedPromptItem[] };
      setQueuedByTask((prev) => ({ ...prev, [taskId]: data.queue }));
    }
  }, []);

  const handleSendQueuedNow = useCallback(async (queueId: string) => {
    const taskId = selectedTaskIdRef.current;
    if (!taskId) return;
    const res = await fetch(
      `/api/tasks/${encodeURIComponent(taskId)}/queue/${encodeURIComponent(queueId)}/send-now`,
      { method: "POST" },
    );
    if (res.ok) {
      const data = (await res.json()) as {
        interrupted?: boolean;
        queue: QueuedPromptItem[];
      };
      setQueuedByTask((prev) => ({ ...prev, [taskId]: data.queue }));
      if (data.interrupted) {
        setToast(
          isZhRef.current
            ? "已打断当前执行，正在立即发送该待发消息…"
            : "Interrupted current run and sending queued message…",
        );
      }
    }
  }, []);

  const handleStopRun = useCallback(async () => {
    const taskId = selectedTaskIdRef.current;
    if (!taskId) return;
    await fetch(`/api/tasks/${encodeURIComponent(taskId)}/stop`, { method: "POST" });
  }, []);

  async function handleManualSync(taskId: string) {
    if (syncingTaskIdsRef.current[taskId]) return;
    setSyncingTaskIds((prev) => ({ ...prev, [taskId]: true }));
    void loadTaskSubagents(taskId);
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
      setSyncingTaskIds((prev) => {
        const next = { ...prev };
        delete next[taskId];
        return next;
      });
    }
  }

  async function handleSaveModels(nextModels: HarnessModelConfig) {
    const res = await fetch("/api/models", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ harnessModels: nextModels }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(
        err.error || (isZh ? "保存模型配置失败" : "Failed to save model settings"),
      );
    }
    const data = (await res.json()) as { harnessModels: HarnessModelConfig };
    setHarnessModels(data.harnessModels);
    setToast(isZh ? "各 Agent 模型配置已保存" : "Model settings saved");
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

  const handleOpenQuotas = useCallback((anchor: HTMLElement) => {
    setQuotaAnchor(anchor);
  }, []);

  // Reference-stabilized maps so 60fps task_event_patch chunks NEVER re-render AgentWorkspaceTree
  const prevLatestTimestampRef = useRef<Record<string, string>>({});
  const latestTimestampByTask = useMemo<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const task of tasks) {
      const evts = eventsByTask[task.id];
      const lastEvt = evts && evts.length > 0 ? evts[evts.length - 1] : undefined;
      let latest = lastEvt?.timestamp || task.updatedAt || task.createdAt;
      const subs = subagentsByTask[task.id];
      if (subs && subs.length > 0) {
        for (const sub of subs) {
          if (sub.updatedAt && sub.updatedAt > latest) {
            latest = sub.updatedAt;
          }
        }
      }
      out[task.id] = latest;
    }
    if (shallowEqualRecord(prevLatestTimestampRef.current, out)) {
      return prevLatestTimestampRef.current;
    }
    prevLatestTimestampRef.current = out;
    return out;
  }, [tasks, eventsByTask, subagentsByTask]);

  const prevRunningSetRef = useRef<Set<string>>(new Set());
  const runningTaskIds = useMemo<Set<string>>(() => {
    void statusTick;
    const now = Date.now();
    const set = new Set<string>();
    for (const task of tasks) {
      if (task.status === "running" || hasActiveSubagent(subagentsByTask[task.id])) {
        set.add(task.id);
        continue;
      }
      if (task.status === "failed") continue;
      const evts = eventsByTask[task.id] ?? EMPTY_EVENTS;
      if (evts.length === 0) continue;

      let lastUserIdx = -1;
      for (let i = evts.length - 1; i >= 0; i--) {
        if (evts[i].type === "user_message") {
          lastUserIdx = i;
          break;
        }
      }
      const tail = lastUserIdx >= 0 ? evts.slice(lastUserIdx + 1) : evts;
      const lastTailEvt = tail[tail.length - 1];
      const lastTailTs = lastTailEvt ? Date.parse(lastTailEvt.timestamp) : NaN;
      const isFreshActivity = Number.isFinite(lastTailTs) && now - lastTailTs < 20_000;
      const hasStreamingEvt = tail.some((e) => e.type === "assistant_message" && e.streaming);
      let lastPlanEvt: UnifiedEvent | undefined;
      for (let i = tail.length - 1; i >= 0; i--) {
        if (tail[i].type === "plan_steps") {
          lastPlanEvt = tail[i];
          break;
        }
      }
      const hasInProgressPlan =
        lastPlanEvt?.type === "plan_steps" &&
        lastPlanEvt.steps.some((s) => s.status === "in_progress");
      const endsWithAssistantReply =
        lastTailEvt?.type === "assistant_message" && lastTailEvt.content.trim().length > 0;

      if (
        hasStreamingEvt ||
        (task.importedFrom &&
          isFreshActivity &&
          (hasInProgressPlan || (!endsWithAssistantReply && tail.length > 0)))
      ) {
        set.add(task.id);
      }
    }
    if (equalSet(prevRunningSetRef.current, set)) {
      return prevRunningSetRef.current;
    }
    prevRunningSetRef.current = set;
    return set;
  }, [tasks, eventsByTask, subagentsByTask, statusTick]);

  // Light up a green dot ONLY when a running session finishes (transitions running -> completed),
  // and refresh Git snapshot if either Fork Arena branch finishes!
  useEffect(() => {
    const prevRunning = prevRunningIdsRef.current;
    const newlyFinished: string[] = [];
    let arenaBranchFinished = false;
    const arenaGrp = activeArenaGroupRef.current;

    for (const id of prevRunning) {
      if (!runningTaskIds.has(id)) {
        if (arenaGrp && (id === arenaGrp.leftTaskId || id === arenaGrp.rightTaskId)) {
          arenaBranchFinished = true;
        }
        const t = tasks.find((x) => x.id === id);
        if (t && t.status !== "failed") {
          if (id !== selectedTaskIdRef.current || document.hidden) {
            newlyFinished.push(id);
          }
        }
      }
    }
    prevRunningIdsRef.current = new Set(runningTaskIds);

    if (arenaBranchFinished) {
      const currStage = tasks.find((x) => x.id === stageTaskIdRef.current);
      if (currStage) {
        void loadGitSnapshot(currStage.worktreePath || currStage.repoPath);
      }
    }

    if (newlyFinished.length > 0) {
      setUnreadCompleted((prev) => {
        const next = { ...prev };
        for (const id of newlyFinished) next[id] = true;
        return next;
      });
    }
  }, [runningTaskIds, tasks, loadGitSnapshot]);

  useEffect(() => {
    function onVisibilityChange() {
      if (!document.hidden && selectedTaskIdRef.current) {
        const currId = selectedTaskIdRef.current;
        setUnreadCompleted((prev) => {
          if (!prev[currId]) return prev;
          const next = { ...prev };
          delete next[currId];
          return next;
        });
      }
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  const prevTaskStatusMapRef = useRef<Record<string, EffectiveTaskStatus>>({});
  const taskStatusMap = useMemo<Record<string, EffectiveTaskStatus>>(() => {
    const map: Record<string, EffectiveTaskStatus> = {};
    for (const task of tasks) {
      if (runningTaskIds.has(task.id)) {
        map[task.id] = "running";
      } else if (task.status === "failed") {
        map[task.id] = "failed";
      } else if (unreadCompleted[task.id]) {
        map[task.id] = "unread_completed";
      } else {
        map[task.id] = "idle";
      }
    }
    if (shallowEqualRecord(prevTaskStatusMapRef.current, map)) {
      return prevTaskStatusMapRef.current;
    }
    prevTaskStatusMapRef.current = map;
    return map;
  }, [tasks, runningTaskIds, unreadCompleted]);

  useEffect(() => {
    const hasFreshExternal = tasks.some(
      (t) => t.status !== "running" && runningTaskIds.has(t.id),
    );
    if (!hasFreshExternal) return;
    const timer = window.setTimeout(() => setStatusTick((v) => v + 1), 21_000);
    return () => window.clearTimeout(timer);
  }, [tasks, runningTaskIds]);

  const isTaskRunning = selectedTask ? runningTaskIds.has(selectedTask.id) : false;
  const activeQuota = useMemo(
    () =>
      localizeQuotaSnapshot(
        selectedTask ? quotas[selectedTask.activeHarnessId] : undefined,
        isZh,
      ),
    [selectedTask, quotas, isZh],
  );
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
      desc: isZh
        ? "原生运行 Claude Code / Codex CLI / Antigravity / DeepSeek 完整 TUI"
        : "Run native Claude Code / Codex CLI / Antigravity / DeepSeek TUI",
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

  const currentQueuedItems = selectedTask
    ? (queuedByTask[selectedTask.id] ?? EMPTY_QUEUE)
    : EMPTY_QUEUE;

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <FileLinkContext.Provider value={fileLinkContextValue}>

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
          <Toolbar disableGutters sx={{ minHeight: 52, gap: { xs: 0.6, lg: 0.85 } }}>
            <Tooltip title={sidebarOpen ? (isZh ? "收起左侧栏" : "Collapse sidebar") : isZh ? "展开左侧栏" : "Expand sidebar"}>
              <IconButton onClick={() => setSidebarOpen((v) => !v)} size="small">
                <MenuRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>

            <Tooltip title={isZh ? "查看工作台总览" : "Workbench Overview"}>
              <Stack
                direction="row"
                spacing={0.85}
                alignItems="center"
                role="button"
                tabIndex={0}
                onClick={handleOpenOverview}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleOpenOverview();
                  }
                }}
                sx={{
                  mr: 0.75,
                  px: 0.65,
                  py: 0.35,
                  borderRadius: "9px",
                  flexShrink: 0,
                  cursor: "pointer",
                  userSelect: "none",
                  transition: "background-color 140ms ease",
                  "&:hover": { bgcolor: "action.hover" },
                }}
              >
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
            </Tooltip>

            {activeArenaGroup ? (
              <Stack
                direction="row"
                spacing={0.85}
                alignItems="center"
                sx={{ minWidth: 0, overflow: "hidden" }}
              >
                <Chip
                  size="small"
                  color="primary"
                  variant="outlined"
                  icon={<CallSplitRoundedIcon sx={{ fontSize: "14px !important" }} />}
                  label={isZh ? "分叉对比竞技场 · A vs B" : "Fork Arena · A vs B"}
                  sx={{
                    height: 27,
                    fontSize: 11.5,
                    fontWeight: 700,
                    flexShrink: 0,
                    bgcolor: (t) =>
                      t.palette.mode === "dark"
                        ? "rgba(138, 180, 248, 0.12)"
                        : "rgba(26, 115, 232, 0.07)",
                  }}
                />
                <Typography
                  variant="body2"
                  color="text.secondary"
                  noWrap
                  sx={{
                    maxWidth: { sm: 140, md: 220, lg: 300 },
                    display: { xs: "none", sm: "block" },
                  }}
                >
                  {activeArenaGroup.prompt}
                </Typography>
              </Stack>
            ) : overviewOpen || !selectedTask ? (
              <Chip
                size="small"
                variant="outlined"
                label={isZh ? "工作台总览" : "Workbench Overview"}
                sx={{
                  height: 26,
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: "text.secondary",
                  bgcolor: "background.paper",
                }}
              />
            ) : (
              <Stack
                direction="row"
                spacing={{ xs: 0.55, lg: 0.85 }}
                alignItems="center"
                sx={{ minWidth: 0, overflow: "hidden" }}
              >
                <Typography
                  variant="body2"
                  color="text.secondary"
                  noWrap
                  sx={{
                    minWidth: 0,
                    flexShrink: 1,
                    maxWidth: { sm: 96, md: 132, lg: 250 },
                    display: { xs: "none", sm: "block" },
                  }}
                >
                  {selectedTask.title}
                </Typography>

                <Chip
                  ref={harnessChipRef}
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
                  onDelete={() => setHarnessMenuAnchor(harnessChipRef.current)}
                  onClick={() => setHarnessMenuAnchor(harnessChipRef.current)}
                  variant="outlined"
                  sx={{
                    bgcolor: "background.paper",
                    borderColor: "divider",
                    height: 28,
                    maxWidth: { xs: 130, md: 155, lg: 175 },
                    flexShrink: 0,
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
                      minWidth: 0,
                      maxWidth: { xs: 118, md: 148, lg: 230 },
                      fontFamily: '"JetBrains Mono", monospace',
                      fontSize: 11.5,
                      "& .MuiChip-label": {
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      },
                    }}
                  />
                </Tooltip>

                {(() => {
                  const quotaColor =
                    activeQuota?.status === "ok"
                      ? getQuotaColor(activeQuota.primaryPercent)
                      : "primary";
                  const quotaLabel = activeQuota?.summary
                    ? activeQuota.status === "ok"
                      ? `${isZh ? "额度" : "Quota"} ${activeQuota.summary}`
                      : activeQuota.summary
                    : refreshingQuotas
                      ? isZh
                        ? "查询额度…"
                        : "Quota…"
                      : isZh
                        ? "查看额度"
                        : "Quotas";
                  return (
                    <Tooltip
                      title={
                        isZh
                          ? "点击查看各 Agent 实时剩余额度与用量，并支持一键刷新"
                          : "Click to inspect & refresh live quotas for all agents"
                      }
                    >
                      <Chip
                        size="small"
                        clickable
                        onClick={(e) => setQuotaAnchor(e.currentTarget)}
                        icon={
                          refreshingQuotas && !activeQuota ? (
                            <CircularProgress size={11} sx={{ ml: "6px !important" }} />
                          ) : activeQuota?.status === "ok" ? (
                            <Box
                              sx={{
                                width: 7,
                                height: 7,
                                ml: "8px !important",
                                borderRadius: "50%",
                                bgcolor: `${quotaColor}.main`,
                                flexShrink: 0,
                              }}
                            />
                          ) : (
                            <SpeedRoundedIcon sx={{ fontSize: "14px !important" }} />
                          )
                        }
                        label={quotaLabel}
                        variant="outlined"
                        sx={{
                          bgcolor: "background.paper",
                          borderColor:
                            activeQuota?.status === "ok"
                              ? `${quotaColor}.main`
                              : "divider",
                          color:
                            activeQuota?.status === "ok"
                              ? `${quotaColor}.main`
                              : "text.secondary",
                          height: 28,
                          minWidth: 0,
                          maxWidth: { xs: 122, md: 152, lg: 235 },
                          fontFamily: '"JetBrains Mono", monospace',
                          fontSize: 11.5,
                          "& .MuiChip-label": {
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          },
                        }}
                      />
                    </Tooltip>
                  );
                })()}

                {selectedTask.importedFrom && (() => {
                  const syncInfo = syncStateByTask[selectedTask.id];
                  const isWatching = syncInfo?.watching;
                  const isSyncingThisTask = Boolean(syncingTaskIds[selectedTask.id]);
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
                          : "外部 CLI 实时同步中（仅打开此会话时监听进展，点击立即刷新）"
                      }${lastSyncLabel ? ` · 上次同步 ${lastSyncLabel}` : ""}\n${selectedTask.importedFrom.sourcePath}`
                    : `${
                        isWatching === false
                          ? "Source transcript missing"
                          : "Live external CLI sync active (click to refresh)"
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
                        aria-label={
                          isWatching === false
                            ? isZh
                              ? "源文件离线"
                              : "Source offline"
                            : isZh
                              ? "外部 CLI 实时同步中"
                              : "Live external CLI sync active"
                        }
                        label={
                          <Stack direction="row" spacing={0.7} alignItems="center">
                            {isSyncingThisTask ? (
                              <CircularProgress size={11} />
                            ) : isWatching === false ? (
                              <SyncRoundedIcon sx={{ fontSize: 13 }} />
                            ) : (
                              <Box
                                sx={{
                                  width: 7,
                                  height: 7,
                                  borderRadius: "50%",
                                  flexShrink: 0,
                                  bgcolor: isWatching ? "success.main" : "warning.main",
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
                            )}
                            <Box
                              component="span"
                              sx={{
                                display:
                                  isWatching === false
                                    ? "inline"
                                    : { xs: "none", lg: "inline" },
                              }}
                            >
                              {isWatching === false
                                ? isZh
                                  ? "源文件离线"
                                  : "Source offline"
                                : isWatching
                                  ? isZh
                                    ? "实时同步"
                                    : "Live sync"
                                  : isZh
                                    ? "同步中…"
                                    : "Syncing…"}
                            </Box>
                          </Stack>
                        }
                        variant="outlined"
                        sx={{
                          height: 26,
                          minWidth: 26,
                          fontSize: 11.5,
                          fontWeight: 500,
                          flexShrink: 0,
                          "& .MuiChip-label": {
                            px:
                              isWatching === false
                                ? 1.05
                                : { xs: 0.85, lg: 1.05 },
                            display: "inline-flex",
                            alignItems: "center",
                          },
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

                {!activeArenaGroup && currentSubagentSummary.total > 0 && (
                  <Tooltip
                    title={
                      currentSubagentSummary.hasRunning
                        ? isZh
                          ? "点击展开子 Agent 协作面板并实时透视正在工作的子 Agent"
                          : "Click to inspect active subagents in real time"
                        : isZh
                          ? "点击回顾该会话的子 Agent 工作轨迹"
                          : "Click to review subagent execution timelines"
                    }
                  >
                    <Chip
                      size="small"
                      clickable
                      onClick={() => {
                        setSubagentExpandSignal((v) => v + 1);
                        const targetSubId = currentSubagentSummary.defaultInspectId;
                        if (targetSubId) {
                          handleInspectSubagent(selectedTask.id, targetSubId);
                        }
                      }}
                      icon={
                        currentSubagentSummary.hasRunning ? (
                          <CircularProgress size={11} thickness={5} sx={{ ml: "6px !important" }} />
                        ) : (
                          <AccountTreeOutlinedIcon sx={{ fontSize: "14px !important" }} />
                        )
                      }
                      label={
                        currentSubagentSummary.hasRunning
                          ? isZh
                            ? `${currentSubagentSummary.runningCount} 个子 Agent 工作中`
                            : `${currentSubagentSummary.runningCount} ${
                                currentSubagentSummary.runningCount === 1 ? "Subagent" : "Subagents"
                              } Active`
                          : isZh
                            ? `共 ${currentSubagentSummary.total} 个子 Agent`
                            : `${currentSubagentSummary.total} ${
                                currentSubagentSummary.total === 1 ? "Subagent" : "Subagents"
                              }`
                      }
                      variant="outlined"
                      sx={{
                        height: 26,
                        fontSize: 11.5,
                        fontWeight: currentSubagentSummary.hasRunning ? 600 : 500,
                        flexShrink: 0,
                        borderColor: currentSubagentSummary.hasRunning
                          ? (t) =>
                              t.palette.mode === "dark"
                                ? "rgba(138, 180, 248, 0.42)"
                                : "rgba(26, 115, 232, 0.34)"
                          : "divider",
                        bgcolor: currentSubagentSummary.hasRunning
                          ? (t) =>
                              t.palette.mode === "dark"
                                ? "rgba(138, 180, 248, 0.14)"
                                : "rgba(26, 115, 232, 0.08)"
                          : "background.paper",
                        color: currentSubagentSummary.hasRunning
                          ? "primary.main"
                          : "text.secondary",
                      }}
                    />
                  </Tooltip>
                )}
              </Stack>
            )}

            <Box sx={{ flex: 1, minWidth: 4 }} />

            <Tooltip
              title={
                isZh
                  ? "全局命令与跨会话全文检索 (⌘K / ⌘⇧F)"
                  : "Command Palette & Global Search (⌘K / ⌘⇧F)"
              }
            >
              <Button
                size="small"
                variant="outlined"
                onClick={() => setCommandPaletteOpen(true)}
                startIcon={<SearchRoundedIcon sx={{ fontSize: "15px !important" }} />}
                sx={{
                  px: 1.15,
                  height: 30,
                  flexShrink: 0,
                  borderRadius: "999px",
                  borderColor: "divider",
                  bgcolor: (t) =>
                    t.palette.mode === "dark"
                      ? "rgba(255,255,255,0.035)"
                      : "rgba(15,23,42,0.025)",
                  color: "text.secondary",
                  fontSize: 12,
                  fontWeight: 500,
                  gap: 0.5,
                  "&:hover": {
                    borderColor: "primary.main",
                    color: "text.primary",
                    bgcolor: "background.paper",
                  },
                }}
              >
                <Box
                  component="span"
                  sx={{
                    whiteSpace: "nowrap",
                    display: { xs: "none", lg: "inline" },
                  }}
                >
                  {isZh ? "搜索 / 动作…" : "Search…"}
                </Box>
                <Box
                  component="kbd"
                  sx={{
                    px: 0.6,
                    py: 0.15,
                    borderRadius: "5px",
                    fontSize: 10.5,
                    fontWeight: 600,
                    fontFamily: '"JetBrains Mono", monospace',
                    lineHeight: 1.1,
                    bgcolor: (t) =>
                      t.palette.mode === "dark"
                        ? "rgba(255,255,255,0.08)"
                        : "rgba(15,23,42,0.06)",
                    border: "1px solid",
                    borderColor: "divider",
                  }}
                >
                  ⌘K
                </Box>
              </Button>
            </Tooltip>

            {daemonError ? (
              <Chip
                size="small"
                color="error"
                label={isZh ? "控制面离线" : "Daemon Offline"}
                sx={{ flexShrink: 0 }}
              />
            ) : wsReconnecting ? (
              <Chip
                size="small"
                variant="outlined"
                icon={<CircularProgress size={10} color="warning" sx={{ ml: "6px !important" }} />}
                label={isZh ? "重连中…" : "Reconnecting…"}
                sx={{
                  height: 26,
                  fontSize: 11.5,
                  flexShrink: 0,
                  color: "warning.main",
                  borderColor: (t) =>
                    t.palette.mode === "dark"
                      ? "rgba(253, 214, 99, 0.35)"
                      : "rgba(176, 96, 0, 0.28)",
                  bgcolor: (t) =>
                    t.palette.mode === "dark"
                      ? "rgba(253, 214, 99, 0.08)"
                      : "rgba(176, 96, 0, 0.05)",
                }}
              />
            ) : null}

            <Button
              size="small"
              variant="outlined"
              startIcon={<SwapHorizRoundedIcon />}
              disabled={!selectedTask || Boolean(activeArenaGroup) || overviewOpen}
              onClick={() => setHandoffOpen(true)}
              sx={{
                px: 1.65,
                height: 34,
                flexShrink: 0,
                whiteSpace: "nowrap",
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
              <IconButton size="small" onClick={() => setForkOpen(true)} sx={{ flexShrink: 0 }}>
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
                  px: 1.3,
                  height: 32,
                  flexShrink: 0,
                  whiteSpace: "nowrap",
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

            <Tooltip title={isZh ? "键盘快捷键一览 (?)" : "Keyboard Shortcuts (?)"}>
              <IconButton
                size="small"
                onClick={() => setShortcutsOpen(true)}
                sx={{ flexShrink: 0 }}
              >
                <KeyboardRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>

            <Tooltip title={isZh ? "使用指南" : "Quick Guide"}>
              <IconButton size="small" onClick={() => setGuideOpen(true)} sx={{ flexShrink: 0 }}>
                <HelpOutlineRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>

            <Button
              size="small"
              color="inherit"
              onClick={() => setLocale((v) => (v === "zh" ? "en" : "zh"))}
              sx={{ minWidth: 36, px: 0.75, fontSize: 12, color: "text.secondary", flexShrink: 0 }}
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
                sx={{ flexShrink: 0 }}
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
          {/* Left Sidebar Wrapper */}
          <Box
            component="aside"
            ref={sidebarRef}
            aria-hidden={!showSidebar}
            inert={!showSidebar || undefined}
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
                    quotas={quotas}
                    tasks={tasks}
                    taskStatusMap={taskStatusMap}
                    latestTimestampByTask={latestTimestampByTask}
                    forkGroups={forkGroups}
                    activeArenaGroupId={activeArenaGroup?.id ?? null}
                    selectedTaskId={
                      activeArenaGroup || overviewOpen ? "" : (selectedTask?.id ?? "")
                    }
                    scanningHarnesses={scanningHarnesses}
                    expandAllSignal={expandAllSignal}
                    onSelectTask={handleSelectTask}
                    onTogglePinTask={handleTogglePinTask}
                    onRenameTask={handleRenameTask}
                    onDeleteTask={handleDeleteTask}
                    onBatchDeleteTasks={handleBatchDeleteTasks}
                    onNewTaskForWorkspace={handleNewTaskForWorkspace}
                    onOpenForkGroup={handleOpenForkGroup}
                    onOpenModelSettings={handleOpenModelSettings}
                    onOpenQuotas={handleOpenQuotas}
                    onRefreshHarnesses={handleRefreshHarnesses}
                    isZh={isZh}
                  />
                </Box>
              </Box>

          {/* Main Serene Conversation Canvas OR Dual-Column Fork Compare Arena */}
          {stageSize !== "fullscreen" &&
            (activeArenaGroup ? (
              <PanelErrorBoundary
                panelNameZh="分叉对比竞技场"
                panelNameEn="Fork Compare Arena"
                isZh={isZh}
                resetKey={activeArenaGroup.id}
                onClose={handleExitArena}
              >
                <Suspense
                  fallback={
                    <Paper
                      elevation={0}
                      sx={{
                        flex: 1,
                        borderRadius: "18px",
                        border: "1px solid",
                        borderColor: "divider",
                        display: "grid",
                        placeItems: "center",
                      }}
                    >
                      <CircularProgress size={24} />
                    </Paper>
                  }
                >
                  <LazyForkArenaView
                    group={activeArenaGroup}
                    forkGroups={forkGroups}
                    tasks={tasks}
                    eventsByTask={eventsByTask}
                    runningTaskIds={runningTaskIds}
                    harnessModels={harnessModels}
                    inspectedDiffSide={
                      stageOpen && stageTab === "diff" ? arenaStageSide : null
                    }
                    getHarnessLabel={getHarnessLabel}
                    onSwitchGroup={handleOpenForkGroup}
                    onSelectTask={handleSelectTask}
                    onStopTask={(id) => void handleStopTaskById(id)}
                    onInspectBranchDiff={handleInspectArenaBranchDiff}
                    onFocusStageSide={setArenaStageSide}
                    onPickWinner={handlePickArenaWinner}
                    onBroadcastPrompt={handleArenaBroadcastPrompt}
                    onOpenNewFork={() => setForkOpen(true)}
                    onExitArena={handleExitArena}
                    onCopy={(text) => void copyText(text)}
                    isZh={isZh}
                  />
                </Suspense>
              </PanelErrorBoundary>
            ) : overviewOpen || !selectedTask ? (
              <Paper
                elevation={0}
                sx={{
                  flex: 1,
                  minWidth: 0,
                  position: "relative",
                  borderRadius: "18px",
                  display: "flex",
                  flexDirection: "column",
                  overflowY: "auto",
                  px: { xs: 2, sm: 3.5, md: 5 },
                  py: 3,
                  border: "1px solid",
                  borderColor: "divider",
                  boxShadow: (t) =>
                    t.palette.mode === "dark"
                      ? "0 4px 24px rgba(0,0,0,0.28)"
                      : "0 1px 2px rgba(15,23,42,0.03), 0 8px 28px rgba(15,23,42,0.04)",
                }}
              >
                <WorkbenchOverviewCard
                  harnesses={harnesses}
                  harnessModels={harnessModels}
                  quotas={quotas}
                  tasks={tasks}
                  runningTaskIds={runningTaskIds}
                  subagentsByTask={subagentsByTask}
                  forkGroups={forkGroups}
                  recentWorkspaces={recentWorkspaces}
                  activeTask={selectedTask}
                  isZh={isZh}
                  onNewSession={(preset) => {
                    setNewTaskPreset({
                      harnessId: preset?.harnessId ?? selectedTask?.activeHarnessId,
                      repoPath: preset?.repoPath ?? selectedTask?.repoPath ?? workspaceRoot,
                    });
                    setNewTaskOpen(true);
                  }}
                  onImportSessions={() => setImportOpen(true)}
                  onOpenForkArena={() => {
                    if (forkGroups.length > 0) {
                      handleOpenForkGroup(forkGroups[0].id);
                    } else {
                      setForkOpen(true);
                    }
                  }}
                  onOpenShortcuts={() => setShortcutsOpen(true)}
                  onOpenQuotas={handleOpenQuotas}
                  onResumeActiveTask={
                    selectedTask ? () => setOverviewOpen(false) : undefined
                  }
                />
              </Paper>
            ) : (
            <Paper
              elevation={0}
              sx={{
                flex: 1,
                minWidth: 0,
                position: "relative",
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

              {selectedTask && (noteCount > 0 || hasConversation) && (
                <Box sx={{ px: { xs: 2, sm: 3 }, pt: 0.75 }}>
                  <Stack
                    direction="row"
                    alignItems="center"
                    justifyContent="space-between"
                    spacing={1}
                    sx={{ pb: 0.65 }}
                  >
                    {noteCount > 0 ? (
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
                        sx={{ fontSize: 12, color: "text.secondary", px: 1 }}
                      >
                        {isZh
                          ? `已沉淀交接上下文：${selectedTask.decisions.length} 条决策 · ${selectedTask.deadEnds.length} 条避坑`
                          : `Context notes: ${selectedTask.decisions.length} decisions · ${selectedTask.deadEnds.length} dead ends`}
                      </Button>
                    ) : (
                      <Typography
                        variant="caption"
                        color="text.disabled"
                        noWrap
                        sx={{ fontSize: 11.5, pl: 0.5 }}
                      >
                        {getHarnessLabel(selectedTask.activeHarnessId)} ·{" "}
                        {selectedTask.branch || "main"}
                      </Typography>
                    )}

                    {hasConversation && (
                      <Stack direction="row" spacing={0.65} alignItems="center" flexShrink={0}>
                        <Button
                          size="small"
                          color={chatSearchOpen ? "primary" : "inherit"}
                          startIcon={<SearchRoundedIcon sx={{ fontSize: "14px !important" }} />}
                          onClick={() => {
                            if (chatSearchOpen) {
                              handleCloseChatSearch();
                            } else {
                              setChatSearchOpen(true);
                              setChatSearchFocusSignal((v) => v + 1);
                            }
                          }}
                          sx={{
                            height: 26,
                            px: 1.05,
                            borderRadius: "999px",
                            fontSize: 11.5,
                            color: chatSearchOpen ? "primary.main" : "text.secondary",
                            bgcolor: chatSearchOpen
                              ? (t) =>
                                  t.palette.mode === "dark"
                                    ? "rgba(138,180,248,0.14)"
                                    : "rgba(26,115,232,0.08)"
                              : "transparent",
                            "&:hover": { bgcolor: "action.hover", color: "text.primary" },
                          }}
                        >
                          {isZh ? "搜索对话" : "Search chat"}
                          <Box
                            component="span"
                            sx={{
                              ml: 0.6,
                              fontSize: 10,
                              opacity: 0.72,
                              fontFamily: '"JetBrains Mono", monospace',
                            }}
                          >
                            ⌘F
                          </Box>
                        </Button>

                        <Button
                          size="small"
                          color="inherit"
                          startIcon={
                            <FileDownloadOutlinedIcon sx={{ fontSize: "14px !important" }} />
                          }
                          endIcon={
                            <KeyboardArrowDownRoundedIcon sx={{ fontSize: "14px !important" }} />
                          }
                          onClick={(e) => setExportMenuAnchor(e.currentTarget)}
                          sx={{
                            height: 26,
                            px: 1.05,
                            borderRadius: "999px",
                            fontSize: 11.5,
                            color: "text.secondary",
                            "&:hover": { bgcolor: "action.hover", color: "text.primary" },
                          }}
                        >
                          {isZh ? "导出" : "Export"}
                        </Button>
                      </Stack>
                    )}
                  </Stack>

                  {noteCount > 0 && (
                    <Collapse in={expandedNotes}>
                      <Stack
                        direction="row"
                        spacing={0.75}
                        flexWrap="wrap"
                        useFlexGap
                        sx={{ pb: 1, pt: 0.25 }}
                      >
                        {selectedTask.decisions.map((d, i) => (
                          <Tooltip key={`d-${i}-${d.slice(0, 12)}`} title={d}>
                            <Chip
                              size="small"
                              color="success"
                              variant="outlined"
                              icon={<CheckCircleOutlineRoundedIcon />}
                              label={d}
                              onDelete={() => void handleRemoveNote(selectedTask.id, "decision", i)}
                              sx={{ maxWidth: 320 }}
                            />
                          </Tooltip>
                        ))}
                        {selectedTask.deadEnds.map((d, i) => (
                          <Tooltip key={`e-${i}-${d.slice(0, 12)}`} title={d}>
                            <Chip
                              size="small"
                              color="warning"
                              variant="outlined"
                              icon={<ReportProblemOutlinedIcon />}
                              label={d}
                              onDelete={() => void handleRemoveNote(selectedTask.id, "deadEnd", i)}
                              sx={{ maxWidth: 320 }}
                            />
                          </Tooltip>
                        ))}
                      </Stack>
                    </Collapse>
                  )}
                  <Divider />
                </Box>
              )}

              <ChatSearchBar
                open={chatSearchOpen && hasConversation}
                query={chatSearchQuery}
                activeMatchOrdinal={safeSearchOrdinal}
                totalMatches={matchedTimelineIndices.length}
                focusSignal={chatSearchFocusSignal}
                isZh={isZh}
                onQueryChange={handleChatSearchQueryChange}
                onPrev={handlePrevSearchMatch}
                onNext={handleNextSearchMatch}
                onClose={handleCloseChatSearch}
              />

              {/* Scrollable conversation OR elegant animated Hero Empty State */}
              <Box sx={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
                <Box
                  ref={chatScrollRef}
                  onScroll={handleChatScroll}
                  onWheel={handleChatWheel}
                  sx={{
                    flex: 1,
                    minHeight: 0,
                    overflowY: "auto",
                    px: { xs: 2, sm: 3, md: 4 },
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
                      <Box
                        sx={{
                          textAlign: "center",
                          mb: 3.5,
                          "@keyframes handoHeroFadeUp": {
                            from: { opacity: 0, transform: "translate3d(0, 12px, 0)" },
                            to: { opacity: 1, transform: "translate3d(0, 0, 0)" },
                          },
                          animation: "handoHeroFadeUp 420ms cubic-bezier(0.22, 1, 0.36, 1) both",
                        }}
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
                              bgcolor: selectedTask ? activeAccent.bg : "primary.main",
                            }}
                          />
                          <span>
                            {selectedTask
                              ? `${getHarnessLabel(selectedTask.activeHarnessId)} · ${selectedTask.branch ?? "main"}`
                              : isZh
                                ? "Hando 工作台就绪"
                                : "Hando Workbench Ready"}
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
                          {!selectedTask
                            ? isZh
                              ? "创建或导入一个会话开始协作"
                              : "Start or import a session to begin"
                            : isZh
                              ? "今天想让哪位 Agent 先上场？"
                              : "Which agent should take the lead?"}
                        </Typography>

                        <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 480, mx: "auto" }}>
                          {!selectedTask
                            ? isZh
                              ? "当前还没有活跃会话。你可以新建一个 Agent 会话，或一键导入本机 Codex CLI、Claude Code、Antigravity 的历史对话。"
                              : "No active sessions yet. Create a new agent session or import existing local sessions from Codex CLI, Claude Code, and Antigravity."
                            : isZh
                              ? "统一调度 Codex CLI、Claude Code、Antigravity 与 DeepSeek Harness，随时一键无损交接上下文与共享浏览器现场。"
                              : "Orchestrate Codex CLI, Claude Code, Antigravity, and DeepSeek Harness with lossless handoffs and a shared browser stage."}
                        </Typography>
                      </Box>

                      {!selectedTask ? (
                        <Stack
                          direction={{ xs: "column", sm: "row" }}
                          spacing={1.5}
                          alignItems="center"
                          justifyContent="center"
                        >
                          <Button
                            variant="contained"
                            disableElevation
                            startIcon={<AddRoundedIcon />}
                            onClick={() => {
                              setNewTaskPreset({ repoPath: workspaceRoot });
                              setNewTaskOpen(true);
                            }}
                            sx={{
                              px: 2.5,
                              py: 1,
                              borderRadius: "999px",
                              fontWeight: 600,
                              fontSize: 13.5,
                            }}
                          >
                            {isZh ? "+ 新建首个会话" : "+ Create First Session"}
                          </Button>
                          <Button
                            variant="outlined"
                            startIcon={<CloudDownloadOutlinedIcon />}
                            onClick={() => setImportOpen(true)}
                            sx={{
                              px: 2.25,
                              py: 1,
                              borderRadius: "999px",
                              fontWeight: 600,
                              fontSize: 13.5,
                              borderColor: "divider",
                              bgcolor: "background.paper",
                            }}
                          >
                            {isZh ? "一键导入本机历史会话" : "Import Local Sessions"}
                          </Button>
                        </Stack>
                      ) : (
                        <Box
                          sx={{
                            display: "grid",
                            gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
                            gap: 1.5,
                            width: "100%",
                          }}
                        >
                          {starterCards.map((card, idx) => (
                            <Box
                              key={card.title}
                              sx={{
                                "@keyframes handoCardFadeUp": {
                                  from: { opacity: 0, transform: "translate3d(0, 14px, 0)" },
                                  to: { opacity: 1, transform: "translate3d(0, 0, 0)" },
                                },
                                animation: `handoCardFadeUp 360ms cubic-bezier(0.22, 1, 0.36, 1) ${
                                  idx * 60
                                }ms both`,
                              }}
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
                                    "transform 220ms cubic-bezier(0.22, 1, 0.36, 1), border-color 180ms ease, background-color 180ms ease, box-shadow 180ms ease",
                                  "&:hover": {
                                    transform: "translateY(-2px)",
                                    borderColor: "primary.main",
                                    bgcolor: "background.paper",
                                    boxShadow: (t) =>
                                      t.palette.mode === "dark"
                                        ? "0 8px 24px rgba(0,0,0,0.35)"
                                        : "0 8px 24px rgba(26,115,232,0.08)",
                                  },
                                  "&:active": {
                                    transform: "scale(0.99)",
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
                            </Box>
                          ))}
                        </Box>
                      )}
                    </Box>
                  ) : (
                    <ChatTimeline
                      items={groupedTimeline}
                      isTaskRunning={isTaskRunning}
                      selectedTaskId={selectedTask?.id ?? ""}
                      harnessModels={harnessModels}
                      matchedIdxSet={matchedIdxSet}
                      activeMatchIdx={activeMatchTimelineIdx}
                      searchQuery={chatSearchOpen ? chatSearchQuery : ""}
                      getHarnessLabel={getHarnessLabel}
                      onCopy={copyText}
                      onSelectTask={handleSelectTask}
                      onRetryPrompt={handleRetryTurnPrompt}
                      isZh={isZh}
                    />
                  )}
                </Box>

                {/* Floating "↓ Scroll to bottom" capsule above ChatComposer when scrolled > 220px up */}
                {hasConversation && showScrollBottomBtn && (
                  <Box
                    sx={{
                      position: "absolute",
                      bottom: 10,
                      left: 0,
                      right: 0,
                      px: { xs: 2, sm: 3, md: 4 },
                      pointerEvents: "none",
                      zIndex: 5,
                    }}
                  >
                    <Box
                      sx={{
                        maxWidth: 800,
                        mx: "auto",
                        display: "flex",
                        justifyContent: "flex-end",
                      }}
                    >
                      <Button
                        size="small"
                        variant="outlined"
                        onClick={() => scrollToBottom(true)}
                        startIcon={
                          isTaskRunning ? (
                            <Box
                              sx={{
                                width: 7,
                                height: 7,
                                borderRadius: "50%",
                                bgcolor: "primary.main",
                                boxShadow: "0 0 0 3px rgba(26,115,232,0.22)",
                                "@keyframes handoScrollPulse": {
                                  "0%, 100%": { opacity: 1, transform: "scale(1)" },
                                  "50%": { opacity: 0.4, transform: "scale(0.82)" },
                                },
                                animation: "handoScrollPulse 1.6s ease-in-out infinite",
                              }}
                            />
                          ) : (
                            <ArrowDownwardRoundedIcon sx={{ fontSize: "14px !important" }} />
                          )
                        }
                        endIcon={
                          isTaskRunning ? (
                            <ArrowDownwardRoundedIcon sx={{ fontSize: "14px !important" }} />
                          ) : undefined
                        }
                        sx={{
                          pointerEvents: "auto",
                          height: 30,
                          px: 1.5,
                          borderRadius: "999px",
                          fontSize: 12,
                          fontWeight: 600,
                          borderColor: "divider",
                          color: "text.primary",
                          bgcolor: (t) =>
                            t.palette.mode === "dark"
                              ? "rgba(32, 35, 42, 0.92)"
                              : "rgba(255, 255, 255, 0.94)",
                          backdropFilter: "blur(10px)",
                          boxShadow: (t) =>
                            t.palette.mode === "dark"
                              ? "0 6px 20px rgba(0,0,0,0.45)"
                              : "0 4px 16px rgba(15,23,42,0.10)",
                          "&:hover": {
                            borderColor: "primary.main",
                            color: "primary.main",
                            bgcolor: "background.paper",
                          },
                        }}
                      >
                        {isZh ? "回到底部" : "Scroll to bottom"}
                      </Button>
                    </Box>
                  </Box>
                )}
              </Box>

              {/* Live Parallel Subagent Collaboration Bar (0px when session has no subagents) */}
              {selectedTask && currentSubagents.length > 0 && (
                <SubagentActivityBar
                  taskId={selectedTask.id}
                  subagents={currentSubagents}
                  activeSubagentId={
                    inspectorState?.taskId === selectedTask.id
                      ? inspectorState.subagentId
                      : null
                  }
                  expandSignal={subagentExpandSignal}
                  onInspectSubagent={(subId) => handleInspectSubagent(selectedTask.id, subId)}
                  isZh={isZh}
                />
              )}

              {/* Isolated composer with per-session drafts, slash templates, @file mentions, and stable props */}
              <ChatComposer
                taskId={selectedTask?.id ?? ""}
                workspacePath={
                  selectedTask
                    ? selectedTask.worktreePath || selectedTask.repoPath
                    : workspaceRoot
                }
                gitBranch={gitSnapshot?.branch || selectedTask?.branch}
                changedFiles={gitSnapshot?.changedFiles}
                disabled={!selectedTask}
                isTaskRunning={isTaskRunning}
                harnessLabel={
                  selectedTask ? getHarnessLabel(selectedTask.activeHarnessId) : "Agent"
                }
                queuedItems={currentQueuedItems}
                promptTemplates={promptTemplates}
                externalDraftSignal={composerDraftSignal}
                onConsumeExternalDraft={handleConsumeExternalDraft}
                isZh={isZh}
                onSubmit={handleComposerSubmit}
                onStopRun={handleStopRun}
                onRemoveQueued={handleRemoveQueued}
                onSendQueuedNow={handleSendQueuedNow}
                onOpenTerminal={handleOpenTerminalFromComposer}
                onOpenHandoff={() => setHandoffOpen(true)}
                onOpenFork={() => setForkOpen(true)}
                onCreatePromptTemplate={handleCreatePromptTemplate}
                onDeletePromptTemplate={handleDeletePromptTemplate}
                onNotify={setToast}
              />
            </Paper>
            ))}

          {/* Collapsible & Smoothly Expandable Right Stage Card */}
          <Box
            component="section"
            ref={stageSectionRef}
            aria-hidden={!stageOpen}
            inert={!stageOpen || undefined}
            sx={{
              width: stageOpen ? computedStageWidth : stageSize === "side" ? "0px" : "0%",
              ml: stageOpen && stageSize !== "fullscreen" ? 1.5 : 0,
              visibility: stageOpen ? "visible" : "hidden",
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
                    pr: 0.75,
                  }}
                >
                  <Tabs
                    value={stageTab}
                    onChange={(_, v: StageTab) => setStageTab(v)}
                    variant="scrollable"
                    scrollButtons={false}
                    sx={{
                      flex: 1,
                      minWidth: 0,
                      minHeight: 38,
                      "& .MuiTabs-flexContainer": {
                        gap: 0.25,
                      },
                      "& .MuiTab-root": {
                        minHeight: 38,
                        minWidth: "0 !important",
                        px: 0.95,
                        py: 0.5,
                        fontSize: 12,
                        gap: 0.45,
                        whiteSpace: "nowrap",
                      },
                      "& .MuiTab-iconWrapper": {
                        mr: "0 !important",
                      },
                    }}
                  >
                    <Tab
                      value="browser"
                      icon={<PublicRoundedIcon sx={{ fontSize: 14.5 }} />}
                      iconPosition="start"
                      label={isZh ? "浏览器" : "Browser"}
                    />
                    <Tab
                      value="terminal"
                      icon={<TerminalRoundedIcon sx={{ fontSize: 14.5 }} />}
                      iconPosition="start"
                      label={isZh ? "终端" : "Terminal"}
                    />
                    <Tab
                      value="diff"
                      icon={<DifferenceOutlinedIcon sx={{ fontSize: 14.5 }} />}
                      iconPosition="start"
                      label={isZh ? "代码变更" : "Diff"}
                    />
                    <Tab
                      value="files"
                      icon={<CodeRoundedIcon sx={{ fontSize: 14.5 }} />}
                      iconPosition="start"
                      label={isZh ? "代码浏览" : "Files"}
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

                {activeArenaGroup && stageTab !== "browser" && (
                  <Stack
                    direction="row"
                    alignItems="center"
                    justifyContent="space-between"
                    spacing={1}
                    sx={{
                      px: 1.5,
                      py: 0.6,
                      borderBottom: "1px solid",
                      borderColor: "divider",
                      bgcolor: (t) =>
                        t.palette.mode === "dark"
                          ? "rgba(255,255,255,0.02)"
                          : "rgba(248,250,253,0.9)",
                      flexShrink: 0,
                    }}
                  >
                    <Typography variant="caption" color="text.secondary" fontWeight={600} noWrap>
                      {isZh ? "当前舞台聚焦分支：" : "Stage Target:"}
                    </Typography>
                    <Stack direction="row" spacing={0.5} alignItems="center">
                      {(["A", "B"] as const).map((side) => {
                        const branchTask = tasks.find(
                          (t) =>
                            t.id ===
                            (side === "A"
                              ? activeArenaGroup.leftTaskId
                              : activeArenaGroup.rightTaskId),
                        );
                        const activeSide = arenaStageSide === side;
                        return (
                          <Chip
                            key={side}
                            size="small"
                            clickable
                            color={activeSide ? "primary" : "default"}
                            variant={activeSide ? "filled" : "outlined"}
                            onClick={() => setArenaStageSide(side)}
                            label={`${isZh ? `分支 ${side}` : `Branch ${side}`}${
                              branchTask ? ` · ${getHarnessLabel(branchTask.activeHarnessId)}` : ""
                            }`}
                            sx={{ height: 22, fontSize: 11, fontWeight: activeSide ? 600 : 500 }}
                          />
                        );
                      })}
                    </Stack>
                  </Stack>
                )}

                <Box sx={{ flex: 1, minHeight: 0, p: 1.75, display: "flex", flexDirection: "column" }}>
                  <PanelErrorBoundary
                    panelNameZh="右侧舞台面板"
                    panelNameEn="Stage Panel"
                    isZh={isZh}
                    resetKey={`${stageTab}::${stageTask?.id ?? ""}`}
                  >
                  {stageTab === "browser" && (
                    <Suspense
                      fallback={
                        <Box sx={{ flex: 1, display: "grid", placeItems: "center" }}>
                          <CircularProgress size={22} />
                        </Box>
                      }
                    >
                      <LazyBrowserStagePane
                        browser={
                          browser
                            ? {
                                ...browser,
                                attachedHarnessId:
                                  selectedTask?.activeHarnessId ?? browser.attachedHarnessId,
                              }
                            : null
                        }
                        subscribeBrowserFrame={subscribeBrowserFrame}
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
                            publishBrowserFrame(null);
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
                    </Suspense>
                  )}

                  {/* Lazy-loaded & keep-alive mounted TerminalPane: 0 bytes of xterm until Terminal tab is opened! */}
                  {stageTask && (hasOpenedTerminal || stageTab === "terminal") && (
                    <Box
                      sx={{
                        display: stageTab === "terminal" ? "flex" : "none",
                        flexDirection: "column",
                        flex: 1,
                        minHeight: 0,
                      }}
                    >
                      <Suspense
                        fallback={
                          <Box sx={{ flex: 1, display: "grid", placeItems: "center" }}>
                            <CircularProgress size={22} />
                          </Box>
                        }
                      >
                        <LazyTerminalPane
                          taskId={stageTask.id}
                          cwd={stageTask.worktreePath || stageTask.repoPath}
                          activeHarnessId={stageTask.activeHarnessId}
                          harnesses={harnesses}
                          stageSize={stageSize}
                          active={stageOpen && stageTab === "terminal"}
                          autoLaunchSignal={terminalAutoLaunchSignal}
                          sendWs={sendWs}
                          subscribePty={subscribePty}
                          isZh={isZh}
                        />
                      </Suspense>
                    </Box>
                  )}

                  {stageTab === "diff" && (
                    <Suspense
                      fallback={
                        <Box sx={{ flex: 1, display: "grid", placeItems: "center" }}>
                          <CircularProgress size={22} />
                        </Box>
                      }
                    >
                      <LazyDiffStagePane
                        git={gitSnapshot}
                        workspacePath={
                          stageTask
                            ? stageTask.worktreePath || stageTask.repoPath
                            : workspaceRoot
                        }
                        worktreePath={stageTask?.worktreePath}
                        openCommitRequest={commitOpenRequest}
                        onConsumeOpenCommitRequest={handleConsumeCommitOpenRequest}
                        onRefresh={() =>
                          void loadGitSnapshot(
                            stageTask
                              ? stageTask.worktreePath || stageTask.repoPath
                              : workspaceRoot,
                          )
                        }
                        onRequestAgentReview={handleRequestAgentReview}
                        onRequestCommitReview={handleRequestAgentReview}
                        onCopy={(text) => void copyText(text)}
                        isZh={isZh}
                      />
                    </Suspense>
                  )}

                  {(hasOpenedFiles || stageTab === "files") && (
                    <Box
                      sx={{
                        display: stageTab === "files" ? "flex" : "none",
                        flexDirection: "column",
                        flex: 1,
                        minHeight: 0,
                      }}
                    >
                      <Suspense
                        fallback={
                          <Box sx={{ flex: 1, display: "grid", placeItems: "center" }}>
                            <CircularProgress size={22} />
                          </Box>
                        }
                      >
                        <LazyFileExplorerStagePane
                          workspacePath={
                            stageTask
                              ? stageTask.worktreePath || stageTask.repoPath
                              : workspaceRoot
                          }
                          openFileRequest={fileOpenRequest}
                          onCiteInChat={handleCiteFileInChat}
                          onCopy={(text) => void copyText(text)}
                          isZh={isZh}
                        />
                      </Suspense>
                    </Box>
                  )}
                  </PanelErrorBoundary>
                </Box>
              </Paper>
            )}
          </Box>
        </Box>

        {newTaskOpen && (
          <Suspense fallback={null}>
            <LazyNewTaskDialog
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
          </Suspense>
        )}

        {importOpen && (
          <Suspense fallback={null}>
            <LazyImportSessionsDialog
              open={importOpen}
              onClose={() => setImportOpen(false)}
              onImported={({
                importedCount,
                skippedCount,
                tasks: newTasks,
                eventsByTask: newEvents,
              }) => {
                if (newTasks.length > 0) {
                  setTasks((prev) => {
                    const existingIds = new Set(prev.map((t) => t.id));
                    const deduped = newTasks.filter((t) => !existingIds.has(t.id));
                    return [...deduped, ...prev];
                  });
                  setEventsByTask((prev) => mergeAllTaskEvents(prev, newEvents));
                  setOverviewOpen(false);
                  setActiveArenaGroupId(null);
                  setSelectedTaskId(newTasks[0].id);
                }
                setExpandAllSignal((v) => v + 1);
                void loadAll();
                setToast(
                  isZh
                    ? `已导入 ${importedCount} 条历史 Session${skippedCount > 0 ? `（跳过 ${skippedCount} 条已存在）` : ""}`
                    : `Imported ${importedCount} sessions`,
                );
              }}
              getHarnessLabel={getHarnessLabel}
              isZh={isZh}
            />
          </Suspense>
        )}

        {handoffOpen && (
          <Suspense fallback={null}>
            <LazyHandoffDialog
              open={handoffOpen}
              task={selectedTask}
              harnesses={harnesses}
              locale={locale}
              onClose={() => setHandoffOpen(false)}
              onCommitted={({ mode, toHarnessId, targetTask, targetEvents, autoRun }) => {
                setOverviewOpen(false);
                setActiveArenaGroupId(null);
                if (mode === "fork" && targetTask) {
                  setTasks((prev) => [targetTask, ...prev.filter((t) => t.id !== targetTask.id)]);
                  if (targetEvents) {
                    setEventsByTask((prev) => ({
                      ...prev,
                      [targetTask.id]: mergeTaskEvents(prev[targetTask.id], targetEvents),
                    }));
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
          </Suspense>
        )}

        {forkOpen && (
          <Suspense fallback={null}>
            <LazyForkCompareDialog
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
                setForkGroups((prev) => [group, ...prev.filter((g) => g.id !== group.id)]);
                setTasks((prev) => [
                  leftTask,
                  rightTask,
                  ...prev.filter((t) => t.id !== leftTask.id && t.id !== rightTask.id),
                ]);
                setOverviewOpen(false);
                setArenaStageSide("A");
                setActiveArenaGroupId(group.id);
                setForkOpen(false);
                setForkFocusGroupId(undefined);
                setExpandAllSignal((v) => v + 1);
                setToast(
                  isZh
                    ? "已进入双栏分叉对比竞技场，A / B 分支并行执行中"
                    : "Entered Fork Arena — Branches A & B running in parallel",
                );
              }}
              onOpenArena={(gid) => {
                handleOpenForkGroup(gid);
                setForkOpen(false);
                setForkFocusGroupId(undefined);
              }}
              onSelectTask={handleSelectTask}
              getHarnessLabel={getHarnessLabel}
              isZh={isZh}
            />
          </Suspense>
        )}

        {modelSettingsOpen && (
          <Suspense fallback={null}>
            <LazyModelSettingsDialog
              open={modelSettingsOpen}
              harnesses={harnesses}
              harnessModels={harnessModels}
              refreshing={scanningHarnesses}
              onRefreshModels={handleRefreshHarnesses}
              onClose={() => setModelSettingsOpen(false)}
              onSave={handleSaveModels}
              isZh={isZh}
            />
          </Suspense>
        )}

        <QuotaPopover
          anchorEl={quotaAnchor}
          onClose={() => setQuotaAnchor(null)}
          harnesses={harnesses}
          quotas={quotas}
          refreshingAll={refreshingQuotas}
          refreshingHarnessId={refreshingQuotaHarnessId}
          onRefreshAll={() => void fetchQuotas(true)}
          onRefreshOne={(id) => void fetchQuotas(true, id)}
          isZh={isZh}
        />

        {guideOpen && (
          <Suspense fallback={null}>
            <LazyGuideDialog
              open={guideOpen}
              onClose={() => setGuideOpen(false)}
              onOpenShortcuts={() => setShortcutsOpen(true)}
              isZh={isZh}
            />
          </Suspense>
        )}

        {shortcutsOpen && (
          <Suspense fallback={null}>
            <LazyShortcutsDialog
              open={shortcutsOpen}
              onClose={() => setShortcutsOpen(false)}
              isZh={isZh}
            />
          </Suspense>
        )}

        <Menu
          anchorEl={exportMenuAnchor}
          open={Boolean(exportMenuAnchor)}
          onClose={() => setExportMenuAnchor(null)}
          slotProps={{ paper: { sx: { borderRadius: "13px", mt: 0.5, minWidth: 230 } } }}
        >
          <MenuItem onClick={handleExportSessionMarkdown}>
            <Stack direction="row" spacing={1.25} alignItems="center">
              <FileDownloadOutlinedIcon sx={{ fontSize: 17, color: "primary.main" }} />
              <Typography variant="body2" fontSize={13}>
                {isZh ? "下载 .md 文件" : "Download .md file"}
              </Typography>
            </Stack>
          </MenuItem>
          <MenuItem onClick={() => void handleCopySessionMarkdown()}>
            <Stack direction="row" spacing={1.25} alignItems="center">
              <ContentCopyRoundedIcon sx={{ fontSize: 16, color: "text.secondary" }} />
              <Typography variant="body2" fontSize={13}>
                {isZh ? "复制全文 Markdown" : "Copy full Markdown"}
              </Typography>
            </Stack>
          </MenuItem>
          <Divider sx={{ my: 0.5 }} />
          <MenuItem onClick={() => void handleExportSessionJson()}>
            <Stack direction="row" spacing={1.25} alignItems="center">
              <DataObjectRoundedIcon sx={{ fontSize: 17, color: "primary.main" }} />
              <Typography variant="body2" fontSize={13}>
                {isZh ? "下载完整 JSON 归档 (.json)" : "Download JSON Archive (.json)"}
              </Typography>
            </Stack>
          </MenuItem>
        </Menu>

        {commandPaletteOpen && (
          <Suspense fallback={null}>
            <LazyCommandPaletteDialog
              open={commandPaletteOpen}
              onClose={() => setCommandPaletteOpen(false)}
              tasks={tasks}
              forkGroups={forkGroups}
              activeArenaGroupId={activeArenaGroup?.id ?? null}
              selectedTask={overviewOpen ? selectedTask : activeArenaGroup ? stageTask : selectedTask}
              taskStatusMap={taskStatusMap}
              latestTimestampByTask={latestTimestampByTask}
              harnesses={harnesses}
              hasConversation={paletteHasConversation}
              stageOpen={stageOpen}
              themeMode={themeMode}
              isZh={isZh}
              getHarnessLabel={getHarnessLabel}
              onSelectTask={handleSelectTask}
              onTogglePinTask={(id) => void handleTogglePinTask(id)}
              onNewTask={() => {
                setNewTaskPreset({
                  harnessId: selectedTask?.activeHarnessId,
                  repoPath: selectedTask?.repoPath || workspaceRoot,
                });
                setNewTaskOpen(true);
              }}
              onImportSessions={() => setImportOpen(true)}
              onOpenHandoff={() => setHandoffOpen(true)}
              onOpenFork={() => setForkOpen(true)}
              onOpenForkGroup={handleOpenForkGroup}
              onExitArena={handleExitArena}
              onSwitchHarness={(id) => void handleSwitchHarness(id)}
              onOpenModelSettings={() => setModelSettingsOpen(true)}
              onRefreshQuotas={() => void fetchQuotas(true)}
              onOpenChatSearch={() => {
                const currArena = activeArenaGroupRef.current;
                const targetId = currArena
                  ? (stageTask?.id || currArena.winnerTaskId || currArena.leftTaskId)
                  : selectedTask?.id;
                setStageSize((curr) => (curr === "fullscreen" ? "side" : curr));
                setOverviewOpen(false);
                setActiveArenaGroupId(null);
                if (targetId && targetId !== selectedTaskIdRef.current) {
                  pendingSearchJumpRef.current = { taskId: targetId, query: "" };
                  setSelectedTaskId(targetId);
                } else {
                  setChatSearchOpen(true);
                  setChatSearchFocusSignal((v) => v + 1);
                }
              }}
              onExportMarkdown={handleExportSessionMarkdown}
              onCopyMarkdown={() => void handleCopySessionMarkdown()}
              onExportJson={() => void handleExportSessionJson()}
              promptTemplates={promptTemplates}
              onApplyPromptTemplate={handleApplyPromptTemplateFromPalette}
              onToggleStage={() => {
                if (stageOpen && stageSize === "fullscreen") {
                  setStageSize("side");
                } else {
                  setStageOpen((v) => !v);
                }
              }}
              onOpenStageTab={(tab, wide) => {
                setStageOpen(true);
                setStageTab(tab);
                if (wide) {
                  handleStageSizeChange("wide");
                }
              }}
              onToggleTheme={() => setThemeMode((v) => (v === "light" ? "dark" : "light"))}
              onToggleLocale={() => setLocale((v) => (v === "zh" ? "en" : "zh"))}
              onOpenGuide={() => setGuideOpen(true)}
              onOpenShortcuts={() => setShortcutsOpen(true)}
              onOpenOverview={handleOpenOverview}
              focusSignal={commandPaletteFocusSignal}
              onJumpToSearchHit={handleJumpToSearchHit}
            />
          </Suspense>
        )}

        {inspectorState && (
          <PanelErrorBoundary
            variant="drawer"
            panelNameZh="子 Agent 透视抽屉"
            panelNameEn="Subagent Inspector"
            isZh={isZh}
            resetKey={`${inspectorState.taskId}::${inspectorState.subagentId}`}
            onClose={() => setInspectorState(null)}
          >
            <Suspense fallback={null}>
              <LazySubagentInspectorDrawer
                open={Boolean(inspectorState)}
                taskId={inspectorState.taskId}
                parentTaskTitle={
                  tasks.find((t) => t.id === inspectorState.taskId)?.title
                }
                subagentId={inspectorState.subagentId}
                subagents={subagentsByTask[inspectorState.taskId] ?? EMPTY_SUBAGENTS}
                harnessModels={harnessModels}
                wsConnected={wsConnected}
                sendWs={sendWs}
                getCachedSubagentSync={getCachedSubagentSync}
                subscribeSubagentSync={subscribeSubagentSync}
                onSelectSubagent={(nextSubId) =>
                  setInspectorState((prev) =>
                    prev ? { ...prev, subagentId: nextSubId } : null,
                  )
                }
                onSelectTask={handleSelectTask}
                onClose={() => setInspectorState(null)}
                onCopy={(text) => void copyText(text)}
                getHarnessLabel={getHarnessLabel}
                isZh={isZh}
              />
            </Suspense>
          </PanelErrorBoundary>
        )}

        <Snackbar
          open={Boolean(toast)}
          autoHideDuration={2600}
          onClose={(_, reason) => {
            if (reason === "clickaway") return;
            setToast(null);
          }}
          anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
          sx={{ mb: 1.5, mr: 1.5 }}
        >
          <Paper
            elevation={0}
            sx={{
              px: 2,
              py: 1.1,
              borderRadius: "12px",
              border: "1px solid",
              borderColor: "divider",
              bgcolor: (t) =>
                t.palette.mode === "dark" ? "rgba(28, 32, 40, 0.96)" : "rgba(255, 255, 255, 0.96)",
              color: "text.primary",
              backdropFilter: "blur(12px)",
              boxShadow: (t) =>
                t.palette.mode === "dark"
                  ? "0 12px 32px rgba(0, 0, 0, 0.55)"
                  : "0 10px 28px rgba(15, 23, 42, 0.12)",
              display: "flex",
              alignItems: "center",
              gap: 1,
              maxWidth: 380,
            }}
          >
            <Box
              sx={{
                width: 7,
                height: 7,
                borderRadius: "50%",
                bgcolor: "primary.main",
                flexShrink: 0,
              }}
            />
            <Typography variant="body2" sx={{ fontSize: 13, fontWeight: 500 }}>
              {toast}
            </Typography>
          </Paper>
        </Snackbar>
      </Box>
      </FileLinkContext.Provider>
    </ThemeProvider>
  );
}
