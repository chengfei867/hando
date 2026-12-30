import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  InputBase,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import { alpha } from "@mui/material/styles";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import AccountTreeRoundedIcon from "@mui/icons-material/AccountTreeRounded";
import RateReviewOutlinedIcon from "@mui/icons-material/RateReviewOutlined";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import CheckCircleOutlineRoundedIcon from "@mui/icons-material/CheckCircleOutlineRounded";
import InsertDriveFileOutlinedIcon from "@mui/icons-material/InsertDriveFileOutlined";
import MemoryRoundedIcon from "@mui/icons-material/MemoryRounded";
import AutoFixHighRoundedIcon from "@mui/icons-material/AutoFixHighRounded";
import type { GitChangedFile, GitFileDiffResponse, GitFileStatusCode } from "@hando/protocol";
import { parseUnifiedDiff, type ParsedDiffHunk } from "../utils/parseUnifiedDiff.js";

export interface GitSnapshotData {
  repoPath: string;
  branch?: string;
  headCommit?: string;
  changedFiles: string[];
  changedFileDetails?: GitChangedFile[];
  diffStat?: string;
  diffPreview?: string;
}

interface DiffStagePaneProps {
  git: GitSnapshotData | null;
  worktreePath?: string;
  onRefresh: () => void;
  onRequestAgentReview?: (promptText: string) => void;
  onCopy?: (text: string) => void;
  isZh: boolean;
}

function getStatusBadgeMeta(
  status: GitFileStatusCode,
  isZh: boolean,
): { label: string; title: string; fgLight: string; fgDark: string; bgLight: string; bgDark: string } {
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
        title: isZh ? "删除文件 (Deleted)" : "Deleted",
        fgLight: "#C5221F",
        fgDark: "#F28B82",
        bgLight: "rgba(217, 48, 37, 0.11)",
        bgDark: "rgba(242, 139, 130, 0.16)",
      };
    case "R":
      return {
        label: "R",
        title: isZh ? "重命名文件 (Renamed)" : "Renamed",
        fgLight: "#681DA8",
        fgDark: "#C58AF9",
        bgLight: "rgba(118, 39, 187, 0.11)",
        bgDark: "rgba(197, 138, 249, 0.16)",
      };
    case "?":
      return {
        label: "?",
        title: isZh ? "未跟踪新文件 (Untracked)" : "Untracked new file",
        fgLight: "#007B83",
        fgDark: "#78D9EC",
        bgLight: "rgba(15, 118, 110, 0.11)",
        bgDark: "rgba(120, 217, 236, 0.16)",
      };
    case "M":
    default:
      return {
        label: "M",
        title: isZh ? "修改文件 (Modified)" : "Modified",
        fgLight: "#B06000",
        fgDark: "#FDD663",
        bgLight: "rgba(176, 96, 0, 0.12)",
        bgDark: "rgba(253, 214, 99, 0.15)",
      };
  }
}

export function splitFilePath(filePath: string): { dir: string; base: string } {
  const cleaned = filePath.replace(/\/+$/, "");
  const idx = cleaned.lastIndexOf("/");
  if (idx === -1) return { dir: "", base: cleaned || filePath };
  return { dir: cleaned.slice(0, idx + 1), base: cleaned.slice(idx + 1) };
}

