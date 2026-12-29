import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Avatar,
  Box,
  Chip,
  CircularProgress,
  Collapse,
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
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import CallSplitRoundedIcon from "@mui/icons-material/CallSplitRounded";
import TuneRoundedIcon from "@mui/icons-material/TuneRounded";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import type {
  ForkCompareGroup,
  HarnessDetectionResult,
  HarnessId,
  HarnessModelConfig,
  TaskWorkspace,
} from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";

interface AgentWorkspaceTreeProps {
  harnesses: HarnessDetectionResult[];
  harnessModels: HarnessModelConfig;
  tasks: TaskWorkspace[];
  forkGroups: ForkCompareGroup[];
  selectedTaskId: string;
  scanningHarnesses: boolean;
  expandAllSignal: number;
  onSelectTask: (taskId: string) => void;
  onRenameTask: (taskId: string, title: string) => void | Promise<void>;
  onDeleteTask: (taskId: string) => void;
  onNewTaskForWorkspace: (harnessId: HarnessId, repoPath?: string) => void;
  onOpenForkGroup: (groupId: string) => void;
  onOpenModelSettings: () => void;
  onRefreshHarnesses: () => void;
  isZh: boolean;
}

function workspaceDisplayName(repoPath: string): string {
  const trimmed = repoPath.replace(/\/+$/, "");
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || trimmed;
}

