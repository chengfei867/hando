import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Avatar,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  IconButton,
  InputBase,
  LinearProgress,
  Menu,
  MenuItem,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import { alpha } from "@mui/material/styles";
import CallSplitRoundedIcon from "@mui/icons-material/CallSplitRounded";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import EmojiEventsRoundedIcon from "@mui/icons-material/EmojiEventsRounded";
import OpenInNewRoundedIcon from "@mui/icons-material/OpenInNewRounded";
import StopRoundedIcon from "@mui/icons-material/StopRounded";
import AccountTreeRoundedIcon from "@mui/icons-material/AccountTreeRounded";
import CleaningServicesRoundedIcon from "@mui/icons-material/CleaningServicesRounded";
import ArrowDownwardRoundedIcon from "@mui/icons-material/ArrowDownwardRounded";
import ArrowUpwardRoundedIcon from "@mui/icons-material/ArrowUpwardRounded";
import BoltRoundedIcon from "@mui/icons-material/BoltRounded";
import HistoryRoundedIcon from "@mui/icons-material/HistoryRounded";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import CheckCircleOutlineRoundedIcon from "@mui/icons-material/CheckCircleOutlineRounded";
import ErrorOutlineRoundedIcon from "@mui/icons-material/ErrorOutlineRounded";
import DifferenceOutlinedIcon from "@mui/icons-material/DifferenceOutlined";
import type {
  ForkCompareGroup,
  HarnessId,
  HarnessModelConfig,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";
import { FileLinkContext, useFileLinkContext } from "../utils/fileLinkContext.js";
import { isImeComposing } from "../utils/keyboardHelpers.js";
import { ChatTimeline, groupTimelineEvents, type AssistantTurnGroup } from "./ChatTimeline.js";
import type { DeliveryMode } from "./ChatComposer.js";

const EMPTY_EVENTS: UnifiedEvent[] = [];

interface ArenaBranchColumnProps {
  side: "A" | "B";
  group: ForkCompareGroup;
  task: TaskWorkspace | undefined;
  otherTask: TaskWorkspace | undefined;
  events: UnifiedEvent[];
  isRunning: boolean;
  pickingBusy: boolean;
  isInspectingDiff?: boolean;
  harnessModels: HarnessModelConfig;
  getHarnessLabel: (id: string) => string;
  onSelectTask: (taskId: string) => void;
  onStopTask: (taskId: string) => void;
  onInspectDiff?: (side: "A" | "B") => void;
  onFocusStageSide?: (side: "A" | "B") => void;
  onPickWinner: (
    groupId: string,
    winnerTaskId: string,
    cleanupLoserWorktree: boolean,
    enterSessionAfter: boolean,
  ) => void;
  onCopy: (text: string) => void;
  isZh: boolean;
}

const ArenaBranchColumn = memo(function ArenaBranchColumn({
  side,
  group,
  task,
  otherTask,
  events,
  isRunning,
  pickingBusy,
  isInspectingDiff = false,
  harnessModels,
  getHarnessLabel,
  onSelectTask,
  onStopTask,
  onInspectDiff,
  onFocusStageSide,
  onPickWinner,
  onCopy,
  isZh,
}: ArenaBranchColumnProps) {
  const parentFileLinkCtx = useFileLinkContext();
  const branchFileLinkCtx = useMemo(
    () => ({
      onOpenFileLink: parentFileLinkCtx.onOpenFileLink
        ? (targetPath: string, startLine?: number, endLine?: number) => {
            onFocusStageSide?.(side);
            parentFileLinkCtx.onOpenFileLink?.(targetPath, startLine, endLine);
          }
        : undefined,
      onOpenCommitSha: parentFileLinkCtx.onOpenCommitSha
        ? (sha: string) => {
            onFocusStageSide?.(side);
            parentFileLinkCtx.onOpenCommitSha?.(sha);
          }
        : undefined,
    }),
    [parentFileLinkCtx, onFocusStageSide, side],
  );
  const [winnerMenuAnchor, setWinnerMenuAnchor] = useState<HTMLElement | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const autoScrollRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const rafRef = useRef(0);

  const groupedItems = useMemo(() => groupTimelineEvents(events), [events]);

  const { turnCount, toolCount, latestModel } = useMemo(() => {
    let turns = 0;
    let tools = 0;
    let model: string | undefined;
    for (const item of groupedItems) {
      if (item.kind === "assistant_turn") {
        turns += 1;
        if (item.model) model = item.model;
        for (const tr of item.traceEntries) {
          if (tr.kind === "tool") tools += 1;
        }
      }
    }
    return { turnCount: turns, toolCount: tools, latestModel: model };
  }, [groupedItems]);

  const lastSig = useMemo(() => {
    const last = events[events.length - 1];
    if (!last) return "0";
    const len =
      last.type === "assistant_message"
        ? `${last.content.length}:${last.thinking?.length ?? 0}`
        : "";
    return `${events.length}:${last.id}:${len}`;
  }, [events]);

  useEffect(() => {
    autoScrollRef.current = true;
    setShowScrollBottom(false);
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
      }
    });
    return () => cancelAnimationFrame(rafRef.current);
  }, [task?.id]);

  useEffect(() => {
    if (!autoScrollRef.current) return;
    cancelAnimationFrame(rafRef.current);
    rafRef.current = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el && autoScrollRef.current) {
        el.scrollTop = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
        setShowScrollBottom(false);
      }
    });
    return () => cancelAnimationFrame(rafRef.current);
  }, [lastSig]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const prevTop = lastScrollTopRef.current;
    const currTop = el.scrollTop;
    lastScrollTopRef.current = currTop;

    const dist = el.scrollHeight - currTop - el.clientHeight;
    if (currTop < prevTop - 4 && dist > 48) {
      autoScrollRef.current = false;
    } else if (dist < 56) {
      autoScrollRef.current = true;
    }
    const shouldShow = dist > 200;
    setShowScrollBottom((prev) => (prev === shouldShow ? prev : shouldShow));
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    autoScrollRef.current = true;
    setShowScrollBottom(false);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, []);

  if (!task) {
    return (
      <Paper
        variant="outlined"
        sx={{
          flex: 1,
          minWidth: 0,
          borderRadius: "16px",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          p: 4,
          borderStyle: "dashed",
        }}
      >
        <Typography variant="body2" color="text.secondary">
          {isZh ? `分支 ${side} 会话已被移除` : `Branch ${side} session was removed`}
        </Typography>
      </Paper>
    );
  }

  const acc = HARNESS_ACCENTS[task.activeHarnessId] ?? HARNESS_ACCENTS.custom;
  const displayModel = latestModel || harnessModels[task.activeHarnessId];
  const isWinner = group.winnerTaskId === task.id;
  const isLoserAfterPick = Boolean(group.winnerTaskId && group.winnerTaskId !== task.id);
  const otherHasWorktree = Boolean(otherTask?.worktreePath);

  return (
    <Paper
      elevation={0}
      sx={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        borderRadius: "16px",
        overflow: "hidden",
        position: "relative",
        border: isWinner ? "2px solid" : "1px solid",
        borderColor: isWinner
          ? (t) => (t.palette.mode === "dark" ? "#34D399" : "#10B981")
          : "divider",
        bgcolor: "background.paper",
        boxShadow: isWinner
          ? (t) =>
              t.palette.mode === "dark"
                ? "0 0 0 1px rgba(251, 191, 36, 0.28), 0 12px 32px rgba(16, 185, 129, 0.16)"
                : "0 0 0 2px rgba(16, 185, 129, 0.14), 0 10px 28px rgba(16, 185, 129, 0.12)"
          : "none",
        transition: "border-color 220ms ease, box-shadow 220ms ease",
      }}
    >
      {/* Winner Gold-Emerald Top Ribbon */}
      {isWinner && (
        <Box
          sx={{
            height: 3.5,
            flexShrink: 0,
            background: "linear-gradient(90deg, #10B981 0%, #F59E0B 55%, #10B981 100%)",
          }}
        />
      )}
      {isRunning && <LinearProgress sx={{ height: 2 }} />}

      {/* Branch Header Card */}
      <Box
        sx={{
          px: 1.75,
          py: 1.25,
          borderBottom: "1px solid",
          borderColor: "divider",
          flexShrink: 0,
          bgcolor: isWinner
            ? (t) =>
                t.palette.mode === "dark"
                  ? "rgba(16, 185, 129, 0.08)"
                  : "rgba(16, 185, 129, 0.045)"
            : (t) =>
                t.palette.mode === "dark"
                  ? "rgba(255,255,255,0.018)"
                  : "rgba(248,250,253,0.85)",
        }}
      >
        {/* Row 1: Branch Badge + Agent Avatar/Name + Model + Live Status */}
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          spacing={1}
          sx={{ mb: 0.85 }}
        >
          <Stack direction="row" spacing={0.85} alignItems="center" sx={{ minWidth: 0, flex: 1 }}>
            <Chip
              size="small"
              label={isZh ? `分支 ${side}` : `Branch ${side}`}
              sx={{
                height: 22,
                fontSize: 11,
                fontWeight: 700,
                flexShrink: 0,
                bgcolor: (t) =>
                  side === "A"
                    ? alpha(t.palette.primary.main, 0.14)
                    : alpha(t.palette.secondary.main, 0.16),
                color: side === "A" ? "primary.main" : "secondary.main",
              }}
            />

            <Avatar
              sx={{
                width: 24,
                height: 24,
                bgcolor: acc.bg,
                color: acc.fg,
                fontSize: 10,
                fontWeight: 700,
                flexShrink: 0,
              }}
            >
              {acc.short}
            </Avatar>

            <Typography variant="subtitle2" fontWeight={700} noWrap sx={{ fontSize: 13.5 }}>
              {getHarnessLabel(task.activeHarnessId)}
            </Typography>

            {displayModel && (
              <Chip
                size="small"
                variant="outlined"
                label={displayModel}
                sx={{
                  height: 20,
                  maxWidth: 160,
                  fontSize: 10.5,
                  fontFamily: '"JetBrains Mono", monospace',
                  color: "text.secondary",
                }}
              />
            )}

            {isWinner && (
              <Chip
                size="small"
                icon={<EmojiEventsRoundedIcon sx={{ fontSize: "14px !important", color: "#D97706 !important" }} />}
                label={isZh ? "已采纳胜出" : "Winner"}
                sx={{
                  height: 22,
                  fontSize: 11,
                  fontWeight: 700,
                  flexShrink: 0,
                  bgcolor: (t) =>
                    t.palette.mode === "dark"
                      ? "rgba(245, 158, 11, 0.18)"
                      : "rgba(245, 158, 11, 0.14)",
                  color: (t) => (t.palette.mode === "dark" ? "#FCD34D" : "#B45309"),
                  border: "1px solid",
                  borderColor: (t) =>
                    t.palette.mode === "dark"
                      ? "rgba(245, 158, 11, 0.4)"
                      : "rgba(245, 158, 11, 0.35)",
                }}
              />
            )}
          </Stack>

          {/* Real-time Running / Completed / Failed Status */}
          <Stack direction="row" spacing={0.5} alignItems="center" flexShrink={0}>
            {isRunning ? (
              <>
                <Chip
                  size="small"
                  color="primary"
                  variant="outlined"
                  icon={<CircularProgress size={10} sx={{ ml: "6px !important" }} />}
                  label={isZh ? "运行中" : "Running"}
                  sx={{ height: 22, fontSize: 11 }}
                />
                <Tooltip title={isZh ? `停止分支 ${side}` : `Stop Branch ${side}`}>
                  <IconButton
                    size="small"
                    color="error"
                    onClick={() => onStopTask(task.id)}
                    sx={{
                      width: 24,
                      height: 24,
                      bgcolor: "rgba(217,48,37,0.10)",
                      "&:hover": { bgcolor: "rgba(217,48,37,0.20)" },
                    }}
                  >
                    <StopRoundedIcon sx={{ fontSize: 14 }} />
                  </IconButton>
                </Tooltip>
              </>
            ) : task.status === "failed" ? (
              <Chip
                size="small"
                color="error"
                variant="outlined"
                icon={<ErrorOutlineRoundedIcon sx={{ fontSize: "13px !important" }} />}
                label={isZh ? "失败" : "Failed"}
                sx={{ height: 22, fontSize: 11 }}
              />
            ) : turnCount > 0 || task.status === "completed" ? (
              <Chip
                size="small"
                color="success"
                variant="outlined"
                icon={<CheckCircleOutlineRoundedIcon sx={{ fontSize: "13px !important" }} />}
                label={isZh ? "已完成" : "Completed"}
                sx={{ height: 22, fontSize: 11 }}
              />
            ) : (
              <Chip
                size="small"
                variant="outlined"
                label={isZh ? "待命" : "Idle"}
                sx={{ height: 22, fontSize: 11, color: "text.secondary" }}
              />
            )}
          </Stack>
        </Stack>

        {/* Row 2: Branch/Worktree + Stats Capsule + Open Session & Pick Winner Buttons */}
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          spacing={1}
          flexWrap="wrap"
          useFlexGap
        >
          <Stack direction="row" spacing={0.6} alignItems="center" flexWrap="wrap" useFlexGap>
            <Chip
              size="small"
              variant="outlined"
              icon={<AccountTreeRoundedIcon sx={{ fontSize: "12px !important" }} />}
              label={task.branch || "main"}
              sx={{
                height: 21,
                fontSize: 10.5,
                fontFamily: '"JetBrains Mono", monospace',
              }}
            />
            {task.worktreePath ? (
              <Tooltip title={task.worktreePath}>
                <Chip
                  size="small"
                  color="primary"
                  variant="outlined"
                  label={isZh ? "独立 Worktree" : "Worktree"}
                  sx={{ height: 21, fontSize: 10.5 }}
                />
              </Tooltip>
            ) : isLoserAfterPick ? (
              <Chip
                size="small"
                variant="outlined"
                label={isZh ? "临时 Worktree 已清理" : "Worktree cleaned"}
                sx={{ height: 21, fontSize: 10.5, color: "text.disabled" }}
              />
            ) : null}

            <Chip
              size="small"
              label={
                isZh
                  ? `${turnCount} 轮回复 · ${toolCount} 次工具调用`
                  : `${turnCount} ${turnCount === 1 ? "turn" : "turns"} · ${toolCount} tool ${
                      toolCount === 1 ? "call" : "calls"
                    }`
              }
              sx={{
                height: 21,
                fontSize: 10.5,
                bgcolor: "action.hover",
                color: "text.secondary",
              }}
            />
          </Stack>

          <Stack direction="row" spacing={0.65} alignItems="center" flexShrink={0}>
            {onInspectDiff && (
              <Tooltip
                title={
                  isZh
                    ? `在右侧舞台查看分支 ${side} (${task.branch || "worktree"}) 的 Git 代码变更`
                    : `Inspect Branch ${side} (${task.branch || "worktree"}) Git Diff in Right Stage`
                }
              >
                <Button
                  size="small"
                  variant={isInspectingDiff ? "contained" : "outlined"}
                  color={isInspectingDiff ? "primary" : "inherit"}
                  disableElevation
                  startIcon={<DifferenceOutlinedIcon sx={{ fontSize: "13px !important" }} />}
                  onClick={() => onInspectDiff(side)}
                  sx={{
                    height: 27,
                    px: 1,
                    fontSize: 11.5,
                    fontWeight: isInspectingDiff ? 600 : 500,
                    borderRadius: "8px",
                    whiteSpace: "nowrap",
                    ...(!isInspectingDiff
                      ? {
                          borderColor: "divider",
                          color: "text.primary",
                          "&:hover": {
                            borderColor: "primary.main",
                            color: "primary.main",
                          },
                        }
                      : undefined),
                  }}
                >
                  {isInspectingDiff
                    ? isZh
                      ? "审阅变更中"
                      : "Inspecting Diff"
                    : isZh
                      ? "查看变更"
                      : "Inspect Diff"}
                </Button>
              </Tooltip>
            )}

            <Button
              size="small"
              variant="outlined"
              startIcon={<OpenInNewRoundedIcon sx={{ fontSize: "13px !important" }} />}
              onClick={() => onSelectTask(task.id)}
              sx={{
                height: 27,
                px: 1,
                fontSize: 11.5,
                borderRadius: "8px",
                borderColor: "divider",
                color: "text.primary",
                whiteSpace: "nowrap",
              }}
            >
              {isZh ? "进入单栏会话" : "Open Session"}
            </Button>

            <Button
              size="small"
              variant={isWinner ? "contained" : "outlined"}
              color={isWinner ? "success" : "primary"}
              disableElevation
              disabled={pickingBusy}
              endIcon={<KeyboardArrowDownRoundedIcon sx={{ fontSize: "14px !important" }} />}
              onClick={(e) => setWinnerMenuAnchor(e.currentTarget)}
              sx={{
                height: 27,
                px: 1.1,
                fontSize: 11.5,
                fontWeight: 600,
                borderRadius: "8px",
                whiteSpace: "nowrap",
                ...(!isWinner
                  ? {
                      borderColor: (t) =>
                        t.palette.mode === "dark"
                          ? "rgba(245, 158, 11, 0.45)"
                          : "rgba(217, 119, 6, 0.38)",
                      color: (t) => (t.palette.mode === "dark" ? "#FCD34D" : "#B45309"),
                      bgcolor: (t) =>
                        t.palette.mode === "dark"
                          ? "rgba(245, 158, 11, 0.10)"
                          : "rgba(254, 243, 199, 0.55)",
                      "&:hover": {
                        borderColor: "#F59E0B",
                        bgcolor: (t) =>
                          t.palette.mode === "dark"
                            ? "rgba(245, 158, 11, 0.18)"
                            : "rgba(254, 243, 199, 0.9)",
                      },
                    }
                  : undefined),
              }}
            >
              {isWinner
                ? isZh
                  ? "🏆 胜出方案"
                  : "🏆 Winner"
                : isZh
                  ? "🏆 采纳此方案"
                  : "🏆 Pick Winner"}
            </Button>
          </Stack>
        </Stack>

        <Menu
          anchorEl={winnerMenuAnchor}
          open={Boolean(winnerMenuAnchor)}
          onClose={() => setWinnerMenuAnchor(null)}
          slotProps={{
            paper: {
              sx: { borderRadius: "13px", mt: 0.5, minWidth: 250 },
            },
          }}
        >
          <MenuItem
            onClick={() => {
              setWinnerMenuAnchor(null);
              onPickWinner(group.id, task.id, false, true);
            }}
          >
            <Stack direction="row" spacing={1.25} alignItems="flex-start">
              <EmojiEventsRoundedIcon sx={{ fontSize: 18, color: "#F59E0B", mt: 0.2 }} />
              <Box>
                <Typography variant="body2" fontWeight={600} fontSize={13}>
                  {isZh ? "采纳并进入该会话" : "Pick & Open Session"}
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                  {isZh
                    ? "标记为胜出方案并切换到单栏继续深耕（保留另一分支现场）"
                    : "Mark as winner and open full session view"}
                </Typography>
              </Box>
            </Stack>
          </MenuItem>

          <MenuItem
            onClick={() => {
              setWinnerMenuAnchor(null);
              onPickWinner(group.id, task.id, true, false);
            }}
          >
            <Stack direction="row" spacing={1.25} alignItems="flex-start">
              <CleaningServicesRoundedIcon sx={{ fontSize: 18, color: "success.main", mt: 0.2 }} />
              <Box>
                <Typography variant="body2" fontWeight={600} fontSize={13}>
                  {isZh ? "采纳并清理另一分支临时 Worktree" : "Pick & Clean Up Other Worktree"}
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: "block" }}>
                  {otherHasWorktree
                    ? isZh
                      ? "停止另一分支并自动移除其 .hando/worktrees 临时目录与分支"
                      : "Stop other branch and delete its temporary Git worktree"
                    : isZh
                      ? "标记胜出（另一分支当前无临时 Worktree）"
                      : "Mark winner (other branch has no temporary worktree)"}
                </Typography>
              </Box>
            </Stack>
          </MenuItem>
        </Menu>
      </Box>

      {/* Independent Scrollable ChatTimeline */}
      <Box sx={{ position: "relative", flex: 1, minHeight: 0, display: "flex", flexDirection: "column" }}>
        <Box
          ref={scrollRef}
          onScroll={handleScroll}
          onWheel={(e) => {
            if (e.deltaY < 0) autoScrollRef.current = false;
          }}
          sx={{
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            px: { xs: 1.5, lg: 2.25 },
            py: 2,
          }}
        >
          {groupedItems.length === 0 ||
          (groupedItems.length === 1 &&
            groupedItems[0].kind === "event" &&
            groupedItems[0].event.type === "system_notice" &&
            groupedItems[0].event.id === "evt_welcome_1") ? (
            <Stack
              alignItems="center"
              justifyContent="center"
              spacing={1}
              sx={{ height: "100%", minHeight: 160, color: "text.secondary" }}
            >
              {isRunning ? <CircularProgress size={18} /> : null}
              <Typography variant="caption">
                {isRunning
                  ? isZh
                    ? `${getHarnessLabel(task.activeHarnessId)} 正在分析并生成方案…`
                    : `${getHarnessLabel(task.activeHarnessId)} is working…`
                  : isZh
                    ? "等待发送指令…"
                    : "Waiting for prompt…"}
              </Typography>
            </Stack>
          ) : (
            <FileLinkContext.Provider value={branchFileLinkCtx}>
              <ChatTimeline
                items={groupedItems as Array<{ kind: "event"; event: UnifiedEvent } | AssistantTurnGroup>}
                isTaskRunning={isRunning}
                selectedTaskId={task.id}
                harnessModels={harnessModels}
                getHarnessLabel={getHarnessLabel}
                onCopy={onCopy}
                onSelectTask={onSelectTask}
                isZh={isZh}
              />
            </FileLinkContext.Provider>
          )}
        </Box>

        {showScrollBottom && (
          <IconButton
            size="small"
            onClick={scrollToBottom}
            sx={{
              position: "absolute",
              bottom: 10,
              right: 14,
              zIndex: 4,
              width: 30,
              height: 30,
              border: "1px solid",
              borderColor: "divider",
              bgcolor: (t) =>
                t.palette.mode === "dark"
                  ? "rgba(32, 35, 42, 0.92)"
                  : "rgba(255, 255, 255, 0.94)",
              boxShadow: "0 4px 14px rgba(0,0,0,0.16)",
              "&:hover": { borderColor: "primary.main", color: "primary.main" },
            }}
          >
            <ArrowDownwardRoundedIcon sx={{ fontSize: 15 }} />
          </IconButton>
        )}
      </Box>
    </Paper>
  );
});

