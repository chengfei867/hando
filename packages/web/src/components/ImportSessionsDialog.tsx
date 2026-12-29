import { useEffect, useMemo, useState } from "react";
import {
  Avatar,
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import CloudDownloadOutlinedIcon from "@mui/icons-material/CloudDownloadOutlined";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import type {
  DiscoveredExternalSession,
  HarnessId,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";

interface ImportSessionsDialogProps {
  open: boolean;
  onClose: () => void;
  onImported: (result: {
    importedCount: number;
    skippedCount: number;
    tasks: TaskWorkspace[];
    eventsByTask: Record<string, UnifiedEvent[]>;
  }) => void;
  getHarnessLabel: (id: HarnessId) => string;
  isZh: boolean;
}

function folderLabel(repoPath: string): string {
  const parts = repoPath.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || repoPath;
}

export function ImportSessionsDialog({
  open,
  onClose,
  onImported,
  getHarnessLabel,
  isZh,
}: ImportSessionsDialogProps) {
  const [sessions, setSessions] = useState<DiscoveredExternalSession[]>([]);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);

  async function scan() {
    setLoading(true);
    try {
      const res = await fetch("/api/import/scan?limit=25");
      if (res.ok) {
        const data = (await res.json()) as { sessions: DiscoveredExternalSession[] };
        setSessions(data.sessions);
        // Pre-select all not-yet-imported sessions
        const fresh = new Set<string>();
        for (const s of data.sessions) {
          if (!s.alreadyImported) fresh.add(`${s.harnessId}:${s.externalId}`);
        }
        setSelectedKeys(fresh);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) {
      void scan();
    }
  }, [open]);

  const grouped = useMemo(() => {
    const map = new Map<HarnessId, Map<string, DiscoveredExternalSession[]>>();
    for (const s of sessions) {
      if (!map.has(s.harnessId)) map.set(s.harnessId, new Map());
      const wsMap = map.get(s.harnessId)!;
      if (!wsMap.has(s.repoPath)) wsMap.set(s.repoPath, []);
      wsMap.get(s.repoPath)!.push(s);
    }
    return map;
  }, [sessions]);

  const pendingCount = sessions.filter((s) => !s.alreadyImported).length;

  function toggleKey(key: string) {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleHarness(harnessId: HarnessId) {
    const items = sessions.filter((s) => s.harnessId === harnessId && !s.alreadyImported);
    const allChecked = items.every((s) => selectedKeys.has(`${s.harnessId}:${s.externalId}`));
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      for (const s of items) {
        const k = `${s.harnessId}:${s.externalId}`;
        if (allChecked) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  }

  async function runImport(mode: "all" | "selected") {
    setImporting(true);
    try {
      const res = await fetch("/api/import/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode,
          keys: mode === "selected" ? Array.from(selectedKeys) : undefined,
          maxPerHarness: 25,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          importedCount: number;
          skippedCount: number;
          tasks: TaskWorkspace[];
          eventsByTask: Record<string, UnifiedEvent[]>;
        };
        onImported(data);
        onClose();
      }
    } finally {
      setImporting(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md">
      <DialogTitle sx={{ fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span>{isZh ? "一键导入本机各 Agent 历史 Session" : "Import Local Agent Sessions"}</span>
        <Button
          size="small"
          startIcon={<RefreshRoundedIcon />}
          disabled={loading}
          onClick={() => void scan()}
        >
          {isZh ? "重新扫描" : "Rescan"}
        </Button>
      </DialogTitle>

      <DialogContent dividers>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {isZh
            ? "自动扫描本机 Codex、Claude Code、Antigravity (agy/duagy) 等工具的本地历史记录，按「Agent → 工作区 → Session」自动归类导入，已导入会话会自动去重。"
            : "Automatically scans local Codex, Claude Code, and Antigravity sessions and imports them grouped by Agent → Workspace → Session."}
        </Typography>

        {loading ? (
          <Stack alignItems="center" justifyContent="center" spacing={1.5} sx={{ py: 6 }}>
            <CircularProgress size={28} />
            <Typography variant="body2" color="text.secondary">
              {isZh ? "正在扫描本机各 Agent 历史目录…" : "Scanning local session directories…"}
            </Typography>
          </Stack>
        ) : sessions.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ py: 5, textAlign: "center" }}>
            {isZh ? "暂未扫描到可导入的历史 Session。" : "No importable local sessions found."}
          </Typography>
        ) : (
          <Stack spacing={2}>
            {Array.from(grouped.entries()).map(([harnessId, wsMap]) => {
              const acc = HARNESS_ACCENTS[harnessId] ?? HARNESS_ACCENTS.custom;
              const harnessItems = sessions.filter((s) => s.harnessId === harnessId);
              const unimported = harnessItems.filter((s) => !s.alreadyImported);
              const checkedCount = unimported.filter((s) =>
                selectedKeys.has(`${s.harnessId}:${s.externalId}`),
              ).length;

              return (
                <Paper key={harnessId} variant="outlined" sx={{ p: 1.75, borderRadius: "14px" }}>
                  <Stack
                    direction="row"
                    alignItems="center"
                    justifyContent="space-between"
                    sx={{ mb: 1.25 }}
                  >
                    <Stack direction="row" spacing={1.25} alignItems="center">
                      <Checkbox
                        size="small"
                        disabled={unimported.length === 0}
                        checked={unimported.length > 0 && checkedCount === unimported.length}
                        indeterminate={checkedCount > 0 && checkedCount < unimported.length}
                        onChange={() => toggleHarness(harnessId)}
                      />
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
                      <Typography variant="subtitle2" fontWeight={600}>
                        {getHarnessLabel(harnessId)}
                      </Typography>
                      <Chip
                        size="small"
                        variant="outlined"
                        label={
                          isZh
                            ? `${wsMap.size} 个工作区 · ${harnessItems.length} 条会话`
                            : `${wsMap.size} workspaces · ${harnessItems.length} sessions`
                        }
                        sx={{ height: 22, fontSize: 11.5 }}
                      />
                    </Stack>
                  </Stack>

                  <Stack spacing={1.25} sx={{ pl: 1.5 }}>
                    {Array.from(wsMap.entries()).map(([repoPath, list]) => (
                      <Box key={repoPath}>
                        <Stack direction="row" spacing={0.75} alignItems="center" sx={{ mb: 0.5 }}>
                          <FolderOutlinedIcon sx={{ fontSize: 15, color: "text.secondary" }} />
                          <Typography variant="caption" fontWeight={600} color="text.primary">
                            {folderLabel(repoPath)}
                          </Typography>
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            noWrap
                            sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 11 }}
                          >
                            {repoPath}
                          </Typography>
                        </Stack>

                        <Stack spacing={0.25} sx={{ pl: 2 }}>
                          {list.map((s) => {
                            const key = `${s.harnessId}:${s.externalId}`;
                            return (
                              <Stack
                                key={key}
                                direction="row"
                                alignItems="center"
                                spacing={1}
                                onClick={() => !s.alreadyImported && toggleKey(key)}
                                sx={{
                                  px: 1,
                                  py: 0.45,
                                  borderRadius: "8px",
                                  cursor: s.alreadyImported ? "default" : "pointer",
                                  opacity: s.alreadyImported ? 0.58 : 1,
                                  "&:hover": {
                                    bgcolor: s.alreadyImported ? "transparent" : "action.hover",
                                  },
                                }}
                              >
                                <Checkbox
                                  size="small"
                                  disabled={s.alreadyImported}
                                  checked={s.alreadyImported || selectedKeys.has(key)}
                                  sx={{ p: 0.25 }}
                                />
                                <Typography variant="body2" fontSize={13} noWrap sx={{ flex: 1 }}>
                                  {s.title}
                                </Typography>
                                <Typography variant="caption" color="text.secondary" fontSize={11}>
                                  {s.messageCount} {isZh ? "条消息" : "msgs"}
                                </Typography>
                                {s.alreadyImported && (
                                  <Chip
                                    size="small"
                                    label={isZh ? "已导入" : "Imported"}
                                    sx={{ height: 20, fontSize: 10.5 }}
                                  />
                                )}
                              </Stack>
                            );
                          })}
                        </Stack>
                      </Box>
                    ))}
                  </Stack>
                </Paper>
              );
            })}
          </Stack>
        )}
      </DialogContent>

      <DialogActions sx={{ px: 3, py: 2, gap: 1 }}>
        <Typography variant="caption" color="text.secondary" sx={{ mr: "auto" }}>
          {isZh
            ? `共发现 ${sessions.length} 条会话，待导入 ${pendingCount} 条`
            : `Found ${sessions.length} sessions (${pendingCount} new)`}
        </Typography>
        <Button onClick={onClose} color="inherit">
          {isZh ? "取消" : "Cancel"}
        </Button>
        <Divider orientation="vertical" flexItem sx={{ mx: 0.5 }} />
        <Button
          variant="outlined"
          disabled={importing || selectedKeys.size === 0}
          onClick={() => void runImport("selected")}
        >
          {isZh ? `导入已选 (${selectedKeys.size})` : `Import Selected (${selectedKeys.size})`}
        </Button>
        <Button
          variant="contained"
          startIcon={<CloudDownloadOutlinedIcon />}
          disabled={importing || pendingCount === 0}
          onClick={() => void runImport("all")}
        >
          {importing
            ? isZh
              ? "正在导入…"
              : "Importing…"
            : isZh
              ? `一键导入全部 (${pendingCount})`
              : `Import All (${pendingCount})`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