export const AgentWorkspaceTree = memo(function AgentWorkspaceTree({
  harnesses,
  harnessModels,
  tasks,
  forkGroups,
  selectedTaskId,
  scanningHarnesses,
  expandAllSignal,
  onSelectTask,
  onRenameTask,
  onDeleteTask,
  onNewTaskForWorkspace,
  onOpenForkGroup,
  onOpenModelSettings,
  onRefreshHarnesses,
  isZh,
}: AgentWorkspaceTreeProps) {
  const [filterText, setFilterText] = useState("");
  const [expandedAgents, setExpandedAgents] = useState<Record<string, boolean>>({});
  const [expandedWorkspaces, setExpandedWorkspaces] = useState<Record<string, boolean>>({});
  const [harnessesPanelOpen, setHarnessesPanelOpen] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const cancelRenameRef = useRef(false);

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

  // Point 5: Only display installed harnesses (or harnesses that already own sessions)
  const visibleHarnesses = useMemo(() => {
    const ownedIds = new Set(tasks.map((t) => t.activeHarnessId));
    const filtered = harnesses.filter((h) => h.installed || ownedIds.has(h.id));
    return filtered.length > 0 ? filtered : harnesses.filter((h) => h.installed);
  }, [harnesses, tasks]);

  // Point 4: Whenever new sessions are imported (expandAllSignal increments), auto-expand all agents & workspaces
  useEffect(() => {
    if (expandAllSignal === 0) return;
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

  // Auto-expand active task's Agent & Workspace
  useEffect(() => {
    const active = tasks.find((t) => t.id === selectedTaskId);
    if (!active) return;
    const wsKey = `${active.activeHarnessId}::${active.repoPath}`;
    setExpandedAgents((prev) =>
      prev[active.activeHarnessId] ? prev : { ...prev, [active.activeHarnessId]: true },
    );
    setExpandedWorkspaces((prev) => (prev[wsKey] ? prev : { ...prev, [wsKey]: true }));
  }, [selectedTaskId, tasks]);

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

    return map;
  }, [visibleHarnesses, tasks, query]);

  function toggleAgent(id: HarnessId) {
    setExpandedAgents((prev) => ({ ...prev, [id]: !prev[id] }));
  }

  function toggleWorkspace(wsKey: string) {
    setExpandedWorkspaces((prev) => ({ ...prev, [wsKey]: !(prev[wsKey] ?? true) }));
  }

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
        <Tooltip title={isZh ? "重新探测本机 Harness" : "Rescan local harnesses"}>
          <span>
            <IconButton size="small" disabled={scanningHarnesses} onClick={onRefreshHarnesses}>
              <RefreshRoundedIcon sx={{ fontSize: 15 }} />
            </IconButton>
          </span>
        </Tooltip>
      </Stack>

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
            const totalSessions = Array.from(wsMap.values()).reduce(
              (sum, list) => sum + list.length,
              0,
            );
            const isOpen = query ? totalSessions > 0 : Boolean(expandedAgents[h.id]);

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
                    "& .agent-add-btn": { opacity: 0, transition: "opacity 150ms" },
                    "&:hover .agent-add-btn": { opacity: 0.85 },
                  }}
                >
                  <ChevronRightRoundedIcon
                    sx={{
                      fontSize: 17,
                      color: "text.secondary",
                      transform: isOpen ? "rotate(90deg)" : "none",
                      transition: "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
                    }}
                  />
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

                  <Tooltip title={isZh ? "在该 Agent 下新建会话" : "New session"}>
                    <IconButton
                      className="agent-add-btn"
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
                </Stack>

                {/* Level 2: Workspaces under this Agent */}
                <Collapse in={isOpen} timeout={180} unmountOnExit>
                  <Stack spacing={0.35} sx={{ pl: 2, pt: 0.25, pb: 0.5 }}>
                    {wsMap.size === 0 ? (
                      <Typography
                        variant="caption"
                        color="text.disabled"
                        sx={{ pl: 1.5, py: 0.4, fontSize: 11.5 }}
                      >
                        {isZh ? "暂无会话，点击 + 新建或一键导入" : "No sessions yet"}
                      </Typography>
                    ) : (
                      Array.from(wsMap.entries()).map(([repoPath, sessionList]) => {
                        const wsKey = `${h.id}::${repoPath}`;
                        const wsOpen = expandedWorkspaces[wsKey] ?? true;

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
                                  "& .ws-add-btn": { opacity: 0, transition: "opacity 150ms" },
                                  "&:hover .ws-add-btn": { opacity: 0.85 },
                                }}
                              >
                                <ChevronRightRoundedIcon
                                  sx={{
                                    fontSize: 15,
                                    color: "text.disabled",
                                    transform: wsOpen ? "rotate(90deg)" : "none",
                                    transition: "transform 160ms ease",
                                  }}
                                />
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
                                <IconButton
                                  className="ws-add-btn"
                                  size="small"
                                  sx={{ p: 0.15 }}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onNewTaskForWorkspace(h.id, repoPath);
                                  }}
                                >
                                  <AddRoundedIcon sx={{ fontSize: 14 }} />
                                </IconButton>
                              </Stack>
                            </Tooltip>

                            {/* Level 3: Sessions inside this Workspace */}
                            <Collapse in={wsOpen} timeout={160} unmountOnExit>
                              <Stack spacing={0.25} sx={{ pl: 2, pt: 0.2 }}>
                                {sessionList.map((task) => {
                                  const selected = task.id === selectedTaskId;
                                  const isEditing = editingTaskId === task.id;
                                  return (
                                    <Stack
                                      key={task.id}
                                      direction="row"
                                      alignItems="center"
                                      spacing={0.75}
                                      onClick={() => {
                                        if (!isEditing) onSelectTask(task.id);
                                      }}
                                      onDoubleClick={(e) => {
                                        e.stopPropagation();
                                        startRenaming(task);
                                      }}
                                      sx={{
                                        px: 1,
                                        py: 0.55,
                                        borderRadius: "9px",
                                        cursor: isEditing ? "default" : "pointer",
                                        bgcolor: selected
                                          ? (t) =>
                                              t.palette.mode === "dark"
                                                ? "rgba(138,180,248,0.14)"
                                                : "rgba(26,115,232,0.10)"
                                          : "transparent",
                                        color: selected ? "primary.main" : "text.primary",
                                        transition: "all 150ms",
                                        "&:hover": {
                                          bgcolor: selected
                                            ? (t) =>
                                                t.palette.mode === "dark"
                                                  ? "rgba(138,180,248,0.18)"
                                                  : "rgba(26,115,232,0.14)"
                                            : "action.hover",
                                        },
                                        "& .sess-action": { opacity: 0, transition: "opacity 140ms" },
                                        "&:hover .sess-action": { opacity: 0.75 },
                                      }}
                                    >
                                      {task.status === "running" ? (
                                        <CircularProgress size={11} />
                                      ) : task.forkGroupId ? (
                                        <CallSplitRoundedIcon
                                          sx={{
                                            fontSize: 13,
                                            color: selected ? "primary.main" : "secondary.main",
                                            flexShrink: 0,
                                          }}
                                        />
                                      ) : (
                                        <ChatBubbleOutlineRoundedIcon
                                          sx={{
                                            fontSize: 13,
                                            color: selected ? "primary.main" : "text.disabled",
                                            flexShrink: 0,
                                          }}
                                        />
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
                                              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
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
                                          <Typography
                                            variant="body2"
                                            fontSize={12.5}
                                            fontWeight={selected ? 600 : 400}
                                            noWrap
                                            sx={{ flex: 1 }}
                                          >
                                            {task.title}
                                          </Typography>

                                          {task.handoffOrigin?.mode === "fork" && (
                                            <Chip
                                              size="small"
                                              label="Fork"
                                              sx={{
                                                height: 17,
                                                fontSize: 10,
                                                "& .MuiChip-label": { px: 0.6 },
                                              }}
                                            />
                                          )}

                                          <Tooltip title={isZh ? "重命名会话（也可双击标题）" : "Rename session"}>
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

                                          {tasks.length > 1 && (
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

        {/* Point 8: Show Fork Compare groups directly in the left sidebar when created */}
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
              {forkGroups.slice(0, 6).map((group) => (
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
                    "&:hover": { bgcolor: "action.hover" },
                  }}
                >
                  <CallSplitRoundedIcon sx={{ fontSize: 14, color: "primary.main", flexShrink: 0 }} />
                  <Typography variant="body2" fontSize={12.5} noWrap sx={{ flex: 1 }}>
                    {group.prompt}
                  </Typography>
                  <Chip
                    size="small"
                    label="A / B"
                    variant="outlined"
                    sx={{ height: 18, fontSize: 10, "& .MuiChip-label": { px: 0.6 } }}
                  />
                </Stack>
              ))}
            </Stack>
          </Box>
        )}
      </Box>

      {/* Point 2 & 5: Restored bottom pinned "Installed Harnesses" module with collapse downward toggle */}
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
                      <Typography variant="body2" fontWeight={600} fontSize={12.5} noWrap>
                        {h.descriptor.displayName}
                      </Typography>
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
                    </Box>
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
    </Box>
  );
});
