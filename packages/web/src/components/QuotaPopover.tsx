import { memo } from "react";
import {
  Avatar,
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  IconButton,
  LinearProgress,
  Paper,
  Popover,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import SpeedRoundedIcon from "@mui/icons-material/SpeedRounded";
import ScheduleRoundedIcon from "@mui/icons-material/ScheduleRounded";
import InfoOutlinedIcon from "@mui/icons-material/InfoOutlined";
import type {
  HarnessDetectionResult,
  HarnessId,
  HarnessQuotaBucket,
  HarnessQuotaSnapshot,
} from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";
import { localizeQuotaSnapshot } from "../i18n.js";

interface QuotaPopoverProps {
  anchorEl: HTMLElement | null;
  onClose: () => void;
  harnesses: HarnessDetectionResult[];
  quotas: Record<string, HarnessQuotaSnapshot>;
  refreshingAll: boolean;
  refreshingHarnessId: HarnessId | null;
  onRefreshAll: () => void;
  onRefreshOne: (harnessId: HarnessId) => void;
  isZh: boolean;
}

export function getQuotaColor(percent?: number): "success" | "warning" | "error" | "primary" {
  if (percent === undefined || !Number.isFinite(percent)) return "primary";
  if (percent >= 50) return "success";
  if (percent >= 20) return "warning";
  return "error";
}

function formatResetTime(iso?: string, isZh = true): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diffMs = ts - Date.now();
  if (diffMs <= 0) {
    return isZh ? "即将重置" : "Resetting soon";
  }
  const mins = Math.round(diffMs / 60000);
  if (mins < 60) {
    return isZh ? `${mins} 分钟后重置` : `Resets in ${mins}m`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return isZh
      ? remMins > 0
        ? `${hours} 小时 ${remMins} 分后重置`
        : `${hours} 小时后重置`
      : remMins > 0
        ? `Resets in ${hours}h ${remMins}m`
        : `Resets in ${hours}h`;
  }
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return isZh ? `${mm}/${dd} ${hh}:${mi} 重置` : `Resets ${mm}/${dd} ${hh}:${mi}`;
}

function groupBuckets(buckets: HarnessQuotaBucket[]): Array<[string, HarnessQuotaBucket[]]> {
  const map = new Map<string, HarnessQuotaBucket[]>();
  for (const b of buckets) {
    const key = b.group || "";
    const list = map.get(key) ?? [];
    list.push(b);
    map.set(key, list);
  }
  return Array.from(map.entries());
}

