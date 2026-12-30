import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Chip,
  CircularProgress,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import CodeRoundedIcon from "@mui/icons-material/CodeRounded";
import DataObjectRoundedIcon from "@mui/icons-material/DataObjectRounded";
import ArticleOutlinedIcon from "@mui/icons-material/ArticleOutlined";
import StyleOutlinedIcon from "@mui/icons-material/StyleOutlined";
import InsertDriveFileOutlinedIcon from "@mui/icons-material/InsertDriveFileOutlined";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import type { GitFileStatusCode, WorkspaceFileEntry } from "@hando/protocol";
import { splitPathHighlightSegments } from "../utils/workspaceFileHelpers.js";

export function getGitStatusBadgeColors(
  status: GitFileStatusCode,
  isZh: boolean,
): {
  label: string;
  title: string;
  fgLight: string;
  fgDark: string;
  bgLight: string;
  bgDark: string;
} {
  switch (status) {
    case "A":
      return {
        label: "A",
        title: isZh ? "新增文件 (Added)" : "Added",
        fgLight: "#137333",
        fgDark: "#81C995",
        bgLight: "rgba(24, 128, 56, 0.12)",
        bgDark: "rgba(109, 213, 140, 0.16)",
      };
    case "D":
      return {
        label: "D",
        title: isZh ? "已删除 (Deleted)" : "Deleted",
        fgLight: "#C5221F",
        fgDark: "#F28B82",
        bgLight: "rgba(217, 48, 37, 0.11)",
        bgDark: "rgba(242, 139, 130, 0.16)",
      };
    case "R":
      return {
        label: "R",
        title: isZh ? "重命名 (Renamed)" : "Renamed",
        fgLight: "#681DA8",
        fgDark: "#C58AF9",
        bgLight: "rgba(118, 39, 187, 0.11)",
        bgDark: "rgba(197, 138, 249, 0.16)",
      };
    case "?":
      return {
        label: "?",
        title: isZh ? "未跟踪新文件 (Untracked)" : "Untracked",
        fgLight: "#007B83",
        fgDark: "#78D9EC",
        bgLight: "rgba(15, 118, 110, 0.11)",
        bgDark: "rgba(120, 217, 236, 0.16)",
      };
    case "M":
    default:
      return {
        label: "M",
        title: isZh ? "已修改 (Modified)" : "Modified",
        fgLight: "#B06000",
        fgDark: "#FDD663",
        bgLight: "rgba(176, 96, 0, 0.12)",
        bgDark: "rgba(253, 214, 99, 0.16)",
      };
  }
}

export function WorkspaceFileTypeIcon({
  filePath,
  fontSize = 15,
}: {
  filePath: string;
  fontSize?: number;
}) {
  const lower = filePath.toLowerCase();
  if (/\.(tsx|jsx|ts|js|mjs|cjs|py|go|rs|java|kt|swift|c|cpp|h|sh|zsh)$/.test(lower)) {
    const color = /\.(tsx|jsx)$/.test(lower)
      ? "#0284C7"
      : /\.(ts|mts|cts)$/.test(lower)
        ? "#2563EB"
        : /\.(js|mjs|cjs)$/.test(lower)
          ? "#D97706"
          : "#0D9488";
    return <CodeRoundedIcon sx={{ fontSize, color, flexShrink: 0 }} />;
  }
  if (/\.(json|jsonc|yaml|yml|toml|xml|env|lock)$/.test(lower)) {
    return <DataObjectRoundedIcon sx={{ fontSize, color: "#9333EA", flexShrink: 0 }} />;
  }
  if (/\.(css|scss|less|svg|html)$/.test(lower)) {
    return <StyleOutlinedIcon sx={{ fontSize, color: "#EC4899", flexShrink: 0 }} />;
  }
  if (/\.(md|mdx|txt|rst)$/.test(lower)) {
    return <ArticleOutlinedIcon sx={{ fontSize, color: "#64748B", flexShrink: 0 }} />;
  }
  return (
    <InsertDriveFileOutlinedIcon
      sx={{ fontSize, color: "text.secondary", flexShrink: 0 }}
    />
  );
}

export function GitStatusMicroBadge({
  status,
  isZh,
}: {
  status: GitFileStatusCode;
  isZh: boolean;
}) {
  const meta = getGitStatusBadgeColors(status, isZh);
  return (
    <Box
      component="span"
      title={meta.title}
      sx={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        minWidth: 18,
        height: 17,
        px: 0.5,
        borderRadius: "5px",
        fontSize: 10,
        fontWeight: 700,
        fontFamily: '"JetBrains Mono", monospace',
        lineHeight: 1,
        flexShrink: 0,
        color: (t) => (t.palette.mode === "dark" ? meta.fgDark : meta.fgLight),
        bgcolor: (t) => (t.palette.mode === "dark" ? meta.bgDark : meta.bgLight),
      }}
    >
      {meta.label}
    </Box>
  );
}

