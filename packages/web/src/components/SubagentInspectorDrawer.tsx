import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Avatar,
  Box,
  Button,
  Chip,
  CircularProgress,
  Drawer,
  IconButton,
  InputBase,
  LinearProgress,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import { alpha } from "@mui/material/styles";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import CheckCircleRoundedIcon from "@mui/icons-material/CheckCircleRounded";
import ErrorOutlineRoundedIcon from "@mui/icons-material/ErrorOutlineRounded";
import StopCircleOutlinedIcon from "@mui/icons-material/StopCircleOutlined";
import ArrowDownwardRoundedIcon from "@mui/icons-material/ArrowDownwardRounded";
import AccountTreeOutlinedIcon from "@mui/icons-material/AccountTreeOutlined";
import TerminalOutlinedIcon from "@mui/icons-material/TerminalOutlined";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import TimerOutlinedIcon from "@mui/icons-material/TimerOutlined";
import type {
  HarnessModelConfig,
  SubagentStatus,
  SubagentSummary,
  UnifiedEvent,
  WsClientMessage,
} from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";
import { localizeDelegationPrefix, localizeSystemNotice } from "../i18n.js";
import { ChatTimeline, groupTimelineEvents } from "./ChatTimeline.js";
import { buildSubagentReportMarkdown } from "../utils/exportSessionMarkdown.js";
import { isEditableElement, isImeComposing } from "../utils/keyboardHelpers.js";
import {
  filterSubagents,
  formatSubagentActivity,
  formatSubagentDuration,
  formatSubagentStatus,
  localizeSubagentActivityText,
  summarizeSubagents,
  type SubagentStatusFilter,
} from "../utils/subagentHelpers.js";

export interface SubagentSyncedPayload {
  taskId: string;
  subagentId: string;
  subagent: SubagentSummary;
  events: UnifiedEvent[];
  syncedAt: string;
  watching: boolean;
}

export interface SubagentInspectorDrawerProps {
  open: boolean;
  taskId: string;
  parentTaskTitle?: string;
  subagentId: string;
  subagents: SubagentSummary[];
  harnessModels: HarnessModelConfig;
  wsConnected: boolean;
  sendWs: (msg: WsClientMessage) => void;
  getCachedSubagentSync?: (
    taskId: string,
    subagentId: string,
  ) => SubagentSyncedPayload | undefined;
  subscribeSubagentSync: (
    listener: (payload: SubagentSyncedPayload) => void,
  ) => () => void;
  onSelectSubagent: (subagentId: string) => void;
  onSelectTask: (taskId: string) => void;
  onClose: () => void;
  onCopy: (text: string) => void;
  getHarnessLabel: (id: string) => string;
  isZh: boolean;
}

const EMPTY_EVENTS: UnifiedEvent[] = [];

function StatusBadgeIcon({ status }: { status: SubagentStatus }) {
  if (status === "running") {
    return <CircularProgress size={11} thickness={5} />;
  }
  if (status === "completed") {
    return <CheckCircleRoundedIcon sx={{ fontSize: 14, color: "success.main" }} />;
  }
  if (status === "failed") {
    return <ErrorOutlineRoundedIcon sx={{ fontSize: 14, color: "error.main" }} />;
  }
  return <StopCircleOutlinedIcon sx={{ fontSize: 14, color: "text.disabled" }} />;
}

