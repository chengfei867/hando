import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Avatar,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Collapse,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  IconButton,
  InputBase,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import ChatBubbleOutlineRoundedIcon from "@mui/icons-material/ChatBubbleOutlineRounded";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded";
import DeleteSweepOutlinedIcon from "@mui/icons-material/DeleteSweepOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import CallSplitRoundedIcon from "@mui/icons-material/CallSplitRounded";
import EmojiEventsRoundedIcon from "@mui/icons-material/EmojiEventsRounded";
import TuneRoundedIcon from "@mui/icons-material/TuneRounded";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import PushPinRoundedIcon from "@mui/icons-material/PushPinRounded";
import PushPinOutlinedIcon from "@mui/icons-material/PushPinOutlined";
import ArrowUpwardRoundedIcon from "@mui/icons-material/ArrowUpwardRounded";
import type {
  ForkCompareGroup,
  HarnessDetectionResult,
  HarnessId,
  HarnessModelConfig,
  HarnessQuotaSnapshot,
  TaskWorkspace,
} from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";
import { localizeQuotaSnapshot } from "../i18n.js";
import { isImeComposing } from "../utils/keyboardHelpers.js";
import { sortWorkspaceTasks } from "../utils/workspaceFileHelpers.js";

export type EffectiveTaskStatus = "running" | "unread_completed" | "failed" | "idle";

interface AgentWorkspaceTreeProps {
  harnesses: HarnessDetectionResult[];
  harnessModels: HarnessModelConfig;
  quotas?: Record<string, HarnessQuotaSnapshot>;
  tasks: TaskWorkspace[];
  taskStatusMap?: Record<string, EffectiveTaskStatus>;
  latestTimestampByTask?: Record<string, string>;
  forkGroups: ForkCompareGroup[];
  activeArenaGroupId?: string | null;
  selectedTaskId: string;
  scanningHarnesses: boolean;
  expandAllSignal: number;
  onSelectTask: (taskId: string) => void;
  onTogglePinTask?: (taskId: string) => void | Promise<void>;
  onRenameTask: (taskId: string, title: string) => void | Promise<void>;
  onDeleteTask: (taskId: string) => void;
  onBatchDeleteTasks: (taskIds: string[]) => void | Promise<void>;
  onNewTaskForWorkspace: (harnessId: HarnessId, repoPath?: string) => void;
  onOpenForkGroup: (groupId: string) => void;
  onOpenModelSettings: () => void;
  onOpenQuotas?: (anchor: HTMLElement) => void;
  onRefreshHarnesses: () => void;
  upgradingHarnessIds?: Record<string, boolean>;
  onUpgradeHarness?: (harnessId: HarnessId) => void | Promise<void>;
  isZh: boolean;
}

function workspaceDisplayName(repoPath: string): string {
  const trimmed = repoPath.replace(/\/+$/, "");
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || trimmed;
}