export interface ForkArenaViewProps {
  group: ForkCompareGroup;
  forkGroups: ForkCompareGroup[];
  tasks: TaskWorkspace[];
  eventsByTask: Record<string, UnifiedEvent[]>;
  runningTaskIds: Set<string>;
  harnessModels: HarnessModelConfig;
  inspectedDiffSide?: "A" | "B" | null;
  getHarnessLabel: (id: HarnessId | string) => string;
  onSwitchGroup: (groupId: string) => void;
  onSelectTask: (taskId: string) => void;
  onStopTask: (taskId: string) => void;
  onInspectBranchDiff?: (side: "A" | "B") => void;
  onFocusStageSide?: (side: "A" | "B") => void;
  onPickWinner: (
    groupId: string,
    winnerTaskId: string,
    cleanupLoserWorktree: boolean,
    enterSessionAfter: boolean,
  ) => Promise<void>;
  onBroadcastPrompt: (
    leftTaskId: string | undefined,
    rightTaskId: string | undefined,
    promptText: string,
    deliveryMode?: DeliveryMode,
  ) => Promise<void>;
  onOpenNewFork: () => void;
  onExitArena: () => void;
  onCopy: (text: string) => void;
  isZh: boolean;
}

export const ForkArenaView = memo(function ForkArenaView({
  group,
  forkGroups,
  tasks,
  eventsByTask,
  runningTaskIds,
  harnessModels,
  inspectedDiffSide = null,
  getHarnessLabel,
  onSwitchGroup,
  onSelectTask,
  onStopTask,
  onInspectBranchDiff,
  onFocusStageSide,
  onPickWinner,
  onBroadcastPrompt,
  onOpenNewFork,
  onExitArena,
  onCopy,
  isZh,
}: ForkArenaViewProps) {
  const [broadcastText, setBroadcastText] = useState("");
  const [composerFocused, setComposerFocused] = useState(false);
  const [broadcasting, setBroadcasting] = useState(false);
  const [pickingBusy, setPickingBusy] = useState(false);
  const [groupMenuAnchor, setGroupMenuAnchor] = useState<HTMLElement | null>(null);

  const leftTask = useMemo(
    () => tasks.find((t) => t.id === group.leftTaskId),
    [tasks, group.leftTaskId],
  );
  const rightTask = useMemo(
    () => tasks.find((t) => t.id === group.rightTaskId),
    [tasks, group.rightTaskId],
  );
  const sourceTask = useMemo(
    () => (group.sourceTaskId ? tasks.find((t) => t.id === group.sourceTaskId) : undefined),
    [tasks, group.sourceTaskId],
  );
  const winnerTask = useMemo(
    () => (group.winnerTaskId ? tasks.find((t) => t.id === group.winnerTaskId) : undefined),
    [tasks, group.winnerTaskId],
  );

  const leftEvents = leftTask ? (eventsByTask[leftTask.id] ?? EMPTY_EVENTS) : EMPTY_EVENTS;
  const rightEvents = rightTask ? (eventsByTask[rightTask.id] ?? EMPTY_EVENTS) : EMPTY_EVENTS;
  const leftRunning = leftTask ? runningTaskIds.has(leftTask.id) : false;
  const rightRunning = rightTask ? runningTaskIds.has(rightTask.id) : false;
  const anyRunning = leftRunning || rightRunning;
  const hasAnyBranch = Boolean(leftTask || rightTask);
  const canBroadcast = Boolean(broadcastText.trim()) && hasAnyBranch && !broadcasting;

  const handlePickWinnerAction = useCallback(
    async (
      groupId: string,
      winnerTaskId: string,
      cleanupLoserWorktree: boolean,
      enterSessionAfter: boolean,
    ) => {
      setPickingBusy(true);
      try {
        await onPickWinner(groupId, winnerTaskId, cleanupLoserWorktree, enterSessionAfter);
      } finally {
        setPickingBusy(false);
      }
    },
    [onPickWinner],
  );

  const submitBroadcast = useCallback(
    async (deliveryMode?: DeliveryMode) => {
      const trimmed = broadcastText.trim();
      if (!trimmed || !hasAnyBranch || broadcasting) return;
      setBroadcasting(true);
      setBroadcastText("");
      try {
        await onBroadcastPrompt(leftTask?.id, rightTask?.id, trimmed, deliveryMode);
      } finally {
        setBroadcasting(false);
      }
    },
    [broadcastText, hasAnyBranch, broadcasting, onBroadcastPrompt, leftTask?.id, rightTask?.id],
  );

  const winnerSideLabel = winnerTask
    ? winnerTask.id === group.leftTaskId
      ? isZh
        ? `分支 A (${getHarnessLabel(winnerTask.activeHarnessId)})`
        : `Branch A (${getHarnessLabel(winnerTask.activeHarnessId)})`
      : isZh
        ? `分支 B (${getHarnessLabel(winnerTask.activeHarnessId)})`
        : `Branch B (${getHarnessLabel(winnerTask.activeHarnessId)})`
    : null;

  return (
    <Paper
      elevation={0}
      sx={{
        flex: 1,
        minWidth: 0,
        minHeight: 0,
        borderRadius: "18px",
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        border: "1px solid",
        borderColor: "divider",
        bgcolor: (t) => (t.palette.mode === "dark" ? "#13161C" : "#F7F9FC"),
        boxShadow: (t) =>
          t.palette.mode === "dark"
            ? "0 4px 24px rgba(0,0,0,0.28)"
            : "0 1px 2px rgba(15,23,42,0.03), 0 8px 28px rgba(15,23,42,0.04)",
      }}
    >
      {/* Arena Top Bar */}
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        spacing={1.25}
        sx={{
          px: 2,
          py: 1.15,
          borderBottom: "1px solid",
          borderColor: "divider",
          bgcolor: "background.paper",
          flexShrink: 0,
        }}
      >
        <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0, flex: 1 }}>
          <Chip
            size="small"
            color="primary"
            icon={<CallSplitRoundedIcon sx={{ fontSize: "14px !important" }} />}
            label={isZh ? "分叉对比竞技场" : "Fork Arena"}
            onClick={
              forkGroups.length > 1 ? (e) => setGroupMenuAnchor(e.currentTarget) : undefined
            }
            deleteIcon={
              forkGroups.length > 1 ? (
                <KeyboardArrowDownRoundedIcon sx={{ fontSize: "15px !important" }} />
              ) : undefined
            }
            onDelete={
              forkGroups.length > 1 ? (e) => setGroupMenuAnchor(e.currentTarget as HTMLElement) : undefined
            }
            sx={{ height: 26, fontWeight: 700, fontSize: 12, flexShrink: 0 }}
          />

          <Tooltip title={group.prompt}>
            <Typography
              variant="body2"
              fontWeight={600}
              noWrap
              sx={{ minWidth: 0, flexShrink: 1, fontSize: 13.5 }}
            >
              {group.prompt}
            </Typography>
          </Tooltip>

          {group.sourceTaskId && (
            <Tooltip
              title={
                sourceTask
                  ? isZh
                    ? `点击返回来源会话：${sourceTask.title}`
                    : `Jump to source session: ${sourceTask.title}`
                  : isZh
                    ? "来源会话"
                    : "Source session"
              }
            >
              <Chip
                size="small"
                variant="outlined"
                clickable={Boolean(sourceTask)}
                onClick={sourceTask ? () => onSelectTask(sourceTask.id) : undefined}
                icon={<HistoryRoundedIcon sx={{ fontSize: "13px !important" }} />}
                label={
                  sourceTask
                    ? `${isZh ? "来源" : "From"}: ${sourceTask.title}`
                    : isZh
                      ? "基于历史会话"
                      : "Forked session"
                }
                sx={{
                  height: 23,
                  maxWidth: 190,
                  fontSize: 11,
                  flexShrink: 0,
                }}
              />
            </Tooltip>
          )}

          {winnerSideLabel && (
            <Chip
              size="small"
              icon={
                <EmojiEventsRoundedIcon
                  sx={{ fontSize: "14px !important", color: "#D97706 !important" }}
                />
              }
              label={
                isZh ? `胜出：${winnerSideLabel}` : `Winner: ${winnerSideLabel}`
              }
              sx={{
                height: 23,
                fontSize: 11,
                fontWeight: 700,
                flexShrink: 0,
                bgcolor: (t) =>
                  t.palette.mode === "dark"
                    ? "rgba(16, 185, 129, 0.16)"
                    : "rgba(16, 185, 129, 0.11)",
                color: "success.main",
              }}
            />
          )}
        </Stack>

        <Stack direction="row" spacing={0.75} alignItems="center" flexShrink={0}>
          <Button
            size="small"
            variant="outlined"
            startIcon={<AddRoundedIcon sx={{ fontSize: "15px !important" }} />}
            onClick={onOpenNewFork}
            sx={{
              height: 29,
              px: 1.25,
              borderRadius: "999px",
              fontSize: 12,
              fontWeight: 600,
              whiteSpace: "nowrap",
            }}
          >
            {isZh ? "+ 新建对比" : "+ New Compare"}
          </Button>

          <Button
            size="small"
            color="inherit"
            variant="outlined"
            startIcon={<CloseRoundedIcon sx={{ fontSize: "15px !important" }} />}
            onClick={onExitArena}
            sx={{
              height: 29,
              px: 1.2,
              borderRadius: "999px",
              fontSize: 12,
              borderColor: "divider",
              color: "text.secondary",
              whiteSpace: "nowrap",
              "&:hover": { color: "text.primary", borderColor: "text.secondary" },
            }}
          >
            {isZh ? "退出并排对比" : "Exit Arena"}
          </Button>
        </Stack>
      </Stack>

      <Menu
        anchorEl={groupMenuAnchor}
        open={Boolean(groupMenuAnchor)}
        onClose={() => setGroupMenuAnchor(null)}
        slotProps={{ paper: { sx: { borderRadius: "13px", mt: 0.5, maxWidth: 360 } } }}
      >
        {forkGroups.map((g) => (
          <MenuItem
            key={g.id}
            selected={g.id === group.id}
            onClick={() => {
              setGroupMenuAnchor(null);
              onSwitchGroup(g.id);
            }}
          >
            <Stack direction="row" spacing={1} alignItems="center" sx={{ width: "100%", minWidth: 0 }}>
              <CallSplitRoundedIcon sx={{ fontSize: 15, color: "primary.main", flexShrink: 0 }} />
              <Typography variant="body2" noWrap sx={{ flex: 1, fontSize: 12.5 }}>
                {g.prompt}
              </Typography>
              {g.winnerTaskId && (
                <EmojiEventsRoundedIcon sx={{ fontSize: 15, color: "#F59E0B", flexShrink: 0 }} />
              )}
            </Stack>
          </MenuItem>
        ))}
      </Menu>

      {/* Dual Branch Columns (Branch A vs Branch B) */}
      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          p: 1.5,
          display: "grid",
          gridTemplateColumns: { xs: "1fr", md: "1fr 1fr" },
          gap: 1.5,
          overflow: "hidden",
        }}
      >
        <ArenaBranchColumn
          side="A"
          group={group}
          task={leftTask}
          otherTask={rightTask}
          events={leftEvents}
          isRunning={leftRunning}
          pickingBusy={pickingBusy}
          isInspectingDiff={inspectedDiffSide === "A"}
          harnessModels={harnessModels}
          getHarnessLabel={getHarnessLabel}
          onSelectTask={onSelectTask}
          onStopTask={onStopTask}
          onInspectDiff={onInspectBranchDiff}
          onFocusStageSide={onFocusStageSide}
          onPickWinner={handlePickWinnerAction}
          onCopy={onCopy}
          isZh={isZh}
        />

        <ArenaBranchColumn
          side="B"
          group={group}
          task={rightTask}
          otherTask={leftTask}
          events={rightEvents}
          isRunning={rightRunning}
          pickingBusy={pickingBusy}
          isInspectingDiff={inspectedDiffSide === "B"}
          harnessModels={harnessModels}
          getHarnessLabel={getHarnessLabel}
          onSelectTask={onSelectTask}
          onStopTask={onStopTask}
          onInspectDiff={onInspectBranchDiff}
          onFocusStageSide={onFocusStageSide}
          onPickWinner={handlePickWinnerAction}
          onCopy={onCopy}
          isZh={isZh}
        />
      </Box>

      <Divider />

      {/* Bottom Dual-Channel Broadcast Composer */}
      <Box
        sx={{
          px: 2,
          py: 1.25,
          bgcolor: "background.paper",
          flexShrink: 0,
        }}
      >
        <Paper
          component="form"
          onSubmit={(e) => {
            e.preventDefault();
            void submitBroadcast(anyRunning ? "queue" : undefined);
          }}
          elevation={0}
          sx={{
            maxWidth: 960,
            mx: "auto",
            px: 1.75,
            py: 0.9,
            borderRadius: "16px",
            display: "flex",
            alignItems: "center",
            gap: 1.25,
            bgcolor: (t) => (t.palette.mode === "dark" ? "#20232A" : "#F8FAFD"),
            border: "1px solid",
            borderColor: composerFocused ? "primary.main" : "divider",
            boxShadow: composerFocused
              ? (t) =>
                  t.palette.mode === "dark"
                    ? "0 0 0 3px rgba(138,180,248,0.16)"
                    : "0 0 0 3px rgba(26,115,232,0.12)"
              : "none",
            transition: "border-color 160ms ease, box-shadow 160ms ease",
          }}
        >
          <Chip
            size="small"
            label={
              isZh
                ? `双路广播 → ${leftTask ? getHarnessLabel(leftTask.activeHarnessId) : "A"} + ${
                    rightTask ? getHarnessLabel(rightTask.activeHarnessId) : "B"
                  }`
                : `Broadcast → ${leftTask ? getHarnessLabel(leftTask.activeHarnessId) : "A"} + ${
                    rightTask ? getHarnessLabel(rightTask.activeHarnessId) : "B"
                  }`
            }
            sx={{
              height: 24,
              fontSize: 11,
              fontWeight: 600,
              flexShrink: 0,
              display: { xs: "none", sm: "inline-flex" },
              bgcolor: (t) =>
                t.palette.mode === "dark"
                  ? "rgba(138, 180, 248, 0.14)"
                  : "rgba(26, 115, 232, 0.08)",
              color: "primary.main",
            }}
          />

          <InputBase
            fullWidth
            multiline
            maxRows={4}
            disabled={!hasAnyBranch}
            value={broadcastText}
            onFocus={() => setComposerFocused(true)}
            onBlur={() => setComposerFocused(false)}
            onChange={(e) => setBroadcastText(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (anyRunning && (e.metaKey || e.ctrlKey)) {
                  void submitBroadcast("interrupt");
                } else {
                  void submitBroadcast(anyRunning ? "queue" : undefined);
                }
              }
            }}
            placeholder={
              anyRunning
                ? isZh
                  ? "向 A / B 双分支广播下一轮补充指令（Enter 加入待发队列，⌘+Enter 立即打断并广播）…"
                  : "Broadcast follow-up to Branches A & B (Enter to queue, ⌘+Enter to interrupt)…"
                : isZh
                  ? "输入补充追问指令，一键同时发给分支 A 与分支 B 开启下一轮比拼（Enter 发送）…"
                  : "Broadcast a follow-up prompt to both Branch A & Branch B in parallel (Enter to send)…"
            }
            sx={{ fontSize: 13.5, py: 0.25 }}
          />

          <Stack direction="row" spacing={0.65} alignItems="center" flexShrink={0}>
            {anyRunning && canBroadcast && (
              <Tooltip
                title={
                  isZh
                    ? "立即打断 A / B 当前执行并发送此广播指令 (⌘+Enter)"
                    : "Interrupt running branches & broadcast immediately (⌘+Enter)"
                }
              >
                <Button
                  size="small"
                  variant="contained"
                  disableElevation
                  startIcon={<BoltRoundedIcon sx={{ fontSize: "14px !important" }} />}
                  onClick={() => void submitBroadcast("interrupt")}
                  sx={{
                    height: 30,
                    px: 1.15,
                    borderRadius: "999px",
                    fontSize: 11.5,
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                  }}
                >
                  {isZh ? "打断广播" : "Interrupt"}
                </Button>
              </Tooltip>
            )}

            <Button
              type="submit"
              size="small"
              variant={anyRunning && canBroadcast ? "outlined" : "contained"}
              disableElevation
              disabled={!canBroadcast}
              endIcon={<ArrowUpwardRoundedIcon sx={{ fontSize: "15px !important" }} />}
              sx={{
                height: 31,
                px: 1.4,
                borderRadius: "999px",
                fontSize: 12,
                fontWeight: 600,
                whiteSpace: "nowrap",
              }}
            >
              {anyRunning
                ? isZh
                  ? "排队广播"
                  : "Queue Both"
                : isZh
                  ? "双路广播"
                  : "Broadcast"}
            </Button>

            {anyRunning && (
              <Tooltip title={isZh ? "同时停止 A / B 双分支" : "Stop both branches"}>
                <IconButton
                  size="small"
                  color="error"
                  onClick={() => {
                    if (leftRunning && leftTask) onStopTask(leftTask.id);
                    if (rightRunning && rightTask) onStopTask(rightTask.id);
                  }}
                  sx={{
                    width: 31,
                    height: 31,
                    bgcolor: "rgba(217,48,37,0.12)",
                    "&:hover": { bgcolor: "rgba(217,48,37,0.20)" },
                  }}
                >
                  <StopRoundedIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            )}
          </Stack>
        </Paper>
      </Box>
    </Paper>
  );
});