function DualLineHunkView({
  hunks,
  collapsedMap,
  onToggleHunk,
  isZh,
}: {
  hunks: ParsedDiffHunk[];
  collapsedMap: Record<number, boolean>;
  onToggleHunk: (idx: number) => void;
  isZh: boolean;
}) {
  return (
    <Box sx={{ width: "100%", overflowX: "auto" }}>
      <Box sx={{ minWidth: "100%", width: "max-content" }}>
        {hunks.map((hunk, hIdx) => {
          const collapsed = Boolean(collapsedMap[hIdx]);
          const hunkAdds = hunk.lines.filter((l) => l.type === "add").length;
          const hunkDels = hunk.lines.filter((l) => l.type === "del").length;
          return (
            <Box
              key={`${hIdx}-${hunk.oldStart}-${hunk.newStart}`}
              sx={{
                borderBottom: hIdx < hunks.length - 1 ? "1px solid" : "none",
                borderColor: "divider",
              }}
            >
              {/* Clickable @@ Hunk Header */}
              <Stack
                direction="row"
                alignItems="center"
                spacing={0.85}
                onClick={() => onToggleHunk(hIdx)}
                sx={{
                  px: 1.25,
                  py: 0.55,
                  cursor: "pointer",
                  userSelect: "none",
                  position: "sticky",
                  left: 0,
                  bgcolor: (t) =>
                    t.palette.mode === "dark"
                      ? "rgba(138, 180, 248, 0.10)"
                      : "rgba(26, 115, 232, 0.06)",
                  borderBottom: collapsed ? "none" : "1px solid",
                  borderColor: "divider",
                  "&:hover": {
                    bgcolor: (t) =>
                      t.palette.mode === "dark"
                        ? "rgba(138, 180, 248, 0.16)"
                        : "rgba(26, 115, 232, 0.10)",
                  },
                }}
              >
                {collapsed ? (
                  <ChevronRightRoundedIcon sx={{ fontSize: 16, color: "primary.main", flexShrink: 0 }} />
                ) : (
                  <ExpandMoreRoundedIcon sx={{ fontSize: 16, color: "primary.main", flexShrink: 0 }} />
                )}
                <Typography
                  component="span"
                  sx={{
                    fontFamily: '"JetBrains Mono", monospace',
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: "primary.main",
                  }}
                >
                  {`@@ -${hunk.oldStart},${hunk.oldCount} +${hunk.newStart},${hunk.newCount} @@`}
                </Typography>
                {hunk.sectionHint && (
                  <Typography
                    component="span"
                    sx={{
                      fontFamily: '"JetBrains Mono", monospace',
                      fontSize: 11,
                      color: "text.secondary",
                    }}
                  >
                    {hunk.sectionHint}
                  </Typography>
                )}
                {collapsed && (
                  <Chip
                    size="small"
                    label={
                      isZh
                        ? `已折叠 ${hunk.lines.length} 行 (+${hunkAdds} / -${hunkDels})`
                        : `${hunk.lines.length} lines folded (+${hunkAdds} / -${hunkDels})`
                    }
                    sx={{
                      height: 18,
                      fontSize: 10.5,
                      fontFamily: '"JetBrains Mono", monospace',
                      "& .MuiChip-label": { px: 0.75 },
                    }}
                  />
                )}
              </Stack>

              {/* 3-Column Monospace Lines: Old Line | New Line | Code Content */}
              {!collapsed && (
                <Box sx={{ fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace', fontSize: 11.5 }}>
                  {hunk.lines.map((line, lIdx) => {
                    const isAdd = line.type === "add";
                    const isDel = line.type === "del";
                    const isMeta = line.type === "meta";
                    const prefixChar = isAdd ? "+" : isDel ? "-" : isMeta ? "" : " ";

                    return (
                      <Box
                        key={lIdx}
                        sx={{
                          display: "grid",
                          gridTemplateColumns: "44px 44px minmax(0, 1fr)",
                          alignItems: "stretch",
                          lineHeight: 1.58,
                          bgcolor: (t) => {
                            const dark = t.palette.mode === "dark";
                            if (isAdd) return dark ? "rgba(46, 160, 67, 0.15)" : "#E6FFEC";
                            if (isDel) return dark ? "rgba(248, 81, 73, 0.15)" : "#FFEBE9";
                            return "transparent";
                          },
                          "&:hover": {
                            bgcolor: (t) => {
                              const dark = t.palette.mode === "dark";
                              if (isAdd) return dark ? "rgba(46, 160, 67, 0.22)" : "#D8FFDF";
                              if (isDel) return dark ? "rgba(248, 81, 73, 0.22)" : "#FFE0DC";
                              return dark ? "rgba(255,255,255,0.03)" : "rgba(15,23,42,0.025)";
                            },
                            "& .diff-sticky-gutter": {
                              bgcolor: (t) => {
                                const dark = t.palette.mode === "dark";
                                if (isAdd) return dark ? "#1E422B" : "#BEF7CD";
                                if (isDel) return dark ? "#4A2225" : "#FFC9C6";
                                return dark ? "#1A1E28" : "#ECEFF5";
                              },
                            },
                          },
                        }}
                      >
                        {/* Old Line Number (Sticky left: 0) */}
                        <Box
                          component="span"
                          className="diff-sticky-gutter"
                          sx={{
                            position: "sticky",
                            left: 0,
                            zIndex: 1,
                            px: 0.75,
                            textAlign: "right",
                            userSelect: "none",
                            fontSize: 10.5,
                            color: (t) =>
                              isDel
                                ? t.palette.mode === "dark"
                                  ? "#F28B82"
                                  : "#CF222E"
                                : "text.disabled",
                            bgcolor: (t) => {
                              const dark = t.palette.mode === "dark";
                              if (isAdd) return dark ? "#183523" : "#CCFFD8";
                              if (isDel) return dark ? "#3B1C1E" : "#FFD7D5";
                              return dark ? "#151820" : "#F3F5F9";
                            },
                            borderRight: "1px solid",
                            borderColor: "divider",
                          }}
                        >
                          {line.oldLine ?? ""}
                        </Box>

                        {/* New Line Number (Sticky left: 44px) */}
                        <Box
                          component="span"
                          className="diff-sticky-gutter"
                          sx={{
                            position: "sticky",
                            left: 44,
                            zIndex: 1,
                            px: 0.75,
                            textAlign: "right",
                            userSelect: "none",
                            fontSize: 10.5,
                            color: (t) =>
                              isAdd
                                ? t.palette.mode === "dark"
                                  ? "#6DD58C"
                                  : "#116329"
                                : "text.disabled",
                            bgcolor: (t) => {
                              const dark = t.palette.mode === "dark";
                              if (isAdd) return dark ? "#183523" : "#CCFFD8";
                              if (isDel) return dark ? "#3B1C1E" : "#FFD7D5";
                              return dark ? "#151820" : "#F3F5F9";
                            },
                            borderRight: "1px solid",
                            borderColor: "divider",
                          }}
                        >
                          {line.newLine ?? ""}
                        </Box>

                        {/* Code Content */}
                        <Box
                          component="span"
                          sx={{
                            px: 1.15,
                            whiteSpace: "pre",
                            fontStyle: isMeta ? "italic" : "normal",
                            color: (t) => {
                              if (isMeta) return t.palette.text.secondary;
                              const dark = t.palette.mode === "dark";
                              if (isAdd) return dark ? "#D5F5DF" : "#114B21";
                              if (isDel) return dark ? "#FAD7D4" : "#82071E";
                              return t.palette.text.primary;
                            },
                          }}
                        >
                          {isMeta ? (
                            line.content
                          ) : (
                            <>
                              <Box
                                component="span"
                                sx={{
                                  display: "inline-block",
                                  width: "1.25ch",
                                  userSelect: "none",
                                  fontWeight: isAdd || isDel ? 700 : 400,
                                  color: isAdd
                                    ? "success.main"
                                    : isDel
                                      ? "error.main"
                                      : "text.disabled",
                                }}
                              >
                                {prefixChar}
                              </Box>
                              {line.content || " "}
                            </>
                          )}
                        </Box>
                      </Box>
                    );
                  })}
                </Box>
              )}
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

export function DiffStagePane({
  git,
  worktreePath,
  onRefresh,
  onRequestAgentReview,
  onCopy,
  isZh,
}: DiffStagePaneProps) {
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileFilter, setFileFilter] = useState("");
  const [activeFileDiff, setActiveFileDiff] = useState<GitFileDiffResponse | null>(null);
  const [loadingFileDiff, setLoadingFileDiff] = useState(false);
  const [fileDiffError, setFileDiffError] = useState<string | null>(null);
  const [collapsedHunks, setCollapsedHunks] = useState<Record<number, boolean>>({});
  const [copiedSingleDiff, setCopiedSingleDiff] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const diffCacheRef = useRef<Map<string, GitFileDiffResponse>>(new Map());
  const copyTimerRef = useRef<number | null>(null);
  const effectiveWorkspacePath = worktreePath || git?.repoPath || "";

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Normalize file details with seamless fallback to git.changedFiles
  const normalizedFiles = useMemo<GitChangedFile[]>(() => {
    if (!git) return [];
    if (git.changedFileDetails && git.changedFileDetails.length > 0) {
      return git.changedFileDetails;
    }
    return (git.changedFiles ?? []).map((p) => ({
      path: p,
      status: "M" as const,
      staged: false,
    }));
  }, [git]);

  // Invalidate per-file diff cache whenever `git` object reference OR workspace path updates
  const prevGitRef = useRef<GitSnapshotData | null>(git);
  const prevWorkspaceRef = useRef<string>(effectiveWorkspacePath);
  const gitVersionRef = useRef(0);
  if (prevGitRef.current !== git || prevWorkspaceRef.current !== effectiveWorkspacePath) {
    prevGitRef.current = git;
    prevWorkspaceRef.current = effectiveWorkspacePath;
    gitVersionRef.current += 1;
    diffCacheRef.current.clear();
  }
  const gitSnapshotVersion = gitVersionRef.current;

  // Fall back to All view if the selected file is no longer in the changed list
  useEffect(() => {
    if (selectedFile && !normalizedFiles.some((f) => f.path === selectedFile)) {
      setSelectedFile(null);
      setActiveFileDiff(null);
      setFileDiffError(null);
    }
  }, [normalizedFiles, selectedFile]);

  const filteredFiles = useMemo(() => {
    const q = fileFilter.trim().toLowerCase();
    if (!q) return normalizedFiles;
    return normalizedFiles.filter(
      (f) =>
        f.path.toLowerCase().includes(q) ||
        (f.oldPath && f.oldPath.toLowerCase().includes(q)) ||
        f.status.toLowerCase() === q,
    );
  }, [normalizedFiles, fileFilter]);

  const selectedFileMeta = useMemo(
    () => (selectedFile ? normalizedFiles.find((f) => f.path === selectedFile) ?? null : null),
    [normalizedFiles, selectedFile],
  );

  // On-demand single-file diff loader with AbortController race protection
  useEffect(() => {
    setCollapsedHunks({});
    setCopiedSingleDiff(false);

    if (!selectedFile || !effectiveWorkspacePath) {
      setActiveFileDiff(null);
      setLoadingFileDiff(false);
      setFileDiffError(null);
      return;
    }

    const cacheKey = `${effectiveWorkspacePath}::${selectedFile}`;
    const cached = diffCacheRef.current.get(cacheKey);
    if (cached) {
      setActiveFileDiff(cached);
      setLoadingFileDiff(false);
      setFileDiffError(null);
      return;
    }

    const controller = new AbortController();
    setLoadingFileDiff(true);
    setFileDiffError(null);

    const qs = new URLSearchParams({
      path: effectiveWorkspacePath,
      file: selectedFile,
      context: "3",
    });

    fetch(`/api/workspace/git/diff?${qs.toString()}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(err.error || `HTTP ${res.status}`);
        }
        return (await res.json()) as { fileDiff: GitFileDiffResponse };
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        diffCacheRef.current.set(cacheKey, data.fileDiff);
        setActiveFileDiff(data.fileDiff);
        setLoadingFileDiff(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setFileDiffError(
          err instanceof Error
            ? err.message
            : isZh
              ? "拉取单文件 Diff 失败"
              : "Failed to load file diff",
        );
        setLoadingFileDiff(false);
      });

    return () => {
      controller.abort();
    };
  }, [selectedFile, effectiveWorkspacePath, gitSnapshotVersion, refreshNonce, isZh]);

  const handleManualRefresh = useCallback(() => {
    diffCacheRef.current.clear();
    setRefreshNonce((v) => v + 1);
    onRefresh();
  }, [onRefresh]);

  const handleToggleHunk = useCallback((idx: number) => {
    setCollapsedHunks((prev) => ({ ...prev, [idx]: !prev[idx] }));
  }, []);

  const parsedSingleDiff = useMemo(
    () => (activeFileDiff?.diff ? parseUnifiedDiff(activeFileDiff.diff) : null),
    [activeFileDiff?.diff],
  );

  const parsedOverviewPreview = useMemo(
    () => (!selectedFile && git?.diffPreview ? parseUnifiedDiff(git.diffPreview) : null),
    [selectedFile, git?.diffPreview],
  );

  const handleReviewAllChanges = useCallback(() => {
    if (!onRequestAgentReview || normalizedFiles.length === 0) return;
    const branchInfo = git?.branch ? `\`${git.branch}\`` : "`HEAD`";
    const commitInfo = git?.headCommit ? ` (${git.headCommit})` : "";
    const previewList = normalizedFiles
      .slice(0, 20)
      .map((f) => {
        const renamePrefix = f.oldPath ? `${f.oldPath} -> ` : "";
        const stagedNote = f.staged ? (isZh ? " [已暂存]" : " [staged]") : "";
        return `- [${f.status}] \`${renamePrefix}${f.path}\`${stagedNote}`;
      })
      .join("\n");
    const overflow =
      normalizedFiles.length > 20
        ? isZh
          ? `\n- …以及另外 ${normalizedFiles.length - 20} 个变更文件`
          : `\n- …and ${normalizedFiles.length - 20} more changed files`
        : "";

    const prompt = isZh
      ? `请审查当前工作区（分支 ${branchInfo}${commitInfo}）的 ${normalizedFiles.length} 个未提交 Git 变更文件：\n${previewList}${overflow}\n\n请重点排查潜在逻辑缺陷、边界条件、类型/契约一致性与测试缺口，并给出精炼具体的修改建议。`
      : `Please review the ${normalizedFiles.length} uncommitted Git changes in the current workspace (branch ${branchInfo}${commitInfo}):\n${previewList}${overflow}\n\nFocus on correctness, edge cases, contract safety, and missing test coverage, with concise actionable suggestions.`;

    onRequestAgentReview(prompt);
  }, [onRequestAgentReview, normalizedFiles, git?.branch, git?.headCommit, isZh]);

  const handleQuoteSingleFileToAgent = useCallback(() => {
    if (!onRequestAgentReview || !selectedFile) return;
    const status = activeFileDiff?.status ?? selectedFileMeta?.status ?? "M";
    const adds = activeFileDiff?.additions ?? parsedSingleDiff?.additions ?? 0;
    const dels = activeFileDiff?.deletions ?? parsedSingleDiff?.deletions ?? 0;
    const renameInfo =
      activeFileDiff?.oldPath || selectedFileMeta?.oldPath
        ? ` (${activeFileDiff?.oldPath ?? selectedFileMeta?.oldPath} -> ${selectedFile})`
        : "";
    const rawDiff = activeFileDiff?.diff?.trim() ?? "";
    const includeInlineSnippet =
      !activeFileDiff?.isBinary && rawDiff.length > 0 && rawDiff.length <= 2200;

    const prompt = isZh
      ? `请审查或协助修改文件 \`${selectedFile}\`${renameInfo} 的当前 Git 变更（状态 \`${status}\`，+${adds} / -${dels}）：${
          includeInlineSnippet ? `\n\n\`\`\`diff\n${rawDiff}\n\`\`\`` : ""
        }\n\n请检查该文件的实现正确性与边界情况，如有问题请直接指出或给出优化方案。`
      : `Please review or refine the current Git changes in \`${selectedFile}\`${renameInfo} (status \`${status}\`, +${adds} / -${dels}):${
          includeInlineSnippet ? `\n\n\`\`\`diff\n${rawDiff}\n\`\`\`` : ""
        }\n\nInspect correctness and edge cases, and point out or apply any needed improvements.`;

    onRequestAgentReview(prompt);
  }, [onRequestAgentReview, selectedFile, activeFileDiff, selectedFileMeta, parsedSingleDiff, isZh]);

  const handleCopySingleDiff = useCallback(async () => {
    const text = activeFileDiff?.diff ?? "";
    if (!text) return;
    if (onCopy) {
      onCopy(text);
    } else {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        // ignore
      }
    }
    setCopiedSingleDiff(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedSingleDiff(false);
    }, 1600);
  }, [activeFileDiff?.diff, onCopy]);

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        gap: 1.25,
        overflow: "hidden",
      }}
    >
      {/* Top Bar: Branch, Short Commit, Worktree Badge, Review Changes CTA, Refresh */}
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        spacing={1}
        sx={{ flexShrink: 0 }}
      >
        <Stack
          direction="row"
          spacing={0.75}
          alignItems="center"
          flexWrap="wrap"
          useFlexGap
          sx={{ minWidth: 0 }}
        >
          <Chip
            size="small"
            icon={<AccountTreeRoundedIcon sx={{ fontSize: "14px !important" }} />}
            label={git?.branch || "main"}
            variant="outlined"
            sx={{ height: 24, fontSize: 11.5 }}
          />
          {git?.headCommit && (
            <Chip
              size="small"
              label={git.headCommit.slice(0, 8)}
              sx={{
                height: 24,
                fontSize: 11,
                fontFamily: '"JetBrains Mono", monospace',
              }}
            />
          )}
          {worktreePath && (
            <Tooltip title={worktreePath}>
              <Chip
                size="small"
                color="primary"
                variant="outlined"
                label={isZh ? "独立 Worktree" : "Worktree"}
                sx={{ height: 24, fontSize: 11 }}
              />
            </Tooltip>
          )}
        </Stack>

        <Stack direction="row" spacing={0.5} alignItems="center" flexShrink={0}>
          {onRequestAgentReview && (
            <Tooltip
              title={
                normalizedFiles.length === 0
                  ? isZh
                    ? "当前暂无未提交变更"
                    : "No uncommitted changes to review"
                  : isZh
                    ? "将结构化变更审查指令填入会话输入框并自动聚焦"
                    : "Insert structured review prompt into composer"
              }
            >
              <span>
                <Button
                  size="small"
                  variant="outlined"
                  disabled={normalizedFiles.length === 0}
                  startIcon={<RateReviewOutlinedIcon sx={{ fontSize: "14px !important" }} />}
                  onClick={handleReviewAllChanges}
                  sx={{
                    height: 28,
                    px: 1.15,
                    borderRadius: "999px",
                    fontSize: 11.5,
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                    borderColor: (t) =>
                      t.palette.mode === "dark"
                        ? "rgba(138,180,248,0.34)"
                        : "rgba(26,115,232,0.28)",
                    bgcolor: (t) =>
                      t.palette.mode === "dark" ? "rgba(138,180,248,0.10)" : "#EDF3FE",
                    color: "primary.main",
                    "&:hover": {
                      borderColor: "primary.main",
                      bgcolor: (t) =>
                        t.palette.mode === "dark" ? "rgba(138,180,248,0.18)" : "#DCE9FD",
                    },
                  }}
                >
                  {isZh ? "请 Agent 审查变更" : "Review Changes"}
                </Button>
              </span>
            </Tooltip>
          )}

          <Tooltip title={isZh ? "刷新 Git 状态并清空 Diff 缓存" : "Refresh Git status & diff cache"}>
            <IconButton size="small" onClick={handleManualRefresh}>
              <RefreshRoundedIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Stack>
      </Stack>

      {/* Clean Working Tree Empty State */}
      {normalizedFiles.length === 0 ? (
        <Paper
          variant="outlined"
          sx={{
            flex: 1,
            borderRadius: "14px",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            p: 3,
            textAlign: "center",
            bgcolor: (t) =>
              t.palette.mode === "dark" ? "rgba(255,255,255,0.018)" : "#FAFBFD",
          }}
        >
          <Box
            sx={{
              width: 42,
              height: 42,
              borderRadius: "12px",
              display: "grid",
              placeItems: "center",
              mb: 1.5,
              bgcolor: (t) =>
                t.palette.mode === "dark"
                  ? alpha(t.palette.success.main, 0.14)
                  : alpha(t.palette.success.main, 0.1),
              color: "success.main",
            }}
          >
            <CheckCircleOutlineRoundedIcon />
          </Box>
          <Typography variant="subtitle2" fontWeight={600} gutterBottom>
            {isZh ? "当前工作树干净" : "Working Tree is Clean"}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ maxWidth: 300, lineHeight: 1.6 }}>
            {isZh
              ? "暂无未提交或未跟踪的代码改动。Agent 编辑代码后可在此逐文件查看双行号 Diff 并发起审查。"
              : "No uncommitted or untracked changes. Per-file dual-line diffs appear here as code changes."}
          </Typography>
        </Paper>
      ) : (
        <>
          {/* Changed File Navigator Card */}
          <Paper
            variant="outlined"
            sx={{
              p: 1.15,
              borderRadius: "12px",
              flexShrink: 0,
              display: "flex",
              flexDirection: "column",
              gap: 0.85,
            }}
          >
            <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1}>
              <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap" useFlexGap>
                <Chip
                  size="small"
                  clickable
                  color={selectedFile === null ? "primary" : "default"}
                  variant={selectedFile === null ? "filled" : "outlined"}
                  label={
                    isZh
                      ? `全部概览 (${normalizedFiles.length})`
                      : `All (${normalizedFiles.length})`
                  }
                  onClick={() => setSelectedFile(null)}
                  sx={{ height: 23, fontSize: 11.5, fontWeight: 600 }}
                />
                {selectedFile && (
                  <Typography variant="caption" color="text.secondary" sx={{ fontSize: 11 }}>
                    {isZh ? "点击文件即时切换 Diff" : "Click any file to inspect diff"}
                  </Typography>
                )}
              </Stack>

              {normalizedFiles.length > 5 && (
                <Box
                  sx={{
                    display: "flex",
                    alignItems: "center",
                    gap: 0.5,
                    px: 0.9,
                    py: 0.2,
                    borderRadius: "8px",
                    bgcolor: "action.hover",
                    minWidth: 135,
                    maxWidth: 195,
                  }}
                >
                  <SearchRoundedIcon sx={{ fontSize: 13.5, color: "text.secondary" }} />
                  <InputBase
                    value={fileFilter}
                    onChange={(e) => setFileFilter(e.target.value)}
                    placeholder={isZh ? "筛选变更文件…" : "Filter files…"}
                    sx={{ fontSize: 11.5, flex: 1 }}
                  />
                  {fileFilter && (
                    <IconButton
                      size="small"
                      onClick={() => setFileFilter("")}
                      sx={{ p: 0.15 }}
                    >
                      <CloseRoundedIcon sx={{ fontSize: 12.5 }} />
                    </IconButton>
                  )}
                </Box>
              )}
            </Stack>

            <Box sx={{ maxHeight: 152, overflowY: "auto", pr: 0.25 }}>
              {filteredFiles.length === 0 ? (
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ display: "block", py: 0.75, px: 0.5 }}
                >
                  {isZh ? "没有匹配的变更文件" : "No matching changed files"}
                </Typography>
              ) : (
                <Stack spacing={0.35}>
                  {filteredFiles.map((file) => {
                    const active = selectedFile === file.path;
                    const badge = getStatusBadgeMeta(file.status, isZh);
                    const { dir, base } = splitFilePath(file.path);

                    return (
                      <Stack
                        key={file.path}
                        direction="row"
                        alignItems="center"
                        spacing={0.85}
                        onClick={() => setSelectedFile(file.path)}
                        sx={{
                          px: 0.9,
                          py: 0.45,
                          borderRadius: "8px",
                          cursor: "pointer",
                          border: "1px solid",
                          borderColor: active ? "primary.main" : "transparent",
                          bgcolor: active
                            ? (t) =>
                                t.palette.mode === "dark"
                                  ? "rgba(138, 180, 248, 0.14)"
                                  : "rgba(26, 115, 232, 0.08)"
                            : "transparent",
                          transition: "background-color 120ms ease, border-color 120ms ease",
                          "&:hover": {
                            bgcolor: active
                              ? (t) =>
                                  t.palette.mode === "dark"
                                    ? "rgba(138, 180, 248, 0.18)"
                                    : "rgba(26, 115, 232, 0.11)"
                              : "action.hover",
                          },
                        }}
                      >
                        <Tooltip title={badge.title}>
                          <Box
                            component="span"
                            sx={{
                              width: 19,
                              height: 18,
                              borderRadius: "5px",
                              display: "inline-grid",
                              placeItems: "center",
                              flexShrink: 0,
                              fontFamily: '"JetBrains Mono", monospace',
                              fontSize: 10.5,
                              fontWeight: 700,
                              color: (t) =>
                                t.palette.mode === "dark" ? badge.fgDark : badge.fgLight,
                              bgcolor: (t) =>
                                t.palette.mode === "dark" ? badge.bgDark : badge.bgLight,
                            }}
                          >
                            {badge.label}
                          </Box>
                        </Tooltip>

                        <Box
                          sx={{
                            flex: 1,
                            minWidth: 0,
                            fontFamily: '"JetBrains Mono", monospace',
                            fontSize: 11.5,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {file.oldPath && (
                            <Box component="span" sx={{ color: "text.secondary" }}>
                              {file.oldPath} →{" "}
                            </Box>
                          )}
                          {dir && (
                            <Box component="span" sx={{ color: "text.secondary" }}>
                              {dir}
                            </Box>
                          )}
                          <Box
                            component="span"
                            sx={{
                              fontWeight: active ? 700 : 500,
                              color: active ? "primary.main" : "text.primary",
                            }}
                          >
                            {base}
                          </Box>
                        </Box>

                        {file.staged && (
                          <Chip
                            size="small"
                            label={isZh ? "已暂存" : "Staged"}
                            variant="outlined"
                            color="success"
                            sx={{
                              height: 17,
                              fontSize: 9.5,
                              flexShrink: 0,
                              "& .MuiChip-label": { px: 0.6 },
                            }}
                          />
                        )}
                      </Stack>
                    );
                  })}
                </Stack>
              )}
            </Box>
          </Paper>

          {/* Main Diff Workspace Area: Overview ("All") OR Single-File Dual-Line Diff */}
          <Paper
            variant="outlined"
            sx={{
              borderRadius: "12px",
              flex: 1,
              minHeight: 180,
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
              bgcolor: (theme) => (theme.palette.mode === "dark" ? "#111318" : "#FAFBFD"),
            }}
          >
            {selectedFile === null ? (
              <Box sx={{ flex: 1, overflow: "auto", p: 1.5 }}>
                <Stack
                  direction="row"
                  alignItems="center"
                  justifyContent="space-between"
                  sx={{ mb: 1 }}
                >
                  <Stack direction="row" spacing={0.75} alignItems="center">
                    <InsertDriveFileOutlinedIcon sx={{ fontSize: 15, color: "primary.main" }} />
                    <Typography variant="caption" fontWeight={600} color="text.primary">
                      {isZh ? "变更统计概览 (点击上方任一文件进入单文件双行号审阅)" : "Workspace Diff Overview (click a file above for dual-line review)"}
                    </Typography>
                  </Stack>
                </Stack>

                {git?.diffStat && (
                  <Box
                    component="pre"
                    sx={{
                      m: 0,
                      mb: 1.5,
                      p: 1.15,
                      borderRadius: "8px",
                      border: "1px solid",
                      borderColor: "divider",
                      bgcolor: "background.paper",
                      fontFamily: '"JetBrains Mono", monospace',
                      fontSize: 11,
                      lineHeight: 1.55,
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                      color: "text.secondary",
                    }}
                  >
                    {git.diffStat.trim()}
                  </Box>
                )}

                {parsedOverviewPreview && parsedOverviewPreview.hunks.length > 0 ? (
                  <Box
                    sx={{
                      borderRadius: "9px",
                      border: "1px solid",
                      borderColor: "divider",
                      overflow: "hidden",
                    }}
                  >
                    <DualLineHunkView
                      hunks={parsedOverviewPreview.hunks}
                      collapsedMap={collapsedHunks}
                      onToggleHunk={handleToggleHunk}
                      isZh={isZh}
                    />
                  </Box>
                ) : (
                  <Stack spacing={0.5}>
                    {normalizedFiles.slice(0, 12).map((f) => {
                      const badge = getStatusBadgeMeta(f.status, isZh);
                      return (
                        <Button
                          key={`quick-${f.path}`}
                          size="small"
                          variant="text"
                          onClick={() => setSelectedFile(f.path)}
                          sx={{
                            justifyContent: "flex-start",
                            fontFamily: '"JetBrains Mono", monospace',
                            fontSize: 11.5,
                            px: 1,
                            py: 0.4,
                            color: "text.primary",
                          }}
                        >
                          <Box
                            component="span"
                            sx={{
                              mr: 1,
                              fontWeight: 700,
                              color: (t) =>
                                t.palette.mode === "dark" ? badge.fgDark : badge.fgLight,
                            }}
                          >
                            [{badge.label}]
                          </Box>
                          {f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
                        </Button>
                      );
                    })}
                  </Stack>
                )}
              </Box>
            ) : (
              <>
                {/* Single-File Sticky Header */}
                <Stack
                  direction="row"
                  alignItems="center"
                  justifyContent="space-between"
                  spacing={1}
                  flexWrap="wrap"
                  useFlexGap
                  sx={{
                    px: 1.35,
                    py: 0.9,
                    borderBottom: "1px solid",
                    borderColor: "divider",
                    bgcolor: "background.paper",
                    flexShrink: 0,
                  }}
                >
                  <Stack
                    direction="row"
                    spacing={0.75}
                    alignItems="center"
                    sx={{ minWidth: 0, flex: 1 }}
                  >
                    {(() => {
                      const st = activeFileDiff?.status ?? selectedFileMeta?.status ?? "M";
                      const badge = getStatusBadgeMeta(st, isZh);
                      return (
                        <Box
                          component="span"
                          sx={{
                            px: 0.65,
                            py: 0.15,
                            borderRadius: "5px",
                            fontFamily: '"JetBrains Mono", monospace',
                            fontSize: 10.5,
                            fontWeight: 700,
                            flexShrink: 0,
                            color: (t) =>
                              t.palette.mode === "dark" ? badge.fgDark : badge.fgLight,
                            bgcolor: (t) =>
                              t.palette.mode === "dark" ? badge.bgDark : badge.bgLight,
                          }}
                        >
                          {badge.label}
                        </Box>
                      );
                    })()}

                    <Tooltip
                      title={
                        activeFileDiff?.oldPath || selectedFileMeta?.oldPath
                          ? `${activeFileDiff?.oldPath ?? selectedFileMeta?.oldPath} → ${selectedFile}`
                          : selectedFile
                      }
                    >
                      <Typography
                        variant="caption"
                        noWrap
                        sx={{
                          fontFamily: '"JetBrains Mono", monospace',
                          fontSize: 11.5,
                          fontWeight: 600,
                          color: "text.primary",
                          minWidth: 0,
                        }}
                      >
                        {activeFileDiff?.oldPath || selectedFileMeta?.oldPath
                          ? `${activeFileDiff?.oldPath ?? selectedFileMeta?.oldPath} → ${selectedFile}`
                          : selectedFile}
                      </Typography>
                    </Tooltip>

                    {activeFileDiff && !activeFileDiff.isBinary && (
                      <Stack direction="row" spacing={0.4} alignItems="center" flexShrink={0}>
                        <Box
                          component="span"
                          sx={{
                            px: 0.65,
                            py: 0.1,
                            borderRadius: "999px",
                            fontFamily: '"JetBrains Mono", monospace',
                            fontSize: 10.5,
                            fontWeight: 700,
                            color: "success.main",
                            bgcolor: (t) => alpha(t.palette.success.main, 0.12),
                          }}
                        >
                          +{activeFileDiff.additions ?? parsedSingleDiff?.additions ?? 0}
                        </Box>
                        <Box
                          component="span"
                          sx={{
                            px: 0.65,
                            py: 0.1,
                            borderRadius: "999px",
                            fontFamily: '"JetBrains Mono", monospace',
                            fontSize: 10.5,
                            fontWeight: 700,
                            color: "error.main",
                            bgcolor: (t) => alpha(t.palette.error.main, 0.12),
                          }}
                        >
                          -{activeFileDiff.deletions ?? parsedSingleDiff?.deletions ?? 0}
                        </Box>
                      </Stack>
                    )}
                  </Stack>

                  <Stack direction="row" spacing={0.5} alignItems="center" flexShrink={0}>
                    <Tooltip title={isZh ? "复制该文件完整 Unified Diff" : "Copy this file's Unified Diff"}>
                      <span>
                        <Button
                          size="small"
                          variant="outlined"
                          disabled={!activeFileDiff?.diff}
                          startIcon={
                            copiedSingleDiff ? (
                              <CheckRoundedIcon sx={{ fontSize: "13px !important" }} />
                            ) : (
                              <ContentCopyRoundedIcon sx={{ fontSize: "13px !important" }} />
                            )
                          }
                          onClick={() => void handleCopySingleDiff()}
                          sx={{
                            height: 25,
                            px: 0.9,
                            fontSize: 11,
                            borderRadius: "7px",
                            borderColor: "divider",
                            color: copiedSingleDiff ? "success.main" : "text.secondary",
                          }}
                        >
                          {copiedSingleDiff
                            ? isZh
                              ? "已复制"
                              : "Copied"
                            : isZh
                              ? "复制 Diff"
                              : "Copy Diff"}
                        </Button>
                      </span>
                    </Tooltip>

                    {onRequestAgentReview && (
                      <Tooltip
                        title={
                          isZh
                            ? "将该文件变更引用填入会话输入框，让 Agent 针对性审查或修改"
                            : "Quote this file diff into composer for Agent review or edit"
                        }
                      >
                        <Button
                          size="small"
                          variant="outlined"
                          color="primary"
                          startIcon={<AutoFixHighRoundedIcon sx={{ fontSize: "13px !important" }} />}
                          onClick={handleQuoteSingleFileToAgent}
                          sx={{
                            height: 25,
                            px: 0.95,
                            fontSize: 11,
                            fontWeight: 600,
                            borderRadius: "7px",
                          }}
                        >
                          {isZh ? "引用让 Agent 审查/修改" : "Ask Agent"}
                        </Button>
                      </Tooltip>
                    )}
                  </Stack>
                </Stack>

                {/* Single-File Diff Body */}
                <Box sx={{ flex: 1, minHeight: 0, overflow: "auto" }}>
                  {loadingFileDiff ? (
                    <Stack
                      alignItems="center"
                      justifyContent="center"
                      spacing={1}
                      sx={{ py: 6, color: "text.secondary" }}
                    >
                      <CircularProgress size={20} />
                      <Typography variant="caption">
                        {isZh ? "正在加载单文件 Diff…" : "Loading file diff…"}
                      </Typography>
                    </Stack>
                  ) : fileDiffError ? (
                    <Box sx={{ p: 2 }}>
                      <Alert
                        severity="error"
                        variant="outlined"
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
                        {fileDiffError}
                      </Alert>
                    </Box>
                  ) : activeFileDiff?.isBinary ? (
                    <Stack
                      alignItems="center"
                      justifyContent="center"
                      spacing={1}
                      sx={{ py: 6, px: 3, textAlign: "center" }}
                    >
                      <MemoryRoundedIcon sx={{ fontSize: 28, color: "text.disabled" }} />
                      <Typography variant="body2" fontWeight={600}>
                        {isZh ? "二进制文件变更" : "Binary File Changed"}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {isZh
                          ? "该文件包含二进制数据，暂不支持文本行级对比预览。"
                          : "Line-by-line text diff preview is unavailable for binary files."}
                      </Typography>
                    </Stack>
                  ) : (
                    <>
                      {activeFileDiff?.truncated && (
                        <Alert
                          severity="warning"
                          variant="outlined"
                          sx={{
                            m: 1,
                            py: 0.25,
                            borderRadius: "8px",
                            fontSize: 11.5,
                          }}
                        >
                          {isZh
                            ? "该文件 Diff 内容较大，已自动截断展示前段代码块以保证流畅渲染。"
                            : "Large file diff truncated to keep rendering smooth."}
                        </Alert>
                      )}

                      {parsedSingleDiff && parsedSingleDiff.hunks.length > 0 ? (
                        <DualLineHunkView
                          hunks={parsedSingleDiff.hunks}
                          collapsedMap={collapsedHunks}
                          onToggleHunk={handleToggleHunk}
                          isZh={isZh}
                        />
                      ) : (
                        <Stack
                          alignItems="center"
                          justifyContent="center"
                          sx={{ py: 5, px: 2, textAlign: "center" }}
                        >
                          <Typography variant="caption" color="text.secondary">
                            {activeFileDiff?.status === "R"
                              ? isZh
                                ? "纯文件重命名（内容无行级差异）"
                                : "File renamed with 0 content line changes"
                              : isZh
                                ? "暂无可展示的文本行级差异（可能是空文件或仅权限变更）"
                                : "No line-level text changes (empty file or mode-only change)"}
                          </Typography>
                        </Stack>
                      )}
                    </>
                  )}
                </Box>
              </>
            )}
          </Paper>
        </>
      )}
    </Box>
  );
}