export const SubagentInspectorDrawer = memo(function SubagentInspectorDrawer({
  open,
  taskId,
  parentTaskTitle,
  subagentId,
  subagents,
  harnessModels,
  wsConnected,
  sendWs,
  getCachedSubagentSync,
  subscribeSubagentSync,
  onSelectSubagent,
  onSelectTask,
  onClose,
  onCopy,
  getHarnessLabel,
  isZh,
}: SubagentInspectorDrawerProps) {
  const [detailSubagent, setDetailSubagent] = useState<SubagentSummary | null>(null);
  const [events, setEvents] = useState<UnifiedEvent[]>(EMPTY_EVENTS);
  const [loading, setLoading] = useState(false);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [watchingLive, setWatchingLive] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>("");
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [siblingStatusFilter, setSiblingStatusFilter] =
    useState<SubagentStatusFilter>("all");
  const [siblingSearchQuery, setSiblingSearchQuery] = useState("");

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pillsScrollRef = useRef<HTMLDivElement | null>(null);
  const pillElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const wsDeliveredForKeyRef = useRef<Map<string, number>>(new Map());
  const shouldAutoScrollRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const scrollRafRef = useRef(0);
  const isZhRef = useRef(isZh);
  isZhRef.current = isZh;

  useEffect(() => {
    if (!open) {
      wsDeliveredForKeyRef.current.clear();
    }
  }, [open]);

  useEffect(() => {
    setSiblingStatusFilter("all");
    setSiblingSearchQuery("");
  }, [taskId]);

  const siblingSummary = useMemo(() => summarizeSubagents(subagents), [subagents]);
  const showSiblingFilters = subagents.length > 5;
  const filteredSiblings = useMemo(
    () =>
      showSiblingFilters
        ? filterSubagents(subagents, siblingStatusFilter, siblingSearchQuery, isZh)
        : subagents,
    [showSiblingFilters, subagents, siblingStatusFilter, siblingSearchQuery, isZh],
  );

  // Keyboard `[` and `]` (or `Alt+ArrowLeft` / `Alt+ArrowRight`) cycles visible sibling subagents
  useEffect(() => {
    if (!open || filteredSiblings.length <= 1) return;
    function onDrawerKeyDown(e: KeyboardEvent) {
      if (e.repeat || isImeComposing(e)) return;
      if (isEditableElement(e.target) || isEditableElement(document.activeElement)) {
        return;
      }
      const noMods = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
      const altOnly = e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey;
      const isPrev = (noMods && e.key === "[") || (altOnly && e.key === "ArrowLeft");
      const isNext = (noMods && e.key === "]") || (altOnly && e.key === "ArrowRight");
      if (!isPrev && !isNext) return;

      e.preventDefault();
      const currIdx = filteredSiblings.findIndex((s) => s.id === subagentId);
      const len = filteredSiblings.length;
      const nextIdx =
        currIdx === -1
          ? 0
          : isPrev
            ? (currIdx - 1 + len) % len
            : (currIdx + 1) % len;
      const target = filteredSiblings[nextIdx];
      if (target && target.id !== subagentId) {
        onSelectSubagent(target.id);
      }
    }
    window.addEventListener("keydown", onDrawerKeyDown);
    return () => window.removeEventListener("keydown", onDrawerKeyDown);
  }, [open, filteredSiblings, subagentId, onSelectSubagent]);

  // Smoothly auto-center the active sibling pill inside the horizontal switcher strip
  useEffect(() => {
    if (!open || subagents.length <= 1) return;
    const raf = window.requestAnimationFrame(() => {
      const container = pillsScrollRef.current;
      const pill = pillElsRef.current.get(subagentId);
      if (!container || !pill) return;
      const targetLeft =
        pill.offsetLeft - container.clientWidth / 2 + pill.offsetWidth / 2;
      container.scrollTo({
        left: Math.max(0, targetLeft),
        behavior: "smooth",
      });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, subagentId, filteredSiblings.length, subagents.length]);

  const listMatchSubagent = useMemo(
    () => subagents.find((s) => s.id === subagentId) ?? null,
    [subagents, subagentId],
  );

  // Prefer freshest metadata between parent subagents list and drawer detail snapshot
  const effectiveSubagent = useMemo<SubagentSummary | null>(() => {
    if (!detailSubagent || detailSubagent.id !== subagentId) {
      return listMatchSubagent;
    }
    if (!listMatchSubagent) {
      return detailSubagent;
    }
    const detailTs = Date.parse(detailSubagent.updatedAt) || 0;
    const listTs = Date.parse(listMatchSubagent.updatedAt) || 0;
    return listTs > detailTs
      ? {
          ...detailSubagent,
          ...listMatchSubagent,
          prompt: listMatchSubagent.prompt ?? detailSubagent.prompt,
        }
      : {
          ...listMatchSubagent,
          ...detailSubagent,
          prompt: detailSubagent.prompt ?? listMatchSubagent.prompt,
        };
  }, [detailSubagent, listMatchSubagent, subagentId]);

  // Fetch HTTP snapshot on open/tab-switch/manual-refresh with StrictMode-clean AbortController protection
  useEffect(() => {
    if (!open || !taskId || !subagentId) return;

    const cached = getCachedSubagentSync?.(taskId, subagentId);
    if (cached) {
      setDetailSubagent(cached.subagent);
      setEvents(cached.events);
      setWatchingLive(cached.watching);
      setLastSyncedAt(cached.syncedAt);
      setLoadError(null);
    } else {
      setEvents(EMPTY_EVENTS);
      setDetailSubagent(null);
      setLoadError(null);
    }

    const controller = new AbortController();
    let startedFetch = false;
    if (!cached) {
      setLoading(true);
    }

    const initTimer = window.setTimeout(() => {
      startedFetch = true;
      fetch(
        `/api/tasks/${encodeURIComponent(taskId)}/subagents/${encodeURIComponent(subagentId)}`,
        { signal: controller.signal },
      )
        .then(async (res) => {
          if (!res.ok) {
            const err = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(err.error || `HTTP ${res.status}`);
          }
          return (await res.json()) as {
            taskId: string;
            subagent: SubagentSummary;
            events: UnifiedEvent[];
          };
        })
        .then((data) => {
          if (controller.signal.aborted) return;
          const syncKey = `${taskId}::${subagentId}`;
          const incomingEvents = Array.isArray(data.events) ? data.events : EMPTY_EVENTS;
          const wsDeliveredCount = wsDeliveredForKeyRef.current.get(syncKey);
          // Prevent slower initial HTTP fetch (`refreshNonce === 0`) from overwriting fresher/longer WS events
          if (
            refreshNonce === 0 &&
            wsDeliveredCount !== undefined &&
            wsDeliveredCount >= incomingEvents.length
          ) {
            return;
          }
          if (data.subagent) setDetailSubagent(data.subagent);
          setEvents(incomingEvents);
          setLastSyncedAt(new Date().toISOString());
          setLoadError(null);
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === "AbortError") return;
          setLoadError(
            err instanceof Error
              ? err.message
              : isZhRef.current
                ? "加载子 Agent 工作轨迹失败"
                : "Failed to load subagent timeline",
          );
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
            setManualRefreshing(false);
          }
        });
    }, 0);

    return () => {
      window.clearTimeout(initTimer);
      if (startedFetch) {
        controller.abort();
      }
    };
  }, [open, taskId, subagentId, refreshNonce, getCachedSubagentSync]);

  // Subscribe to live WS `subagent_watch` / `subagent_events_synced` stream while open
  useEffect(() => {
    if (!open || !taskId || !subagentId) return;

    const unsubscribe = subscribeSubagentSync((payload) => {
      if (payload.taskId !== taskId || payload.subagentId !== subagentId) return;
      wsDeliveredForKeyRef.current.set(
        `${payload.taskId}::${payload.subagentId}`,
        payload.events.length,
      );
      setDetailSubagent(payload.subagent);
      setEvents(payload.events);
      setWatchingLive(payload.watching);
      setLastSyncedAt(payload.syncedAt);
      setLoading(false);
      setLoadError(null);
    });

    if (wsConnected) {
      sendWs({ type: "subagent_watch", taskId, subagentId });
    }

    return () => {
      unsubscribe();
      if (wsConnected) {
        sendWs({ type: "subagent_unwatch", taskId, subagentId });
      }
    };
  }, [open, taskId, subagentId, wsConnected, sendWs, subscribeSubagentSync]);

  // Synthesize initial delegated prompt bubble if backend events omitted user_message,
  // and localize fallback system/activity events cleanly when `!isZh`.
  const displayEvents = useMemo<UnifiedEvent[]>(() => {
    const localizedBase = isZh
      ? events
      : events.map((evt) => {
          if (evt.type === "user_message") {
            const nextContent = localizeDelegationPrefix(evt.content, false);
            return nextContent === evt.content ? evt : { ...evt, content: nextContent };
          }
          if (evt.type === "system_notice") {
            const msg = localizeSubagentActivityText(
              localizeSystemNotice(evt.message, false),
              false,
            );
            return msg === evt.message ? evt : { ...evt, message: msg };
          }
          if (evt.type === "assistant_message") {
            const isSyntheticSubEvt =
              evt.id.startsWith("evt_sub_reply_") || evt.id.startsWith("evt_sub_running_");
            const nextContent = evt.content
              ? localizeDelegationPrefix(
                  isSyntheticSubEvt
                    ? localizeSubagentActivityText(evt.content, false)
                    : evt.content,
                  false,
                )
              : evt.content;
            const nextThinking =
              isSyntheticSubEvt && evt.thinking
                ? localizeSubagentActivityText(evt.thinking, false)
                : evt.thinking;
            if (nextContent === evt.content && nextThinking === evt.thinking) {
              return evt;
            }
            return { ...evt, content: nextContent, thinking: nextThinking };
          }
          return evt;
        });

    const rawPromptText = effectiveSubagent?.prompt?.trim();
    const promptText = rawPromptText
      ? localizeDelegationPrefix(rawPromptText, isZh)
      : undefined;
    if (!promptText) return localizedBase;
    const alreadyHasUserMsg = localizedBase.some((e) => e.type === "user_message");
    if (alreadyHasUserMsg) return localizedBase;

    const syntheticPromptEvt: UnifiedEvent = {
      id: `sub_delegated_prompt_${effectiveSubagent!.id}`,
      taskId,
      harnessId: effectiveSubagent!.harnessId,
      timestamp:
        effectiveSubagent!.startedAt ||
        localizedBase[0]?.timestamp ||
        effectiveSubagent!.updatedAt,
      type: "user_message",
      content: promptText,
    };
    return [syntheticPromptEvt, ...localizedBase];
  }, [events, effectiveSubagent, taskId, isZh]);

  const groupedTimeline = useMemo(
    () => groupTimelineEvents(displayEvents),
    [displayEvents],
  );

  const lastEventSig = useMemo(() => {
    const last = displayEvents[displayEvents.length - 1];
    if (!last) return "empty";
    const bodyLen =
      last.type === "assistant_message"
        ? `${last.content.length}:${last.thinking?.length ?? 0}`
        : last.type === "plan_steps"
          ? last.steps.map((s) => `${s.status}:${s.title}`).join("|")
          : "";
    return `${displayEvents.length}:${last.id}:${bodyLen}`;
  }, [displayEvents]);

  // Reset scroll to bottom when switching subagent tab
  useEffect(() => {
    if (!open) return;
    shouldAutoScrollRef.current = true;
    setShowScrollBottom(false);
    cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
      }
    });
    return () => cancelAnimationFrame(scrollRafRef.current);
  }, [open, subagentId]);

  // Smooth rAF auto-scroll during live subagent streaming
  useEffect(() => {
    if (!open || !shouldAutoScrollRef.current) return;
    cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(() => {
      const el = scrollRef.current;
      if (el && shouldAutoScrollRef.current) {
        el.scrollTop = el.scrollHeight;
        lastScrollTopRef.current = el.scrollTop;
        setShowScrollBottom(false);
      }
    });
    return () => cancelAnimationFrame(scrollRafRef.current);
  }, [open, lastEventSig]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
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
    const shouldShow = distFromBottom > 200;
    setShowScrollBottom((prev) => (prev === shouldShow ? prev : shouldShow));
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    shouldAutoScrollRef.current = true;
    setShowScrollBottom(false);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, []);

  const isRunning = effectiveSubagent?.status === "running";
  const harnessId = effectiveSubagent?.harnessId ?? "agy";
  const acc = HARNESS_ACCENTS[harnessId] ?? HARNESS_ACCENTS.custom;
  const displayModel = effectiveSubagent?.model || harnessModels[harnessId];
  const activityText = effectiveSubagent
    ? formatSubagentActivity(effectiveSubagent, isZh)
    : "";
  const durationLabel = useMemo(
    () =>
      effectiveSubagent
        ? formatSubagentDuration(effectiveSubagent.startedAt, effectiveSubagent.updatedAt)
        : null,
    [effectiveSubagent?.startedAt, effectiveSubagent?.updatedAt],
  );

  const handleCopyReport = useCallback(() => {
    if (!effectiveSubagent) return;
    const md = buildSubagentReportMarkdown({
      subagent: effectiveSubagent,
      parentTaskTitle,
      items: groupedTimeline,
      harnessModels,
      getHarnessLabel,
      isZh,
    });
    onCopy(md);
  }, [
    effectiveSubagent,
    parentTaskTitle,
    groupedTimeline,
    harnessModels,
    getHarnessLabel,
    isZh,
    onCopy,
  ]);

  const syncedTimeLabel = useMemo(() => {
    if (!lastSyncedAt) return "";
    const ms = Date.parse(lastSyncedAt);
    if (!Number.isFinite(ms)) return "";
    return new Date(ms).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }, [lastSyncedAt]);

  return (
    <Drawer
      anchor="right"
      open={open}
      onClose={onClose}
      slotProps={{
        backdrop: {
          sx: {
            backdropFilter: "blur(3px)",
            bgcolor: (t) =>
              t.palette.mode === "dark"
                ? "rgba(6, 8, 12, 0.52)"
                : "rgba(15, 23, 42, 0.22)",
          },
        },
        paper: {
          elevation: 0,
          sx: {
            width: { xs: "100vw", sm: 540, md: 640 },
            maxWidth: "100vw",
            height: "100%",
            display: "flex",
            flexDirection: "column",
            bgcolor: "background.paper",
            borderLeft: "1px solid",
            borderColor: "divider",
            outline: "none",
            boxShadow: (t) =>
              t.palette.mode === "dark"
                ? "-16px 0 48px rgba(0, 0, 0, 0.65)"
                : "-12px 0 40px rgba(15, 23, 42, 0.12)",
          },
        },
      }}
    >
      {/* Frosted Glass Sticky Top Bar + Sibling Subagent Tabs */}
      <Box
        sx={{
          px: 2.25,
          pt: 1.5,
          pb: 1.25,
          flexShrink: 0,
          borderBottom: "1px solid",
          borderColor: "divider",
          bgcolor: (t) =>
            t.palette.mode === "dark"
              ? "rgba(23, 25, 30, 0.88)"
              : "rgba(255, 255, 255, 0.90)",
          backdropFilter: "blur(12px)",
          zIndex: 2,
        }}
      >
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          spacing={1}
        >
          <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0, flex: 1 }}>
            <Typography variant="subtitle2" fontWeight={700} sx={{ fontSize: 14, flexShrink: 0 }}>
              {isZh ? "子 Agent 实时工作透视" : "Subagent Live Inspector"}
            </Typography>
            {parentTaskTitle && (
              <Typography
                variant="caption"
                color="text.secondary"
                noWrap
                sx={{ minWidth: 0, fontSize: 11.5 }}
              >
                · {parentTaskTitle}
              </Typography>
            )}
          </Stack>

          <Stack direction="row" spacing={0.5} alignItems="center" flexShrink={0}>
            {effectiveSubagent && (
              <Tooltip
                title={
                  isZh
                    ? "复制当前子 Agent 完整 Markdown 执行报告"
                    : "Copy full subagent execution report as Markdown"
                }
              >
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<ContentCopyRoundedIcon sx={{ fontSize: "13px !important" }} />}
                  onClick={handleCopyReport}
                  sx={{
                    height: 26,
                    px: 1,
                    borderRadius: "999px",
                    fontSize: 11.5,
                    fontWeight: 600,
                    borderColor: "divider",
                    color: "text.secondary",
                    whiteSpace: "nowrap",
                    "&:hover": { borderColor: "primary.main", color: "primary.main" },
                  }}
                >
                  {isZh ? "复制报告 (.md)" : "Copy Report (.md)"}
                </Button>
              </Tooltip>
            )}

            <Tooltip
              title={
                isZh
                  ? `手动刷新子 Agent 时间线${syncedTimeLabel ? `（上次同步 ${syncedTimeLabel}）` : ""}`
                  : `Refresh subagent timeline${syncedTimeLabel ? ` (synced ${syncedTimeLabel})` : ""}`
              }
            >
              <span>
                <IconButton
                  size="small"
                  disabled={manualRefreshing || loading}
                  onClick={() => {
                    setManualRefreshing(true);
                    setRefreshNonce((v) => v + 1);
                  }}
                >
                  {manualRefreshing ? (
                    <CircularProgress size={15} />
                  ) : (
                    <RefreshRoundedIcon fontSize="small" />
                  )}
                </IconButton>
              </span>
            </Tooltip>

            <Tooltip title={isZh ? "关闭抽屉 (Esc)" : "Close (Esc)"}>
              <IconButton size="small" onClick={onClose}>
                <CloseRoundedIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Stack>
        </Stack>

        {/* Compact Filter + Horizontal Sibling Subagent Switcher Pills */}
        {subagents.length > 1 && (
          <Box sx={{ mt: 1.05 }}>
            {showSiblingFilters && (
              <Stack
                direction="row"
                spacing={0.65}
                alignItems="center"
                justifyContent="space-between"
                sx={{ mb: 0.75, flexWrap: "wrap", rowGap: 0.6 }}
              >
                <Stack
                  direction="row"
                  spacing={0.45}
                  alignItems="center"
                  sx={{
                    overflowX: "auto",
                    scrollbarWidth: "none",
                    "&::-webkit-scrollbar": { display: "none" },
                  }}
                >
                  {(
                    [
                      {
                        key: "all" as const,
                        label: isZh ? "全部" : "All",
                        count: siblingSummary.total,
                      },
                      {
                        key: "running" as const,
                        label: isZh ? "运行中" : "Running",
                        count: siblingSummary.runningCount,
                      },
                      {
                        key: "completed" as const,
                        label: isZh ? "已完成" : "Done",
                        count: siblingSummary.completedCount,
                      },
                      {
                        key: "abnormal" as const,
                        label:
                          siblingSummary.failedCount === 0 && siblingSummary.killedCount > 0
                            ? isZh
                              ? "已终止"
                              : "Stopped"
                            : isZh
                              ? "异常"
                              : "Error",
                        count: siblingSummary.failedCount + siblingSummary.killedCount,
                      },
                    ]
                  ).map((cap) => {
                    const active = siblingStatusFilter === cap.key;
                    return (
                      <Chip
                        key={cap.key}
                        size="small"
                        clickable
                        onClick={() => setSiblingStatusFilter(cap.key)}
                        label={`${cap.label} ${cap.count}`}
                        variant={active ? "filled" : "outlined"}
                        color={
                          active
                            ? cap.key === "abnormal"
                              ? "error"
                              : cap.key === "completed"
                                ? "success"
                                : "primary"
                            : "default"
                        }
                        sx={{
                          height: 21,
                          fontSize: 10.5,
                          fontWeight: active ? 600 : 500,
                          opacity: !active && cap.count === 0 ? 0.55 : 1,
                          "& .MuiChip-label": { px: 0.75 },
                        }}
                      />
                    );
                  })}
                </Stack>

                <Box
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    gap: 0.5,
                    px: 0.9,
                    height: 24,
                    flex: "1 1 160px",
                    maxWidth: 230,
                    borderRadius: "8px",
                    border: "1px solid",
                    borderColor: siblingSearchQuery ? "primary.main" : "divider",
                    bgcolor: "background.paper",
                    transition: "border-color 150ms ease",
                  }}
                >
                  <SearchRoundedIcon
                    sx={{ fontSize: 13.5, color: "text.secondary", flexShrink: 0 }}
                  />
                  <InputBase
                    fullWidth
                    value={siblingSearchQuery}
                    onChange={(e) => setSiblingSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposing(e)) return;
                      if (e.key === "Escape" && siblingSearchQuery) {
                        e.stopPropagation();
                        setSiblingSearchQuery("");
                      } else if (
                        e.key === "Enter" &&
                        filteredSiblings.length > 0
                      ) {
                        e.preventDefault();
                        onSelectSubagent(filteredSiblings[0].id);
                      }
                    }}
                    placeholder={
                      isZh ? "秒搜子 Agent 角色 / 动作…" : "Search role or activity…"
                    }
                    sx={{ fontSize: 11.5 }}
                  />
                  {siblingSearchQuery && (
                    <IconButton
                      size="small"
                      onClick={() => setSiblingSearchQuery("")}
                      sx={{ p: 0.15 }}
                    >
                      <CloseRoundedIcon sx={{ fontSize: 12.5 }} />
                    </IconButton>
                  )}
                </Box>
              </Stack>
            )}

            {filteredSiblings.length === 0 ? (
              <Stack
                direction="row"
                spacing={0.75}
                alignItems="center"
                sx={{ py: 0.3 }}
              >
                <Typography variant="caption" color="text.secondary" fontSize={11.5}>
                  {isZh ? "无匹配子 Agent" : "No matching subagents"}
                </Typography>
                <Button
                  size="small"
                  onClick={() => {
                    setSiblingStatusFilter("all");
                    setSiblingSearchQuery("");
                  }}
                  sx={{ minWidth: 0, px: 0.75, py: 0.1, fontSize: 11, borderRadius: "999px" }}
                >
                  {isZh ? "重置筛选" : "Reset"}
                </Button>
              </Stack>
            ) : (
              <Stack
                ref={pillsScrollRef}
                direction="row"
                spacing={0.65}
                alignItems="center"
                sx={{
                  position: "relative",
                  pb: 0.25,
                  overflowX: "auto",
                  scrollbarWidth: "none",
                  "&::-webkit-scrollbar": { display: "none" },
                }}
              >
                {filteredSiblings.map((sibling) => {
                  const active = sibling.id === subagentId;
                  return (
                    <Chip
                      key={sibling.id}
                      ref={(node) => {
                        if (node) {
                          pillElsRef.current.set(sibling.id, node);
                        } else {
                          pillElsRef.current.delete(sibling.id);
                        }
                      }}
                      size="small"
                      clickable
                      onClick={() => onSelectSubagent(sibling.id)}
                      icon={
                        <Box sx={{ display: "inline-flex", alignItems: "center", ml: 0.75 }}>
                          <StatusBadgeIcon status={sibling.status} />
                        </Box>
                      }
                      label={`${sibling.role || (isZh ? "子 Agent" : "Subagent")} · Step ${
                        sibling.stepCount
                      }`}
                      variant={active ? "filled" : "outlined"}
                      color={active ? "primary" : "default"}
                      sx={{
                        height: 25,
                        fontSize: 11.5,
                        fontWeight: active ? 600 : 500,
                        flexShrink: 0,
                        maxWidth: 230,
                      }}
                    />
                  );
                })}
              </Stack>
            )}
          </Box>
        )}
      </Box>

      {isRunning && <LinearProgress sx={{ height: 2, flexShrink: 0 }} />}

      {/* Subagent Metadata Summary Card */}
      {effectiveSubagent && (
        <Box
          sx={{
            px: 2.25,
            py: 1.35,
            flexShrink: 0,
            borderBottom: "1px solid",
            borderColor: "divider",
            bgcolor: (t) =>
              t.palette.mode === "dark"
                ? "rgba(255, 255, 255, 0.018)"
                : "rgba(248, 250, 253, 0.85)",
          }}
        >
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
            spacing={1}
            flexWrap="wrap"
            useFlexGap
            sx={{ mb: 0.75 }}
          >
            <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0, flex: 1 }}>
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

              <Typography variant="subtitle2" fontWeight={700} noWrap sx={{ fontSize: 14 }}>
                {effectiveSubagent.role || (isZh ? "后台子 Agent" : "Background Subagent")}
              </Typography>

              {effectiveSubagent.typeName && (
                <Chip
                  size="small"
                  variant="outlined"
                  icon={<AccountTreeOutlinedIcon sx={{ fontSize: "12px !important" }} />}
                  label={effectiveSubagent.typeName}
                  sx={{
                    height: 21,
                    fontSize: 10.5,
                    fontFamily: '"JetBrains Mono", monospace',
                    flexShrink: 0,
                  }}
                />
              )}

              {displayModel && (
                <Chip
                  size="small"
                  variant="outlined"
                  label={displayModel}
                  sx={{
                    height: 21,
                    maxWidth: 175,
                    fontSize: 10.5,
                    fontFamily: '"JetBrains Mono", monospace',
                    color: "text.secondary",
                    flexShrink: 0,
                  }}
                />
              )}
            </Stack>

            <Stack direction="row" spacing={0.65} alignItems="center" flexShrink={0}>
              {durationLabel && (
                <Tooltip title={isZh ? "子 Agent 执行耗时" : "Execution duration"}>
                  <Chip
                    size="small"
                    icon={<TimerOutlinedIcon sx={{ fontSize: "13px !important" }} />}
                    label={durationLabel}
                    sx={{
                      height: 22,
                      fontSize: 11,
                      fontFamily: '"JetBrains Mono", monospace',
                      bgcolor: "action.hover",
                    }}
                  />
                </Tooltip>
              )}

              <Chip
                size="small"
                label={`Step ${effectiveSubagent.stepCount}`}
                sx={{
                  height: 22,
                  fontSize: 11,
                  fontFamily: '"JetBrains Mono", monospace',
                  bgcolor: "action.hover",
                }}
              />

              {isRunning ? (
                <Chip
                  size="small"
                  variant="outlined"
                  icon={
                    <Box
                      sx={{
                        width: 7,
                        height: 7,
                        ml: "8px !important",
                        borderRadius: "50%",
                        bgcolor: "success.main",
                        boxShadow: (t) => `0 0 0 3px ${alpha(t.palette.success.main, 0.24)}`,
                        "@keyframes handoSubLivePulse": {
                          "0%, 100%": { opacity: 1, transform: "scale(1)" },
                          "50%": { opacity: 0.4, transform: "scale(0.84)" },
                        },
                        animation: "handoSubLivePulse 1.8s ease-in-out infinite",
                      }}
                    />
                  }
                  label={
                    watchingLive || wsConnected
                      ? isZh
                        ? "实时同步进展中"
                        : "Live streaming"
                      : formatSubagentStatus(effectiveSubagent.status, isZh)
                  }
                  sx={{
                    height: 22,
                    fontSize: 11,
                    fontWeight: 600,
                    color: "success.main",
                    borderColor: (t) => alpha(t.palette.success.main, 0.35),
                    bgcolor: (t) => alpha(t.palette.success.main, 0.08),
                  }}
                />
              ) : (
                <Chip
                  size="small"
                  variant="outlined"
                  color={
                    effectiveSubagent.status === "completed"
                      ? "success"
                      : effectiveSubagent.status === "failed"
                        ? "error"
                        : "default"
                  }
                  label={formatSubagentStatus(effectiveSubagent.status, isZh)}
                  sx={{ height: 22, fontSize: 11, fontWeight: 600 }}
                />
              )}
            </Stack>
          </Stack>

          {activityText && (
            <Paper
              variant="outlined"
              sx={{
                px: 1.15,
                py: 0.55,
                borderRadius: "8px",
                display: "flex",
                alignItems: "center",
                gap: 0.85,
                bgcolor: "background.paper",
              }}
            >
              {isRunning ? (
                <CircularProgress size={11} thickness={5} sx={{ flexShrink: 0 }} />
              ) : (
                <TerminalOutlinedIcon
                  sx={{ fontSize: 14, color: "text.secondary", flexShrink: 0 }}
                />
              )}
              <Typography
                variant="caption"
                noWrap
                sx={{
                  fontSize: 11.5,
                  fontFamily: '"JetBrains Mono", "PingFang SC", monospace',
                  color: "text.secondary",
                  flex: 1,
                }}
              >
                {activityText}
              </Typography>
            </Paper>
          )}
        </Box>
      )}

      {/* Scrollable Subagent ChatTimeline Body */}
      <Box
        sx={{
          position: "relative",
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
        }}
      >
        <Box
          ref={scrollRef}
          onScroll={handleScroll}
          onWheel={(e) => {
            if (e.deltaY < 0) shouldAutoScrollRef.current = false;
          }}
          sx={{
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            px: { xs: 2, sm: 2.75 },
            py: 2.5,
          }}
        >
          {loading && displayEvents.length === 0 ? (
            <Stack
              alignItems="center"
              justifyContent="center"
              spacing={1.25}
              sx={{ py: 8, color: "text.secondary" }}
            >
              <CircularProgress size={22} />
              <Typography variant="body2" fontSize={13}>
                {isZh ? "正在读取子 Agent 执行轨迹…" : "Loading subagent execution trace…"}
              </Typography>
            </Stack>
          ) : loadError && displayEvents.length === 0 ? (
            <Alert
              severity="error"
              variant="outlined"
              sx={{ borderRadius: "12px" }}
              action={
                <Button
                  size="small"
                  color="inherit"
                  onClick={() => setRefreshNonce((v) => v + 1)}
                >
                  {isZh ? "重试" : "Retry"}
                </Button>
              }
            >
              {loadError}
            </Alert>
          ) : groupedTimeline.length === 0 ? (
            <Stack
              alignItems="center"
              justifyContent="center"
              spacing={1}
              sx={{ py: 8, textAlign: "center", color: "text.secondary" }}
            >
              {isRunning && <CircularProgress size={18} />}
              <Typography variant="body2" fontSize={13}>
                {isRunning
                  ? isZh
                    ? "子 Agent 已启动，等待首条输出与工具调用…"
                    : "Subagent started — waiting for first thought & tool call…"
                  : isZh
                    ? "暂无可展示的子 Agent 事件记录"
                    : "No subagent transcript events recorded yet"}
              </Typography>
            </Stack>
          ) : (
            <ChatTimeline
              items={groupedTimeline}
              isTaskRunning={Boolean(isRunning)}
              selectedTaskId={taskId}
              harnessModels={harnessModels}
              getHarnessLabel={getHarnessLabel}
              onCopy={onCopy}
              onSelectTask={(tid) => {
                onClose();
                onSelectTask(tid);
              }}
              isZh={isZh}
            />
          )}
        </Box>

        {/* Floating "↓ Scroll to bottom" capsule inside Drawer */}
        {showScrollBottom && displayEvents.length > 0 && (
          <Box
            sx={{
              position: "absolute",
              bottom: 14,
              right: 20,
              zIndex: 5,
            }}
          >
            <Button
              size="small"
              variant="outlined"
              onClick={scrollToBottom}
              startIcon={
                isRunning ? (
                  <CircularProgress size={10} thickness={5} />
                ) : (
                  <ArrowDownwardRoundedIcon sx={{ fontSize: "14px !important" }} />
                )
              }
              endIcon={
                isRunning ? (
                  <ArrowDownwardRoundedIcon sx={{ fontSize: "14px !important" }} />
                ) : undefined
              }
              sx={{
                height: 30,
                px: 1.4,
                borderRadius: "999px",
                fontSize: 12,
                fontWeight: 600,
                borderColor: "divider",
                color: "text.primary",
                bgcolor: (t) =>
                  t.palette.mode === "dark"
                    ? "rgba(32, 35, 42, 0.92)"
                    : "rgba(255, 255, 255, 0.95)",
                backdropFilter: "blur(10px)",
                boxShadow: (t) =>
                  t.palette.mode === "dark"
                    ? "0 6px 20px rgba(0,0,0,0.48)"
                    : "0 4px 16px rgba(15,23,42,0.12)",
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
        )}
      </Box>
    </Drawer>
  );
});
