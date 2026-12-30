import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Collapse,
  IconButton,
  InputBase,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import { alpha } from "@mui/material/styles";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import ErrorOutlineRoundedIcon from "@mui/icons-material/ErrorOutlineRounded";
import StopCircleOutlinedIcon from "@mui/icons-material/StopCircleOutlined";
import AutoAwesomeRoundedIcon from "@mui/icons-material/AutoAwesomeRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import type { SubagentStatus, SubagentSummary } from "@hando/protocol";
import {
  filterSubagents,
  formatSubagentActivity,
  summarizeSubagents,
  type SubagentStatusFilter,
} from "../utils/subagentHelpers.js";

interface SubagentActivityBarProps {
  taskId: string;
  subagents: SubagentSummary[];
  activeSubagentId?: string | null;
  expandSignal?: number;
  onInspectSubagent: (subagentId: string) => void;
  isZh: boolean;
}

function SubagentStatusIcon({ status }: { status: SubagentStatus }) {
  if (status === "running") {
    return <CircularProgress size={14} thickness={5} sx={{ flexShrink: 0 }} />;
  }
  if (status === "completed") {
    return (
      <CheckCircleRoundedIcon
        sx={{ fontSize: 16, color: "success.main", flexShrink: 0 }}
      />
    );
  }
  if (status === "failed") {
    return (
      <ErrorOutlineRoundedIcon
        sx={{ fontSize: 16, color: "error.main", flexShrink: 0 }}
      />
    );
  }
  return (
    <StopCircleOutlinedIcon
      sx={{ fontSize: 16, color: "text.disabled", flexShrink: 0 }}
    />
  );
}