export function HighlightedFilePath({
  filePath,
  query,
  selected = false,
}: {
  filePath: string;
  query: string;
  selected?: boolean;
}) {
  const segments = useMemo(
    () => splitPathHighlightSegments(filePath, query),
    [filePath, query],
  );
  const lastSlash = filePath.lastIndexOf("/");

  let offset = 0;
  return (
    <Typography
      component="span"
      noWrap
      sx={{
        display: "block",
        minWidth: 0,
        fontSize: 12.5,
        fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
        lineHeight: 1.4,
      }}
    >
      {segments.map((seg, idx) => {
        const segStart = offset;
        offset += seg.text.length;
        const mostlyDir = lastSlash >= 0 && offset <= lastSlash + 1;
        return (
          <Box
            key={`${idx}-${segStart}`}
            component="span"
            sx={
              seg.matched
                ? {
                    color: "primary.main",
                    fontWeight: 700,
                    bgcolor: (t) =>
                      t.palette.mode === "dark"
                        ? "rgba(138, 180, 248, 0.20)"
                        : "rgba(26, 115, 232, 0.12)",
                    borderRadius: "3px",
                    px: "1px",
                  }
                : {
                    color: mostlyDir
                      ? "text.secondary"
                      : selected
                        ? "text.primary"
                        : "text.primary",
                    fontWeight: mostlyDir ? 400 : selected ? 600 : 500,
                  }
            }
          >
            {seg.text}
          </Box>
        );
      })}
    </Typography>
  );
}

function matchesClientQuickFilter(filePath: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const lower = filePath.toLowerCase();
  if (lower.includes(q)) return true;
  let qi = 0;
  for (let i = 0; i < lower.length && qi < q.length; i++) {
    if (lower[i] === q[qi]) qi += 1;
  }
  return qi === q.length;
}

/**
 * Debounced (70ms default) + AbortController workspace file search hook against
 * `GET /api/workspace/files?path=<repoOrWorktree>&q=<query>&limit=120`.
 */
export function useWorkspaceFilesSearch(
  enabled: boolean,
  workspacePath: string | undefined,
  query: string,
  debounceMs = 70,
  limit = 120,
  refreshNonce = 0,
): {
  files: WorkspaceFileEntry[];
  loading: boolean;
  error: string | null;
} {
  const [serverFiles, setServerFiles] = useState<WorkspaceFileEntry[]>([]);
  const [fetchedForQuery, setFetchedForQuery] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prevWsRef = useRef<string>(workspacePath ?? "");

  useEffect(() => {
    const currWs = workspacePath ?? "";
    if (prevWsRef.current !== currWs) {
      prevWsRef.current = currWs;
      setServerFiles([]);
      setFetchedForQuery("");
      setError(null);
    }
  }, [workspacePath]);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    const cleanWs = workspacePath?.trim() ?? "";
    if (!cleanWs) {
      setServerFiles([]);
      setLoading(false);
      return;
    }

    const cleanQuery = query.trim();
    const controller = new AbortController();
    let startedFetch = false;
    setLoading(true);

    const timer = window.setTimeout(() => {
      startedFetch = true;
      const params = new URLSearchParams({
        path: cleanWs,
        q: cleanQuery,
        limit: String(limit),
      });
      fetch(`/api/workspace/files?${params.toString()}`, {
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) {
            const err = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(err.error || `HTTP ${res.status}`);
          }
          return (await res.json()) as { files?: WorkspaceFileEntry[] };
        })
        .then((data) => {
          if (controller.signal.aborted) return;
          setServerFiles(Array.isArray(data.files) ? data.files : []);
          setFetchedForQuery(cleanQuery);
          setError(null);
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === "AbortError") return;
          setError(err instanceof Error ? err.message : "Failed to list files");
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoading(false);
          }
        });
    }, debounceMs);

    return () => {
      window.clearTimeout(timer);
      if (startedFetch) {
        controller.abort();
      }
    };
  }, [enabled, workspacePath, query, debounceMs, limit, refreshNonce]);

  const files = useMemo(() => {
    const cleanQuery = query.trim();
    if (!cleanQuery || fetchedForQuery === cleanQuery) {
      return serverFiles;
    }
    const quickFiltered = serverFiles.filter((f) =>
      matchesClientQuickFilter(f.path, cleanQuery),
    );
    return quickFiltered;
  }, [serverFiles, query, fetchedForQuery]);

  return { files, loading, error };
}