export const QuotaPopover = memo(function QuotaPopover({
  anchorEl,
  onClose,
  harnesses,
  quotas,
  refreshingAll,
  refreshingHarnessId,
  onRefreshAll,
  onRefreshOne,
  isZh,
}: QuotaPopoverProps) {
  const installedHarnesses = harnesses.filter((h) => h.installed);

  return (
    <Popover
      open={Boolean(anchorEl)}
      anchorEl={anchorEl}
      onClose={onClose}
      anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
      transformOrigin={{ vertical: "top", horizontal: "left" }}
      slotProps={{
        paper: {
          elevation: 0,
          sx: {
            mt: 1,
            width: 440,
            maxWidth: "calc(100vw - 24px)",
            maxHeight: "76vh",
            borderRadius: "18px",
            border: "1px solid",
            borderColor: "divider",
            boxShadow: (t) =>
              t.palette.mode === "dark"
                ? "0 16px 48px rgba(0,0,0,0.55)"
                : "0 14px 40px rgba(15,23,42,0.12)",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          },
        },
      }}
    >
      {/* Header */}
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        spacing={1.25}
        sx={{ px: 2.25, py: 1.5, borderBottom: "1px solid", borderColor: "divider" }}
      >
        <Stack direction="row" spacing={1.15} alignItems="center" minWidth={0}>
          <Box
            sx={{
              width: 30,
              height: 30,
              borderRadius: "9px",
              display: "grid",
              placeItems: "center",
              flexShrink: 0,
              bgcolor: (t) =>
                t.palette.mode === "dark" ? "rgba(138,180,248,0.14)" : "#EAF2FF",
              color: "primary.main",
            }}
          >
            <SpeedRoundedIcon sx={{ fontSize: 17 }} />
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="subtitle2" fontWeight={700} lineHeight={1.25} noWrap>
              {isZh ? "各 Agent 实时剩余额度与用量" : "Live Agent Quotas & Usage"}
            </Typography>
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ display: "block", fontSize: 11, lineHeight: 1.35 }}
              noWrap
            >
              {isZh
                ? "直连本机 Harness 实时拉取，不虚构配额数字"
                : "Fetched live from local harnesses with zero mock values"}
            </Typography>
          </Box>
        </Stack>

        <Button
          size="small"
          variant="outlined"
          disabled={refreshingAll}
          startIcon={
            refreshingAll ? (
              <CircularProgress size={12} />
            ) : (
              <RefreshRoundedIcon sx={{ fontSize: 15 }} />
            )
          }
          onClick={onRefreshAll}
          sx={{
            flexShrink: 0,
            borderRadius: "999px",
            px: 1.35,
            height: 28,
            fontSize: 12,
            borderColor: "divider",
          }}
        >
          {isZh ? "全部刷新" : "Refresh"}
        </Button>
      </Stack>

      {/* Installed Harness Quota Cards */}
      <Box sx={{ p: 1.75, overflowY: "auto" }}>
        <Stack spacing={1.5}>
          {installedHarnesses.map((h) => {
            const acc = HARNESS_ACCENTS[h.id] ?? HARNESS_ACCENTS.custom;
            const snap = localizeQuotaSnapshot(quotas[h.id], isZh);
            const isLoadingOne = refreshingAll || refreshingHarnessId === h.id;
            const checkedTime = snap?.checkedAt
              ? new Date(snap.checkedAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })
              : "";

            return (
              <Paper
                key={h.id}
                variant="outlined"
                sx={{
                  p: 1.5,
                  borderRadius: "14px",
                  borderColor: "divider",
                  bgcolor: (t) =>
                    t.palette.mode === "dark"
                      ? "rgba(255,255,255,0.02)"
                      : "rgba(248,250,253,0.75)",
                }}
              >
                <Stack
                  direction="row"
                  alignItems="center"
                  justifyContent="space-between"
                  sx={{ mb: 1.15 }}
                >
                  <Stack direction="row" spacing={1} alignItems="center" minWidth={0}>
                    <Avatar
                      sx={{
                        width: 24,
                        height: 24,
                        bgcolor: acc.bg,
                        color: acc.fg,
                        fontSize: 10,
                        fontWeight: 700,
                      }}
                    >
                      {acc.short}
                    </Avatar>
                    <Typography variant="body2" fontWeight={700} noWrap>
                      {h.descriptor.displayName}
                    </Typography>
                    {snap?.status === "ok" && (
                      <Chip
                        size="small"
                        color={getQuotaColor(snap.primaryPercent)}
                        variant="outlined"
                        label={isZh ? "实时剩余额度" : "Live Quota"}
                        sx={{ height: 19, fontSize: 10.5, "& .MuiChip-label": { px: 0.75 } }}
                      />
                    )}
                    {snap?.status === "usage_only" && (
                      <Chip
                        size="small"
                        variant="outlined"
                        label={snap.planLabel || (isZh ? "本地用量" : "Local Usage")}
                        sx={{
                          height: 19,
                          fontSize: 10.5,
                          color: "text.secondary",
                          "& .MuiChip-label": { px: 0.75 },
                        }}
                      />
                    )}
                  </Stack>

                  <Stack direction="row" spacing={0.5} alignItems="center">
                    {checkedTime && (
                      <Typography variant="caption" color="text.disabled" fontSize={10.5}>
                        {checkedTime}
                      </Typography>
                    )}
                    <Tooltip title={isZh ? `刷新 ${h.descriptor.displayName} 额度` : "Refresh"}>
                      <span>
                        <IconButton
                          size="small"
                          disabled={isLoadingOne}
                          onClick={() => onRefreshOne(h.id)}
                          sx={{ p: 0.35 }}
                        >
                          {isLoadingOne ? (
                            <CircularProgress size={13} />
                          ) : (
                            <RefreshRoundedIcon sx={{ fontSize: 15 }} />
                          )}
                        </IconButton>
                      </span>
                    </Tooltip>
                  </Stack>
                </Stack>

                {!snap && isLoadingOne ? (
                  <Stack direction="row" spacing={1} alignItems="center" sx={{ py: 1 }}>
                    <CircularProgress size={14} />
                    <Typography variant="caption" color="text.secondary">
                      {isZh ? "正在实时查询最新额度…" : "Fetching live quota…"}
                    </Typography>
                  </Stack>
                ) : !snap ? (
                  <Typography variant="caption" color="text.secondary">
                    {isZh ? "点击右上角刷新按钮查询最新额度" : "Click refresh to fetch quota"}
                  </Typography>
                ) : (
                  <Stack spacing={1.1}>
                    {/* Percentage Quota Buckets */}
                    {snap.buckets.length > 0 && (
                      <Stack spacing={1.15}>
                        {groupBuckets(snap.buckets).map(([groupName, items], gIdx) => (
                          <Box key={groupName || gIdx}>
                            {groupName && (
                              <Typography
                                variant="caption"
                                fontWeight={600}
                                color="text.secondary"
                                sx={{ display: "block", mb: 0.55, fontSize: 11.5 }}
                              >
                                {groupName}
                              </Typography>
                            )}
                            <Stack spacing={0.75}>
                              {items.map((bucket) => {
                                const color = getQuotaColor(bucket.remainingPercent);
                                const resetText = formatResetTime(bucket.resetsAt, isZh);
                                return (
                                  <Box key={bucket.id}>
                                    <Stack
                                      direction="row"
                                      alignItems="center"
                                      justifyContent="space-between"
                                      sx={{ mb: 0.35 }}
                                    >
                                      <Typography variant="caption" fontSize={12} color="text.primary">
                                        {bucket.label}
                                      </Typography>
                                      <Stack direction="row" spacing={0.75} alignItems="center">
                                        {resetText && (
                                          <Stack direction="row" spacing={0.35} alignItems="center">
                                            <ScheduleRoundedIcon
                                              sx={{ fontSize: 12, color: "text.disabled" }}
                                            />
                                            <Typography
                                              variant="caption"
                                              color="text.secondary"
                                              fontSize={11}
                                            >
                                              {resetText}
                                            </Typography>
                                          </Stack>
                                        )}
                                        <Typography
                                          variant="caption"
                                          fontWeight={700}
                                          color={`${color}.main`}
                                          sx={{
                                            fontFamily: '"JetBrains Mono", monospace',
                                            fontSize: 12,
                                            minWidth: 34,
                                            textAlign: "right",
                                          }}
                                        >
                                          {bucket.remainingPercent}%
                                        </Typography>
                                      </Stack>
                                    </Stack>
                                    <LinearProgress
                                      variant="determinate"
                                      value={bucket.remainingPercent}
                                      color={color}
                                      sx={{
                                        height: 6,
                                        borderRadius: "999px",
                                        bgcolor: (t) =>
                                          t.palette.mode === "dark"
                                            ? "rgba(255,255,255,0.08)"
                                            : "rgba(15,23,42,0.08)",
                                      }}
                                    />
                                  </Box>
                                );
                              })}
                            </Stack>
                          </Box>
                        ))}
                      </Stack>
                    )}

                    {/* Local Token Usage Metrics */}
                    {snap.metrics.length > 0 && (
                      <>
                        {snap.buckets.length > 0 && <Divider />}
                        <Box
                          sx={{
                            display: "grid",
                            gridTemplateColumns:
                              snap.metrics.length >= 3 ? "repeat(3, 1fr)" : "repeat(2, 1fr)",
                            gap: 0.85,
                          }}
                        >
                          {snap.metrics.map((metric) => (
                            <Box
                              key={metric.label}
                              sx={{
                                px: 1,
                                py: 0.75,
                                borderRadius: "10px",
                                bgcolor: "background.paper",
                                border: "1px solid",
                                borderColor: "divider",
                                minWidth: 0,
                              }}
                            >
                              <Typography
                                variant="caption"
                                color="text.secondary"
                                noWrap
                                sx={{ display: "block", fontSize: 10.5 }}
                              >
                                {metric.label}
                              </Typography>
                              <Typography
                                variant="body2"
                                fontWeight={700}
                                noWrap
                                sx={{
                                  fontFamily: '"JetBrains Mono", monospace',
                                  fontSize: 12.5,
                                  mt: 0.15,
                                }}
                              >
                                {metric.value}
                              </Typography>
                              {metric.sublabel && (
                                <Typography
                                  variant="caption"
                                  color="text.disabled"
                                  noWrap
                                  sx={{ display: "block", fontSize: 10 }}
                                >
                                  {metric.sublabel}
                                </Typography>
                              )}
                            </Box>
                          ))}
                        </Box>
                      </>
                    )}

                    {snap.note && (
                      <Stack direction="row" spacing={0.6} alignItems="flex-start">
                        <InfoOutlinedIcon
                          sx={{ fontSize: 13.5, color: "text.disabled", mt: 0.2, flexShrink: 0 }}
                        />
                        <Typography variant="caption" color="text.secondary" fontSize={11} lineHeight={1.45}>
                          {snap.note}
                        </Typography>
                      </Stack>
                    )}
                  </Stack>
                )}
              </Paper>
            );
          })}
        </Stack>
      </Box>
    </Popover>
  );
});
