import { memo, useMemo } from "react";
import {
  Avatar,
  Box,
  Button,
  Chip,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import { alpha } from "@mui/material/styles";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import CloudDownloadOutlinedIcon from "@mui/icons-material/CloudDownloadOutlined";
import CallSplitRoundedIcon from "@mui/icons-material/CallSplitRounded";
import KeyboardRoundedIcon from "@mui/icons-material/KeyboardRounded";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import PushPinRoundedIcon from "@mui/icons-material/PushPinRounded";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import ChatBubbleOutlineRoundedIcon from "@mui/icons-material/ChatBubbleOutlineRounded";
import AutoAwesomeRoundedIcon from "@mui/icons-material/AutoAwesomeRounded";
import SpeedRoundedIcon from "@mui/icons-material/SpeedRounded";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import type {
  ForkCompareGroup,
  HarnessDetectionResult,
  HarnessId,
  HarnessModelConfig,
  HarnessQuotaSnapshot,
  SubagentSummary,
  TaskWorkspace,
} from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";
import { localizeQuotaSnapshot } from "../i18n.js";
import { getQuotaColor } from "./QuotaPopover.js";

export interface WorkbenchOverviewCardProps {
  harnesses: HarnessDetectionResult[];
  harnessModels: HarnessModelConfig;
  quotas: Record<string, HarnessQuotaSnapshot>;
  tasks: TaskWorkspace[];
  runningTaskIds: Set<string>;
  subagentsByTask: Record<string, SubagentSummary[]>;
  forkGroups: ForkCompareGroup[];
  recentWorkspaces: string[];
  activeTask: TaskWorkspace | null;
  isZh: boolean;
  onNewSession: (preset?: { harnessId?: HarnessId; repoPath?: string }) => void;
  onImportSessions: () => void;
  onOpenForkArena: () => void;
  onOpenShortcuts: () => void;
  onOpenQuotas: (anchor: HTMLElement) => void;
  onResumeActiveTask?: () => void;
}

function repoBaseName(repoPath: string): string {
  const cleaned = repoPath.replace(/\/+$/, "");
  const parts = cleaned.split("/");
  return parts[parts.length - 1] || cleaned;
}

export const WorkbenchOverviewCard = memo(function WorkbenchOverviewCard({
  harnesses,
  harnessModels,
  quotas,
  tasks,
  runningTaskIds,
  subagentsByTask,
  forkGroups,
  recentWorkspaces,
  activeTask,
  isZh,
  onNewSession,
  onImportSessions,
  onOpenForkArena,
  onOpenShortcuts,
  onOpenQuotas,
  onResumeActiveTask,
}: WorkbenchOverviewCardProps) {
  const installedHarnesses = useMemo(
    () => harnesses.filter((h) => h.installed),
    [harnesses],
  );

  const stats = useMemo(() => {
    let pinnedCount = 0;
    for (const t of tasks) {
      if (t.pinned) pinnedCount += 1;
    }

    let activeSubagents = 0;
    let totalSubagents = 0;
    for (const list of Object.values(subagentsByTask)) {
      if (!list) continue;
      totalSubagents += list.length;
      for (const s of list) {
        if (s.status === "running") activeSubagents += 1;
      }
    }

    return {
      installedCount: installedHarnesses.length,
      totalSessions: tasks.length,
      runningSessions: runningTaskIds.size,
      pinnedCount,
      activeSubagents,
      totalSubagents,
    };
  }, [installedHarnesses.length, tasks, runningTaskIds.size, subagentsByTask]);

  return (
    <Box
      sx={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        maxWidth: 780,
        width: "100%",
        mx: "auto",
        py: 2,
        "@keyframes handoOverviewFadeIn": {
          from: { opacity: 0, transform: "translate3d(0, 10px, 0)" },
          to: { opacity: 1, transform: "translate3d(0, 0, 0)" },
        },
        animation: "handoOverviewFadeIn 320ms cubic-bezier(0.22, 1, 0.36, 1) both",
      }}
    >
      {/* Top Serene Header */}
      <Stack
        direction={{ xs: "column", sm: "row" }}
        alignItems={{ xs: "flex-start", sm: "center" }}
        justifyContent="space-between"
        spacing={1.5}
        sx={{ mb: 2.5 }}
      >
        <Box>
          <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.9 }}>
            <Chip
              size="small"
              icon={<AutoAwesomeRoundedIcon sx={{ fontSize: "13px !important" }} />}
              label={isZh ? "Hando 多 Agent 工作台总览" : "Hando Multi-Agent Workbench Overview"}
              sx={{
                height: 24,
                fontSize: 11.5,
                fontWeight: 700,
                color: "primary.main",
                bgcolor: (t) =>
                  t.palette.mode === "dark"
                    ? "rgba(138, 180, 248, 0.12)"
                    : "rgba(26, 115, 232, 0.08)",
              }}
            />
            {forkGroups.length > 0 && (
              <Chip
                size="small"
                variant="outlined"
                icon={<CallSplitRoundedIcon sx={{ fontSize: "13px !important" }} />}
                label={
                  isZh
                    ? `${forkGroups.length} 组分叉对比`
                    : `${forkGroups.length} Fork ${forkGroups.length === 1 ? "Arena" : "Arenas"}`
                }
                onClick={onOpenForkArena}
                sx={{ height: 23, fontSize: 11 }}
              />
            )}
          </Stack>

          <Typography
            variant="h5"
            sx={{
              fontWeight: 700,
              letterSpacing: "-0.02em",
              fontSize: { xs: "1.35rem", sm: "1.55rem" },
              mb: 0.4,
            }}
          >
            {isZh
              ? "统一调度本机 Agent、实时配额与跨会话无损接力"
              : "Orchestrate Local Agents, Live Quotas & Lossless Handoffs"}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ fontSize: 13 }}>
            {isZh
              ? "从任意工作区一键发起对话、导入本地 CLI 历史记录，或在双栏 Git Worktree 竞技场并排比拼。"
              : "Launch a session in any repository, import existing CLI transcripts, or run A/B comparisons in isolated Git worktrees."}
          </Typography>
        </Box>

        {activeTask && onResumeActiveTask && (
          <Button
            size="small"
            variant="outlined"
            endIcon={<ArrowForwardRoundedIcon sx={{ fontSize: "15px !important" }} />}
            onClick={onResumeActiveTask}
            sx={{
              height: 32,
              px: 1.5,
              borderRadius: "999px",
              fontSize: 12,
              fontWeight: 600,
              flexShrink: 0,
              whiteSpace: "nowrap",
            }}
          >
            {isZh ? "返回当前会话" : "Back to Session"}
          </Button>
        )}
      </Stack>

      {/* 1-Click Primary Actions Bar */}
      <Stack
        direction="row"
        spacing={1}
        flexWrap="wrap"
        useFlexGap
        sx={{ mb: 2.5 }}
      >
        <Button
          variant="contained"
          disableElevation
          startIcon={<AddRoundedIcon />}
          onClick={() => onNewSession()}
          sx={{
            height: 36,
            px: 2,
            borderRadius: "999px",
            fontWeight: 600,
            fontSize: 13,
          }}
        >
          {isZh ? "新建会话" : "New Session"}
        </Button>

        <Button
          variant="outlined"
          startIcon={<CloudDownloadOutlinedIcon sx={{ fontSize: "17px !important" }} />}
          onClick={onImportSessions}
          sx={{
            height: 36,
            px: 1.75,
            borderRadius: "999px",
            fontWeight: 600,
            fontSize: 12.5,
            borderColor: "divider",
            bgcolor: "background.paper",
          }}
        >
          {isZh ? "一键导入 CLI 会话" : "Import CLI Sessions"}
        </Button>

        <Button
          variant="outlined"
          startIcon={<CallSplitRoundedIcon sx={{ fontSize: "17px !important" }} />}
          onClick={onOpenForkArena}
          sx={{
            height: 36,
            px: 1.75,
            borderRadius: "999px",
            fontWeight: 600,
            fontSize: 12.5,
            borderColor: "divider",
            bgcolor: "background.paper",
          }}
        >
          {isZh ? "分叉对比竞技场" : "Fork Compare Arena"}
        </Button>

        <Button
          variant="outlined"
          startIcon={<KeyboardRoundedIcon sx={{ fontSize: "16px !important" }} />}
          onClick={onOpenShortcuts}
          sx={{
            height: 36,
            px: 1.6,
            borderRadius: "999px",
            fontWeight: 600,
            fontSize: 12.5,
            borderColor: "divider",
            color: "text.secondary",
            bgcolor: "background.paper",
            "&:hover": { color: "primary.main", borderColor: "primary.main" },
          }}
        >
          {isZh ? "快捷键一览 ?" : "Shortcuts ?"}
        </Button>
      </Stack>

      {/* 4 Compact Workbench Metric Cards */}
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: { xs: "1fr 1fr", sm: "repeat(4, 1fr)" },
          gap: 1.25,
          mb: 2.5,
        }}
      >
        <Paper
          variant="outlined"
          sx={{
            p: 1.5,
            borderRadius: "14px",
            bgcolor: (t) =>
              t.palette.mode === "dark" ? "rgba(255,255,255,0.02)" : "#FAFBFD",
          }}
        >
          <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 0.4 }}>
            <Typography variant="caption" color="text.secondary" fontWeight={600}>
              {isZh ? "已探测 Harness" : "Detected Harnesses"}
            </Typography>
            <AutoAwesomeRoundedIcon sx={{ fontSize: 15, color: "primary.main", opacity: 0.85 }} />
          </Stack>
          <Typography variant="h6" fontWeight={700} fontSize={20}>
            {stats.installedCount}
          </Typography>
          <Typography variant="caption" color="text.disabled" fontSize={11}>
            {isZh ? `共支持 ${harnesses.length || 5} 类 CLI` : `of ${harnesses.length || 5} supported CLIs`}
          </Typography>
        </Paper>

        <Paper
          variant="outlined"
          sx={{
            p: 1.5,
            borderRadius: "14px",
            bgcolor: (t) =>
              t.palette.mode === "dark" ? "rgba(255,255,255,0.02)" : "#FAFBFD",
          }}
        >
          <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 0.4 }}>
            <Typography variant="caption" color="text.secondary" fontWeight={600}>
              {isZh ? "全部会话" : "Total Sessions"}
            </Typography>
            <ChatBubbleOutlineRoundedIcon sx={{ fontSize: 15, color: "primary.main", opacity: 0.85 }} />
          </Stack>
          <Typography variant="h6" fontWeight={700} fontSize={20}>
            {stats.totalSessions}
          </Typography>
          <Typography
            variant="caption"
            color={stats.runningSessions > 0 ? "primary.main" : "text.disabled"}
            fontWeight={stats.runningSessions > 0 ? 600 : 400}
            fontSize={11}
          >
            {stats.runningSessions > 0
              ? isZh
                ? `${stats.runningSessions} 个运行中`
                : `${stats.runningSessions} running now`
              : isZh
                ? "当前全部空闲"
                : "All idle"}
          </Typography>
        </Paper>

        <Paper
          variant="outlined"
          sx={{
            p: 1.5,
            borderRadius: "14px",
            bgcolor: (t) =>
              t.palette.mode === "dark" ? "rgba(255,255,255,0.02)" : "#FAFBFD",
          }}
        >
          <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 0.4 }}>
            <Typography variant="caption" color="text.secondary" fontWeight={600}>
              {isZh ? "置顶会话" : "Pinned Sessions"}
            </Typography>
            <PushPinRoundedIcon
              sx={{
                fontSize: 15,
                color: "primary.main",
                opacity: 0.85,
                transform: "rotate(32deg)",
              }}
            />
          </Stack>
          <Typography variant="h6" fontWeight={700} fontSize={20}>
            {stats.pinnedCount}
          </Typography>
          <Typography variant="caption" color="text.disabled" fontSize={11}>
            {isZh ? "目录顶部优先固定" : "Pinned at top of folders"}
          </Typography>
        </Paper>

        <Paper
          variant="outlined"
          sx={{
            p: 1.5,
            borderRadius: "14px",
            bgcolor: (t) =>
              t.palette.mode === "dark" ? "rgba(255,255,255,0.02)" : "#FAFBFD",
          }}
        >
          <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 0.4 }}>
            <Typography variant="caption" color="text.secondary" fontWeight={600}>
              {isZh ? "活跃子 Agent" : "Active Subagents"}
            </Typography>
            <AccountTreeOutlinedIcon sx={{ fontSize: 15, color: "primary.main", opacity: 0.85 }} />
          </Stack>
          <Typography variant="h6" fontWeight={700} fontSize={20}>
            {stats.activeSubagents}
          </Typography>
          <Typography variant="caption" color="text.disabled" fontSize={11}>
            {isZh
              ? `累计发现 ${stats.totalSubagents} 个子任务`
              : `${stats.totalSubagents} discovered total`}
          </Typography>
        </Paper>
      </Box>

      {/* Detected Agent Harnesses + Live Quota Summary Pills */}
      {installedHarnesses.length > 0 && (
        <Paper
          variant="outlined"
          sx={{
            p: 1.75,
            borderRadius: "16px",
            mb: recentWorkspaces.length > 0 ? 2 : 0,
            bgcolor: (t) =>
              t.palette.mode === "dark" ? "rgba(255,255,255,0.015)" : "#FFFFFF",
          }}
        >
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
            sx={{ mb: 1.25 }}
          >
            <Typography variant="caption" fontWeight={700} color="text.secondary" fontSize={12}>
              {isZh ? "本机可用 Agent 与实时配额" : "Available Agents & Live Quotas"}
            </Typography>
            <Button
              size="small"
              startIcon={<SpeedRoundedIcon sx={{ fontSize: "14px !important" }} />}
              onClick={(e) => onOpenQuotas(e.currentTarget)}
              sx={{ height: 24, px: 1, fontSize: 11.5, borderRadius: "999px" }}
            >
              {isZh ? "配额详情" : "Quota Details"}
            </Button>
          </Stack>

          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: { xs: "1fr", sm: "1fr 1fr" },
              gap: 1,
            }}
          >
            {installedHarnesses.map((h) => {
              const acc = HARNESS_ACCENTS[h.id] ?? HARNESS_ACCENTS.custom;
              const model = harnessModels[h.id] || h.defaultModel;
              const snap = localizeQuotaSnapshot(quotas[h.id], isZh);
              const quotaColor =
                snap?.status === "ok" ? getQuotaColor(snap.primaryPercent) : "primary";

              return (
                <Paper
                  key={h.id}
                  variant="outlined"
                  onClick={() => onNewSession({ harnessId: h.id })}
                  sx={{
                    px: 1.35,
                    py: 1.05,
                    borderRadius: "12px",
                    cursor: "pointer",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 1,
                    transition: "border-color 150ms ease, background-color 150ms ease",
                    "&:hover": {
                      borderColor: "primary.main",
                      bgcolor: "action.hover",
                    },
                  }}
                >
                  <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0 }}>
                    <Avatar
                      sx={{
                        width: 26,
                        height: 26,
                        bgcolor: acc.bg,
                        color: acc.fg,
                        fontSize: 10.5,
                        fontWeight: 700,
                        flexShrink: 0,
                      }}
                    >
                      {acc.short}
                    </Avatar>
                    <Box sx={{ minWidth: 0 }}>
                      <Typography variant="body2" fontWeight={600} fontSize={13} noWrap>
                        {h.descriptor.displayName}
                      </Typography>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        noWrap
                        sx={{
                          display: "block",
                          fontSize: 11,
                          fontFamily: '"JetBrains Mono", monospace',
                        }}
                      >
                        {model || h.descriptor.vendor}
                      </Typography>
                    </Box>
                  </Stack>

                  {snap?.summary ? (
                    <Chip
                      size="small"
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenQuotas(e.currentTarget);
                      }}
                      label={snap.summary}
                      sx={{
                        height: 22,
                        maxWidth: 165,
                        fontSize: 10.5,
                        fontWeight: 600,
                        fontFamily: '"JetBrains Mono", monospace',
                        bgcolor: (t) =>
                          snap.status === "ok"
                            ? alpha(t.palette[quotaColor].main, 0.11)
                            : "action.hover",
                        color: snap.status === "ok" ? `${quotaColor}.main` : "text.secondary",
                        "& .MuiChip-label": { px: 0.85 },
                      }}
                    />
                  ) : (
                    <Chip
                      size="small"
                      variant="outlined"
                      label={isZh ? "+ 新建" : "+ New"}
                      sx={{ height: 21, fontSize: 10.5 }}
                    />
                  )}
                </Paper>
              );
            })}
          </Box>
        </Paper>
      )}

      {/* Recent Workspaces Quick-Launch Chips */}
      {recentWorkspaces.length > 0 && (
        <Box>
          <Typography
            variant="caption"
            fontWeight={700}
            color="text.secondary"
            sx={{ display: "block", mb: 0.85, fontSize: 11.5 }}
          >
            {isZh ? "最近工作区快速启动" : "Quick-Launch Recent Workspaces"}
          </Typography>
          <Stack direction="row" spacing={0.85} flexWrap="wrap" useFlexGap>
            {recentWorkspaces.slice(0, 8).map((wsPath) => (
              <Tooltip key={wsPath} title={wsPath}>
                <Chip
                  clickable
                  variant="outlined"
                  icon={<FolderOutlinedIcon sx={{ fontSize: "15px !important" }} />}
                  label={repoBaseName(wsPath)}
                  onClick={() => onNewSession({ repoPath: wsPath })}
                  sx={{
                    height: 28,
                    fontSize: 12,
                    fontWeight: 500,
                    borderRadius: "9px",
                    bgcolor: "background.paper",
                    "&:hover": {
                      borderColor: "primary.main",
                      color: "primary.main",
                    },
                  }}
                />
              </Tooltip>
            ))}
          </Stack>
        </Box>
      )}
    </Box>
  );
});