function workspaceFolderLabel(wsPath: string | undefined): string {
  if (!wsPath) return "";
  const clean = wsPath.replace(/\/+$/, "");
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

export interface AtFileMenuProps {
  open: boolean;
  workspacePath?: string;
  query: string;
  files: WorkspaceFileEntry[];
  loading: boolean;
  activeIndex: number;
  isZh: boolean;
  onHoverIndex: (idx: number) => void;
  onSelectFile: (entry: WorkspaceFileEntry) => void;
}

export const AtFileMenu = memo(function AtFileMenu({
  open,
  workspacePath,
  query,
  files,
  loading,
  activeIndex,
  isZh,
  onHoverIndex,
  onSelectFile,
}: AtFileMenuProps) {
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const container = listRef.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(`[data-at-file-idx="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  if (!open) return null;

  const wsName = workspaceFolderLabel(workspacePath);

  return (
    <Paper
      elevation={0}
      onMouseDown={(e) => {
        // Keep textarea focused when clicking inside the floating @file picker
        e.preventDefault();
      }}
      sx={{
        position: "absolute",
        bottom: "calc(100% + 8px)",
        left: 0,
        right: 0,
        zIndex: 36,
        borderRadius: "16px",
        border: "1px solid",
        borderColor: (t) =>
          t.palette.mode === "dark" ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.10)",
        bgcolor: (t) =>
          t.palette.mode === "dark" ? "rgba(24, 27, 34, 0.98)" : "rgba(255, 255, 255, 0.98)",
        backdropFilter: "blur(14px)",
        boxShadow: (t) =>
          t.palette.mode === "dark"
            ? "0 18px 48px rgba(0, 0, 0, 0.65)"
            : "0 14px 40px rgba(15, 23, 42, 0.14)",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        maxHeight: "min(340px, 46vh)",
      }}
    >
      {/* Header Bar */}
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        spacing={1}
        sx={{
          px: 1.75,
          py: 0.85,
          borderBottom: "1px solid",
          borderColor: "divider",
          bgcolor: (t) =>
            t.palette.mode === "dark" ? "rgba(255,255,255,0.02)" : "rgba(248,250,253,0.92)",
        }}
      >
        <Stack direction="row" spacing={0.85} alignItems="center" sx={{ minWidth: 0 }}>
          <Typography variant="caption" fontWeight={700} color="text.secondary" fontSize={11.5}>
            {isZh ? "引用工作区文件" : "Mention Workspace File"}
          </Typography>
          {wsName && (
            <Chip
              size="small"
              icon={<FolderOpenRoundedIcon sx={{ fontSize: "12px !important" }} />}
              label={wsName}
              variant="outlined"
              sx={{
                height: 19,
                fontSize: 10.5,
                maxWidth: 160,
                fontFamily: '"JetBrains Mono", monospace',
                "& .MuiChip-label": { px: 0.65 },
              }}
            />
          )}
          <Typography
            variant="caption"
            color="text.disabled"
            fontSize={11}
            sx={{ display: { xs: "none", sm: "inline" } }}
          >
            {isZh ? "↑↓ 选择 · Enter / Tab 插入 · Esc 关闭" : "↑↓ Select · Enter / Tab Insert · Esc"}
          </Typography>
        </Stack>

        <Stack direction="row" spacing={0.75} alignItems="center" flexShrink={0}>
          {loading && <CircularProgress size={12} thickness={5} />}
          {files.length > 0 && (
            <Typography
              variant="caption"
              color="text.disabled"
              sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 10.5 }}
            >
              {files.length}
            </Typography>
          )}
        </Stack>
      </Stack>

      {/* Scrollable File Entries */}
      <Box ref={listRef} sx={{ overflowY: "auto", p: 0.65 }}>
        {!workspacePath ? (
          <Box sx={{ px: 1.5, py: 2, textAlign: "center" }}>
            <Typography variant="caption" color="text.secondary">
              {isZh ? "请先选择或创建一个工作区会话" : "Select or create a workspace session first"}
            </Typography>
          </Box>
        ) : files.length === 0 ? (
          <Box sx={{ px: 1.5, py: 2, textAlign: "center" }}>
            <Typography variant="caption" color="text.secondary">
              {loading
                ? isZh
                  ? "正在检索工作区文件…"
                  : "Searching workspace files…"
                : query.trim()
                  ? isZh
                    ? `未找到匹配「@${query}」的文件`
                    : `No files matching "@${query}"`
                  : isZh
                    ? "当前工作区暂无可检索文件"
                    : "No files found in workspace"}
            </Typography>
          </Box>
        ) : (
          <Stack spacing={0.2}>
            {files.map((entry, idx) => {
              const selected = idx === activeIndex;
              return (
                <Stack
                  key={entry.path}
                  data-at-file-idx={idx}
                  direction="row"
                  alignItems="center"
                  spacing={1}
                  onMouseEnter={() => onHoverIndex(idx)}
                  onClick={() => onSelectFile(entry)}
                  sx={{
                    px: 1.15,
                    py: 0.6,
                    borderRadius: "9px",
                    cursor: "pointer",
                    userSelect: "none",
                    bgcolor: selected
                      ? (t) =>
                          t.palette.mode === "dark"
                            ? "rgba(138, 180, 248, 0.14)"
                            : "rgba(26, 115, 232, 0.08)"
                      : "transparent",
                    transition: "background-color 90ms ease",
                  }}
                >
                  <WorkspaceFileTypeIcon filePath={entry.path} fontSize={15.5} />

                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <HighlightedFilePath
                      filePath={entry.path}
                      query={query}
                      selected={selected}
                    />
                  </Box>

                  {entry.status && (
                    <GitStatusMicroBadge status={entry.status} isZh={isZh} />
                  )}
                </Stack>
              );
            })}
          </Stack>
        )}
      </Box>
    </Paper>
  );
});