export const SubagentActivityBar = memo(function SubagentActivityBar({
  taskId,
  subagents,
  activeSubagentId = null,
  expandSignal = 0,
  onInspectSubagent,
  isZh,
}: SubagentActivityBarProps) {
  const summary = useMemo(() => summarizeSubagents(subagents), [subagents]);
  const [expanded, setExpanded] = useState<boolean>(() => summary.hasRunning);
  const [statusFilter, setStatusFilter] = useState<SubagentStatusFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const prevTaskIdRef = useRef<string>(taskId);
  const prevHasRunningRef = useRef<boolean>(summary.hasRunning);
  const userToggledWhileIdleRef = useRef<boolean>(false);
  const lastExpandSignalRef = useRef<number>(expandSignal);

  // Reset auto-expand and filter state when switching parent session
  useEffect(() => {
    if (prevTaskIdRef.current !== taskId) {
      prevTaskIdRef.current = taskId;
      prevHasRunningRef.current = summary.hasRunning;
      userToggledWhileIdleRef.current = false;
      setExpanded(summary.hasRunning);
      setStatusFilter("all");
      setSearchQuery("");
      return;
    }

    // Auto-expand whenever subagents start running; auto-collapse when all finish
    if (!prevHasRunningRef.current && summary.hasRunning) {
      userToggledWhileIdleRef.current = false;
      setExpanded(true);
    } else if (prevHasRunningRef.current && !summary.hasRunning) {
      if (!userToggledWhileIdleRef.current) {
        setExpanded(false);
      }
    }
    prevHasRunningRef.current = summary.hasRunning;
  }, [taskId, summary.hasRunning]);

  useEffect(() => {
    if (expandSignal > lastExpandSignalRef.current) {
      lastExpandSignalRef.current = expandSignal;
      setExpanded(true);
    }
  }, [expandSignal]);

  const showFilterToolbar = subagents.length > 5;
  const abnormalCount = summary.failedCount + summary.killedCount;

  const filteredSubagents = useMemo(
    () =>
      showFilterToolbar
        ? filterSubagents(subagents, statusFilter, searchQuery, isZh)
        : subagents,
    [showFilterToolbar, subagents, statusFilter, searchQuery, isZh],
  );

  if (subagents.length === 0) {
    return null;
  }

  const handleToggleExpanded = () => {
    if (!summary.hasRunning) {
      userToggledWhileIdleRef.current = true;
    }
    setExpanded((v) => !v);
  };

  const abnormalLabel =
    summary.failedCount === 0 && summary.killedCount > 0
      ? isZh
        ? "已终止"
        : "Stopped"
      : summary.failedCount > 0 && summary.killedCount > 0
        ? isZh
          ? "异常/终止"
          : "Error/Stopped"
        : isZh
          ? "异常"
          : "Error";

  const filterCapsules: Array<{
    key: SubagentStatusFilter;
    label: string;
    count: number;
  }> = [
    { key: "all", label: isZh ? "全部" : "All", count: summary.total },
    { key: "running", label: isZh ? "运行中" : "Running", count: summary.runningCount },
    { key: "completed", label: isZh ? "已完成" : "Done", count: summary.completedCount },
    { key: "abnormal", label: abnormalLabel, count: abnormalCount },
  ];

  const allKilledOnly =
    !summary.hasRunning &&
    summary.failedCount === 0 &&
    summary.completedCount === 0 &&
    summary.killedCount > 0;

  return (
    <Box sx={{ px: { xs: 1.5, sm: 2.5, lg: 4 }, pt: 0.5, pb: 0.25, flexShrink: 0 }}>
      <Paper
        variant="outlined"
        sx={{
          maxWidth: 800,
          mx: "auto",
          borderRadius: "14px",
          overflow: "hidden",
          borderColor: summary.hasRunning
            ? (t) =>
                t.palette.mode === "dark"
                  ? "rgba(138, 180, 248, 0.34)"
                  : "rgba(26, 115, 232, 0.26)"
            : "divider",
          bgcolor: summary.hasRunning
            ? (t) =>
                t.palette.mode === "dark"
                  ? "rgba(138, 180, 248, 0.055)"
                  : "rgba(238, 244, 255, 0.65)"
            : (t) =>
                t.palette.mode === "dark"
                  ? "rgba(255, 255, 255, 0.02)"
                  : "rgba(248, 250, 253, 0.9)",
          transition: "border-color 200ms ease, background-color 200ms ease",
        }}
      >
        {/* Summary / Toggle Header Bar */}
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          spacing={1}
          role="button"
          tabIndex={0}
          onClick={handleToggleExpanded}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              handleToggleExpanded();
            }
          }}
          sx={{
            px: 1.5,
            py: 0.8,
            cursor: "pointer",
            userSelect: "none",
            "&:hover": {
              bgcolor: (t) =>
                t.palette.mode === "dark"
                  ? "rgba(255,255,255,0.03)"
                  : "rgba(15,23,42,0.025)",
            },
          }}
        >
          <Stack direction="row" spacing={0.9} alignItems="center" sx={{ minWidth: 0, flex: 1 }}>
            {summary.hasRunning ? (
              <CircularProgress size={13} thickness={5} sx={{ flexShrink: 0 }} />
            ) : summary.failedCount > 0 ? (
              <ErrorOutlineRoundedIcon
                sx={{ fontSize: 15, color: "warning.main", flexShrink: 0 }}
              />
            ) : allKilledOnly ? (
              <StopCircleOutlinedIcon
                sx={{ fontSize: 15, color: "text.secondary", flexShrink: 0 }}
              />
            ) : (
              <AutoAwesomeRoundedIcon
                sx={{ fontSize: 15, color: "success.main", flexShrink: 0 }}
              />
            )}

            <Typography
              variant="caption"
              fontWeight={600}
              noWrap
              sx={{
                fontSize: 12,
                color: summary.hasRunning
                  ? "primary.main"
                  : allKilledOnly
                    ? "text.secondary"
                    : "text.primary",
              }}
            >
              {summary.hasRunning
                ? isZh
                  ? `子 Agent 并行协作中（${summary.runningCount} 个工作中 / 共 ${summary.total} 个）`
                  : `Subagents collaborating (${summary.runningCount} active of ${summary.total})`
                : summary.failedCount > 0
                  ? isZh
                    ? `子 Agent 协作已结束（共 ${summary.total} 个 · ${summary.failedCount} 个异常${
                        summary.killedCount > 0 ? ` · ${summary.killedCount} 已终止` : ""
                      }） · ${expanded ? "点击收起" : "点击展开查看详情"}`
                    : `Subagents finished (${summary.total} total · ${summary.failedCount} error${
                        summary.killedCount > 0 ? ` · ${summary.killedCount} stopped` : ""
                      }) · ${expanded ? "Click to collapse" : "Click to inspect"}`
                  : allKilledOnly
                    ? isZh
                      ? `子 Agent 已终止（共 ${summary.killedCount} 个已终止） · ${
                          expanded ? "点击收起" : "点击展开查看详情"
                        }`
                      : `Subagents stopped (${summary.killedCount} stopped) · ${
                          expanded ? "Click to collapse" : "Click to view details"
                        }`
                    : summary.killedCount > 0
                      ? isZh
                        ? `✨ 子 Agent 协作已完成（共 ${summary.total} 个 · ${summary.killedCount} 已终止） · ${
                            expanded ? "点击收起" : "点击展开查看详情"
                          }`
                        : `✨ Subagent collaboration completed (${summary.total} · ${summary.killedCount} stopped) · ${
                            expanded ? "Click to collapse" : "Click to view details"
                          }`
                      : isZh
                        ? `✨ 子 Agent 协作已完成（共 ${summary.total} 个） · ${
                            expanded ? "点击收起" : "点击展开查看详情"
                          }`
                        : `✨ Subagent collaboration completed (${summary.total}) · ${
                            expanded ? "Click to collapse" : "Click to view details"
                          }`}
            </Typography>
          </Stack>

          <Stack direction="row" spacing={0.6} alignItems="center" flexShrink={0}>
            {summary.completedCount > 0 && (
              <Chip
                size="small"
                label={
                  isZh
                    ? `${summary.completedCount} 完成`
                    : `${summary.completedCount} done`
                }
                sx={{
                  height: 19,
                  fontSize: 10.5,
                  fontWeight: 600,
                  bgcolor: (t) => alpha(t.palette.success.main, 0.12),
                  color: "success.main",
                  "& .MuiChip-label": { px: 0.7 },
                }}
              />
            )}
            {summary.failedCount > 0 && (
              <Chip
                size="small"
                label={
                  isZh
                    ? `${summary.failedCount} 异常`
                    : `${summary.failedCount} error`
                }
                sx={{
                  height: 19,
                  fontSize: 10.5,
                  fontWeight: 600,
                  bgcolor: (t) => alpha(t.palette.error.main, 0.12),
                  color: "error.main",
                  "& .MuiChip-label": { px: 0.7 },
                }}
              />
            )}
            {summary.killedCount > 0 && (
              <Chip
                size="small"
                label={
                  isZh
                    ? `${summary.killedCount} 已终止`
                    : `${summary.killedCount} stopped`
                }
                sx={{
                  height: 19,
                  fontSize: 10.5,
                  fontWeight: 600,
                  bgcolor: "action.hover",
                  color: "text.secondary",
                  "& .MuiChip-label": { px: 0.7 },
                }}
              />
            )}
            <ExpandMoreRoundedIcon
              sx={{
                fontSize: 17,
                color: "text.secondary",
                transform: expanded ? "rotate(180deg)" : "none",
                transition: "transform 180ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            />
          </Stack>
        </Stack>

        {/* Collapsible Subagent Filter Bar + Cards Grid */}
        <Collapse in={expanded} timeout={180} unmountOnExit>
          <Box
            sx={{
              borderTop: "1px solid",
              borderColor: "divider",
            }}
          >
            {showFilterToolbar && (
              <Stack
                direction={{ xs: "column", sm: "row" }}
                alignItems={{ xs: "stretch", sm: "center" }}
                justifyContent="space-between"
                spacing={0.75}
                sx={{
                  px: 1.25,
                  py: 0.7,
                  borderBottom: "1px solid",
                  borderColor: "divider",
                  bgcolor: (t) =>
                    t.palette.mode === "dark"
                      ? "rgba(255,255,255,0.018)"
                      : "rgba(15,23,42,0.018)",
                }}
              >
                {/* Status Filter Capsules */}
                <Stack
                  direction="row"
                  spacing={0.5}
                  alignItems="center"
                  sx={{
                    overflowX: "auto",
                    scrollbarWidth: "none",
                    "&::-webkit-scrollbar": { display: "none" },
                    flexShrink: 0,
                  }}
                >
                  {filterCapsules.map((cap) => {
                    const active = statusFilter === cap.key;
                    return (
                      <Chip
                        key={cap.key}
                        size="small"
                        clickable
                        onClick={() => setStatusFilter(cap.key)}
                        label={`${cap.label} ${cap.count}`}
                        variant={active ? "filled" : "outlined"}
                        color={
                          active
                            ? cap.key === "abnormal"
                              ? summary.failedCount > 0
                                ? "error"
                                : "default"
                              : cap.key === "completed"
                                ? "success"
                                : "primary"
                            : "default"
                        }
                        sx={{
                          height: 22,
                          fontSize: 11,
                          fontWeight: active ? 600 : 500,
                          opacity: !active && cap.count === 0 ? 0.55 : 1,
                          "& .MuiChip-label": { px: 0.85 },
                        }}
                      />
                    );
                  })}
                </Stack>

                {/* Quick Search Input */}
                <Box
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    gap: 0.5,
                    px: 1,
                    height: 25,
                    minWidth: { sm: 190, md: 230 },
                    borderRadius: "8px",
                    border: "1px solid",
                    borderColor: searchQuery ? "primary.main" : "divider",
                    bgcolor: "background.paper",
                    transition: "border-color 150ms ease",
                  }}
                >
                  <SearchRoundedIcon sx={{ fontSize: 14, color: "text.secondary", flexShrink: 0 }} />
                  <InputBase
                    fullWidth
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape" && searchQuery) {
                        e.stopPropagation();
                        setSearchQuery("");
                      }
                    }}
                    placeholder={
                      isZh ? "搜索角色名或当前动作…" : "Filter by role or activity…"
                    }
                    sx={{ fontSize: 11.5 }}
                  />
                  {searchQuery && (
                    <IconButton
                      size="small"
                      onClick={() => setSearchQuery("")}
                      sx={{ p: 0.15 }}
                    >
                      <CloseRoundedIcon sx={{ fontSize: 13 }} />
                    </IconButton>
                  )}
                </Box>
              </Stack>
            )}

            {/* Scrollable Subagent Cards Container (strictly capped at maxHeight: 230) */}
            <Box
              sx={{
                px: 1.25,
                pb: 1.15,
                pt: 0.75,
                maxHeight: 230,
                overflowY: "auto",
              }}
            >
              {filteredSubagents.length === 0 ? (
                <Stack
                  direction="row"
                  spacing={1}
                  alignItems="center"
                  justifyContent="center"
                  sx={{ py: 2.25 }}
                >
                  <Typography variant="caption" color="text.secondary" fontSize={12}>
                    {isZh ? "没有匹配当前筛选条件的子 Agent" : "No subagents match current filter"}
                  </Typography>
                  <Button
                    size="small"
                    onClick={() => {
                      setStatusFilter("all");
                      setSearchQuery("");
                    }}
                    sx={{ minWidth: 0, px: 0.9, py: 0.15, fontSize: 11.5, borderRadius: "999px" }}
                  >
                    {isZh ? "重置筛选" : "Reset"}
                  </Button>
                </Stack>
              ) : (
                <Box
                  sx={{
                    display: "grid",
                    gridTemplateColumns: {
                      xs: "1fr",
                      sm: filteredSubagents.length === 1 ? "1fr" : "1fr 1fr",
                    },
                    gap: 0.85,
                  }}
                >
                  {filteredSubagents.map((sub) => {
                    const isSelected = activeSubagentId === sub.id;
                    const activityText = formatSubagentActivity(sub, isZh);

                    return (
                      <Paper
                        key={sub.id}
                        variant="outlined"
                        role="button"
                        tabIndex={0}
                        onClick={() => onInspectSubagent(sub.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onInspectSubagent(sub.id);
                          }
                        }}
                        sx={{
                          px: 1.25,
                          py: 0.9,
                          borderRadius: "10px",
                          cursor: "pointer",
                          outline: "none",
                          borderColor: isSelected
                            ? "primary.main"
                            : sub.status === "running"
                              ? (t) =>
                                  t.palette.mode === "dark"
                                    ? "rgba(138, 180, 248, 0.28)"
                                    : "rgba(26, 115, 232, 0.22)"
                              : "divider",
                          bgcolor: isSelected
                            ? (t) =>
                                t.palette.mode === "dark"
                                  ? "rgba(138, 180, 248, 0.12)"
                                  : "rgba(26, 115, 232, 0.06)"
                            : "background.paper",
                          transition:
                            "border-color 150ms ease, background-color 150ms ease, box-shadow 150ms ease",
                          "& .sub-inspect-hint": {
                            opacity: isSelected ? 1 : 0.72,
                            transform: "translateX(0)",
                            transition:
                              "opacity 150ms ease, transform 150ms ease, color 150ms ease",
                          },
                          "&:hover, &:focus-visible": {
                            borderColor: "primary.main",
                            boxShadow: (t) =>
                              t.palette.mode === "dark"
                                ? "0 4px 14px rgba(0,0,0,0.32)"
                                : "0 3px 10px rgba(26,115,232,0.08)",
                            "& .sub-inspect-hint": {
                              opacity: 1,
                              color: "primary.main",
                              transform: "translateX(2px)",
                            },
                          },
                        }}
                      >
                        {/* Top Row: Status Icon + Role + TypeName + Step Count + Inspect CTA */}
                        <Stack
                          direction="row"
                          alignItems="center"
                          justifyContent="space-between"
                          spacing={0.75}
                          sx={{ mb: 0.4 }}
                        >
                          <Stack
                            direction="row"
                            spacing={0.75}
                            alignItems="center"
                            sx={{ minWidth: 0, flex: 1 }}
                          >
                            <SubagentStatusIcon status={sub.status} />

                            <Tooltip title={sub.role}>
                              <Typography
                                variant="body2"
                                fontWeight={600}
                                noWrap
                                sx={{ fontSize: 12.5, minWidth: 0 }}
                              >
                                {sub.role || (isZh ? "子 Agent" : "Subagent")}
                              </Typography>
                            </Tooltip>

                            {sub.typeName && (
                              <Chip
                                size="small"
                                label={sub.typeName}
                                variant="outlined"
                                sx={{
                                  height: 18,
                                  fontSize: 10,
                                  flexShrink: 0,
                                  fontFamily: '"JetBrains Mono", monospace',
                                  color: "text.secondary",
                                  "& .MuiChip-label": { px: 0.65 },
                                }}
                              />
                            )}

                            <Chip
                              size="small"
                              label={`Step ${sub.stepCount}`}
                              sx={{
                                height: 18,
                                fontSize: 10,
                                flexShrink: 0,
                                fontFamily: '"JetBrains Mono", monospace',
                                bgcolor: "action.hover",
                                color: "text.secondary",
                                "& .MuiChip-label": { px: 0.6 },
                              }}
                            />
                          </Stack>

                          <Stack
                            className="sub-inspect-hint"
                            direction="row"
                            spacing={0.25}
                            alignItems="center"
                            sx={{
                              flexShrink: 0,
                              color: isSelected ? "primary.main" : "text.secondary",
                            }}
                          >
                            <Typography
                              variant="caption"
                              fontWeight={600}
                              sx={{ fontSize: 11, whiteSpace: "nowrap" }}
                            >
                              {isZh ? "查看进展" : "Inspect"}
                            </Typography>
                            <ArrowForwardRoundedIcon sx={{ fontSize: 12 }} />
                          </Stack>
                        </Stack>

                        {/* Bottom Row: Current Live Tool / Thinking Activity */}
                        <Tooltip title={activityText} enterDelay={500}>
                          <Typography
                            variant="caption"
                            noWrap
                            sx={{
                              display: "block",
                              pl: 2.7,
                              fontSize: 11.5,
                              fontFamily: '"JetBrains Mono", "PingFang SC", monospace',
                              color:
                                sub.status === "running"
                                  ? "text.primary"
                                  : sub.status === "failed"
                                    ? "error.main"
                                    : "text.secondary",
                              opacity: sub.status === "running" ? 0.92 : 0.78,
                            }}
                          >
                            {activityText}
                          </Typography>
                        </Tooltip>
                      </Paper>
                    );
                  })}
                </Box>
              )}
            </Box>
          </Box>
        </Collapse>
      </Paper>
    </Box>
  );
});
