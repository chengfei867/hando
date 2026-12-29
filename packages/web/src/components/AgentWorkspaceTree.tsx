import { useEffect, useMemo, useState } from "react";
import {
  Avatar,
  Box,
  Chip,
  CircularProgress,
  Collapse,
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
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import type { HarnessDetectionResult, HarnessId, TaskWorkspace } from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";

interface AgentWorkspaceTreeProps {
  harnesses: HarnessDetectionResult[];
  tasks: TaskWorkspace[];
  selectedTaskId: string;
  scanningHarnesses: boolean;
  onSelectTask: (taskId: string) => void;
  onDeleteTask: (taskId: string) => void;
  onNewTaskForWorkspace: (harnessId: HarnessId, repoPath?: string) => void;
  onRefreshHarnesses: () => void;
  isZh: boolean;
}

function workspaceDisplayName(repoPath: string): string {
  const trimmed = repoPath.replace(/\/+$/, "");
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || trimmed;
}

export function AgentWorkspaceTree({
  harnesses,
  tasks,
  selectedTaskId,
  scanningHarnesses,
  onSelectTask,
  onDeleteTask,
  onNewTaskForWorkspace,
  onRefreshHarnesses,
  isZh,
}: AgentWorkspaceTreeProps) {
  const [filterText, setFilterText] = useState("");
  const [expandedAgents, setExpandedAgents] = useState<Record<string, boolean>>({
    "claude-code": true,
    codex: true,
    agy: true,
  });
  const [expandedWorkspaces, setExpandedWorkspaces] = useState<Record<string, boolean>>({});

  // Auto-expand the active task's Agent & Workspace so newly forked/transferred/imported tasks are immediately visible
  useEffect(() => {
    const active = tasks.find((t) => t.id === selectedTaskId);
    if (!active) return;
    const wsKey = `${active.activeHarnessId}::${active.repoPath}`;
    setExpandedAgents((prev) => (prev[active.activeHarnessId] ? prev : { ...prev, [active.activeHarnessId]: true }));
    setExpandedWorkspaces((prev) => (prev[wsKey] ? prev : { ...prev, [wsKey]: true }));
  }, [selectedTaskId, tasks]);

  const query = filterText.trim().toLowerCase();

  const groupedByAgent = useMemo(() => {
    const map = new Map<HarnessId, Map<string, TaskWorkspace[]>>();
    for (const h of harnesses) {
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
  }, [harnesses, tasks, query]);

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

      <Box sx={{ flex: 1, overflowY: "auto", pr: 0.25 }}>
        <Stack spacing={0.4}>
          {harnesses.map((h) => {
            const acc = HARNESS_ACCENTS[h.id] ?? HARNESS_ACCENTS.custom;
            const wsMap = groupedByAgent.get(h.id) ?? new Map<string, TaskWorkspace[]>();
            const totalSessions = Array.from(wsMap.values()).reduce((sum, list) => sum + list.length, 0);
            const isOpen = query ? totalSessions > 0 : Boolean(expandedAgents[h.id]);

            return (
              <Box key={h.id}>
                {/* Level 1: Agent Harness */}
                <Tooltip
                  placement="right"
                  title={
                    h.installed
                      ? `${h.binaryPath} (${h.detectedTransports.join(", ")})`
                      : isZh
                        ? `未在 PATH 中检测到 (${h.descriptor.binaries.join(" / ")})`
                        : `Not found (${h.descriptor.binaries.join(" / ")})`
                  }
                >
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
                      "&:hover .agent-add-btn": { opacity: 0.8 },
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
                    <Typography variant="body2" fontWeight={600} fontSize={13} noWrap sx={{ flex: 1 }}>
                      {h.descriptor.displayName}
                    </Typography>

                    <Box
                      sx={{
                        width: 6,
                        height: 6,
                        borderRadius: "50%",
                        bgcolor: h.installed ? "success.main" : "text.disabled",
                        opacity: h.installed ? 1 : 0.4,
                      }}
                    />

                    {totalSessions > 0 && (
                      <Typography variant="caption" color="text.secondary" fontSize={11}>
                        {totalSessions}
                      </Typography>
                    )}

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
                  </Stack>
                </Tooltip>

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
                                  "&:hover .ws-add-btn": { opacity: 0.8 },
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
                                  return (
                                    <Stack
                                      key={task.id}
                                      direction="row"
                                      alignItems="center"
                                      spacing={0.75}
                                      onClick={() => onSelectTask(task.id)}
                                      sx={{
                                        px: 1,
                                        py: 0.55,
                                        borderRadius: "9px",
                                        cursor: "pointer",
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
                                        "& .sess-del": { opacity: 0, transition: "opacity 140ms" },
                                        "&:hover .sess-del": { opacity: 0.7 },
                                      }}
                                    >
                                      {task.status === "running" ? (
                                        <CircularProgress size={11} />
                                      ) : (
                                        <ChatBubbleOutlineRoundedIcon
                                          sx={{
                                            fontSize: 13,
                                            color: selected ? "primary.main" : "text.disabled",
                                            flexShrink: 0,
                                          }}
                                        />
                                      )}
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

                                      {tasks.length > 1 && (
                                        <IconButton
                                          className="sess-del"
                                          size="small"
                                          sx={{ p: 0.15 }}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            onDeleteTask(task.id);
                                          }}
                                        >
                                          <DeleteOutlineRoundedIcon sx={{ fontSize: 14 }} />
                                        </IconButton>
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
      </Box>
    </Box>
  );
}