function formatSessionDateShort(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const md = `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  if (d.getFullYear() !== now.getFullYear()) {
    return `${String(d.getFullYear()).slice(2)}-${md}`;
  }
  return md;
}

function formatFullDateTime(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export const AgentWorkspaceTree = memo(function AgentWorkspaceTree({
  harnesses,
  harnessModels,
  quotas,
  tasks,
  taskStatusMap,
  latestTimestampByTask,
  forkGroups,
  activeArenaGroupId,
  selectedTaskId,
  scanningHarnesses,
  expandAllSignal,
  onSelectTask,
  onTogglePinTask,
  onRenameTask,
  onDeleteTask,
  onBatchDeleteTasks,
  onNewTaskForWorkspace,
  onOpenForkGroup,
  onOpenModelSettings,
  onOpenQuotas,
  onRefreshHarnesses,
  upgradingHarnessIds,
  onUpgradeHarness,
  isZh,
}: AgentWorkspaceTreeProps) {
  const [filterText, setFilterText] = useState("");
  const [expandedAgents, setExpandedAgents] = useState<Record<string, boolean>>({});
  const [expandedWorkspaces, setExpandedWorkspaces] = useState<Record<string, boolean>>({});
  const [harnessesPanelOpen, setHarnessesPanelOpen] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const cancelRenameRef = useRef(false);

  // Batch clean-up mode state
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmClear, setConfirmClear] = useState<{
    title: string;
    description: string;
    taskIds: string[];
  } | null>(null);
  const [deletingBatch, setDeletingBatch] = useState(false);

  // Prune stale IDs if tasks change
  useEffect(() => {
    if (selectedIds.size === 0) return;
    const valid = new Set(tasks.map((t) => t.id));
    setSelectedIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => valid.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [tasks, selectedIds.size]);

  function startRenaming(task: TaskWorkspace) {
    cancelRenameRef.current = false;
    setEditingTaskId(task.id);
    setEditingTitle(task.title);
  }

  function commitRename(task: TaskWorkspace) {
    if (cancelRenameRef.current) {
      cancelRenameRef.current = false;
      setEditingTaskId(null);
      return;
    }
    const trimmed = editingTitle.trim();
    setEditingTaskId(null);
    if (trimmed && trimmed !== task.title) {
      void onRenameTask(task.id, trimmed);
    }
  }

  // Only display installed harnesses (or harnesses that already own sessions)
  const visibleHarnesses = useMemo(() => {
    const ownedIds = new Set(tasks.map((t) => t.activeHarnessId));
    const filtered = harnesses.filter((h) => h.installed || ownedIds.has(h.id));
    return filtered.length > 0 ? filtered : harnesses.filter((h) => h.installed);
  }, [harnesses, tasks]);

  const lastHandledExpandAllRef = useRef(0);
  const lastAutoExpandedTaskKeyRef = useRef("");

  // Only expand all once when expandAllSignal actually increments (e.g. after import/fork),
  // NEVER re-expand all folders on subsequent `tasks` updates while conversations are running!
  useEffect(() => {
    if (expandAllSignal === 0 || expandAllSignal === lastHandledExpandAllRef.current) return;
    lastHandledExpandAllRef.current = expandAllSignal;
    const nextAgents: Record<string, boolean> = {};
    const nextWorkspaces: Record<string, boolean> = {};
    for (const h of visibleHarnesses) {
      nextAgents[h.id] = true;
    }
    for (const t of tasks) {
      nextAgents[t.activeHarnessId] = true;
      nextWorkspaces[`${t.activeHarnessId}::${t.repoPath}`] = true;
    }
    setExpandedAgents(nextAgents);
    setExpandedWorkspaces(nextWorkspaces);
  }, [expandAllSignal, visibleHarnesses, tasks]);

  // Only auto-expand the active session's own Agent & Workspace when switching sessions
  // (or when a session moves to a different harness/repo), preserving user collapse choices during runs.
  const activeTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId),
    [tasks, selectedTaskId],
  );
  const activeTaskLocationKey = activeTask
    ? `${activeTask.id}::${activeTask.activeHarnessId}::${activeTask.repoPath}`
    : "";

  useEffect(() => {
    if (!activeTask || !activeTaskLocationKey) return;
    if (activeTaskLocationKey === lastAutoExpandedTaskKeyRef.current) return;
    lastAutoExpandedTaskKeyRef.current = activeTaskLocationKey;

    const wsKey = `${activeTask.activeHarnessId}::${activeTask.repoPath}`;
    setExpandedAgents((prev) =>
      prev[activeTask.activeHarnessId] ? prev : { ...prev, [activeTask.activeHarnessId]: true },
    );
    setExpandedWorkspaces((prev) => (prev[wsKey] ? prev : { ...prev, [wsKey]: true }));
  }, [activeTask, activeTaskLocationKey]);

  const query = filterText.trim().toLowerCase();

  const groupedByAgent = useMemo(() => {
    const map = new Map<HarnessId, Map<string, TaskWorkspace[]>>();
    for (const h of visibleHarnesses) {
      map.set(h.id, new Map());
    }

    for (const task of tasks) {
      if (query) {
        const hay = `${task.title} ${task.repoPath} ${task.branch ?? ""}`.toLowerCase();
        if (!hay.includes(query)) continue;
      }
      if (!map.has(task.activeHarnessId)) {
        map.set(task.activeHarnessId, new Map());
      }
      const wsMap = map.get(task.activeHarnessId)!;
      if (!wsMap.has(task.repoPath)) {
        wsMap.set(task.repoPath, []);
      }
      wsMap.get(task.repoPath)!.push(task);
    }

    for (const wsMap of map.values()) {
      for (const [repoPath, list] of wsMap.entries()) {
        if (list.length > 1) {
          wsMap.set(repoPath, sortWorkspaceTasks(list));
        }
      }
    }

    return map;
  }, [visibleHarnesses, tasks, query]);

  const visibleTaskIds = useMemo(() => {
    const ids: string[] = [];
    for (const wsMap of groupedByAgent.values()) {
      for (const list of wsMap.values()) {
        for (const t of list) ids.push(t.id);
      }
    }
    return ids;
  }, [groupedByAgent]);

  function toggleAgent(id: HarnessId) {
    setExpandedAgents((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function toggleWorkspace(wsKey: string) {
    setExpandedWorkspaces((prev) => ({ ...prev, [wsKey]: !(prev[wsKey] ?? true) }));
  }

  function toggleSelectTask(taskId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  }

  function toggleSelectMany(ids: string[]) {
    if (ids.length === 0) return;
    setSelectedIds((prev) => {
      const allSelected = ids.every((id) => prev.has(id));
      const next = new Set(prev);
      if (allSelected) {
        for (const id of ids) next.delete(id);
      } else {
        for (const id of ids) next.add(id);
      }
      return next;
    });
  }

  async function executeConfirmedClear() {
    if (!confirmClear || confirmClear.taskIds.length === 0) return;
    setDeletingBatch(true);
    try {
      await onBatchDeleteTasks(confirmClear.taskIds);
      setSelectedIds(new Set());
      setConfirmClear(null);
      if (batchMode && confirmClear.taskIds.length >= visibleTaskIds.length) {
        setBatchMode(false);
      }
    } finally {
      setDeletingBatch(false);
    }
  }

  const allVisibleSelected =
    visibleTaskIds.length > 0 && visibleTaskIds.every((id) => selectedIds.has(id));
  const someVisibleSelected =
    !allVisibleSelected && visibleTaskIds.some((id) => selectedIds.has(id));

  return (
    <Box sx={{ flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        sx={{ px: 1, mb: 0.75 }}
      >
        <Typography variant="caption" color="text.secondary" fontWeight={600} fontSize={11.5}>
          {isZh ? "Agent 与工作区目录" : "Agents & Workspaces"}
        </Typography>
        <Stack direction="row" spacing={0.25} alignItems="center">
          {tasks.length > 0 && (
            <Tooltip
              title={
                batchMode
                  ? isZh
                    ? "退出批量清理"
                    : "Exit batch manage"
                  : isZh
                    ? "批量清理会话或目录"
                    : "Batch clear sessions or folders"
              }
            >
              <IconButton
                size="small"
                color={batchMode ? "primary" : "default"}
                onClick={() => {
                  setBatchMode((v) => {
                    if (v) setSelectedIds(new Set());
                    return !v;
                  });
                }}
              >
                <DeleteSweepOutlinedIcon sx={{ fontSize: 16 }} />
              </IconButton>
            </Tooltip>
          )}
          <Tooltip title={isZh ? "重新探测本机 Harness" : "Rescan local harnesses"}>
            <span>
              <IconButton size="small" disabled={scanningHarnesses} onClick={onRefreshHarnesses}>
                <RefreshRoundedIcon sx={{ fontSize: 15 }} />
              </IconButton>
            </span>
          </Tooltip>
        </Stack>
      </Stack>

      {/* Batch Management Toolbar */}
      <Collapse in={batchMode} timeout={160} unmountOnExit>
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          spacing={0.5}
          sx={{
            px: 1,
            py: 0.55,
            mb: 1,
            borderRadius: "10px",
            border: "1px solid",
            borderColor: (t) =>
              t.palette.mode === "dark" ? "rgba(138,180,248,0.3)" : "rgba(26,115,232,0.22)",
            bgcolor: (t) =>
              t.palette.mode === "dark" ? "rgba(138,180,248,0.08)" : "#F2F7FF",
          }}
        >
          <Stack
            direction="row"
            alignItems="center"
            spacing={0.35}
            onClick={() => toggleSelectMany(visibleTaskIds)}
            sx={{ cursor: "pointer", userSelect: "none" }}
          >
            <Checkbox
              size="small"
              checked={allVisibleSelected}
              indeterminate={someVisibleSelected}
              sx={{ p: 0.25 }}
            />
            <Typography variant="caption" fontSize={11.5} fontWeight={500}>
              {isZh ? `全选 (${selectedIds.size})` : `All (${selectedIds.size})`}
            </Typography>
          </Stack>

          <Stack direction="row" spacing={0.5} alignItems="center">
            <Button
              size="small"
              color="error"
              variant="contained"
              disableElevation
              disabled={selectedIds.size === 0}
              onClick={() => {
                const ids = Array.from(selectedIds);
                setConfirmClear({
                  title: isZh ? "确认批量清理会话" : "Delete selected sessions",
                  description: isZh
                    ? `即将删除选中的 ${ids.length} 条会话记录（不会删除你本地磁盘上的源码或原 CLI 记录）。确定继续吗？`
                    : `Delete ${ids.length} selected session(s) from Hando? Local source files remain untouched.`,
                  taskIds: ids,
                });
              }}
              sx={{
                minWidth: 0,
                px: 1,
                py: 0.15,
                height: 24,
                fontSize: 11,
                borderRadius: "7px",
              }}
            >
              {isZh ? "删除" : "Delete"}
            </Button>
            <Button
              size="small"
              color="inherit"
              onClick={() => {
                setBatchMode(false);
                setSelectedIds(new Set());
              }}
              sx={{ minWidth: 0, px: 0.75, py: 0.15, height: 24, fontSize: 11 }}
            >
              {isZh ? "取消" : "Done"}
            </Button>
          </Stack>
        </Stack>
      </Collapse>

      {tasks.length > 4 && (
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 0.75,
            px: 1.25,
            py: 0.35,
            mb: 1,
            borderRadius: "10px",
            bgcolor: "action.hover",
          }}
        >
          <SearchRoundedIcon sx={{ fontSize: 15, color: "text.secondary" }} />
          <InputBase
            fullWidth
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder={isZh ? "筛选工作区或 Session…" : "Filter workspaces or sessions…"}
            sx={{ fontSize: 12 }}
          />
        </Box>
      )}

      {/* Main Scrollable Tree Area */}
      <Box sx={{ flex: 1, minHeight: 0, overflowY: "auto", pr: 0.25 }}>
        <Stack spacing={0.45}>
          {visibleHarnesses.map((h) => {
            const acc = HARNESS_ACCENTS[h.id] ?? HARNESS_ACCENTS.custom;
            const wsMap = groupedByAgent.get(h.id) ?? new Map<string, TaskWorkspace[]>();
            const agentTaskIds = Array.from(wsMap.values()).flatMap((list) =>
              list.map((t) => t.id),
            );
            const totalSessions = agentTaskIds.length;
            const isOpen = query ? totalSessions > 0 : Boolean(expandedAgents[h.id]);
            const allAgentSelected =
              totalSessions > 0 && agentTaskIds.every((id) => selectedIds.has(id));
            const someAgentSelected =
              !allAgentSelected && agentTaskIds.some((id) => selectedIds.has(id));

            return (
              <Box key={h.id}>
                {/* Level 1: Installed Agent Harness */}
                <Stack
                  direction="row"
                  alignItems="center"
                  spacing={0.75}
                  onClick={() => toggleAgent(h.id)}
                  sx={{
                    px: 0.75,
                    py: 0.7,
                    borderRadius: "10px",
                    cursor: "pointer",
                    userSelect: "none",
                    transition: "background 150ms",
                    "&:hover": { bgcolor: "action.hover" },
                    "& .agent-hover-btn": { opacity: 0, transition: "opacity 150ms" },
                    "&:hover .agent-hover-btn": { opacity: 0.85 },
                  }}
                >
                  {batchMode && totalSessions > 0 ? (
                    <Checkbox
                      size="small"
                      checked={allAgentSelected}
                      indeterminate={someAgentSelected}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleSelectMany(agentTaskIds);
                      }}
                      sx={{ p: 0.15 }}
                    />
                  ) : (
                    <ChevronRightRoundedIcon
                      sx={{
                        fontSize: 17,
                        color: "text.secondary",
                        transform: isOpen ? "rotate(90deg)" : "none",
                        transition: "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                      }}
                    />
                  )}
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
                  <Typography
                    variant="body2"
                    fontWeight={600}
                    fontSize={13}
                    noWrap
                    sx={{ flex: 1 }}
                  >
                    {h.descriptor.displayName}
                  </Typography>

                  {totalSessions > 0 && (
                    <Typography variant="caption" color="text.secondary" fontSize={11}>
                      {totalSessions}
                    </Typography>
                  )}

                  {!batchMode && (
                    <>
                      {totalSessions > 0 && (
                        <Tooltip
                          title={
                            isZh
                              ? `清空 ${h.descriptor.displayName} 下全部 ${totalSessions} 条会话`
                              : `Clear all ${totalSessions} sessions`
                          }
                        >
                          <IconButton
                            className="agent-hover-btn"
                            size="small"
                            sx={{ p: 0.2 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmClear({
                                title: isZh
                                  ? `清空 ${h.descriptor.displayName} 会话`
                                  : `Clear ${h.descriptor.displayName} sessions`,
                                description: isZh
                                  ? `确定删除 ${h.descriptor.displayName} 下的全部 ${totalSessions} 条会话记录吗？（不影响磁盘源码与原 CLI 记录）`
                                  : `Delete all ${totalSessions} sessions under ${h.descriptor.displayName}?`,
                                taskIds: agentTaskIds,
                              });
                            }}
                          >
                            <DeleteOutlineRoundedIcon sx={{ fontSize: 14.5 }} />
                          </IconButton>
                        </Tooltip>
                      )}
                      <Tooltip
                        title={
                          isZh
                            ? `在 ${h.descriptor.displayName} 下直接新建会话（免弹窗）`
                            : `New ${h.descriptor.displayName} session`
                        }
                      >
                        <IconButton
                          className="agent-hover-btn"
                          size="small"
                          sx={{ p: 0.2 }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onNewTaskForWorkspace(h.id);
                          }}
                        >
                          <AddRoundedIcon sx={{ fontSize: 15 }} />
                        </IconButton>
                      </Tooltip>
                    </>
                  )}
                </Stack>

                {/* Level 2: Workspaces under this Agent */}
                <Collapse in={isOpen} timeout={180} unmountOnExit>
                  <Stack spacing={0.35} sx={{ pl: 2, pt: 0.25, pb: 0.5 }}>
                    {wsMap.size === 0 ? (
                      <Typography
                        variant="caption"
                        color="text.disabled"
                        onClick={() => onNewTaskForWorkspace(h.id)}
                        sx={{
                          pl: 1.5,
                          py: 0.45,
                          fontSize: 11.5,
                          cursor: "pointer",
                          borderRadius: "6px",
                          "&:hover": { color: "primary.main", bgcolor: "action.hover" },
                        }}
                      >
                        {isZh ? "暂无会话，点击直接新建" : "No sessions yet — click to start"}
                      </Typography>
                    ) : (
                      Array.from(wsMap.entries()).map(([repoPath, sessionList]) => {
                        const wsKey = `${h.id}::${repoPath}`;
                        const wsOpen = expandedWorkspaces[wsKey] ?? true;
                        const wsIds = sessionList.map((t) => t.id);
                        const allWsSelected =
                          wsIds.length > 0 && wsIds.every((id) => selectedIds.has(id));
                        const someWsSelected =
                          !allWsSelected && wsIds.some((id) => selectedIds.has(id));

                        return (
                          <Box key={wsKey}>
                            <Tooltip placement="right" title={repoPath}>
                              <Stack
                                direction="row"
                                alignItems="center"
                                spacing={0.6}
                                onClick={() => toggleWorkspace(wsKey)}
                                sx={{
                                  px: 0.75,
                                  py: 0.5,
                                  borderRadius: "8px",
                                  cursor: "pointer",
                                  userSelect: "none",
                                  "&:hover": { bgcolor: "action.hover" },
                                  "& .ws-hover-btn": { opacity: 0, transition: "opacity 150ms" },
                                  "&:hover .ws-hover-btn": { opacity: 0.85 },
                                }}
                              >
                                {batchMode ? (
                                  <Checkbox
                                    size="small"
                                    checked={allWsSelected}
                                    indeterminate={someWsSelected}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleSelectMany(wsIds);
                                    }}
                                    sx={{ p: 0.1 }}
                                  />
                                ) : (
                                  <ChevronRightRoundedIcon
                                    sx={{
                                      fontSize: 15,
                                      color: "text.disabled",
                                      transform: wsOpen ? "rotate(90deg)" : "none",
                                      transition: "transform 160ms ease",
                                    }}
                                  />
                                )}
                                <FolderOutlinedIcon sx={{ fontSize: 14, color: "text.secondary" }} />
                                <Typography
                                  variant="caption"
                                  fontWeight={600}
                                  color="text.secondary"
                                  noWrap
                                  sx={{ flex: 1, fontSize: 12 }}
                                >
                                  {workspaceDisplayName(repoPath)}
                                </Typography>
                                <Typography variant="caption" color="text.disabled" fontSize={10.5}>
                                  {sessionList.length}
                                </Typography>
                                {!batchMode && (
                                  <>
                                    <Tooltip
                                      title={
                                        isZh
                                          ? `清空目录「${workspaceDisplayName(repoPath)}」下全部 ${sessionList.length} 条会话`
                                          : `Clear folder (${sessionList.length} sessions)`
                                      }
                                    >
                                      <IconButton
                                        className="ws-hover-btn"
                                        size="small"
                                        sx={{ p: 0.15 }}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setConfirmClear({
                                            title: isZh
                                              ? `清空目录「${workspaceDisplayName(repoPath)}」`
                                              : `Clear folder "${workspaceDisplayName(repoPath)}"`,
                                            description: isZh
                                              ? `确定删除 ${h.descriptor.displayName} / ${workspaceDisplayName(repoPath)} 下的全部 ${sessionList.length} 条会话吗？（不会删除本地代码目录）`
                                              : `Delete all ${sessionList.length} sessions in this workspace folder? Local files remain untouched.`,
                                            taskIds: wsIds,
                                          });
                                        }}
                                      >
                                        <DeleteOutlineRoundedIcon sx={{ fontSize: 13.5 }} />
                                      </IconButton>
                                    </Tooltip>
                                    <Tooltip
                                      title={
                                        isZh
                                          ? `在「${workspaceDisplayName(repoPath)}」目录下直接新建会话`
                                          : `New session in ${workspaceDisplayName(repoPath)}`
                                      }
                                    >
                                      <IconButton
                                        className="ws-hover-btn"
                                        size="small"
                                        sx={{ p: 0.15 }}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onNewTaskForWorkspace(h.id, repoPath);
                                        }}
                                      >
                                        <AddRoundedIcon sx={{ fontSize: 14 }} />
                                      </IconButton>
                                    </Tooltip>
                                  </>
                                )}
                              </Stack>
                            </Tooltip>

                            {/* Level 3: Sessions inside this Workspace */}
                            <Collapse in={wsOpen} timeout={160} unmountOnExit>
                              <Stack spacing={0.25} sx={{ pl: 2, pt: 0.2 }}>
                                {sessionList.map((task) => {
                                  const selected = task.id === selectedTaskId;
                                  const isEditing = editingTaskId === task.id;
                                  const isChecked = selectedIds.has(task.id);
                                  const latestTs = latestTimestampByTask?.[task.id] || task.updatedAt;
                                  const shortDate = formatSessionDateShort(latestTs);
                                  const fullDateTitle = formatFullDateTime(latestTs);

                                  return (
                                    <Stack
                                      key={task.id}
                                      direction="row"
                                      alignItems="center"
                                      spacing={0.7}
                                      onClick={() => {
                                        if (batchMode) {
                                          toggleSelectTask(task.id);
                                        } else if (!isEditing) {
                                          onSelectTask(task.id);
                                        }
                                      }}
                                      onDoubleClick={(e) => {
                                        if (batchMode) return;
                                        e.stopPropagation();
                                        startRenaming(task);
                                      }}
                                      sx={{
                                        px: 0.9,
                                        py: 0.55,
                                        borderRadius: "9px",
                                        cursor: isEditing ? "default" : "pointer",
                                        bgcolor:
                                          batchMode && isChecked
                                            ? (t) =>
                                                t.palette.mode === "dark"
                                                  ? "rgba(244,67,54,0.12)"
                                                  : "rgba(217,48,37,0.07)"
                                            : selected && !batchMode
                                              ? (t) =>
                                                  t.palette.mode === "dark"
                                                    ? "rgba(138,180,248,0.14)"
                                                    : "rgba(26,115,232,0.10)"
                                              : "transparent",
                                        color:
                                          selected && !batchMode ? "primary.main" : "text.primary",
                                        transition: "all 150ms",
                                        "&:hover": {
                                          bgcolor:
                                            selected && !batchMode
                                              ? (t) =>
                                                  t.palette.mode === "dark"
                                                    ? "rgba(138,180,248,0.18)"
                                                    : "rgba(26,115,232,0.14)"
                                              : "action.hover",
                                        },
                                        "& .sess-action": {
                                          display: "none",
                                        },
                                        "&:hover .sess-action": {
                                          display: "inline-flex",
                                        },
                                        "&:hover .sess-date": {
                                          display: "none",
                                        },
                                        "&:hover .sess-pin-static": {
                                          display: "none",
                                        },
                                      }}
                                    >
                                      {batchMode ? (
                                        <Checkbox
                                          size="small"
                                          checked={isChecked}
                                          sx={{ p: 0.1 }}
                                        />
                                      ) : (
                                        (() => {
                                          const effStatus: EffectiveTaskStatus =
                                            taskStatusMap?.[task.id] ??
                                            (task.status === "running"
                                              ? "running"
                                              : task.status === "failed"
                                                ? "failed"
                                                : "idle");
                                          if (effStatus === "running") {
                                            return (
                                              <Tooltip title={isZh ? "对话进行中" : "Running"}>
                                                <Box
                                                  sx={{
                                                    display: "grid",
                                                    placeItems: "center",
                                                    width: 14,
                                                    flexShrink: 0,
                                                  }}
                                                >
                                                  <CircularProgress size={11} thickness={5} />
                                                </Box>
                                              </Tooltip>
                                            );
                                          }
                                          if (effStatus === "unread_completed") {
                                            return (
                                              <Tooltip
                                                title={
                                                  isZh
                                                    ? "对话已完成（点击查看后消除绿点）"
                                                    : "Completed (click to view)"
                                                }
                                              >
                                                <Box
                                                  sx={{
                                                    width: 7,
                                                    height: 7,
                                                    mx: "3.5px",
                                                    borderRadius: "50%",
                                                    bgcolor: "success.main",
                                                    boxShadow:
                                                      "0 0 0 2.5px rgba(30, 142, 62, 0.22)",
                                                    flexShrink: 0,
                                                  }}
                                                />
                                              </Tooltip>
                                            );
                                          }
                                          if (effStatus === "failed") {
                                            return (
                                              <Tooltip title={isZh ? "执行异常" : "Failed"}>
                                                <Box
                                                  sx={{
                                                    width: 7,
                                                    height: 7,
                                                    mx: "3.5px",
                                                    borderRadius: "50%",
                                                    bgcolor: "error.main",
                                                    flexShrink: 0,
                                                  }}
                                                />
                                              </Tooltip>
                                            );
                                          }
                                          if (task.forkGroupId) {
                                            return (
                                              <CallSplitRoundedIcon
                                                sx={{
                                                  fontSize: 13,
                                                  color: selected
                                                    ? "primary.main"
                                                    : "secondary.main",
                                                  flexShrink: 0,
                                                }}
                                              />
                                            );
                                          }
                                          return (
                                            <ChatBubbleOutlineRoundedIcon
                                              sx={{
                                                fontSize: 13,
                                                color: selected ? "primary.main" : "text.disabled",
                                                flexShrink: 0,
                                              }}
                                            />
                                          );
                                        })()
                                      )}

                                      {isEditing ? (
                                        <Stack
                                          direction="row"
                                          alignItems="center"
                                          spacing={0.25}
                                          sx={{ flex: 1, minWidth: 0 }}
                                          onClick={(e) => e.stopPropagation()}
                                        >
                                          <InputBase
                                            autoFocus
                                            fullWidth
                                            value={editingTitle}
                                            onChange={(e) => setEditingTitle(e.target.value)}
                                            onBlur={() => commitRename(task)}
                                            onKeyDown={(e) => {
                                              if (isImeComposing(e)) return;
                                              if (e.key === "Enter") {
                                                e.preventDefault();
                                                commitRename(task);
                                              } else if (e.key === "Escape") {
                                                e.preventDefault();
                                                cancelRenameRef.current = true;
                                                setEditingTaskId(null);
                                              }
                                            }}
                                            sx={{
                                              fontSize: 12.5,
                                              px: 0.65,
                                              py: 0.1,
                                              borderRadius: "6px",
                                              bgcolor: "background.paper",
                                              border: "1px solid",
                                              borderColor: "primary.main",
                                              color: "text.primary",
                                            }}
                                          />
                                          <IconButton
                                            size="small"
                                            color="primary"
                                            sx={{ p: 0.2 }}
                                            onMouseDown={(e) => e.preventDefault()}
                                            onClick={() => commitRename(task)}
                                          >
                                            <CheckRoundedIcon sx={{ fontSize: 14 }} />
                                          </IconButton>
                                        </Stack>
                                      ) : (
                                        <>
                                          <Tooltip
                                            placement="right"
                                            enterDelay={450}
                                            title={
                                              fullDateTitle
                                                ? `${task.title}\n${isZh ? "最近对话：" : "Last active: "}${fullDateTitle}`
                                                : task.title
                                            }
                                          >
                                            <Typography
                                              variant="body2"
                                              fontSize={12.5}
                                              fontWeight={selected && !batchMode ? 600 : 400}
                                              noWrap
                                              sx={{ flex: 1, minWidth: 0 }}
                                            >
                                              {task.title}
                                            </Typography>
                                          </Tooltip>

                                          {task.handoffOrigin?.mode === "fork" && (
                                            <Chip
                                              size="small"
                                              label="Fork"
                                              sx={{
                                                height: 17,
                                                fontSize: 10,
                                                flexShrink: 0,
                                                "& .MuiChip-label": { px: 0.6 },
                                              }}
                                            />
                                          )}

                                          {task.pinned && (
                                            <Tooltip title={isZh ? "已置顶会话" : "Pinned session"}>
                                              <Box
                                                component="span"
                                                className={
                                                  batchMode ? undefined : "sess-pin-static"
                                                }
                                                sx={{
                                                  display: "inline-flex",
                                                  alignItems: "center",
                                                  color: "primary.main",
                                                  opacity: 0.88,
                                                  flexShrink: 0,
                                                }}
                                              >
                                                <PushPinRoundedIcon
                                                  sx={{
                                                    fontSize: 12,
                                                    transform: "rotate(32deg)",
                                                  }}
                                                />
                                              </Box>
                                            </Tooltip>
                                          )}

                                          {shortDate && (
                                            <Typography
                                              className={batchMode ? undefined : "sess-date"}
                                              variant="caption"
                                              color="text.disabled"
                                              sx={{
                                                fontSize: 10.5,
                                                fontFamily: '"JetBrains Mono", monospace',
                                                flexShrink: 0,
                                              }}
                                            >
                                              {shortDate}
                                            </Typography>
                                          )}

                                          {!batchMode && (
                                            <>
                                              {onTogglePinTask && (
                                                <Tooltip
                                                  title={
                                                    task.pinned
                                                      ? isZh
                                                        ? "取消置顶"
                                                        : "Unpin session"
                                                      : isZh
                                                        ? "置顶会话"
                                                        : "Pin session"
                                                  }
                                                >
                                                  <IconButton
                                                    className="sess-action"
                                                    size="small"
                                                    sx={{
                                                      p: 0.15,
                                                      color: task.pinned
                                                        ? "primary.main"
                                                        : undefined,
                                                    }}
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      void onTogglePinTask(task.id);
                                                    }}
                                                  >
                                                    {task.pinned ? (
                                                      <PushPinRoundedIcon
                                                        sx={{
                                                          fontSize: 13.5,
                                                          transform: "rotate(32deg)",
                                                        }}
                                                      />
                                                    ) : (
                                                      <PushPinOutlinedIcon
                                                        sx={{
                                                          fontSize: 13.5,
                                                          transform: "rotate(32deg)",
                                                        }}
                                                      />
                                                    )}
                                                  </IconButton>
                                                </Tooltip>
                                              )}

                                              <Tooltip
                                                title={
                                                  isZh
                                                    ? "重命名会话（也可双击标题）"
                                                    : "Rename session"
                                                }
                                              >
                                                <IconButton
                                                  className="sess-action"
                                                  size="small"
                                                  sx={{ p: 0.15 }}
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    startRenaming(task);
                                                  }}
                                                >
                                                  <EditOutlinedIcon sx={{ fontSize: 13.5 }} />
                                                </IconButton>
                                              </Tooltip>

                                              <Tooltip title={isZh ? "删除会话" : "Delete session"}>
                                                <IconButton
                                                  className="sess-action"
                                                  size="small"
                                                  sx={{ p: 0.15 }}
                                                  onClick={(e) => {
                                                    e.stopPropagation();
                                                    onDeleteTask(task.id);
                                                  }}
                                                >
                                                  <DeleteOutlineRoundedIcon sx={{ fontSize: 14 }} />
                                                </IconButton>
                                              </Tooltip>
                                            </>
                                          )}
                                        </>
                                      )}
                                    </Stack>
                                  );
                                })}
                              </Stack>
                            </Collapse>
                          </Box>
                        );
                      })
                    )}
                  </Stack>
                </Collapse>
              </Box>
            );
          })}
        </Stack>

        {/* Fork Compare groups */}
        {forkGroups.length > 0 && (
          <Box sx={{ mt: 1.5, pt: 1.25, borderTop: "1px solid", borderColor: "divider" }}>
            <Typography
              variant="caption"
              color="text.secondary"
              fontWeight={600}
              fontSize={11.5}
              sx={{ px: 1, mb: 0.5, display: "block" }}
            >
              {isZh ? "分叉对比组" : "Fork Comparisons"}
            </Typography>
            <Stack spacing={0.35}>
              {forkGroups.slice(0, 8).map((group) => {
                const isArenaSelected = activeArenaGroupId === group.id;
                return (
                  <Stack
                    key={group.id}
                    direction="row"
                    alignItems="center"
                    spacing={0.85}
                    onClick={() => onOpenForkGroup(group.id)}
                    sx={{
                      px: 1,
                      py: 0.6,
                      borderRadius: "9px",
                      cursor: "pointer",
                      bgcolor: isArenaSelected
                        ? (t) =>
                            t.palette.mode === "dark"
                              ? "rgba(138, 180, 248, 0.14)"
                              : "rgba(26, 115, 232, 0.08)"
                        : "transparent",
                      color: isArenaSelected ? "primary.main" : "text.primary",
                      "&:hover": {
                        bgcolor: isArenaSelected
                          ? (t) =>
                              t.palette.mode === "dark"
                                ? "rgba(138, 180, 248, 0.2)"
                                : "rgba(26, 115, 232, 0.12)"
                          : "action.hover",
                      },
                    }}
                  >
                    <CallSplitRoundedIcon sx={{ fontSize: 14, color: "primary.main", flexShrink: 0 }} />
                    <Typography
                      variant="body2"
                      fontSize={12.5}
                      fontWeight={isArenaSelected ? 600 : 400}
                      noWrap
                      sx={{ flex: 1 }}
                    >
                      {group.prompt}
                    </Typography>
                    {group.winnerTaskId && (
                      <EmojiEventsRoundedIcon
                        sx={{ fontSize: 13.5, color: "#F59E0B", flexShrink: 0 }}
                      />
                    )}
                    <Chip
                      size="small"
                      color={isArenaSelected ? "primary" : "default"}
                      label="A / B"
                      variant={isArenaSelected ? "filled" : "outlined"}
                      sx={{ height: 18, fontSize: 10, "& .MuiChip-label": { px: 0.6 } }}
                    />
                  </Stack>
                );
              })}
            </Stack>
          </Box>
        )}
      </Box>

      {/* Bottom pinned "Installed Harnesses" module (default collapsed) */}
      <Divider sx={{ my: 1 }} />
      <Box sx={{ flexShrink: 0 }}>
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          onClick={() => setHarnessesPanelOpen((v) => !v)}
          sx={{
            px: 1,
            py: 0.45,
            mb: harnessesPanelOpen ? 0.6 : 0,
            borderRadius: "8px",
            cursor: "pointer",
            userSelect: "none",
            "&:hover": { bgcolor: "action.hover" },
          }}
        >
          <Stack direction="row" spacing={0.75} alignItems="center">
            <KeyboardArrowDownRoundedIcon
              sx={{
                fontSize: 17,
                color: "text.secondary",
                transform: harnessesPanelOpen ? "none" : "rotate(180deg)",
                transition: "transform 200ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            />
            <Typography variant="caption" color="text.secondary" fontWeight={600} fontSize={11.5}>
              {isZh
                ? `已接入 Harness (${visibleHarnesses.length})`
                : `Connected Harnesses (${visibleHarnesses.length})`}
            </Typography>
          </Stack>

          <Stack direction="row" spacing={0.5} alignItems="center">
            {!harnessesPanelOpen && (
              <Stack direction="row" spacing={-0.4}>
                {visibleHarnesses.map((h) => {
                  const acc = HARNESS_ACCENTS[h.id] ?? HARNESS_ACCENTS.custom;
                  return (
                    <Avatar
                      key={`mini-${h.id}`}
                      sx={{
                        width: 17,
                        height: 17,
                        bgcolor: acc.bg,
                        color: acc.fg,
                        fontSize: 8,
                        fontWeight: 700,
                        border: "1.5px solid",
                        borderColor: "background.default",
                      }}
                    >
                      {acc.short}
                    </Avatar>
                  );
                })}
              </Stack>
            )}
            <Tooltip title={isZh ? "配置各 Agent 模型" : "Model settings"}>
              <IconButton
                size="small"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenModelSettings();
                }}
                sx={{ p: 0.35 }}
              >
                <TuneRoundedIcon sx={{ fontSize: 14 }} />
              </IconButton>
            </Tooltip>
          </Stack>
        </Stack>

        <Collapse in={harnessesPanelOpen} timeout={200}>
          <Stack spacing={0.5}>
            {visibleHarnesses.map((h) => {
              const acc = HARNESS_ACCENTS[h.id] ?? HARNESS_ACCENTS.custom;
              const activeModel = harnessModels[h.id] || h.defaultModel;
              const quotaSnap = localizeQuotaSnapshot(quotas?.[h.id], isZh);
              return (
                <Tooltip
                  key={`bottom-${h.id}`}
                  placement="right"
                  title={
                    h.binaryPath
                      ? `${h.binaryPath} (${h.detectedTransports.join(", ")})`
                      : h.descriptor.displayName
                  }
                >
                  <Stack
                    direction="row"
                    alignItems="center"
                    spacing={1}
                    onClick={() => toggleAgent(h.id)}
                    sx={{
                      px: 1.1,
                      py: 0.75,
                      borderRadius: "10px",
                      cursor: "pointer",
                      bgcolor: (t) =>
                        t.palette.mode === "dark"
                          ? "rgba(255,255,255,0.035)"
                          : "rgba(255,255,255,0.72)",
                      border: "1px solid",
                      borderColor: "divider",
                      transition: "all 150ms ease",
                      "&:hover": {
                        borderColor: "primary.main",
                        bgcolor: "background.paper",
                      },
                    }}
                  >
                    <Box
                      sx={{
                        width: 7,
                        height: 7,
                        borderRadius: "50%",
                        bgcolor: "success.main",
                        flexShrink: 0,
                      }}
                    />
                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Stack direction="row" spacing={0.5} alignItems="center">
                        <Typography variant="body2" fontWeight={600} fontSize={12.5} noWrap>
                          {h.descriptor.displayName}
                        </Typography>
                        {h.version && (
                          <Typography
                            variant="caption"
                            color="text.disabled"
                            noWrap
                            sx={{
                              fontSize: 10,
                              fontFamily: '"JetBrains Mono", monospace',
                              maxWidth: 74,
                            }}
                          >
                            {h.version.replace(/^.*?(\d+\.\d+[\w.-]*).*$/, "v$1")}
                          </Typography>
                        )}
                      </Stack>
                      {activeModel && (
                        <Typography
                          variant="caption"
                          color="text.secondary"
                          noWrap
                          sx={{
                            display: "block",
                            fontSize: 10.5,
                            fontFamily: '"JetBrains Mono", monospace',
                          }}
                        >
                          {activeModel}
                        </Typography>
                      )}
                      {quotaSnap?.summary && (
                        <Typography
                          variant="caption"
                          noWrap
                          onClick={(e) => {
                            if (onOpenQuotas) {
                              e.stopPropagation();
                              onOpenQuotas(e.currentTarget);
                            }
                          }}
                          sx={{
                            display: "block",
                            fontSize: 10.5,
                            color:
                              quotaSnap.status === "ok"
                                ? (quotaSnap.primaryPercent ?? 100) >= 50
                                  ? "success.main"
                                  : (quotaSnap.primaryPercent ?? 100) >= 20
                                    ? "warning.main"
                                    : "error.main"
                                : "text.secondary",
                            "&:hover": onOpenQuotas ? { textDecoration: "underline" } : undefined,
                          }}
                        >
                          {quotaSnap.status === "ok"
                            ? `${isZh ? "剩余" : "Left"} ${quotaSnap.summary}`
                            : quotaSnap.summary}
                        </Typography>
                      )}
                    </Box>
                    {onUpgradeHarness && (
                      <Tooltip
                        title={
                          upgradingHarnessIds?.[h.id]
                            ? isZh
                              ? "正在升级 CLI…"
                              : "Upgrading CLI…"
                            : isZh
                              ? `一键升级 ${h.descriptor.displayName}`
                              : `Upgrade ${h.descriptor.displayName}`
                        }
                      >
                        <span>
                          <IconButton
                            size="small"
                            data-hando-upgrade-harness={h.id}
                            disabled={Boolean(upgradingHarnessIds?.[h.id])}
                            onClick={(e) => {
                              e.stopPropagation();
                              void onUpgradeHarness(h.id);
                            }}
                            sx={{
                              width: 22,
                              height: 22,
                              color: "text.secondary",
                              "&:hover": {
                                color: "primary.main",
                                bgcolor: "action.hover",
                              },
                            }}
                          >
                            {upgradingHarnessIds?.[h.id] ? (
                              <CircularProgress size={11} thickness={5} />
                            ) : (
                              <ArrowUpwardRoundedIcon sx={{ fontSize: 13.5 }} />
                            )}
                          </IconButton>
                        </span>
                      </Tooltip>
                    )}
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
                  </Stack>
                </Tooltip>
              );
            })}
          </Stack>
        </Collapse>
      </Box>

      {/* Safe Confirmation Dialog for Batch Clear / Folder Clear */}
      <Dialog
        open={Boolean(confirmClear)}
        onClose={() => !deletingBatch && setConfirmClear(null)}
        maxWidth="xs"
        fullWidth
        slotProps={{ paper: { sx: { borderRadius: "16px" } } }}
      >
        <DialogTitle component="div" sx={{ pb: 1 }}>
          <Typography variant="subtitle1" fontWeight={700}>
            {confirmClear?.title}
          </Typography>
        </DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" lineHeight={1.65}>
            {confirmClear?.description}
          </Typography>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button
            color="inherit"
            disabled={deletingBatch}
            onClick={() => setConfirmClear(null)}
          >
            {isZh ? "取消" : "Cancel"}
          </Button>
          <Button
            color="error"
            variant="contained"
            disableElevation
            disabled={deletingBatch}
            onClick={() => void executeConfirmedClear()}
          >
            {deletingBatch
              ? isZh
                ? "清理中…"
                : "Deleting…"
              : isZh
                ? "确认清理"
                : "Confirm"}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
});
