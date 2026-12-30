import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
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
import FileDownloadOutlinedIcon from "@mui/icons-material/FileDownloadOutlined";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import KeyboardArrowUpRoundedIcon from "@mui/icons-material/KeyboardArrowUpRounded";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import CheckCircleOutlineRoundedIcon from "@mui/icons-material/CheckCircleOutlineRounded";
import InsertDriveFileOutlinedIcon from "@mui/icons-material/InsertDriveFileOutlined";
import MemoryRoundedIcon from "@mui/icons-material/MemoryRounded";
import AutoFixHighRoundedIcon from "@mui/icons-material/AutoFixHighRounded";
import HistoryRoundedIcon from "@mui/icons-material/HistoryRounded";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import PersonOutlineRoundedIcon from "@mui/icons-material/PersonOutlineRounded";
import ScheduleRoundedIcon from "@mui/icons-material/ScheduleRounded";
import type { GitChangedFile, GitFileDiffResponse, GitFileStatusCode } from "@hando/protocol";
import {
  buildDiffPatchFilename,
  findInUnifiedDiff,
  parseUnifiedDiff,
  type InDiffMatch,
  type ParsedDiffHunk,
} from "../utils/parseUnifiedDiff.js";
import { isFindKeyShortcut } from "../utils/keyboardHelpers.js";
import {
  buildCommitReviewPrompt,
  formatConciseCommitTimestamp,
  normalizeGitCommitDetailResponse,
  normalizeGitCommitFileDiffResponse,
  normalizeGitLogResponse,
  setBoundedCacheEntry,
  type DiffInspectorMode,
  type GitCommitDetailResponse,
  type GitCommitFileDiffResponse,
  type GitCommitLogResponse,
  type GitCommitSummary,
} from "../utils/gitCommitHelpers.js";

export interface GitSnapshotData {
  repoPath: string;
  available?: boolean;
  branch?: string;
  headCommit?: string;
  changedFiles: string[];
  changedFileDetails?: GitChangedFile[];
  diffStat?: string;
  diffPreview?: string;
}

interface DiffStagePaneProps {
  git: GitSnapshotData | null;
  workspacePath?: string;
  worktreePath?: string;
  openCommitRequest?: { sha: string; seq: number } | null;
  onConsumeOpenCommitRequest?: (seq: number) => void;
  onRefresh: () => void;
  onRequestAgentReview?: (promptText: string) => void;
  onRequestCommitReview?: (citationPrompt: string) => void;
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

function fShaMatches(fullOrShortSha: string | undefined, selectedLower: string): boolean {
  if (!fullOrShortSha) return false;
  const lower = fullOrShortSha.toLowerCase();
  return lower === selectedLower || lower.startsWith(selectedLower) || selectedLower.startsWith(lower);
}

export function splitFilePath(filePath: string): { dir: string; base: string } {
  const cleaned = filePath.replace(/\/+$/, "");
  const idx = cleaned.lastIndexOf("/");
  if (idx === -1) return { dir: "", base: cleaned || filePath };
  return { dir: cleaned.slice(0, idx + 1), base: cleaned.slice(idx + 1) };
}

const EMPTY_HUNKS: ParsedDiffHunk[] = [];
const EMPTY_DIFF_FIND_RESULT: {
  matches: InDiffMatch[];
  totalMatches: number;
  truncated: boolean;
} = {
  matches: [],
  totalMatches: 0,
  truncated: false,
};

function renderDiffContentWithSearchMarks(
  content: string,
  rawQuery: string | undefined,
  activeMatchColStart: number | undefined,
  fallbackSpace: boolean,
): ReactNode {
  if (!content) {
    return fallbackSpace ? " " : "";
  }
  if (!rawQuery || rawQuery.length === 0 || content.length < rawQuery.length) {
    return content;
  }

  const needle = rawQuery.toLowerCase();
  const needleLen = needle.length;
  const step = Math.max(1, needleLen);
  const lower = content.toLowerCase();
  let idx = lower.indexOf(needle, 0);
  if (idx === -1) {
    return content;
  }

  const nodes: ReactNode[] = [];
  let cursor = 0;
  while (idx !== -1) {
    if (idx > cursor) {
      nodes.push(content.slice(cursor, idx));
    }
    const end = idx + needleLen;
    const isActive = activeMatchColStart === idx;
    nodes.push(
      <Box
        key={`m-${idx}`}
        component="mark"
        data-hando-diff-match="true"
        data-hando-diff-match-active={isActive ? "true" : undefined}
        sx={(t) => {
          const dark = t.palette.mode === "dark";
          return isActive
            ? {
                bgcolor: "#F59E0B",
                color: "#111827",
                fontWeight: 700,
                borderRadius: "3px",
                p: 0,
                boxShadow: dark
                  ? "0 0 0 1.5px rgba(253, 224, 71, 0.92)"
                  : "0 0 0 1.5px rgba(180, 83, 9, 0.55)",
              }
            : {
                bgcolor: dark
                  ? "rgba(250, 204, 21, 0.34)"
                  : "rgba(250, 204, 21, 0.48)",
                color: dark ? "#FEF08A" : "#1E293B",
                borderRadius: "2px",
                p: 0,
              };
        }}
      >
        {content.slice(idx, end)}
      </Box>,
    );
    cursor = end;
    idx = lower.indexOf(needle, idx + step);
  }

  if (cursor < content.length) {
    nodes.push(content.slice(cursor));
  }

  return nodes;
}

function InDiffFindBar({
  inputRef,
  query,
  matchCount,
  activeIndex,
  truncated,
  onQueryChange,
  onStep,
  onClose,
  isZh,
}: {
  inputRef: RefObject<HTMLInputElement | null>;
  query: string;
  matchCount: number;
  activeIndex: number;
  truncated: boolean;
  onQueryChange: (nextQuery: string) => void;
  onStep: (delta: -1 | 1) => void;
  onClose: () => void;
  isZh: boolean;
}) {
  return (
    <Stack
      data-hando-diff-find-bar="true"
      direction="row"
      alignItems="center"
      spacing={0.6}
      sx={{
        px: 1.35,
        py: 0.65,
        borderBottom: "1px solid",
        borderColor: "divider",
        bgcolor: (t) =>
          t.palette.mode === "dark" ? "rgba(255,255,255,0.02)" : "rgba(248,250,253,0.92)",
        flexShrink: 0,
      }}
    >
      <Box
        sx={{
          flex: 1,
          minWidth: 0,
          maxWidth: 320,
          display: "flex",
          alignItems: "center",
          gap: 0.6,
          px: 0.85,
          height: 26,
          borderRadius: "7px",
          border: "1px solid",
          borderColor:
            query && matchCount === 0 ? "error.main" : "primary.main",
          bgcolor: (t) =>
            t.palette.mode === "dark"
              ? "rgba(18, 20, 26, 0.88)"
              : "rgba(255, 255, 255, 0.96)",
        }}
      >
        <SearchRoundedIcon
          sx={{ fontSize: 13.5, color: "text.secondary", flexShrink: 0 }}
        />
        <InputBase
          data-hando-diff-find-input="true"
          inputRef={inputRef}
          autoFocus
          fullWidth
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.nativeEvent.isComposing ||
              e.keyCode === 229 ||
              e.nativeEvent.keyCode === 229
            ) {
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              onStep(e.shiftKey ? -1 : 1);
            }
          }}
          placeholder={
            isZh ? "在当前 Diff 中查找…" : "Find in current diff…"
          }
          inputProps={{
            "aria-label": isZh ? "在当前 Diff 中查找" : "Find in current diff",
          }}
          sx={{
            fontSize: 11.5,
            fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
            "& input": { p: 0 },
          }}
        />
        {query && (
          <IconButton
            size="small"
            aria-label={isZh ? "清空查找内容" : "Clear find query"}
            onClick={() => {
              onQueryChange("");
              inputRef.current?.focus();
            }}
            sx={{ p: 0.2 }}
          >
            <CloseRoundedIcon sx={{ fontSize: 12.5 }} />
          </IconButton>
        )}
      </Box>

      <Typography
        variant="caption"
        data-hando-diff-find-count="true"
        sx={{
          minWidth: 52,
          px: 0.5,
          textAlign: "center",
          fontFamily: '"JetBrains Mono", monospace',
          fontSize: 11,
          fontWeight: 600,
          whiteSpace: "nowrap",
          color: !query
            ? "text.disabled"
            : matchCount === 0
              ? "error.main"
              : "text.secondary",
        }}
      >
        {!query
          ? ""
          : matchCount === 0
            ? isZh
              ? "无匹配"
              : "0 / 0"
            : `${activeIndex + 1} / ${truncated ? `${matchCount}+` : matchCount}`}
      </Typography>

      <Tooltip
        title={isZh ? "上一个匹配 (Shift+Enter)" : "Previous match (Shift+Enter)"}
      >
        <span>
          <IconButton
            size="small"
            data-hando-diff-find-prev="true"
            aria-label={isZh ? "上一个匹配" : "Previous match"}
            disabled={matchCount === 0}
            onClick={() => onStep(-1)}
            sx={{
              width: 24,
              height: 24,
              borderRadius: "6px",
              border: "1px solid",
              borderColor: "divider",
            }}
          >
            <KeyboardArrowUpRoundedIcon sx={{ fontSize: 15 }} />
          </IconButton>
        </span>
      </Tooltip>

      <Tooltip title={isZh ? "下一个匹配 (Enter)" : "Next match (Enter)"}>
        <span>
          <IconButton
            size="small"
            data-hando-diff-find-next="true"
            aria-label={isZh ? "下一个匹配" : "Next match"}
            disabled={matchCount === 0}
            onClick={() => onStep(1)}
            sx={{
              width: 24,
              height: 24,
              borderRadius: "6px",
              border: "1px solid",
              borderColor: "divider",
            }}
          >
            <KeyboardArrowDownRoundedIcon sx={{ fontSize: 15 }} />
          </IconButton>
        </span>
      </Tooltip>

      <Tooltip title={isZh ? "关闭查找栏 (Esc)" : "Close find bar (Esc)"}>
        <IconButton
          size="small"
          data-hando-diff-find-close="true"
          aria-label={isZh ? "关闭查找栏" : "Close find bar"}
          onClick={onClose}
          sx={{
            width: 24,
            height: 24,
            borderRadius: "6px",
          }}
        >
          <CloseRoundedIcon sx={{ fontSize: 14.5 }} />
        </IconButton>
      </Tooltip>
    </Stack>
  );
}

function DualLineHunkView({
  hunks,
  collapsedMap,
  onToggleHunk,
  isZh,
  searchQuery,
  matchedLinesByHunk,
  searchTruncated,
  activeMatch,
}: {
  hunks: ParsedDiffHunk[];
  collapsedMap: Record<number, boolean>;
  onToggleHunk: (idx: number) => void;
  isZh: boolean;
  searchQuery?: string;
  matchedLinesByHunk?: Map<number, Set<number>>;
  searchTruncated?: boolean;
  activeMatch?: InDiffMatch | null;
}) {
  return (
    <Box data-hando-diff-horiz-scroll="true" sx={{ width: "100%", overflowX: "auto" }}>
      <Box sx={{ minWidth: "100%", width: "max-content" }}>
        {hunks.map((hunk, hIdx) => {
          const collapsed = Boolean(collapsedMap[hIdx]);
          const hunkAdds = hunk.lines.filter((l) => l.type === "add").length;
          const hunkDels = hunk.lines.filter((l) => l.type === "del").length;
          const hunkMatchedLines = matchedLinesByHunk?.get(hIdx);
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
                    const shouldHighlightRow = Boolean(
                      searchQuery && (searchTruncated || hunkMatchedLines?.has(lIdx)),
                    );
                    const isActiveMatchRow =
                      activeMatch?.hunkIndex === hIdx && activeMatch?.lineIndex === lIdx;
                    const rowActiveColStart = isActiveMatchRow
                      ? activeMatch?.colStart
                      : undefined;

                    return (
                      <Box
                        key={lIdx}
                        data-diff-row={`${hIdx}-${lIdx}`}
                        data-diff-match-row={isActiveMatchRow ? "true" : undefined}
                        sx={{
                          display: "grid",
                          gridTemplateColumns: "44px 44px minmax(0, 1fr)",
                          alignItems: "stretch",
                          lineHeight: 1.58,
                          boxShadow: isActiveMatchRow ? "inset 3px 0 0 #F59E0B" : "none",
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
                            boxShadow: isActiveMatchRow ? "inset 3px 0 0 #F59E0B" : "none",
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
                            shouldHighlightRow
                              ? renderDiffContentWithSearchMarks(
                                  line.content,
                                  searchQuery,
                                  rowActiveColStart,
                                  false,
                                )
                              : line.content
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
                              {shouldHighlightRow
                                ? renderDiffContentWithSearchMarks(
                                    line.content,
                                    searchQuery,
                                    rowActiveColStart,
                                    true,
                                  )
                                : line.content || " "}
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
  workspacePath,
  worktreePath,
  openCommitRequest,
  onConsumeOpenCommitRequest,
  onRefresh,
  onRequestAgentReview,
  onRequestCommitReview,
  onCopy,
  isZh,
}: DiffStagePaneProps) {
  const [mode, setMode] = useState<DiffInspectorMode>("working");

  // Working tree mode state
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileFilter, setFileFilter] = useState("");
  const [activeFileDiff, setActiveFileDiff] = useState<GitFileDiffResponse | null>(null);
  const [loadingFileDiff, setLoadingFileDiff] = useState(false);
  const [fileDiffError, setFileDiffError] = useState<string | null>(null);
  const [collapsedHunks, setCollapsedHunks] = useState<Record<number, boolean>>({});
  const [copiedSingleDiff, setCopiedSingleDiff] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);

  // Recent commits mode state (keyed by workspacePath / sha so switching tasks never fires stale requests)
  const [commitLogState, setCommitLogState] = useState<{
    workspacePath: string;
    data: GitCommitLogResponse;
  } | null>(null);
  const [loadingCommitLog, setLoadingCommitLog] = useState(false);
  const [commitLogError, setCommitLogError] = useState<string | null>(null);
  const [commitsListCollapsed, setCommitsListCollapsed] = useState(false);

  const [selectedCommitState, setSelectedCommitState] = useState<{
    workspacePath: string;
    sha: string;
    explicit?: boolean;
  } | null>(null);
  const [commitDetailState, setCommitDetailState] = useState<{
    workspacePath: string;
    sha: string;
    data: GitCommitDetailResponse;
  } | null>(null);
  const [loadingCommitDetail, setLoadingCommitDetail] = useState(false);
  const [commitDetailError, setCommitDetailError] = useState<string | null>(null);

  const [selectedCommitFileState, setSelectedCommitFileState] = useState<{
    workspacePath: string;
    sha: string;
    file: string;
  } | null>(null);
  const [commitFileFilter, setCommitFileFilter] = useState("");
  const [commitFileDiffState, setCommitFileDiffState] = useState<{
    workspacePath: string;
    sha: string;
    file: string;
    data: GitCommitFileDiffResponse;
  } | null>(null);
  const [loadingCommitFileDiff, setLoadingCommitFileDiff] = useState(false);
  const [commitFileDiffError, setCommitFileDiffError] = useState<string | null>(null);
  const [commitCollapsedHunks, setCommitCollapsedHunks] = useState<Record<number, boolean>>({});
  const [copiedCommitSha, setCopiedCommitSha] = useState(false);
  const [copiedCommitFileDiff, setCopiedCommitFileDiff] = useState(false);
  const [commitRefreshNonce, setCommitRefreshNonce] = useState(0);

  // In-Diff ⌘F search state
  const [diffFindOpen, setDiffFindOpen] = useState(false);
  const [diffFindQuery, setDiffFindQuery] = useState("");
  const [diffFindActiveIdx, setDiffFindActiveIdx] = useState(0);
  const [pendingDiffScroll, setPendingDiffScroll] = useState<{
    seq: number;
    hunkIndex: number;
    lineIndex: number;
  } | null>(null);

  const diffCacheRef = useRef<Map<string, GitFileDiffResponse>>(new Map());
  const commitDetailCacheRef = useRef<Map<string, GitCommitDetailResponse>>(new Map());
  const commitFileDiffCacheRef = useRef<Map<string, GitCommitFileDiffResponse>>(new Map());
  const copyTimerRef = useRef<number | null>(null);
  const copyShaTimerRef = useRef<number | null>(null);
  const copyCommitDiffTimerRef = useRef<number | null>(null);
  const lastHandledCommitSeqRef = useRef<number>(0);
  const commitListScrollRef = useRef<HTMLDivElement | null>(null);
  const workingDiffScrollRef = useRef<HTMLDivElement | null>(null);
  const commitDiffScrollRef = useRef<HTMLDivElement | null>(null);
  const diffFindInputRef = useRef<HTMLInputElement | null>(null);
  const diffFindActiveIdxRef = useRef<number>(0);
  const diffScrollSeqRef = useRef<number>(0);

  const effectiveWorkspacePath = workspacePath || worktreePath || git?.repoPath || "";
  const commitReviewHandler = onRequestCommitReview ?? onRequestAgentReview;

  const commitLog =
    commitLogState?.workspacePath === effectiveWorkspacePath ? commitLogState.data : null;
  const selectedCommitSha =
    selectedCommitState?.workspacePath === effectiveWorkspacePath
      ? selectedCommitState.sha
      : null;
  const activeCommitDetail = useMemo(() => {
    if (
      !commitDetailState ||
      commitDetailState.workspacePath !== effectiveWorkspacePath ||
      !selectedCommitSha
    ) {
      return null;
    }
    const selLower = selectedCommitSha.toLowerCase();
    const stateShaLower = commitDetailState.sha.toLowerCase();
    const detailShaLower = commitDetailState.data.sha.toLowerCase();
    return stateShaLower === selLower ||
      detailShaLower === selLower ||
      detailShaLower.startsWith(selLower) ||
      selLower.startsWith(detailShaLower)
      ? commitDetailState.data
      : null;
  }, [commitDetailState, effectiveWorkspacePath, selectedCommitSha]);
  const selectedCommitFile = useMemo(() => {
    if (
      !selectedCommitFileState ||
      selectedCommitFileState.workspacePath !== effectiveWorkspacePath ||
      !selectedCommitSha
    ) {
      return null;
    }
    const fSha = selectedCommitFileState.sha.toLowerCase();
    const sel = selectedCommitSha.toLowerCase();
    return fSha === sel || sel.startsWith(fSha) || fSha.startsWith(sel)
      ? selectedCommitFileState.file
      : null;
  }, [selectedCommitFileState, effectiveWorkspacePath, selectedCommitSha]);
  const activeCommitFileDiff = useMemo(() => {
    if (
      !commitFileDiffState ||
      commitFileDiffState.workspacePath !== effectiveWorkspacePath ||
      !selectedCommitSha ||
      commitFileDiffState.file !== selectedCommitFile
    ) {
      return null;
    }
    const dSha = commitFileDiffState.sha.toLowerCase();
    const sel = selectedCommitSha.toLowerCase();
    return dSha === sel || sel.startsWith(dSha) || fShaMatches(commitFileDiffState.data.sha, sel)
      ? commitFileDiffState.data
      : null;
  }, [commitFileDiffState, effectiveWorkspacePath, selectedCommitSha, selectedCommitFile]);

  const isGitAvailable = Boolean(
    (git &&
      (typeof git.available === "boolean"
        ? git.available
        : Boolean(git.headCommit || git.branch))) ||
      commitLog?.available,
  );

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (copyShaTimerRef.current !== null) window.clearTimeout(copyShaTimerRef.current);
      if (copyCommitDiffTimerRef.current !== null) {
        window.clearTimeout(copyCommitDiffTimerRef.current);
      }
    };
  }, []);

  // Handle external inline commit-SHA click requests from chat messages
  useEffect(() => {
    if (!openCommitRequest || openCommitRequest.seq <= 0) return;
    if (openCommitRequest.seq === lastHandledCommitSeqRef.current) return;
    if (!effectiveWorkspacePath) return;
    const reqSha = openCommitRequest.sha.trim().toLowerCase();
    if (!reqSha) return;

    lastHandledCommitSeqRef.current = openCommitRequest.seq;
    setMode("commits");
    setCommitsListCollapsed(false);
    setSelectedCommitFileState(null);
    setCommitFileFilter("");

    const commits = commitLog?.commits ?? [];
    const matched = commits.find((c) => fShaMatches(c.sha, reqSha));
    setSelectedCommitState({
      workspacePath: effectiveWorkspacePath,
      sha: matched ? matched.sha : reqSha,
      explicit: true,
    });
    onConsumeOpenCommitRequest?.(openCommitRequest.seq);
  }, [
    openCommitRequest,
    effectiveWorkspacePath,
    commitLog?.commits,
    onConsumeOpenCommitRequest,
  ]);

  // Keep the selected commit row scrolled into view in the Recent Commits list
  useEffect(() => {
    if (mode !== "commits" || commitsListCollapsed || !selectedCommitSha) return;
    const container = commitListScrollRef.current;
    if (!container) return;
    const activeEl = container.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [mode, commitsListCollapsed, selectedCommitSha, commitLog?.commits.length]);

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

  // Invalidate working-tree per-file diff cache whenever `git` object reference OR workspace path updates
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

  // Fall back to All view if the selected working-tree file is no longer in the changed list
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

  // On-demand working-tree single-file diff loader with AbortController race protection
  useEffect(() => {
    if (mode !== "working") return;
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
        setBoundedCacheEntry(diffCacheRef.current, cacheKey, data.fileDiff, 60);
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
  }, [mode, selectedFile, effectiveWorkspacePath, gitSnapshotVersion, refreshNonce, isZh]);

  // Recent Commits Mode: 1) Load Commit Log (`GET /api/workspace/git/log?path=...&limit=20`)
  useEffect(() => {
    if (mode !== "commits") return;
    if (!effectiveWorkspacePath) {
      setCommitLogState(null);
      setLoadingCommitLog(false);
      setCommitLogError(null);
      return;
    }

    const targetWs = effectiveWorkspacePath;
    const controller = new AbortController();
    setLoadingCommitLog(true);
    setCommitLogError(null);

    const qs = new URLSearchParams({
      path: targetWs,
      limit: "20",
    });

    fetch(`/api/workspace/git/log?${qs.toString()}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(err.error || `HTTP ${res.status}`);
        }
        const raw = (await res.json()) as unknown;
        return normalizeGitLogResponse(raw);
      })
      .then((logData) => {
        if (controller.signal.aborted) return;
        setCommitLogState({ workspacePath: targetWs, data: logData });
        setSelectedCommitState((prev) => {
          if (prev && prev.workspacePath === targetWs && prev.sha) {
            const prevLower = prev.sha.toLowerCase();
            const matched = logData.commits.find((c) => fShaMatches(c.sha, prevLower));
            if (matched) {
              return matched.sha === prev.sha
                ? prev
                : { workspacePath: targetWs, sha: matched.sha, explicit: prev.explicit };
            }
            if (prev.explicit) {
              return prev;
            }
          }
          if (logData.commits.length === 0) return null;
          return { workspacePath: targetWs, sha: logData.commits[0].sha };
        });
        setLoadingCommitLog(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setCommitLogError(
          err instanceof Error
            ? err.message
            : isZh
              ? "读取最近 Git 提交记录失败"
              : "Failed to load recent Git commits",
        );
        setLoadingCommitLog(false);
      });

    return () => {
      controller.abort();
    };
  }, [mode, effectiveWorkspacePath, commitRefreshNonce, git?.headCommit, isZh]);

  // Recent Commits Mode: 2) Load Selected Commit Detail (`GET /api/workspace/git/commit?path=...&sha=...`)
  useEffect(() => {
    if (mode !== "commits") return;
    setCopiedCommitSha(false);

    if (!effectiveWorkspacePath || !selectedCommitSha) {
      setLoadingCommitDetail(false);
      setCommitDetailError(null);
      return;
    }

    const targetWs = effectiveWorkspacePath;
    const targetSha = selectedCommitSha;
    const cacheKey = `${targetWs}::${targetSha}`;
    const cached = commitDetailCacheRef.current.get(cacheKey);
    if (cached) {
      setCommitDetailState({ workspacePath: targetWs, sha: targetSha, data: cached });
      setLoadingCommitDetail(false);
      setCommitDetailError(null);
      return;
    }

    const controller = new AbortController();
    setLoadingCommitDetail(true);
    setCommitDetailError(null);

    const qs = new URLSearchParams({
      path: targetWs,
      sha: targetSha,
    });

    fetch(`/api/workspace/git/commit?${qs.toString()}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(err.error || `HTTP ${res.status}`);
        }
        const raw = (await res.json()) as unknown;
        return normalizeGitCommitDetailResponse(raw, targetSha);
      })
      .then((detail) => {
        if (controller.signal.aborted) return;
        setBoundedCacheEntry(commitDetailCacheRef.current, cacheKey, detail, 40);
        if (detail.sha && detail.sha !== targetSha) {
          setBoundedCacheEntry(
            commitDetailCacheRef.current,
            `${targetWs}::${detail.sha}`,
            detail,
            40,
          );
        }
        setCommitDetailState({ workspacePath: targetWs, sha: targetSha, data: detail });
        setLoadingCommitDetail(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setCommitDetailError(
          err instanceof Error
            ? err.message
            : isZh
              ? "读取提交详情失败"
              : "Failed to load commit details",
        );
        setLoadingCommitDetail(false);
      });

    return () => {
      controller.abort();
    };
  }, [mode, effectiveWorkspacePath, selectedCommitSha, commitRefreshNonce, isZh]);

  // Recent Commits Mode: 3) Load Selected File Diff in Commit (`GET /api/workspace/git/commit?path=...&sha=...&file=...`)
  useEffect(() => {
    if (mode !== "commits") return;
    setCommitCollapsedHunks({});
    setCopiedCommitFileDiff(false);

    if (!effectiveWorkspacePath || !selectedCommitSha || !selectedCommitFile) {
      setLoadingCommitFileDiff(false);
      setCommitFileDiffError(null);
      return;
    }

    const targetWs = effectiveWorkspacePath;
    const targetSha = selectedCommitSha;
    const targetFile = selectedCommitFile;
    const cacheKey = `${targetWs}::${targetSha}::${targetFile}`;
    const cached = commitFileDiffCacheRef.current.get(cacheKey);
    if (cached) {
      setCommitFileDiffState({
        workspacePath: targetWs,
        sha: targetSha,
        file: targetFile,
        data: cached,
      });
      setLoadingCommitFileDiff(false);
      setCommitFileDiffError(null);
      return;
    }

    const controller = new AbortController();
    setLoadingCommitFileDiff(true);
    setCommitFileDiffError(null);

    const qs = new URLSearchParams({
      path: targetWs,
      sha: targetSha,
      file: targetFile,
    });

    fetch(`/api/workspace/git/commit?${qs.toString()}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(err.error || `HTTP ${res.status}`);
        }
        const raw = (await res.json()) as unknown;
        return normalizeGitCommitFileDiffResponse(raw, targetSha, targetFile);
      })
      .then((fileDiff) => {
        if (controller.signal.aborted) return;
        setBoundedCacheEntry(commitFileDiffCacheRef.current, cacheKey, fileDiff, 80);
        setCommitFileDiffState({
          workspacePath: targetWs,
          sha: targetSha,
          file: targetFile,
          data: fileDiff,
        });
        setLoadingCommitFileDiff(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof DOMException && err.name === "AbortError") return;
        setCommitFileDiffError(
          err instanceof Error
            ? err.message
            : isZh
              ? "读取提交单文件 Diff 失败"
              : "Failed to load commit file diff",
        );
        setLoadingCommitFileDiff(false);
      });

    return () => {
      controller.abort();
    };
  }, [mode, effectiveWorkspacePath, selectedCommitSha, selectedCommitFile, commitRefreshNonce, isZh]);

  const handleManualRefresh = useCallback(() => {
    diffCacheRef.current.clear();
    commitDetailCacheRef.current.clear();
    commitFileDiffCacheRef.current.clear();
    setRefreshNonce((v) => v + 1);
    setCommitRefreshNonce((v) => v + 1);
    onRefresh();
  }, [onRefresh]);

  const handleToggleHunk = useCallback((idx: number) => {
    setCollapsedHunks((prev) => ({ ...prev, [idx]: !prev[idx] }));
  }, []);

  const handleToggleCommitHunk = useCallback((idx: number) => {
    setCommitCollapsedHunks((prev) => ({ ...prev, [idx]: !prev[idx] }));
  }, []);

  const parsedSingleDiff = useMemo(
    () => (activeFileDiff?.diff ? parseUnifiedDiff(activeFileDiff.diff) : null),
    [activeFileDiff?.diff],
  );

  const parsedOverviewPreview = useMemo(
    () => (!selectedFile && git?.diffPreview ? parseUnifiedDiff(git.diffPreview) : null),
    [selectedFile, git?.diffPreview],
  );

  const parsedCommitSingleDiff = useMemo(
    () => (activeCommitFileDiff?.diff ? parseUnifiedDiff(activeCommitFileDiff.diff) : null),
    [activeCommitFileDiff?.diff],
  );

  const selectedCommitSummary = useMemo<GitCommitSummary | null>(() => {
    if (!selectedCommitSha || !commitLog) return null;
    const selLower = selectedCommitSha.toLowerCase();
    return commitLog.commits.find((c) => fShaMatches(c.sha, selLower)) ?? null;
  }, [commitLog, selectedCommitSha]);

  const headerCommitBadge =
    selectedCommitSummary ??
    (activeCommitDetail
      ? { shortSha: activeCommitDetail.shortSha, subject: activeCommitDetail.subject }
      : null);

  const commitChangedFiles = activeCommitDetail?.changedFiles ?? [];

  const filteredCommitFiles = useMemo(() => {
    const q = commitFileFilter.trim().toLowerCase();
    if (!q) return commitChangedFiles;
    return commitChangedFiles.filter(
      (f) =>
        f.path.toLowerCase().includes(q) ||
        (f.oldPath && f.oldPath.toLowerCase().includes(q)) ||
        f.status.toLowerCase() === q,
    );
  }, [commitChangedFiles, commitFileFilter]);

  const selectedCommitFileMeta = useMemo(
    () =>
      selectedCommitFile
        ? commitChangedFiles.find((f) => f.path === selectedCommitFile) ?? null
        : null,
    [commitChangedFiles, selectedCommitFile],
  );

  const writeToClipboard = useCallback(
    async (text: string) => {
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
    },
    [onCopy],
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

  const handleReviewSelectedCommit = useCallback(() => {
    if (!commitReviewHandler) return;
    const shortSha =
      activeCommitDetail?.shortSha ??
      selectedCommitSummary?.shortSha ??
      (selectedCommitSha ? selectedCommitSha.slice(0, 7) : "");
    const subject =
      activeCommitDetail?.subject ?? selectedCommitSummary?.subject ?? "";
    if (!shortSha) return;

    const status =
      activeCommitFileDiff?.status ?? selectedCommitFileMeta?.status ?? "M";
    const oldPath =
      activeCommitFileDiff?.oldPath ?? selectedCommitFileMeta?.oldPath;
    const adds =
      activeCommitFileDiff?.additions ?? parsedCommitSingleDiff?.additions ?? 0;
    const dels =
      activeCommitFileDiff?.deletions ?? parsedCommitSingleDiff?.deletions ?? 0;

    const prompt = buildCommitReviewPrompt({
      shortSha,
      sha: activeCommitDetail?.sha ?? selectedCommitSha ?? undefined,
      subject,
      authorName: activeCommitDetail?.authorName ?? selectedCommitSummary?.authorName,
      changedFiles: commitChangedFiles,
      selectedFile: selectedCommitFile,
      selectedFileOldPath: oldPath,
      selectedFileStatus: status,
      additions: adds,
      deletions: dels,
      rawDiff: activeCommitFileDiff?.diff ?? "",
      isBinary: activeCommitFileDiff?.isBinary ?? false,
      isZh,
    });

    commitReviewHandler(prompt);
  }, [
    commitReviewHandler,
    activeCommitDetail,
    selectedCommitSummary,
    selectedCommitSha,
    commitChangedFiles,
    selectedCommitFile,
    activeCommitFileDiff,
    selectedCommitFileMeta,
    parsedCommitSingleDiff,
    isZh,
  ]);

  const handleCopySingleDiff = useCallback(async () => {
    const text = activeFileDiff?.diff ?? "";
    if (!text) return;
    await writeToClipboard(text);
    setCopiedSingleDiff(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedSingleDiff(false);
    }, 1600);
  }, [activeFileDiff?.diff, writeToClipboard]);

  const handleCopyCommitSha = useCallback(async () => {
    const fullSha = activeCommitDetail?.sha ?? selectedCommitSha ?? "";
    if (!fullSha) return;
    await writeToClipboard(fullSha);
    setCopiedCommitSha(true);
    if (copyShaTimerRef.current !== null) {
      window.clearTimeout(copyShaTimerRef.current);
    }
    copyShaTimerRef.current = window.setTimeout(() => {
      copyShaTimerRef.current = null;
      setCopiedCommitSha(false);
    }, 1600);
  }, [activeCommitDetail?.sha, selectedCommitSha, writeToClipboard]);

  const handleCopyCommitSingleDiff = useCallback(async () => {
    const text = activeCommitFileDiff?.diff ?? "";
    if (!text) return;
    await writeToClipboard(text);
    setCopiedCommitFileDiff(true);
    if (copyCommitDiffTimerRef.current !== null) {
      window.clearTimeout(copyCommitDiffTimerRef.current);
    }
    copyCommitDiffTimerRef.current = window.setTimeout(() => {
      copyCommitDiffTimerRef.current = null;
      setCopiedCommitFileDiff(false);
    }, 1600);
  }, [activeCommitFileDiff?.diff, writeToClipboard]);

  const handleDownloadDiffPatch = useCallback(
    (rawDiff: string, filePath: string, commitSha?: string) => {
      if (!rawDiff || !rawDiff.trim()) return;
      const content = rawDiff.endsWith("\n") ? rawDiff : `${rawDiff}\n`;
      const filename = buildDiffPatchFilename(filePath, commitSha);
      const blob = new Blob([content], { type: "text/x-diff;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
      } finally {
        window.setTimeout(() => {
          URL.revokeObjectURL(url);
        }, 1200);
      }
    },
    [],
  );

  const isWorkingSingleDiffWithHunks = Boolean(
    mode === "working" &&
      selectedFile &&
      !loadingFileDiff &&
      !fileDiffError &&
      !activeFileDiff?.isBinary &&
      parsedSingleDiff &&
      parsedSingleDiff.hunks.length > 0,
  );

  const isCommitSingleDiffWithHunks = Boolean(
    mode === "commits" &&
      activeCommitDetail &&
      selectedCommitFile &&
      !loadingCommitFileDiff &&
      !commitFileDiffError &&
      !activeCommitFileDiff?.isBinary &&
      parsedCommitSingleDiff &&
      parsedCommitSingleDiff.hunks.length > 0,
  );

  const hasVisibleActiveFileHunks =
    isWorkingSingleDiffWithHunks || isCommitSingleDiffWithHunks;

  const activeVisibleHunks = isWorkingSingleDiffWithHunks
    ? parsedSingleDiff!.hunks
    : isCommitSingleDiffWithHunks
      ? parsedCommitSingleDiff!.hunks
      : EMPTY_HUNKS;

  // Reset active match cursor when switching mode, workspace, commit, or selected file
  useEffect(() => {
    diffFindActiveIdxRef.current = 0;
    setDiffFindActiveIdx(0);
  }, [
    mode,
    effectiveWorkspacePath,
    selectedFile,
    selectedCommitSha,
    selectedCommitFile,
  ]);

  const diffFindResult = useMemo(
    () =>
      diffFindOpen && diffFindQuery && activeVisibleHunks.length > 0
        ? findInUnifiedDiff(activeVisibleHunks, diffFindQuery)
        : EMPTY_DIFF_FIND_RESULT,
    [diffFindOpen, diffFindQuery, activeVisibleHunks],
  );

  const matchedLinesByHunk = useMemo(() => {
    const map = new Map<number, Set<number>>();
    for (const m of diffFindResult.matches) {
      let set = map.get(m.hunkIndex);
      if (!set) {
        set = new Set<number>();
        map.set(m.hunkIndex, set);
      }
      set.add(m.lineIndex);
    }
    return map;
  }, [diffFindResult.matches]);

  const safeDiffFindActiveIdx =
    diffFindResult.matches.length === 0
      ? 0
      : Math.min(diffFindActiveIdx, diffFindResult.matches.length - 1);

  const activeDiffMatch: InDiffMatch | null =
    diffFindOpen && diffFindQuery && diffFindResult.matches.length > 0
      ? (diffFindResult.matches[safeDiffFindActiveIdx] ?? null)
      : null;

  const uncollapseHunkInCurrentMode = useCallback(
    (hunkIdx: number) => {
      if (mode === "working") {
        setCollapsedHunks((prev) =>
          prev[hunkIdx] ? { ...prev, [hunkIdx]: false } : prev,
        );
      } else {
        setCommitCollapsedHunks((prev) =>
          prev[hunkIdx] ? { ...prev, [hunkIdx]: false } : prev,
        );
      }
    },
    [mode],
  );

  const queueScrollToDiffMatch = useCallback(
    (match: InDiffMatch) => {
      uncollapseHunkInCurrentMode(match.hunkIndex);
      diffScrollSeqRef.current += 1;
      setPendingDiffScroll({
        seq: diffScrollSeqRef.current,
        hunkIndex: match.hunkIndex,
        lineIndex: match.lineIndex,
      });
    },
    [uncollapseHunkInCurrentMode],
  );

  const openDiffFindBar = useCallback(() => {
    setDiffFindOpen(true);
    if (diffFindQuery && activeVisibleHunks.length > 0) {
      const res = findInUnifiedDiff(activeVisibleHunks, diffFindQuery);
      if (res.matches.length > 0) {
        const idx =
          diffFindActiveIdxRef.current >= 0 &&
          diffFindActiveIdxRef.current < res.matches.length
            ? diffFindActiveIdxRef.current
            : 0;
        diffFindActiveIdxRef.current = idx;
        setDiffFindActiveIdx(idx);
        queueScrollToDiffMatch(res.matches[idx]);
      }
    }
    diffFindInputRef.current?.focus();
    diffFindInputRef.current?.select();
    window.requestAnimationFrame(() => {
      diffFindInputRef.current?.focus();
      diffFindInputRef.current?.select();
    });
  }, [diffFindQuery, activeVisibleHunks, queueScrollToDiffMatch]);

  const diffPaneRootRef = useRef<HTMLDivElement | null>(null);

  const closeDiffFindBar = useCallback(() => {
    setDiffFindOpen(false);
    window.requestAnimationFrame(() => {
      diffPaneRootRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const handleToggleDiffFindBar = useCallback(() => {
    if (diffFindOpen) {
      closeDiffFindBar();
    } else {
      openDiffFindBar();
    }
  }, [diffFindOpen, closeDiffFindBar, openDiffFindBar]);

  const handleDiffFindQueryChange = useCallback(
    (nextQuery: string) => {
      setDiffFindQuery(nextQuery);
      diffFindActiveIdxRef.current = 0;
      setDiffFindActiveIdx(0);
    },
    [],
  );

  const stepDiffFindMatch = useCallback(
    (delta: -1 | 1) => {
      const matches = diffFindResult.matches;
      if (matches.length === 0) return;
      const curr =
        diffFindActiveIdxRef.current >= 0 &&
        diffFindActiveIdxRef.current < matches.length
          ? diffFindActiveIdxRef.current
          : 0;
      const nextIdx = (curr + delta + matches.length) % matches.length;
      diffFindActiveIdxRef.current = nextIdx;
      setDiffFindActiveIdx(nextIdx);
      const target = matches[nextIdx];
      if (target) {
        queueScrollToDiffMatch(target);
      }
    },
    [diffFindResult.matches, queueScrollToDiffMatch],
  );

  // Auto-uncollapse matched hunk & queue smooth scroll whenever active match target changes
  useEffect(() => {
    if (!diffFindOpen || !activeDiffMatch) return;
    queueScrollToDiffMatch(activeDiffMatch);
  }, [
    diffFindOpen,
    activeDiffMatch?.hunkIndex,
    activeDiffMatch?.lineIndex,
    activeDiffMatch?.colStart,
    activeVisibleHunks,
    queueScrollToDiffMatch,
  ]);

  // Execute smooth scroll once target hunk is uncollapsed and diff row is mounted
  useEffect(() => {
    if (!pendingDiffScroll || !hasVisibleActiveFileHunks) return;
    const activeCollapsedMap =
      mode === "working" ? collapsedHunks : commitCollapsedHunks;
    if (activeCollapsedMap[pendingDiffScroll.hunkIndex]) {
      return;
    }

    const targetSeq = pendingDiffScroll.seq;
    const rowSelector = `[data-diff-row="${pendingDiffScroll.hunkIndex}-${pendingDiffScroll.lineIndex}"]`;

    const raf = window.requestAnimationFrame(() => {
      const container =
        mode === "working"
          ? workingDiffScrollRef.current
          : commitDiffScrollRef.current;
      if (!container) return;

      const rowEl = container.querySelector<HTMLElement>(rowSelector);
      if (rowEl) {
        if (container.clientHeight > 0) {
          const containerRect = container.getBoundingClientRect();
          const rowRect = rowEl.getBoundingClientRect();
          const targetTop =
            container.scrollTop +
            (rowRect.top - containerRect.top) -
            container.clientHeight / 2 +
            rowRect.height / 2;
          container.scrollTo({
            top: Math.max(0, targetTop),
            behavior: "smooth",
          });

          const activeMarkEl = rowEl.querySelector<HTMLElement>(
            '[data-hando-diff-match-active="true"]',
          );
          const horizContainer = rowEl.closest<HTMLElement>(
            '[data-hando-diff-horiz-scroll="true"]',
          );
          if (activeMarkEl && horizContainer && horizContainer.clientWidth > 0) {
            const hRect = horizContainer.getBoundingClientRect();
            const mRect = activeMarkEl.getBoundingClientRect();
            const stickyGutterWidth = 96;
            if (
              mRect.left < hRect.left + stickyGutterWidth ||
              mRect.right > hRect.right - 16
            ) {
              const targetLeft =
                horizContainer.scrollLeft +
                (mRect.left - hRect.left) -
                Math.max(stickyGutterWidth + 24, horizContainer.clientWidth / 2);
              horizContainer.scrollTo({
                left: Math.max(0, targetLeft),
                behavior: "smooth",
              });
            }
          }
        } else if (typeof rowEl.scrollIntoView === "function") {
          rowEl.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      }

      setPendingDiffScroll((curr) => (curr?.seq === targetSeq ? null : curr));
    });

    return () => window.cancelAnimationFrame(raf);
  }, [
    pendingDiffScroll,
    mode,
    collapsedHunks,
    commitCollapsedHunks,
    hasVisibleActiveFileHunks,
  ]);

  const activeBranchLabel = git?.branch || commitLog?.branch || "main";

  return (
    <Box
      ref={diffPaneRootRef}
      tabIndex={-1}
      data-hando-diff-stage-mode={mode}
      onKeyDownCapture={(e) => {
        if (isFindKeyShortcut(e) && hasVisibleActiveFileHunks) {
          e.preventDefault();
          e.stopPropagation();
          openDiffFindBar();
        }
      }}
      sx={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        gap: 1.15,
        overflow: "hidden",
        outline: "none",
      }}
    >
      {/* Top Bar: 2-Mode Segmented Pill Toggle, Branch/Commit Badges, Review CTA, Refresh */}
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        spacing={0.85}
        flexWrap="wrap"
        useFlexGap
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
          {/* 2-Mode Segmented Pill Toggle */}
          <Box
            role="tablist"
            aria-label={isZh ? "Git 代码变更检视模式" : "Git diff inspection mode"}
            sx={{
              display: "inline-flex",
              alignItems: "center",
              p: "2px",
              borderRadius: "999px",
              border: "1px solid",
              borderColor: "divider",
              bgcolor: (t) =>
                t.palette.mode === "dark"
                  ? "rgba(255,255,255,0.035)"
                  : "rgba(15,23,42,0.04)",
              flexShrink: 0,
            }}
          >
            <Box
              component="button"
              type="button"
              role="tab"
              aria-selected={mode === "working"}
              data-hando-diff-mode="working"
              onClick={() => setMode("working")}
              sx={{
                border: "none",
                outline: "none",
                cursor: "pointer",
                px: 1.15,
                height: 24,
                borderRadius: "999px",
                fontSize: 11.5,
                fontWeight: mode === "working" ? 700 : 500,
                fontFamily: "inherit",
                whiteSpace: "nowrap",
                color: mode === "working" ? "primary.main" : "text.secondary",
                bgcolor: (t) =>
                  mode === "working"
                    ? t.palette.mode === "dark"
                      ? "rgba(138, 180, 248, 0.18)"
                      : "#FFFFFF"
                    : "transparent",
                boxShadow: (t) =>
                  mode === "working" && t.palette.mode === "light"
                    ? "0 1px 2px rgba(15, 23, 42, 0.08)"
                    : "none",
                transition: "background-color 140ms ease, color 140ms ease",
                "&:hover": {
                  color: mode === "working" ? "primary.main" : "text.primary",
                },
              }}
            >
              {isZh
                ? `未提交变更 (${normalizedFiles.length})`
                : `Working Tree (${normalizedFiles.length})`}
            </Box>

            <Box
              component="button"
              type="button"
              role="tab"
              aria-selected={mode === "commits"}
              data-hando-diff-mode="commits"
              onClick={() => setMode("commits")}
              sx={{
                border: "none",
                outline: "none",
                cursor: "pointer",
                px: 1.15,
                height: 24,
                borderRadius: "999px",
                fontSize: 11.5,
                fontWeight: mode === "commits" ? 700 : 500,
                fontFamily: "inherit",
                whiteSpace: "nowrap",
                color: mode === "commits" ? "primary.main" : "text.secondary",
                bgcolor: (t) =>
                  mode === "commits"
                    ? t.palette.mode === "dark"
                      ? "rgba(138, 180, 248, 0.18)"
                      : "#FFFFFF"
                    : "transparent",
                boxShadow: (t) =>
                  mode === "commits" && t.palette.mode === "light"
                    ? "0 1px 2px rgba(15, 23, 42, 0.08)"
                    : "none",
                transition: "background-color 140ms ease, color 140ms ease",
                "&:hover": {
                  color: mode === "commits" ? "primary.main" : "text.primary",
                },
              }}
            >
              {isZh ? "最近提交" : "Recent Commits"}
            </Box>
          </Box>

          <Chip
            size="small"
            icon={<AccountTreeRoundedIcon sx={{ fontSize: "14px !important" }} />}
            label={activeBranchLabel}
            variant="outlined"
            sx={{ height: 24, fontSize: 11.5 }}
          />
          {mode === "working" && git?.headCommit && (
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
          {mode === "working" && onRequestAgentReview && (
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

          {mode === "commits" && commitReviewHandler && (
            <Tooltip
              title={
                !selectedCommitSha
                  ? isZh
                    ? "请先选择一条 Git 提交记录"
                    : "Select a Git commit first"
                  : isZh
                    ? "将当前所选提交（或打开的单文件 Diff）填入会话输入框请 Agent 审查"
                    : "Insert review prompt citing this commit into composer"
              }
            >
              <span>
                <Button
                  size="small"
                  variant="outlined"
                  data-hando-review-commit="true"
                  disabled={
                    !selectedCommitSha || (!activeCommitDetail && !selectedCommitSummary)
                  }
                  startIcon={<RateReviewOutlinedIcon sx={{ fontSize: "14px !important" }} />}
                  onClick={handleReviewSelectedCommit}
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
                  {isZh ? "请 Agent 审查此提交" : "Ask Agent to Review Commit"}
                </Button>
              </span>
            </Tooltip>
          )}

          <Tooltip
            title={
              isZh
                ? "刷新 Git 状态、最近提交并清空 Diff 缓存"
                : "Refresh Git status, recent commits & diff cache"
            }
          >
            <IconButton size="small" onClick={handleManualRefresh}>
              <RefreshRoundedIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Stack>
      </Stack>

      {/* ==================== MODE 1: WORKING TREE ==================== */}
      {mode === "working" ? (
        normalizedFiles.length === 0 ? (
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
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ maxWidth: 320, lineHeight: 1.6 }}
            >
              {isZh
                ? "暂无未提交或未跟踪的代码改动。若 Agent 已完成提交，可直接查看最近 Git 提交历史与双行号 Diff。"
                : "No uncommitted or untracked changes. Inspect recent Git commits to review what was just committed."}
            </Typography>

            {isGitAvailable && (
              <Button
                size="small"
                variant="outlined"
                data-hando-inspect-recent-commits="true"
                startIcon={<HistoryRoundedIcon sx={{ fontSize: "15px !important" }} />}
                endIcon={<ArrowForwardRoundedIcon sx={{ fontSize: "14px !important" }} />}
                onClick={() => setMode("commits")}
                sx={{
                  mt: 2,
                  height: 32,
                  px: 1.75,
                  borderRadius: "999px",
                  fontSize: 12,
                  fontWeight: 600,
                  borderColor: (t) =>
                    t.palette.mode === "dark"
                      ? "rgba(138, 180, 248, 0.36)"
                      : "rgba(26, 115, 232, 0.30)",
                  bgcolor: (t) =>
                    t.palette.mode === "dark"
                      ? "rgba(138, 180, 248, 0.10)"
                      : "rgba(26, 115, 232, 0.06)",
                  color: "primary.main",
                  "&:hover": {
                    borderColor: "primary.main",
                    bgcolor: (t) =>
                      t.palette.mode === "dark"
                        ? "rgba(138, 180, 248, 0.18)"
                        : "rgba(26, 115, 232, 0.12)",
                  },
                }}
              >
                {isZh ? "查看最近 Git 提交记录" : "Inspect Recent Git Commits"}
              </Button>
            )}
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

                {normalizedFiles.length >= 4 && (
                  <Box
                    sx={{
                      display: "flex",
                      alignItems: "center",
                      gap: 0.5,
                      px: 0.9,
                      py: 0.2,
                      borderRadius: "8px",
                      bgcolor: "action.hover",
                      minWidth: 145,
                      maxWidth: 210,
                    }}
                  >
                    <SearchRoundedIcon sx={{ fontSize: 13.5, color: "text.secondary" }} />
                    <InputBase
                      data-hando-diff-file-filter="true"
                      value={fileFilter}
                      onChange={(e) => setFileFilter(e.target.value)}
                      onKeyDown={(e) => {
                        if (
                          e.nativeEvent.isComposing ||
                          e.keyCode === 229 ||
                          e.nativeEvent.keyCode === 229
                        ) {
                          return;
                        }
                        if (e.key === "Escape" && fileFilter) {
                          e.preventDefault();
                          e.stopPropagation();
                          setFileFilter("");
                        }
                      }}
                      placeholder={isZh ? "筛选变更文件…" : "Filter changed files…"}
                      inputProps={{
                        "aria-label": isZh ? "筛选变更文件" : "Filter changed files",
                      }}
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
                        {isZh
                          ? "变更统计概览 (点击上方任一文件进入单文件双行号审阅)"
                          : "Workspace Diff Overview (click a file above for dual-line review)"}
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
                      sx={{ minWidth: 180, flex: "1 1 200px" }}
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
                      {isWorkingSingleDiffWithHunks && (
                        <Tooltip
                          title={
                            isZh ? "在当前 Diff 中查找 (⌘F)" : "Find in current diff (⌘F)"
                          }
                        >
                          <IconButton
                            size="small"
                            data-hando-diff-find-toggle="true"
                            aria-label={isZh ? "在当前 Diff 中查找" : "Find in current diff"}
                            onClick={handleToggleDiffFindBar}
                            sx={{
                              width: 25,
                              height: 25,
                              borderRadius: "7px",
                              border: "1px solid",
                              borderColor: diffFindOpen ? "primary.main" : "divider",
                              color: diffFindOpen ? "primary.main" : "text.secondary",
                              bgcolor: diffFindOpen
                                ? (t) =>
                                    t.palette.mode === "dark"
                                      ? "rgba(138, 180, 248, 0.14)"
                                      : "rgba(26, 115, 232, 0.08)"
                                : "transparent",
                            }}
                          >
                            <SearchRoundedIcon sx={{ fontSize: 14 }} />
                          </IconButton>
                        </Tooltip>
                      )}

                      <Tooltip
                        title={
                          isZh ? "复制该文件完整 Unified Diff" : "Copy this file's Unified Diff"
                        }
                      >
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

                      {Boolean(
                        activeFileDiff?.diff &&
                          activeFileDiff.diff.trim().length > 0 &&
                          !activeFileDiff.isBinary,
                      ) && (
                        <Tooltip
                          title={
                            isZh
                              ? "下载统一 Diff 补丁文件 (.diff)"
                              : "Download unified diff patch (.diff)"
                          }
                        >
                          <Button
                            size="small"
                            variant="outlined"
                            data-hando-diff-download="true"
                            startIcon={
                              <FileDownloadOutlinedIcon sx={{ fontSize: "13.5px !important" }} />
                            }
                            onClick={() =>
                              handleDownloadDiffPatch(
                                activeFileDiff!.diff,
                                activeFileDiff!.path || selectedFile,
                              )
                            }
                            sx={{
                              height: 25,
                              px: 0.9,
                              fontSize: 11,
                              borderRadius: "7px",
                              borderColor: "divider",
                              color: "text.secondary",
                            }}
                          >
                            {isZh ? "导出 .diff" : "Export .diff"}
                          </Button>
                        </Tooltip>
                      )}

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
                            startIcon={
                              <AutoFixHighRoundedIcon sx={{ fontSize: "13px !important" }} />
                            }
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

                  {diffFindOpen && isWorkingSingleDiffWithHunks && (
                    <InDiffFindBar
                      inputRef={diffFindInputRef}
                      query={diffFindQuery}
                      matchCount={diffFindResult.matches.length}
                      activeIndex={safeDiffFindActiveIdx}
                      truncated={diffFindResult.truncated}
                      onQueryChange={handleDiffFindQueryChange}
                      onStep={stepDiffFindMatch}
                      onClose={closeDiffFindBar}
                      isZh={isZh}
                    />
                  )}

                  {/* Single-File Diff Body */}
                  <Box ref={workingDiffScrollRef} sx={{ flex: 1, minHeight: 0, overflow: "auto" }}>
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
                            searchQuery={
                              diffFindOpen && diffFindQuery ? diffFindQuery : undefined
                            }
                            matchedLinesByHunk={
                              diffFindOpen && diffFindQuery ? matchedLinesByHunk : undefined
                            }
                            searchTruncated={
                              diffFindOpen && diffFindQuery
                                ? diffFindResult.truncated
                                : false
                            }
                            activeMatch={activeDiffMatch}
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
        )
      ) : (
        /* ==================== MODE 2: RECENT COMMITS ==================== */
        <>
          {!effectiveWorkspacePath ? (
            <Paper
              variant="outlined"
              sx={{
                flex: 1,
                borderRadius: "14px",
                display: "grid",
                placeItems: "center",
                p: 3,
                textAlign: "center",
              }}
            >
              <Typography variant="body2" color="text.secondary">
                {isZh ? "当前尚未关联本地工作区目录" : "No workspace directory selected"}
              </Typography>
            </Paper>
          ) : loadingCommitLog || (!commitLog && !commitLogError) ? (
            <Paper
              variant="outlined"
              sx={{
                flex: 1,
                borderRadius: "14px",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 1.25,
                p: 3,
              }}
            >
              <CircularProgress size={22} />
              <Typography variant="caption" color="text.secondary">
                {isZh ? "正在读取最近 Git 提交历史…" : "Loading recent Git commit history…"}
              </Typography>
            </Paper>
          ) : commitLogError ? (
            <Paper variant="outlined" sx={{ p: 2, borderRadius: "12px" }}>
              <Alert
                severity="error"
                variant="outlined"
                action={
                  <Button
                    size="small"
                    color="inherit"
                    onClick={() => setCommitRefreshNonce((v) => v + 1)}
                  >
                    {isZh ? "重试" : "Retry"}
                  </Button>
                }
              >
                {commitLogError}
              </Alert>
            </Paper>
          ) : !commitLog?.available || commitLog.commits.length === 0 ? (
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
              <HistoryRoundedIcon sx={{ fontSize: 32, color: "text.disabled", mb: 1 }} />
              <Typography variant="subtitle2" fontWeight={600} gutterBottom>
                {!commitLog?.available
                  ? isZh
                    ? "当前目录未启用 Git 仓库"
                    : "Git Repository Unavailable"
                  : isZh
                    ? "暂无 Git 提交记录"
                    : "No Git Commits Yet"}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ maxWidth: 300 }}>
                {!commitLog?.available
                  ? isZh
                    ? "无法在该工作区目录读取 Git 提交历史。"
                    : "Unable to read Git commit history in this directory."
                  : isZh
                    ? "仓库完成首次 git commit 后即可在此浏览提交历史与双行号 Diff。"
                    : "Commit history and dual-line diffs appear here once commits exist."}
              </Typography>
            </Paper>
          ) : (
            <>
              {/* Collapsible Recent Commit Selector Card (up to 20 commits) */}
              <Paper
                variant="outlined"
                data-hando-commit-selector="true"
                sx={{
                  p: 1.05,
                  borderRadius: "12px",
                  flexShrink: 0,
                  display: "flex",
                  flexDirection: "column",
                  gap: commitsListCollapsed ? 0 : 0.75,
                }}
              >
                <Stack
                  direction="row"
                  alignItems="center"
                  justifyContent="space-between"
                  spacing={1}
                >
                  <Stack
                    direction="row"
                    spacing={0.7}
                    alignItems="center"
                    sx={{ minWidth: 0, flex: 1 }}
                  >
                    <HistoryRoundedIcon
                      sx={{ fontSize: 15, color: "primary.main", flexShrink: 0 }}
                    />
                    <Typography
                      variant="caption"
                      fontWeight={700}
                      color="text.primary"
                      sx={{ fontSize: 11.5, flexShrink: 0 }}
                    >
                      {isZh
                        ? `提交记录 (${commitLog.commits.length})`
                        : `Commits (${commitLog.commits.length})`}
                    </Typography>
                    {headerCommitBadge && (
                      <Stack
                        direction="row"
                        spacing={0.55}
                        alignItems="center"
                        sx={{ minWidth: 0 }}
                      >
                        <Box
                          component="span"
                          sx={{
                            px: 0.65,
                            py: 0.1,
                            borderRadius: "5px",
                            fontFamily: '"JetBrains Mono", monospace',
                            fontSize: 10.5,
                            fontWeight: 700,
                            color: "primary.main",
                            bgcolor: (t) =>
                              t.palette.mode === "dark"
                                ? "rgba(138, 180, 248, 0.16)"
                                : "rgba(26, 115, 232, 0.10)",
                            flexShrink: 0,
                          }}
                        >
                          {headerCommitBadge.shortSha}
                        </Box>
                        {commitsListCollapsed && (
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            noWrap
                            sx={{ fontSize: 11.5, minWidth: 0 }}
                          >
                            {headerCommitBadge.subject}
                          </Typography>
                        )}
                      </Stack>
                    )}
                  </Stack>

                  <Button
                    size="small"
                    variant="text"
                    onClick={() => setCommitsListCollapsed((prev) => !prev)}
                    endIcon={
                      commitsListCollapsed ? (
                        <ChevronRightRoundedIcon sx={{ fontSize: "14px !important" }} />
                      ) : (
                        <ExpandMoreRoundedIcon sx={{ fontSize: "14px !important" }} />
                      )
                    }
                    sx={{
                      height: 22,
                      px: 0.75,
                      minWidth: 0,
                      fontSize: 11,
                      color: "text.secondary",
                      flexShrink: 0,
                    }}
                  >
                    {commitsListCollapsed
                      ? isZh
                        ? "展开"
                        : "Expand"
                      : isZh
                        ? "收起"
                        : "Collapse"}
                  </Button>
                </Stack>

                {!commitsListCollapsed && (
                  <Box ref={commitListScrollRef} sx={{ maxHeight: 148, overflowY: "auto", pr: 0.25 }}>
                    <Stack spacing={0.35}>
                      {commitLog.commits.map((commit) => {
                        const active = Boolean(
                          selectedCommitSha &&
                            fShaMatches(commit.sha, selectedCommitSha.toLowerCase()),
                        );
                        const conciseTime = formatConciseCommitTimestamp(commit.authoredAt);
                        return (
                          <Stack
                            key={commit.sha}
                            data-hando-commit-item={commit.shortSha}
                            data-active={active ? "true" : undefined}
                            direction="row"
                            alignItems="center"
                            spacing={0.85}
                            onClick={() => {
                              setSelectedCommitState({
                                workspacePath: effectiveWorkspacePath,
                                sha: commit.sha,
                              });
                              setSelectedCommitFileState(null);
                              setCommitFileFilter("");
                            }}
                            sx={{
                              px: 0.9,
                              py: 0.5,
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
                              transition:
                                "background-color 120ms ease, border-color 120ms ease",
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
                                color: active ? "primary.main" : "text.secondary",
                                bgcolor: (t) =>
                                  active
                                    ? t.palette.mode === "dark"
                                      ? "rgba(138, 180, 248, 0.20)"
                                      : "rgba(26, 115, 232, 0.12)"
                                    : t.palette.action.hover,
                              }}
                            >
                              {commit.shortSha}
                            </Box>

                            <Typography
                              variant="caption"
                              noWrap
                              sx={{
                                flex: 1,
                                minWidth: 0,
                                fontSize: 11.75,
                                fontWeight: active ? 600 : 500,
                                color: active ? "primary.main" : "text.primary",
                              }}
                            >
                              {commit.subject || (isZh ? "(无提交标题)" : "(no subject)")}
                            </Typography>

                            <Typography
                              variant="caption"
                              noWrap
                              sx={{
                                flexShrink: 0,
                                fontSize: 10.5,
                                color: "text.secondary",
                                fontFamily: '"JetBrains Mono", monospace',
                                maxWidth: 165,
                              }}
                            >
                              {[commit.authorName, conciseTime].filter(Boolean).join(" · ")}
                            </Typography>
                          </Stack>
                        );
                      })}
                    </Stack>
                  </Box>
                )}
              </Paper>

              {/* Selected Commit Changed Files Navigator + Dual-Line Inspector */}
              {loadingCommitDetail && !activeCommitDetail ? (
                <Paper
                  variant="outlined"
                  sx={{
                    flex: 1,
                    borderRadius: "12px",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 1,
                    p: 3,
                  }}
                >
                  <CircularProgress size={20} />
                  <Typography variant="caption" color="text.secondary">
                    {isZh ? "正在加载提交详情…" : "Loading commit details…"}
                  </Typography>
                </Paper>
              ) : commitDetailError ? (
                <Paper variant="outlined" sx={{ p: 2, borderRadius: "12px" }}>
                  <Alert
                    severity="error"
                    variant="outlined"
                    action={
                      <Button
                        size="small"
                        color="inherit"
                        onClick={() => setCommitRefreshNonce((v) => v + 1)}
                      >
                        {isZh ? "重试" : "Retry"}
                      </Button>
                    }
                  >
                    {commitDetailError}
                  </Alert>
                </Paper>
              ) : activeCommitDetail ? (
                <>
                  {/* Commit Changed File Navigator Card */}
                  <Paper
                    variant="outlined"
                    sx={{
                      p: 1.1,
                      borderRadius: "12px",
                      flexShrink: 0,
                      display: "flex",
                      flexDirection: "column",
                      gap: 0.8,
                    }}
                  >
                    <Stack
                      direction="row"
                      alignItems="center"
                      justifyContent="space-between"
                      spacing={1}
                    >
                      <Stack
                        direction="row"
                        spacing={0.75}
                        alignItems="center"
                        flexWrap="wrap"
                        useFlexGap
                      >
                        <Chip
                          size="small"
                          clickable
                          color={selectedCommitFile === null ? "primary" : "default"}
                          variant={selectedCommitFile === null ? "filled" : "outlined"}
                          label={
                            isZh
                              ? `全部概览 (${commitChangedFiles.length})`
                              : `All (${commitChangedFiles.length})`
                          }
                          onClick={() => setSelectedCommitFileState(null)}
                          sx={{ height: 23, fontSize: 11.5, fontWeight: 600 }}
                        />
                        {selectedCommitFile && (
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ fontSize: 11 }}
                          >
                            {isZh ? "点击文件即时切换 Diff" : "Click any file to inspect diff"}
                          </Typography>
                        )}
                      </Stack>

                      {commitChangedFiles.length >= 4 && (
                        <Box
                          sx={{
                            display: "flex",
                            alignItems: "center",
                            gap: 0.5,
                            px: 0.9,
                            py: 0.2,
                            borderRadius: "8px",
                            bgcolor: "action.hover",
                            minWidth: 145,
                            maxWidth: 210,
                          }}
                        >
                          <SearchRoundedIcon
                            sx={{ fontSize: 13.5, color: "text.secondary" }}
                          />
                          <InputBase
                            data-hando-diff-file-filter="true"
                            value={commitFileFilter}
                            onChange={(e) => setCommitFileFilter(e.target.value)}
                            onKeyDown={(e) => {
                              if (
                                e.nativeEvent.isComposing ||
                                e.keyCode === 229 ||
                                e.nativeEvent.keyCode === 229
                              ) {
                                return;
                              }
                              if (e.key === "Escape" && commitFileFilter) {
                                e.preventDefault();
                                e.stopPropagation();
                                setCommitFileFilter("");
                              }
                            }}
                            placeholder={isZh ? "筛选变更文件…" : "Filter changed files…"}
                            inputProps={{
                              "aria-label": isZh ? "筛选变更文件" : "Filter changed files",
                            }}
                            sx={{ fontSize: 11.5, flex: 1 }}
                          />
                          {commitFileFilter && (
                            <IconButton
                              size="small"
                              onClick={() => setCommitFileFilter("")}
                              sx={{ p: 0.15 }}
                            >
                              <CloseRoundedIcon sx={{ fontSize: 12.5 }} />
                            </IconButton>
                          )}
                        </Box>
                      )}
                    </Stack>

                    {commitChangedFiles.length > 0 && (
                      <Box sx={{ maxHeight: 132, overflowY: "auto", pr: 0.25 }}>
                        {filteredCommitFiles.length === 0 ? (
                          <Typography
                            variant="caption"
                            color="text.secondary"
                            sx={{ display: "block", py: 0.65, px: 0.5 }}
                          >
                            {isZh ? "没有匹配的变更文件" : "No matching changed files"}
                          </Typography>
                        ) : (
                          <Stack spacing={0.35}>
                            {filteredCommitFiles.map((file) => {
                              const active = selectedCommitFile === file.path;
                              const badge = getStatusBadgeMeta(file.status, isZh);
                              const { dir, base } = splitFilePath(file.path);
                              return (
                                <Stack
                                  key={file.path}
                                  direction="row"
                                  alignItems="center"
                                  spacing={0.85}
                                  onClick={() => {
                                    if (!selectedCommitSha) return;
                                    setSelectedCommitFileState({
                                      workspacePath: effectiveWorkspacePath,
                                      sha: selectedCommitSha,
                                      file: file.path,
                                    });
                                  }}
                                  sx={{
                                    px: 0.9,
                                    py: 0.42,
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
                                    transition:
                                      "background-color 120ms ease, border-color 120ms ease",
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
                                          t.palette.mode === "dark"
                                            ? badge.fgDark
                                            : badge.fgLight,
                                        bgcolor: (t) =>
                                          t.palette.mode === "dark"
                                            ? badge.bgDark
                                            : badge.bgLight,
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
                                      <Box
                                        component="span"
                                        sx={{ color: "text.secondary" }}
                                      >
                                        {file.oldPath} →{" "}
                                      </Box>
                                    )}
                                    {dir && (
                                      <Box
                                        component="span"
                                        sx={{ color: "text.secondary" }}
                                      >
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
                                </Stack>
                              );
                            })}
                          </Stack>
                        )}
                      </Box>
                    )}
                  </Paper>

                  {/* Commit Main Area: Commit Overview OR Single-File Dual-Line Diff */}
                  <Paper
                    variant="outlined"
                    sx={{
                      borderRadius: "12px",
                      flex: 1,
                      minHeight: 170,
                      display: "flex",
                      flexDirection: "column",
                      overflow: "hidden",
                      bgcolor: (theme) =>
                        theme.palette.mode === "dark" ? "#111318" : "#FAFBFD",
                    }}
                  >
                    {selectedCommitFile === null ? (
                      <Box sx={{ flex: 1, overflow: "auto", p: 1.5 }}>
                        {/* Commit Metadata & Message Card */}
                        <Box
                          sx={{
                            p: 1.35,
                            mb: 1.35,
                            borderRadius: "10px",
                            border: "1px solid",
                            borderColor: "divider",
                            bgcolor: "background.paper",
                          }}
                        >
                          <Typography
                            variant="subtitle2"
                            fontWeight={700}
                            sx={{
                              fontSize: 13,
                              lineHeight: 1.45,
                              wordBreak: "break-word",
                              color: "text.primary",
                            }}
                          >
                            {activeCommitDetail.subject ||
                              (isZh ? "(无提交标题)" : "(no subject)")}
                          </Typography>

                          {activeCommitDetail.body && (
                            <Box
                              component="pre"
                              sx={{
                                m: 0,
                                mt: 0.85,
                                pt: 0.85,
                                borderTop: "1px dashed",
                                borderColor: "divider",
                                fontFamily:
                                  '"JetBrains Mono", "SF Mono", Menlo, monospace',
                                fontSize: 11.5,
                                lineHeight: 1.58,
                                whiteSpace: "pre-wrap",
                                wordBreak: "break-word",
                                color: "text.secondary",
                              }}
                            >
                              {activeCommitDetail.body}
                            </Box>
                          )}

                          <Stack
                            direction="row"
                            alignItems="center"
                            justifyContent="space-between"
                            flexWrap="wrap"
                            useFlexGap
                            spacing={0.85}
                            sx={{
                              mt: 1.1,
                              pt: 0.9,
                              borderTop: "1px solid",
                              borderColor: "divider",
                            }}
                          >
                            <Stack
                              direction="row"
                              spacing={1.25}
                              alignItems="center"
                              flexWrap="wrap"
                              useFlexGap
                            >
                              {activeCommitDetail.authorName && (
                                <Stack
                                  direction="row"
                                  spacing={0.4}
                                  alignItems="center"
                                  sx={{ color: "text.secondary" }}
                                >
                                  <PersonOutlineRoundedIcon sx={{ fontSize: 14 }} />
                                  <Typography variant="caption" sx={{ fontSize: 11.5 }}>
                                    {activeCommitDetail.authorName}
                                  </Typography>
                                </Stack>
                              )}
                              {activeCommitDetail.authoredAt && (
                                <Tooltip title={activeCommitDetail.authoredAt}>
                                  <Stack
                                    direction="row"
                                    spacing={0.4}
                                    alignItems="center"
                                    sx={{ color: "text.secondary" }}
                                  >
                                    <ScheduleRoundedIcon sx={{ fontSize: 13.5 }} />
                                    <Typography
                                      variant="caption"
                                      sx={{
                                        fontSize: 11,
                                        fontFamily: '"JetBrains Mono", monospace',
                                      }}
                                    >
                                      {formatConciseCommitTimestamp(
                                        activeCommitDetail.authoredAt,
                                      )}
                                    </Typography>
                                  </Stack>
                                </Tooltip>
                              )}
                            </Stack>

                            <Tooltip
                              title={
                                isZh
                                  ? `点击复制完整 Commit SHA (${activeCommitDetail.sha})`
                                  : `Copy full Commit SHA (${activeCommitDetail.sha})`
                              }
                            >
                              <Button
                                size="small"
                                variant="outlined"
                                data-hando-copy-commit-sha="true"
                                startIcon={
                                  copiedCommitSha ? (
                                    <CheckRoundedIcon sx={{ fontSize: "13px !important" }} />
                                  ) : (
                                    <ContentCopyRoundedIcon
                                      sx={{ fontSize: "13px !important" }}
                                    />
                                  )
                                }
                                onClick={() => void handleCopyCommitSha()}
                                sx={{
                                  height: 24,
                                  px: 0.9,
                                  borderRadius: "7px",
                                  fontSize: 11,
                                  fontFamily: '"JetBrains Mono", monospace',
                                  borderColor: "divider",
                                  color: copiedCommitSha
                                    ? "success.main"
                                    : "text.secondary",
                                }}
                              >
                                {copiedCommitSha
                                  ? isZh
                                    ? "已复制 SHA"
                                    : "Copied SHA"
                                  : activeCommitDetail.sha.slice(0, 10)}
                              </Button>
                            </Tooltip>
                          </Stack>
                        </Box>

                        {activeCommitDetail.diffStat.trim() && (
                          <Box
                            component="pre"
                            sx={{
                              m: 0,
                              mb: 1.25,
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
                            {activeCommitDetail.diffStat.trim()}
                          </Box>
                        )}

                        {commitChangedFiles.length > 0 && (
                          <Stack spacing={0.35}>
                            {commitChangedFiles.slice(0, 16).map((f) => {
                              const badge = getStatusBadgeMeta(f.status, isZh);
                              return (
                                <Button
                                  key={`commit-quick-${f.path}`}
                                  size="small"
                                  variant="text"
                                  onClick={() => {
                                    if (!selectedCommitSha) return;
                                    setSelectedCommitFileState({
                                      workspacePath: effectiveWorkspacePath,
                                      sha: selectedCommitSha,
                                      file: f.path,
                                    });
                                  }}
                                  sx={{
                                    justifyContent: "flex-start",
                                    fontFamily: '"JetBrains Mono", monospace',
                                    fontSize: 11.5,
                                    px: 1,
                                    py: 0.38,
                                    color: "text.primary",
                                  }}
                                >
                                  <Box
                                    component="span"
                                    sx={{
                                      mr: 1,
                                      fontWeight: 700,
                                      color: (t) =>
                                        t.palette.mode === "dark"
                                          ? badge.fgDark
                                          : badge.fgLight,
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
                        {/* Commit Single-File Sticky Header */}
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
                            sx={{ minWidth: 180, flex: "1 1 200px" }}
                          >
                            {(() => {
                              const st =
                                activeCommitFileDiff?.status ??
                                selectedCommitFileMeta?.status ??
                                "M";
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
                                      t.palette.mode === "dark"
                                        ? badge.fgDark
                                        : badge.fgLight,
                                    bgcolor: (t) =>
                                      t.palette.mode === "dark"
                                        ? badge.bgDark
                                        : badge.bgLight,
                                  }}
                                >
                                  {badge.label}
                                </Box>
                              );
                            })()}

                            <Tooltip
                              title={
                                activeCommitFileDiff?.oldPath ||
                                selectedCommitFileMeta?.oldPath
                                  ? `${activeCommitFileDiff?.oldPath ?? selectedCommitFileMeta?.oldPath} → ${selectedCommitFile}`
                                  : selectedCommitFile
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
                                {activeCommitFileDiff?.oldPath ||
                                selectedCommitFileMeta?.oldPath
                                  ? `${activeCommitFileDiff?.oldPath ?? selectedCommitFileMeta?.oldPath} → ${selectedCommitFile}`
                                  : selectedCommitFile}
                              </Typography>
                            </Tooltip>

                            {activeCommitFileDiff && !activeCommitFileDiff.isBinary && (
                              <Stack
                                direction="row"
                                spacing={0.4}
                                alignItems="center"
                                flexShrink={0}
                              >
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
                                  +
                                  {activeCommitFileDiff.additions ??
                                    parsedCommitSingleDiff?.additions ??
                                    0}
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
                                  -
                                  {activeCommitFileDiff.deletions ??
                                    parsedCommitSingleDiff?.deletions ??
                                    0}
                                </Box>
                              </Stack>
                            )}
                          </Stack>

                          <Stack
                            direction="row"
                            spacing={0.5}
                            alignItems="center"
                            flexShrink={0}
                          >
                            {isCommitSingleDiffWithHunks && (
                              <Tooltip
                                title={
                                  isZh
                                    ? "在当前 Diff 中查找 (⌘F)"
                                    : "Find in current diff (⌘F)"
                                }
                              >
                                <IconButton
                                  size="small"
                                  data-hando-diff-find-toggle="true"
                                  aria-label={
                                    isZh ? "在当前 Diff 中查找" : "Find in current diff"
                                  }
                                  onClick={handleToggleDiffFindBar}
                                  sx={{
                                    width: 25,
                                    height: 25,
                                    borderRadius: "7px",
                                    border: "1px solid",
                                    borderColor: diffFindOpen ? "primary.main" : "divider",
                                    color: diffFindOpen ? "primary.main" : "text.secondary",
                                    bgcolor: diffFindOpen
                                      ? (t) =>
                                          t.palette.mode === "dark"
                                            ? "rgba(138, 180, 248, 0.14)"
                                            : "rgba(26, 115, 232, 0.08)"
                                      : "transparent",
                                  }}
                                >
                                  <SearchRoundedIcon sx={{ fontSize: 14 }} />
                                </IconButton>
                              </Tooltip>
                            )}

                            <Tooltip
                              title={
                                isZh
                                  ? "复制该提交单文件 Unified Diff"
                                  : "Copy this file's commit diff"
                              }
                            >
                              <span>
                                <Button
                                  size="small"
                                  variant="outlined"
                                  disabled={!activeCommitFileDiff?.diff}
                                  startIcon={
                                    copiedCommitFileDiff ? (
                                      <CheckRoundedIcon
                                        sx={{ fontSize: "13px !important" }}
                                      />
                                    ) : (
                                      <ContentCopyRoundedIcon
                                        sx={{ fontSize: "13px !important" }}
                                      />
                                    )
                                  }
                                  onClick={() => void handleCopyCommitSingleDiff()}
                                  sx={{
                                    height: 25,
                                    px: 0.9,
                                    fontSize: 11,
                                    borderRadius: "7px",
                                    borderColor: "divider",
                                    color: copiedCommitFileDiff
                                      ? "success.main"
                                      : "text.secondary",
                                  }}
                                >
                                  {copiedCommitFileDiff
                                    ? isZh
                                      ? "已复制"
                                      : "Copied"
                                    : isZh
                                      ? "复制 Diff"
                                      : "Copy Diff"}
                                </Button>
                              </span>
                            </Tooltip>

                            {Boolean(
                              activeCommitFileDiff?.diff &&
                                activeCommitFileDiff.diff.trim().length > 0 &&
                                !activeCommitFileDiff.isBinary,
                            ) && (
                              <Tooltip
                                title={
                                  isZh
                                    ? "下载统一 Diff 补丁文件 (.diff)"
                                    : "Download unified diff patch (.diff)"
                                }
                              >
                                <Button
                                  size="small"
                                  variant="outlined"
                                  data-hando-diff-download="true"
                                  startIcon={
                                    <FileDownloadOutlinedIcon
                                      sx={{ fontSize: "13.5px !important" }}
                                    />
                                  }
                                  onClick={() =>
                                    handleDownloadDiffPatch(
                                      activeCommitFileDiff!.diff,
                                      activeCommitFileDiff!.file || selectedCommitFile,
                                      activeCommitDetail?.sha ??
                                        activeCommitFileDiff?.sha ??
                                        selectedCommitSha ??
                                        undefined,
                                    )
                                  }
                                  sx={{
                                    height: 25,
                                    px: 0.9,
                                    fontSize: 11,
                                    borderRadius: "7px",
                                    borderColor: "divider",
                                    color: "text.secondary",
                                  }}
                                >
                                  {isZh ? "导出 .diff" : "Export .diff"}
                                </Button>
                              </Tooltip>
                            )}

                            {commitReviewHandler && (
                              <Tooltip
                                title={
                                  isZh
                                    ? "将该提交中的单文件变更填入对话输入框请 Agent 审查"
                                    : "Quote this commit file diff into composer for Agent review"
                                }
                              >
                                <Button
                                  size="small"
                                  variant="outlined"
                                  color="primary"
                                  startIcon={
                                    <AutoFixHighRoundedIcon
                                      sx={{ fontSize: "13px !important" }}
                                    />
                                  }
                                  onClick={handleReviewSelectedCommit}
                                  sx={{
                                    height: 25,
                                    px: 0.95,
                                    fontSize: 11,
                                    fontWeight: 600,
                                    borderRadius: "7px",
                                  }}
                                >
                                  {isZh ? "引用审查此文件" : "Review File"}
                                </Button>
                              </Tooltip>
                            )}
                          </Stack>
                        </Stack>

                        {diffFindOpen && isCommitSingleDiffWithHunks && (
                          <InDiffFindBar
                            inputRef={diffFindInputRef}
                            query={diffFindQuery}
                            matchCount={diffFindResult.matches.length}
                            activeIndex={safeDiffFindActiveIdx}
                            truncated={diffFindResult.truncated}
                            onQueryChange={handleDiffFindQueryChange}
                            onStep={stepDiffFindMatch}
                            onClose={closeDiffFindBar}
                            isZh={isZh}
                          />
                        )}

                        {/* Commit Single-File Diff Body */}
                        <Box ref={commitDiffScrollRef} sx={{ flex: 1, minHeight: 0, overflow: "auto" }}>
                          {loadingCommitFileDiff ? (
                            <Stack
                              alignItems="center"
                              justifyContent="center"
                              spacing={1}
                              sx={{ py: 6, color: "text.secondary" }}
                            >
                              <CircularProgress size={20} />
                              <Typography variant="caption">
                                {isZh
                                  ? "正在加载提交单文件 Diff…"
                                  : "Loading commit file diff…"}
                              </Typography>
                            </Stack>
                          ) : commitFileDiffError ? (
                            <Box sx={{ p: 2 }}>
                              <Alert
                                severity="error"
                                variant="outlined"
                                action={
                                  <Button
                                    size="small"
                                    color="inherit"
                                    onClick={() => setCommitRefreshNonce((v) => v + 1)}
                                  >
                                    {isZh ? "重试" : "Retry"}
                                  </Button>
                                }
                              >
                                {commitFileDiffError}
                              </Alert>
                            </Box>
                          ) : activeCommitFileDiff?.isBinary ? (
                            <Stack
                              alignItems="center"
                              justifyContent="center"
                              spacing={1}
                              sx={{ py: 6, px: 3, textAlign: "center" }}
                            >
                              <MemoryRoundedIcon
                                sx={{ fontSize: 28, color: "text.disabled" }}
                              />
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
                              {activeCommitFileDiff?.truncated && (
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

                              {parsedCommitSingleDiff &&
                              parsedCommitSingleDiff.hunks.length > 0 ? (
                                <DualLineHunkView
                                  hunks={parsedCommitSingleDiff.hunks}
                                  collapsedMap={commitCollapsedHunks}
                                  onToggleHunk={handleToggleCommitHunk}
                                  isZh={isZh}
                                  searchQuery={
                                    diffFindOpen && diffFindQuery
                                      ? diffFindQuery
                                      : undefined
                                  }
                                  matchedLinesByHunk={
                                    diffFindOpen && diffFindQuery
                                      ? matchedLinesByHunk
                                      : undefined
                                  }
                                  searchTruncated={
                                    diffFindOpen && diffFindQuery
                                      ? diffFindResult.truncated
                                      : false
                                  }
                                  activeMatch={activeDiffMatch}
                                />
                              ) : (
                                <Stack
                                  alignItems="center"
                                  justifyContent="center"
                                  sx={{ py: 5, px: 2, textAlign: "center" }}
                                >
                                  <Typography variant="caption" color="text.secondary">
                                    {activeCommitFileDiff?.status === "R"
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
              ) : null}
            </>
          )}
        </>
      )}
    </Box>
  );
}
