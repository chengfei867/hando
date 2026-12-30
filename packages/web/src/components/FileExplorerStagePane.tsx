import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { useTheme } from "@mui/material/styles";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import KeyboardArrowUpRoundedIcon from "@mui/icons-material/KeyboardArrowUpRounded";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import ChevronRightRoundedIcon from "@mui/icons-material/ChevronRightRounded";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import ReplyRoundedIcon from "@mui/icons-material/ReplyRounded";
import MemoryRoundedIcon from "@mui/icons-material/MemoryRounded";
import CodeRoundedIcon from "@mui/icons-material/CodeRounded";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import type { WorkspaceFileContentResponse, WorkspaceFileEntry } from "@hando/protocol";
import { ChatMarkdown } from "./ChatMarkdown.js";
import {
  GitStatusMicroBadge,
  HighlightedFilePath,
  useWorkspaceFilesSearch,
  WorkspaceFileTypeIcon,
} from "./AtFileMenu.js";
import {
  findInFileCodeMatches,
  formatFileCitation,
  formatRelativeWorkspacePath,
  parseExplorerSearchQuery,
  parseGotoLineInput,
  parseInlineCodeFileReference,
  type InFileCodeMatch,
} from "../utils/workspaceFileHelpers.js";
import { isFindKeyShortcut } from "../utils/keyboardHelpers.js";

export interface FileOpenRequest {
  seq: number;
  targetPath: string;
  startLine?: number;
  endLine?: number;
}

export interface LineRange {
  startLine: number;
  endLine: number;
}

interface FileExplorerStagePaneProps {
  workspacePath: string;
  openFileRequest?: FileOpenRequest | null;
  onCiteInChat: (citationText: string) => void;
  onCopy: (text: string) => void;
  isZh: boolean;
}

interface CodeTokenSpan {
  text: string;
  kind: "plain" | "comment" | "string" | "keyword" | "number";
}

const CODE_TOKEN_RE =
  /(\/\/.*$|#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:import|export|from|const|let|var|function|async|await|return|if|else|for|while|switch|case|break|continue|try|catch|finally|throw|new|class|interface|type|extends|implements|true|false|null|undefined|void|typeof|instanceof|in|of|def|struct|enum|pub|fn|match|impl|use|package|func|go|defer)\b|\b\d+(?:\.\d+)?\b)/g;

function tokenizeCodeLine(line: string, enableHighlight: boolean): CodeTokenSpan[] {
  if (!enableHighlight || !line || line.length > 360) {
    return [{ text: line || " ", kind: "plain" }];
  }

  const tokens: CodeTokenSpan[] = [];
  let lastIdx = 0;
  CODE_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = CODE_TOKEN_RE.exec(line)) !== null) {
    if (m.index > lastIdx) {
      tokens.push({ text: line.slice(lastIdx, m.index), kind: "plain" });
    }
    const val = m[0];
    let kind: CodeTokenSpan["kind"] = "keyword";
    if (val.startsWith("//") || val.startsWith("#")) {
      kind = "comment";
    } else if (val.startsWith('"') || val.startsWith("'") || val.startsWith("`")) {
      kind = "string";
    } else if (/^\d/.test(val)) {
      kind = "number";
    }
    tokens.push({ text: val, kind });
    lastIdx = m.index + val.length;
    if (kind === "comment") break;
  }

  if (lastIdx < line.length) {
    tokens.push({ text: line.slice(lastIdx), kind: "plain" });
  }

  return tokens.length > 0 ? tokens : [{ text: line || " ", kind: "plain" }];
}

function getTokenColor(kind: CodeTokenSpan["kind"], isDark: boolean): string | undefined {
  switch (kind) {
    case "comment":
      // WCAG AA compliant on #12141A (~5.7:1 contrast ratio)
      return isDark ? "#8B949E" : "#64748B";
    case "string":
      return isDark ? "#86EFAC" : "#15803D";
    case "keyword":
      return isDark ? "#93C5FD" : "#1D4ED8";
    case "number":
      return isDark ? "#FDBA74" : "#C2410C";
    default:
      return undefined;
  }
}

interface CodeLineRowProps {
  lineNumber: number;
  lineText: string;
  language: string;
  isHighlighted: boolean;
  isRangeStart: boolean;
  isRangeEnd: boolean;
  gutterHint: string;
  isDark: boolean;
  searchHighlight?: string;
  activeMatchColStart?: number;
  onLineClick: (lineNumber: number, shiftKey: boolean) => void;
}

const CODE_ROW_INTRINSIC_STYLE: React.CSSProperties = {
  contentVisibility: "auto",
  containIntrinsicSize: "0 19.5px",
};

function renderTokenSpans(spans: CodeTokenSpan[], isDark: boolean): React.ReactNode {
  return spans.map((sp, sIdx) => {
    if (sp.kind === "plain") {
      return <span key={sIdx}>{sp.text}</span>;
    }
    return (
      <span
        key={sIdx}
        style={{
          color: getTokenColor(sp.kind, isDark),
          fontStyle: sp.kind === "comment" ? "italic" : undefined,
        }}
      >
        {sp.text}
      </span>
    );
  });
}

function renderCodeSpansWithSearchMarks(
  lineText: string,
  spans: CodeTokenSpan[],
  searchHighlight: string,
  activeMatchColStart: number | undefined,
  isDark: boolean,
): React.ReactNode {
  const needle = searchHighlight.toLowerCase();
  const needleLen = needle.length;
  if (!lineText || needleLen === 0 || lineText.length < needleLen) {
    return renderTokenSpans(spans, isDark);
  }

  const step = Math.max(1, needleLen);
  const lowerLine = lineText.toLowerCase();
  const lineMatches: Array<{ start: number; end: number; isActive: boolean }> = [];
  let fromIdx = 0;
  let idx = lowerLine.indexOf(needle, fromIdx);
  while (idx !== -1) {
    lineMatches.push({
      start: idx,
      end: idx + needleLen,
      isActive: activeMatchColStart === idx,
    });
    fromIdx = idx + step;
    idx = lowerLine.indexOf(needle, fromIdx);
  }

  if (lineMatches.length === 0) {
    return renderTokenSpans(spans, isDark);
  }

  let cursor = 0;
  const tokenRanges = spans.map((sp) => {
    const start = cursor;
    const end = cursor + sp.text.length;
    cursor = end;
    return { start, end, kind: sp.kind };
  });

  const nodes: React.ReactNode[] = [];
  const pushSyntaxSlice = (segStart: number, segEnd: number) => {
    if (segEnd <= segStart) return;
    for (let t = 0; t < tokenRanges.length; t++) {
      const tr = tokenRanges[t];
      if (tr.end <= segStart) continue;
      if (tr.start >= segEnd) break;
      const sliceStart = Math.max(segStart, tr.start);
      const sliceEnd = Math.min(segEnd, tr.end);
      const text = lineText.slice(sliceStart, sliceEnd);
      if (!text) continue;
      if (tr.kind === "plain") {
        nodes.push(<span key={`t-${sliceStart}`}>{text}</span>);
      } else {
        nodes.push(
          <span
            key={`t-${sliceStart}`}
            style={{
              color: getTokenColor(tr.kind, isDark),
              fontStyle: tr.kind === "comment" ? "italic" : undefined,
            }}
          >
            {text}
          </span>,
        );
      }
    }
  };

  let pos = 0;
  for (let i = 0; i < lineMatches.length; i++) {
    const m = lineMatches[i];
    if (m.start > pos) {
      pushSyntaxSlice(pos, m.start);
    }
    nodes.push(
      <mark
        key={`m-${m.start}`}
        data-hando-code-match="true"
        data-hando-code-match-active={m.isActive ? "true" : undefined}
        style={
          m.isActive
            ? {
                backgroundColor: "#F59E0B",
                color: "#111827",
                fontWeight: 700,
                borderRadius: "3px",
                padding: 0,
                boxShadow: isDark
                  ? "0 0 0 1.5px rgba(253, 224, 71, 0.9)"
                  : "0 0 0 1.5px rgba(180, 83, 9, 0.55)",
              }
            : {
                backgroundColor: isDark
                  ? "rgba(250, 204, 21, 0.30)"
                  : "rgba(250, 204, 21, 0.45)",
                color: isDark ? "#FEF08A" : "#1E293B",
                borderRadius: "2px",
                padding: 0,
              }
        }
      >
        {lineText.slice(m.start, m.end)}
      </mark>,
    );
    pos = m.end;
  }

  if (pos < lineText.length) {
    pushSyntaxSlice(pos, lineText.length);
  }

  return nodes;
}

const CodeLineRow = memo(function CodeLineRow({
  lineNumber,
  lineText,
  language,
  isHighlighted,
  isRangeStart,
  isRangeEnd,
  gutterHint,
  isDark,
  searchHighlight,
  activeMatchColStart,
  onLineClick,
}: CodeLineRowProps) {
  const lowerLang = language.toLowerCase();
  const enableHighlight = Boolean(
    lowerLang && lowerLang !== "plaintext" && lowerLang !== "text",
  );
  const spans = useMemo(
    () => tokenizeCodeLine(lineText, enableHighlight),
    [lineText, enableHighlight],
  );

  return (
    <div
      data-code-line={lineNumber}
      data-highlighted={isHighlighted ? "true" : undefined}
      data-range-start={isRangeStart ? "true" : undefined}
      data-range-end={isRangeEnd ? "true" : undefined}
      className={isHighlighted ? "hando-code-row is-highlighted" : "hando-code-row"}
      style={CODE_ROW_INTRINSIC_STYLE}
    >
      <span
        className="hando-code-gutter"
        title={gutterHint}
        onMouseDown={(e) => {
          e.preventDefault();
        }}
        onClick={(e) => {
          e.preventDefault();
          onLineClick(lineNumber, e.shiftKey);
        }}
      >
        {lineNumber}
      </span>

      <span className="hando-code-text">
        {searchHighlight
          ? renderCodeSpansWithSearchMarks(
              lineText,
              spans,
              searchHighlight,
              activeMatchColStart,
              isDark,
            )
          : renderTokenSpans(spans, isDark)}
      </span>
    </div>
  );
});

const EMPTY_IN_FILE_SEARCH_RESULT: {
  matches: InFileCodeMatch[];
  totalMatches: number;
  truncated: boolean;
} = {
  matches: [],
  totalMatches: 0,
  truncated: false,
};

export const FileExplorerStagePane = memo(function FileExplorerStagePane({
  workspacePath,
  openFileRequest,
  onCiteInChat,
  onCopy,
  isZh,
}: FileExplorerStagePaneProps) {
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";

  const [searchQuery, setSearchQuery] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerActiveIdx, setPickerActiveIdx] = useState(0);
  const [filesRefreshNonce, setFilesRefreshNonce] = useState(0);

  const [selectedFilePath, setSelectedFilePath] = useState<string>("");
  const [fileState, setFileState] = useState<{
    requestedPath: string;
    file: WorkspaceFileContentResponse;
  } | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileRefreshNonce, setFileRefreshNonce] = useState(0);

  const fileData =
    fileState && fileState.requestedPath === selectedFilePath ? fileState.file : null;

  const isMarkdownFile = Boolean(
    fileData &&
      !fileData.isBinary &&
      (fileData.language === "markdown" || /\.(md|mdx)$/i.test(selectedFilePath)),
  );
  const [markdownViewMode, setMarkdownViewMode] = useState<"source" | "preview">("source");

  const [highlightRange, setHighlightRange] = useState<LineRange | null>(null);
  const [pendingScrollRange, setPendingScrollRange] = useState<{
    seq: number;
    startLine: number;
    endLine: number;
  } | null>(null);

  const [copiedKind, setCopiedKind] = useState<"path" | "code" | null>(null);
  const [gotoLineText, setGotoLineText] = useState("");
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  const paneRootRef = useRef<HTMLDivElement | null>(null);
  const searchBoxRootRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const pickerListRef = useRef<HTMLDivElement | null>(null);
  const initialListRef = useRef<HTMLDivElement | null>(null);
  const codeScrollRef = useRef<HTMLDivElement | null>(null);
  const selectionAnchorRef = useRef<number | null>(null);
  const scrollSeqRef = useRef<number>(0);
  const activeMatchIdxRef = useRef<number>(0);
  const prevSelectedFilePathRef = useRef<string>(selectedFilePath);
  const lastFindCacheRef = useRef<{
    lines: string[];
    query: string;
    result: { matches: InFileCodeMatch[]; totalMatches: number; truncated: boolean };
  } | null>(null);
  const prevWorkspaceRef = useRef<string>(workspacePath);
  const lastHandledOpenSeqRef = useRef<number>(0);
  const resolvedSuffixCacheRef = useRef<Map<string, string>>(new Map());

  // Reset in-file find state cleanly when switching open files
  useEffect(() => {
    if (prevSelectedFilePathRef.current !== selectedFilePath) {
      prevSelectedFilePathRef.current = selectedFilePath;
      setFindOpen(false);
      setFindQuery("");
      activeMatchIdxRef.current = 0;
      setActiveMatchIdx(0);
    }
  }, [selectedFilePath]);

  // Reset open file when switching to a different workspace repo/worktree (unless driven by openFileRequest)
  useEffect(() => {
    if (prevWorkspaceRef.current !== workspacePath) {
      prevWorkspaceRef.current = workspacePath;
      resolvedSuffixCacheRef.current.clear();
      if (!openFileRequest || openFileRequest.seq === lastHandledOpenSeqRef.current) {
        setSelectedFilePath("");
        setFileState(null);
        setFileError(null);
        setHighlightRange(null);
        setGotoLineText("");
      }
    }
  }, [workspacePath, openFileRequest]);

  // Handle external `file://...#L10-L25` and inline-code `path:line` open requests
  useEffect(() => {
    if (!openFileRequest || openFileRequest.seq <= 0) return;
    if (openFileRequest.seq === lastHandledOpenSeqRef.current) return;
    lastHandledOpenSeqRef.current = openFileRequest.seq;

    setPickerOpen(false);
    setGotoLineText("");
    const cachedResolved = resolvedSuffixCacheRef.current.get(
      `${workspacePath}::${openFileRequest.targetPath}`,
    );
    setSelectedFilePath(cachedResolved || openFileRequest.targetPath);

    if (openFileRequest.startLine !== undefined && openFileRequest.startLine >= 1) {
      const start = openFileRequest.startLine;
      const end =
        openFileRequest.endLine && openFileRequest.endLine >= start
          ? openFileRequest.endLine
          : start;
      setMarkdownViewMode("source");
      selectionAnchorRef.current = start;
      setHighlightRange({ startLine: start, endLine: end });
      setPendingScrollRange({
        seq: openFileRequest.seq,
        startLine: start,
        endLine: end,
      });
    } else {
      setMarkdownViewMode("preview");
      selectionAnchorRef.current = null;
      setHighlightRange(null);
      setPendingScrollRange({
        seq: openFileRequest.seq,
        startLine: 1,
        endLine: 1,
      });
    }
  }, [openFileRequest, workspacePath]);

  const parsedSearch = useMemo(
    () => parseExplorerSearchQuery(searchQuery),
    [searchQuery],
  );
  const isTypingPureLineJump = Boolean(
    selectedFilePath && /^[:#]/.test(searchQuery.trim()),
  );

  // Search workspace files whenever the dropdown picker is open OR no file is open yet
  const shouldFetchFileList = (pickerOpen || !selectedFilePath) && !isTypingPureLineJump;
  const { files: matchedFiles, loading: loadingFiles } = useWorkspaceFilesSearch(
    shouldFetchFileList,
    workspacePath,
    parsedSearch.fileQuery,
    70,
    120,
    filesRefreshNonce,
  );

  const modifiedFiles = useMemo(
    () =>
      !selectedFilePath && !parsedSearch.fileQuery.trim()
        ? matchedFiles
            .filter((f) => Boolean(f.status && f.status !== "D"))
            .slice(0, 8)
        : [],
    [selectedFilePath, parsedSearch.fileQuery, matchedFiles],
  );

  useEffect(() => {
    setPickerActiveIdx(0);
  }, [searchQuery, pickerOpen]);

  useEffect(() => {
    const container =
      pickerOpen && selectedFilePath
        ? pickerListRef.current
        : !selectedFilePath
          ? initialListRef.current
          : null;
    if (!container || container.clientWidth === 0) return;
    const el = container.querySelector<HTMLElement>(
      `[data-explorer-file-idx="${pickerActiveIdx}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [pickerOpen, selectedFilePath, pickerActiveIdx]);

  // Close floating picker dropdown when clicking outside search area
  useEffect(() => {
    if (!pickerOpen) return;
    function onDocMouseDown(e: MouseEvent) {
      const root = searchBoxRootRef.current;
      if (root && e.target instanceof Node && !root.contains(e.target)) {
        setPickerOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [pickerOpen]);

  // Fetch file content whenever `selectedFilePath` or `fileRefreshNonce` changes
  useEffect(() => {
    if (!selectedFilePath) {
      setFileState(null);
      setLoadingFile(false);
      setFileError(null);
      return;
    }

    const targetReqPath = selectedFilePath;
    const controller = new AbortController();
    let startedFetch = false;
    setLoadingFile(true);
    setFileError(null);

    const initTimer = window.setTimeout(() => {
      startedFetch = true;
      const params = new URLSearchParams();
      if (workspacePath) params.set("path", workspacePath);
      params.set("file", targetReqPath);

      fetch(`/api/workspace/file?${params.toString()}`, {
        signal: controller.signal,
      })
        .then(async (res) => {
          if (
            res.status === 404 &&
            workspacePath &&
            !targetReqPath.startsWith("/") &&
            !targetReqPath.includes("..")
          ) {
            const cleanRel = targetReqPath.replace(/^(?:\.\/)+/, "");
            const baseName = cleanRel.split("/").pop() || "";
            if (baseName) {
              const searchParams = new URLSearchParams({
                path: workspacePath,
                q: baseName,
                limit: "60",
              });
              const listRes = await fetch(
                `/api/workspace/files?${searchParams.toString()}`,
                { signal: controller.signal },
              ).catch(() => null);
              if (listRes && listRes.ok) {
                const listData = (await listRes.json().catch(() => ({}))) as {
                  files?: WorkspaceFileEntry[];
                };
                const candidates = (listData.files ?? []).filter(
                  (f) => f.path === cleanRel || f.path.endsWith(`/${cleanRel}`),
                );
                if (candidates.length > 0 && candidates[0].path !== targetReqPath) {
                  resolvedSuffixCacheRef.current.set(
                    `${workspacePath}::${targetReqPath}`,
                    candidates[0].path,
                  );
                  if (!controller.signal.aborted) {
                    setSelectedFilePath(candidates[0].path);
                  }
                  return null;
                }
              }
            }
          }
          if (!res.ok) {
            const err = (await res.json().catch(() => ({}))) as { error?: string };
            throw new Error(err.error || `HTTP ${res.status}`);
          }
          return (await res.json()) as { file: WorkspaceFileContentResponse };
        })
        .then((data) => {
          if (!data || controller.signal.aborted) return;
          setFileState({ requestedPath: targetReqPath, file: data.file });
          setFileError(null);
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          if (err instanceof DOMException && err.name === "AbortError") return;
          setFileError(
            err instanceof Error
              ? err.message
              : isZh
                ? "读取源码文件失败"
                : "Failed to read file",
          );
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setLoadingFile(false);
          }
        });
    }, 0);

    return () => {
      window.clearTimeout(initTimer);
      if (startedFetch) {
        controller.abort();
      }
    };
  }, [selectedFilePath, workspacePath, fileRefreshNonce, isZh]);

  const codeLines = useMemo<string[]>(() => {
    if (!fileData || fileData.isBinary) return [];
    const split = fileData.content.split(/\r?\n/);
    if (
      split.length > 1 &&
      split[split.length - 1] === "" &&
      split.length > fileData.totalLines
    ) {
      split.pop();
    }
    return split;
  }, [fileData]);

  const computeInFileMatches = useCallback(
    (lines: string[], query: string) => {
      if (!query || lines.length === 0) {
        return EMPTY_IN_FILE_SEARCH_RESULT;
      }
      const cached = lastFindCacheRef.current;
      if (cached && cached.lines === lines && cached.query === query) {
        return cached.result;
      }
      const result = findInFileCodeMatches(lines, query, 500);
      lastFindCacheRef.current = { lines, query, result };
      return result;
    },
    [],
  );

  const findResult = useMemo(
    () =>
      findOpen && findQuery && codeLines.length > 0
        ? computeInFileMatches(codeLines, findQuery)
        : EMPTY_IN_FILE_SEARCH_RESULT,
    [findOpen, findQuery, codeLines, computeInFileMatches],
  );

  const safeActiveMatchIdx =
    findResult.matches.length > 0
      ? Math.min(activeMatchIdx, findResult.matches.length - 1)
      : 0;
  const activeMatch =
    findOpen && findResult.matches.length > 0
      ? findResult.matches[safeActiveMatchIdx] ?? null
      : null;

  const matchedLineNumbers = useMemo(
    () => new Set(findResult.matches.map((m) => m.lineNumber)),
    [findResult.matches],
  );

  const scrollAndHighlightMatch = useCallback(
    (match: InFileCodeMatch) => {
      if (isMarkdownFile && markdownViewMode === "preview") {
        setMarkdownViewMode("source");
      }
      selectionAnchorRef.current = match.lineNumber;
      setHighlightRange({
        startLine: match.lineNumber,
        endLine: match.lineNumber,
      });
      scrollSeqRef.current += 1;
      setPendingScrollRange({
        seq: Date.now() + scrollSeqRef.current,
        startLine: match.lineNumber,
        endLine: match.lineNumber,
      });
    },
    [isMarkdownFile, markdownViewMode],
  );

  const focusPaneRoot = useCallback(() => {
    window.requestAnimationFrame(() => {
      paneRootRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const closeFindBar = useCallback(() => {
    setFindOpen(false);
    focusPaneRoot();
  }, [focusPaneRoot]);

  const openFindBar = useCallback(() => {
    setFindOpen(true);
    if (isMarkdownFile && markdownViewMode === "preview") {
      setMarkdownViewMode("source");
    }
    if (findQuery && codeLines.length > 0) {
      const res = computeInFileMatches(codeLines, findQuery);
      if (res.matches.length > 0) {
        const idx =
          activeMatchIdxRef.current >= 0 &&
          activeMatchIdxRef.current < res.matches.length
            ? activeMatchIdxRef.current
            : 0;
        activeMatchIdxRef.current = idx;
        setActiveMatchIdx(idx);
        scrollAndHighlightMatch(res.matches[idx]);
      }
    }
    findInputRef.current?.focus();
    findInputRef.current?.select();
    window.requestAnimationFrame(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    });
  }, [
    isMarkdownFile,
    markdownViewMode,
    findQuery,
    codeLines,
    computeInFileMatches,
    scrollAndHighlightMatch,
  ]);

  const handleFindQueryChange = useCallback(
    (nextQuery: string) => {
      setFindQuery(nextQuery);
      activeMatchIdxRef.current = 0;
      setActiveMatchIdx(0);
      if (!nextQuery || codeLines.length === 0) {
        return;
      }
      if (isMarkdownFile && markdownViewMode === "preview") {
        setMarkdownViewMode("source");
      }
      const res = computeInFileMatches(codeLines, nextQuery);
      const firstMatch = res.matches[0];
      if (firstMatch) {
        scrollAndHighlightMatch(firstMatch);
      }
    },
    [codeLines, isMarkdownFile, markdownViewMode, computeInFileMatches, scrollAndHighlightMatch],
  );

  const stepFindMatch = useCallback(
    (delta: -1 | 1) => {
      const matches = findResult.matches;
      if (matches.length === 0) return;
      const curr =
        activeMatchIdxRef.current >= 0 && activeMatchIdxRef.current < matches.length
          ? activeMatchIdxRef.current
          : 0;
      const nextIdx = (curr + delta + matches.length) % matches.length;
      activeMatchIdxRef.current = nextIdx;
      setActiveMatchIdx(nextIdx);
      const target = matches[nextIdx];
      if (target) {
        scrollAndHighlightMatch(target);
      }
    },
    [findResult.matches, scrollAndHighlightMatch],
  );

  const scrollToLineInContainer = useCallback(
    (container: HTMLElement, clampedLine: number, resetHorizontal: boolean) => {
      if (clampedLine === 1 && resetHorizontal) {
        container.scrollTo({ top: 0, left: 0 });
        return;
      }
      const preservedLeft = container.scrollLeft;
      const lineEl = container.querySelector<HTMLElement>(
        `[data-code-line="${clampedLine}"]`,
      );
      if (lineEl) {
        const containerRect = container.getBoundingClientRect();
        const lineRect = lineEl.getBoundingClientRect();
        const targetTop =
          container.scrollTop +
          (lineRect.top - containerRect.top) -
          container.clientHeight / 2 +
          lineRect.height / 2;
        container.scrollTo({
          top: Math.max(0, targetTop),
          left: preservedLeft,
          behavior: "smooth",
        });
      }
    },
    [],
  );

  // Smoothly scroll target line range to center after file content renders
  useEffect(() => {
    if (!pendingScrollRange || loadingFile || !fileData || fileData.isBinary) return;
    if (isMarkdownFile && markdownViewMode === "preview") {
      if (highlightRange) return;
      const raf = window.requestAnimationFrame(() => {
        codeScrollRef.current?.scrollTo({ top: 0, left: 0 });
        setPendingScrollRange(null);
      });
      return () => window.cancelAnimationFrame(raf);
    }

    // Ensure loaded file corresponds to current selectedFilePath
    const targetSpan = pendingScrollRange.endLine - pendingScrollRange.startLine;
    const focusLine =
      targetSpan <= 18
        ? Math.floor((pendingScrollRange.startLine + pendingScrollRange.endLine) / 2)
        : pendingScrollRange.startLine;
    const clampedLine = Math.max(1, Math.min(codeLines.length || 1, focusLine));

    const raf = window.requestAnimationFrame(() => {
      const container = codeScrollRef.current;
      if (!container) return;
      scrollToLineInContainer(container, clampedLine, !highlightRange);
      setPendingScrollRange(null);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [
    pendingScrollRange,
    loadingFile,
    fileData,
    isMarkdownFile,
    markdownViewMode,
    codeLines.length,
    highlightRange,
    scrollToLineInContainer,
  ]);

  const jumpToLineRange = useCallback((rawStart: number, rawEnd?: number) => {
    if (!Number.isFinite(rawStart) || rawStart < 1) return;
    const first = Math.max(1, Math.floor(rawStart));
    const second =
      rawEnd !== undefined && Number.isFinite(rawEnd) && rawEnd >= 1
        ? Math.max(1, Math.floor(rawEnd))
        : first;
    const start = Math.min(first, second);
    const end = Math.max(first, second);
    setMarkdownViewMode("source");
    selectionAnchorRef.current = start;
    setHighlightRange({ startLine: start, endLine: end });
    setPendingScrollRange({
      seq: Date.now(),
      startLine: start,
      endLine: end,
    });
  }, []);

  const handlePickFile = useCallback(
    (
      entry: WorkspaceFileEntry,
      explicitLineBounds?: { targetLine?: number; targetEndLine?: number },
    ) => {
      setSelectedFilePath(entry.path);
      setPickerOpen(false);
      setSearchQuery("");
      setGotoLineText("");
      focusPaneRoot();
      const targetLine = explicitLineBounds
        ? explicitLineBounds.targetLine
        : parsedSearch.targetLine;
      const targetEndLine = explicitLineBounds
        ? explicitLineBounds.targetEndLine
        : parsedSearch.targetEndLine;
      if (targetLine !== undefined && targetLine >= 1) {
        const first = targetLine;
        const second =
          targetEndLine && targetEndLine >= 1 ? targetEndLine : first;
        const start = Math.min(first, second);
        const end = Math.max(first, second);
        setMarkdownViewMode("source");
        selectionAnchorRef.current = start;
        setHighlightRange({ startLine: start, endLine: end });
        setPendingScrollRange({ seq: Date.now(), startLine: start, endLine: end });
      } else {
        setMarkdownViewMode("preview");
        setHighlightRange(null);
        selectionAnchorRef.current = null;
        setPendingScrollRange({ seq: Date.now(), startLine: 1, endLine: 1 });
      }
    },
    [parsedSearch.targetLine, parsedSearch.targetEndLine],
  );

  const handleLineNumberClick = useCallback((lineNum: number, shiftKey: boolean) => {
    const container = codeScrollRef.current;
    const preservedLeft = container ? container.scrollLeft : 0;

    if (shiftKey) {
      setHighlightRange((prev) => {
        const anchor = selectionAnchorRef.current ?? prev?.startLine ?? lineNum;
        selectionAnchorRef.current = anchor;
        return {
          startLine: Math.min(anchor, lineNum),
          endLine: Math.max(anchor, lineNum),
        };
      });
    } else {
      selectionAnchorRef.current = lineNum;
      setHighlightRange((prev) => {
        if (prev && prev.startLine === lineNum && prev.endLine === lineNum) {
          selectionAnchorRef.current = null;
          return null;
        }
        return { startLine: lineNum, endLine: lineNum };
      });
    }

    if (container && container.scrollLeft !== preservedLeft) {
      container.scrollLeft = preservedLeft;
    }
    paneRootRef.current?.focus({ preventScroll: true });
  }, []);

  const displayRelativePath = useMemo(() => {
    if (fileData?.path) {
      return formatRelativeWorkspacePath(fileData.path, workspacePath);
    }
    if (selectedFilePath) {
      return formatRelativeWorkspacePath(selectedFilePath, workspacePath);
    }
    return "";
  }, [fileData, selectedFilePath, workspacePath]);

  const breadcrumbSegments = useMemo(
    () => (displayRelativePath ? displayRelativePath.split("/").filter(Boolean) : []),
    [displayRelativePath],
  );

  const triggerCopyFeedback = useCallback((kind: "path" | "code", value: string) => {
    onCopy(value);
    setCopiedKind(kind);
    window.setTimeout(() => {
      setCopiedKind((curr) => (curr === kind ? null : curr));
    }, 1500);
  }, [onCopy]);

  const handleCiteCurrent = useCallback(() => {
    const pathToCite = displayRelativePath || fileData?.absPath || selectedFilePath;
    if (!pathToCite) return;
    const citation = formatFileCitation(pathToCite, highlightRange);
    onCiteInChat(citation);
  }, [displayRelativePath, fileData, selectedFilePath, highlightRange, onCiteInChat]);

  const handleMarkdownPreviewClickCapture = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      const targetEl = e.target instanceof HTMLElement ? e.target : null;
      const anchor = targetEl?.closest("a");
      if (!anchor || anchor.getAttribute("data-hando-file-link") === "true") return;

      const rawHref = anchor.getAttribute("href")?.trim() ?? "";
      if (!rawHref) {
        if (anchor.hasAttribute("href")) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }

      if (rawHref.startsWith("#")) {
        e.preventDefault();
        e.stopPropagation();
        const frag = rawHref.slice(1).trim();
        if (!frag) return;

        const selfLineMatch =
          /^L(\d+)(?:[:C]\d+)?(?:[-\u2013\u2014]L?(\d+)(?:[:C]\d+)?)?$/i.exec(frag);
        if (selfLineMatch) {
          const first = Number.parseInt(selfLineMatch[1], 10);
          const second = selfLineMatch[2] ? Number.parseInt(selfLineMatch[2], 10) : first;
          if (Number.isFinite(first) && first >= 1) {
            jumpToLineRange(first, Number.isFinite(second) && second >= 1 ? second : first);
          }
          return;
        }

        let decodedFrag = frag;
        try {
          decodedFrag = decodeURIComponent(frag);
        } catch {
          // keep raw fragment fallback
        }
        const targetSlug = decodedFrag
          .trim()
          .toLowerCase()
          .replace(/[^\w\u4e00-\u9fff\s-]/g, "")
          .replace(/\s+/g, "-");
        if (targetSlug && codeScrollRef.current) {
          const headings = Array.from(
            codeScrollRef.current.querySelectorAll("h1, h2, h3, h4, h5, h6"),
          );
          const matchedHeading = headings.find((h) => {
            const slug = (h.textContent || "")
              .trim()
              .toLowerCase()
              .replace(/[^\w\u4e00-\u9fff\s-]/g, "")
              .replace(/\s+/g, "-");
            return slug === targetSlug;
          });
          if (matchedHeading instanceof HTMLElement) {
            matchedHeading.scrollIntoView({ behavior: "smooth", block: "start" });
          }
        }
        return;
      }

      if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|\/api\/)/i.test(rawHref)) {
        return;
      }

      const hashIdx = rawHref.indexOf("#");
      const pathAndQuery = hashIdx >= 0 ? rawHref.slice(0, hashIdx) : rawHref;
      const rawHash = hashIdx >= 0 ? rawHref.slice(hashIdx + 1).trim() : "";
      const qIdx = pathAndQuery.indexOf("?");
      const relTarget = (qIdx >= 0 ? pathAndQuery.slice(0, qIdx) : pathAndQuery).trim();
      if (!relTarget) return;

      let decodedRelTarget = relTarget;
      try {
        decodedRelTarget = decodeURIComponent(relTarget);
      } catch {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      if (
        decodedRelTarget.includes("\0") ||
        /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(decodedRelTarget)
      ) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      const baseDirParts = displayRelativePath
        ? displayRelativePath.split("/").filter(Boolean).slice(0, -1)
        : [];
      const stack = decodedRelTarget.startsWith("/") ? [] : [...baseDirParts];
      for (const seg of decodedRelTarget.replace(/\\/g, "/").split("/")) {
        if (!seg || seg === ".") continue;
        if (seg === "..") {
          if (stack.length === 0) {
            // Refuse upward traversal escaping outside the current workspace root
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          stack.pop();
        } else {
          stack.push(seg);
        }
      }
      if (stack.length === 0) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }

      const normalizedTarget = stack.join("/");

      e.preventDefault();
      e.stopPropagation();

      setSelectedFilePath(normalizedTarget);
      setPickerOpen(false);
      setGotoLineText("");

      const lineMatch =
        /^L?(\d+)(?:[:C]\d+)?(?:[-\u2013\u2014]L?(\d+)(?:[:C]\d+)?)?$/i.exec(rawHash);
      if (lineMatch) {
        const first = Number.parseInt(lineMatch[1], 10);
        const second = lineMatch[2] ? Number.parseInt(lineMatch[2], 10) : first;
        if (Number.isFinite(first) && first >= 1) {
          jumpToLineRange(first, Number.isFinite(second) && second >= 1 ? second : first);
          return;
        }
      }

      setMarkdownViewMode("preview");
      selectionAnchorRef.current = null;
      setHighlightRange(null);
      setPendingScrollRange({ seq: Date.now(), startLine: 1, endLine: 1 });
    },
    [displayRelativePath, jumpToLineRange],
  );

  const rowLanguage = useMemo(() => {
    if (!fileData || codeLines.length > 15000) return "plaintext";
    return fileData.language || "plaintext";
  }, [fileData, codeLines.length]);

  const gutterDigits = Math.max(3, String(codeLines.length || 1).length);
  const gutterWidthPx = Math.max(46, gutterDigits * 9 + 20);
  const gutterHint = isZh
    ? "点击选择该行 · Shift+点击连选区间"
    : "Click to select line · Shift+click for range";

  const isRangeOutOfPreview = Boolean(
    fileData &&
      !fileData.isBinary &&
      highlightRange &&
      codeLines.length > 0 &&
      highlightRange.startLine > codeLines.length,
  );
  const isRangePartiallyTruncated = Boolean(
    fileData?.truncated &&
      !fileData.isBinary &&
      highlightRange &&
      codeLines.length > 0 &&
      highlightRange.startLine <= codeLines.length &&
      highlightRange.endLine > codeLines.length,
  );

  return (
    <Box
      ref={paneRootRef}
      tabIndex={-1}
      onKeyDownCapture={(e) => {
        if (isFindKeyShortcut(e) && fileData && !fileData.isBinary) {
          e.preventDefault();
          e.stopPropagation();
          openFindBar();
        }
      }}
      sx={{
        flex: 1,
        minHeight: 0,
        display: "flex",
        flexDirection: "column",
        gap: 1.1,
        outline: "none",
      }}
    >
      {/* Top Fuzzy File Search Bar + Floating Quick-Switcher Dropdown */}
      <Box ref={searchBoxRootRef} sx={{ position: "relative", flexShrink: 0 }}>
        <Stack direction="row" spacing={0.75} alignItems="center">
          <Box
            sx={{
              flex: 1,
              minWidth: 0,
              display: "flex",
              alignItems: "center",
              gap: 0.75,
              px: 1.25,
              height: 34,
              borderRadius: "10px",
              border: "1px solid",
              borderColor: pickerOpen ? "primary.main" : "divider",
              bgcolor: (t) =>
                t.palette.mode === "dark"
                  ? "rgba(255,255,255,0.03)"
                  : "rgba(248,250,253,0.95)",
              transition: "border-color 150ms ease, background-color 150ms ease",
            }}
          >
            <SearchRoundedIcon sx={{ fontSize: 16, color: "text.secondary", flexShrink: 0 }} />
            <InputBase
              inputRef={searchInputRef}
              fullWidth
              value={searchQuery}
              onFocus={() => {
                if (selectedFilePath) setPickerOpen(true);
              }}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (selectedFilePath && !pickerOpen) {
                  setPickerOpen(true);
                }
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") {
                  if (pickerOpen) {
                    e.preventDefault();
                    e.stopPropagation();
                    setPickerOpen(false);
                  } else if (searchQuery) {
                    e.preventDefault();
                    e.stopPropagation();
                    setSearchQuery("");
                  }
                  return;
                }
                if (e.key === "Enter" && isTypingPureLineJump) {
                  e.preventDefault();
                  if (parsedSearch.targetLine !== undefined) {
                    jumpToLineRange(
                      parsedSearch.targetLine,
                      parsedSearch.targetEndLine,
                    );
                    setPickerOpen(false);
                    setSearchQuery("");
                    focusPaneRoot();
                  }
                  return;
                }
                if (matchedFiles.length > 0 && (pickerOpen || !selectedFilePath)) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setPickerActiveIdx((prev) => (prev + 1) % matchedFiles.length);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setPickerActiveIdx(
                      (prev) => (prev - 1 + matchedFiles.length) % matchedFiles.length,
                    );
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    const picked =
                      matchedFiles[Math.min(pickerActiveIdx, matchedFiles.length - 1)];
                    if (picked) {
                      handlePickFile(picked);
                    }
                  }
                  return;
                }
                if (e.key === "Enter" && parsedSearch.fileQuery.trim()) {
                  e.preventDefault();
                  const fileQuerySnapshot = parsedSearch.fileQuery.trim();
                  const lineSnapshot = {
                    targetLine: parsedSearch.targetLine,
                    targetEndLine: parsedSearch.targetEndLine,
                  };
                  setPickerOpen(false);
                  focusPaneRoot();
                  const directRef = parseInlineCodeFileReference(fileQuerySnapshot);
                  if (directRef) {
                    handlePickFile({ path: directRef.path }, lineSnapshot);
                  } else if (workspacePath) {
                    setSearchQuery("");
                    const qs = new URLSearchParams({
                      path: workspacePath,
                      q: fileQuerySnapshot,
                      limit: "5",
                    });
                    void fetch(`/api/workspace/files?${qs.toString()}`)
                      .then(async (res) =>
                        res.ok
                          ? ((await res.json()) as { files?: WorkspaceFileEntry[] })
                          : null,
                      )
                      .then((data) => {
                        const firstMatch = data?.files?.[0];
                        if (firstMatch) {
                          handlePickFile(firstMatch, lineSnapshot);
                        }
                      })
                      .catch(() => {
                        // ignore transient lookup failures
                      });
                  }
                }
              }}
              placeholder={
                isZh
                  ? "搜索工作区文件，或输入 :行号 / 文件:行号 直达…"
                  : "Search workspace files, or type :line / file:line…"
              }
              sx={{ fontSize: 12.5 }}
            />
            {loadingFiles && <CircularProgress size={12} thickness={5} sx={{ flexShrink: 0 }} />}
            {searchQuery && (
              <IconButton
                size="small"
                onClick={() => {
                  setSearchQuery("");
                  searchInputRef.current?.focus();
                }}
                sx={{ p: 0.25 }}
              >
                <CloseRoundedIcon sx={{ fontSize: 14 }} />
              </IconButton>
            )}
          </Box>

          <Tooltip title={isZh ? "刷新文件与目录索引" : "Refresh file & workspace index"}>
            <span>
              <IconButton
                size="small"
                disabled={loadingFile}
                onClick={() => {
                  setFilesRefreshNonce((v) => v + 1);
                  if (selectedFilePath) {
                    setFileRefreshNonce((v) => v + 1);
                  }
                }}
                sx={{
                  width: 34,
                  height: 34,
                  borderRadius: "10px",
                  border: "1px solid",
                  borderColor: "divider",
                }}
              >
                <RefreshRoundedIcon sx={{ fontSize: 16 }} />
              </IconButton>
            </span>
          </Tooltip>
        </Stack>

        {/* Floating Quick-Pick Dropdown when switching from an already-open file */}
        {pickerOpen && selectedFilePath && (
          <Paper
            elevation={0}
            onMouseDown={(e) => e.preventDefault()}
            sx={{
              position: "absolute",
              top: "calc(100% + 6px)",
              left: 0,
              right: 0,
              zIndex: 30,
              maxHeight: 280,
              overflowY: "auto",
              p: 0.65,
              borderRadius: "13px",
              border: "1px solid",
              borderColor: (t) =>
                t.palette.mode === "dark"
                  ? "rgba(255,255,255,0.14)"
                  : "rgba(15,23,42,0.12)",
              bgcolor: (t) =>
                t.palette.mode === "dark"
                  ? "rgba(24, 27, 34, 0.98)"
                  : "rgba(255, 255, 255, 0.98)",
              backdropFilter: "blur(14px)",
              boxShadow: (t) =>
                t.palette.mode === "dark"
                  ? "0 16px 40px rgba(0,0,0,0.65)"
                  : "0 12px 32px rgba(15,23,42,0.14)",
            }}
            ref={pickerListRef}
          >
            {isTypingPureLineJump ? (
              <Box
                onClick={() => {
                  if (parsedSearch.targetLine !== undefined) {
                    jumpToLineRange(
                      parsedSearch.targetLine,
                      parsedSearch.targetEndLine,
                    );
                    setPickerOpen(false);
                    setSearchQuery("");
                    searchInputRef.current?.blur();
                  }
                }}
                sx={{
                  px: 1.25,
                  py: 1,
                  borderRadius: "8px",
                  cursor: parsedSearch.targetLine !== undefined ? "pointer" : "default",
                  bgcolor: (t) =>
                    parsedSearch.targetLine !== undefined
                      ? t.palette.mode === "dark"
                        ? "rgba(138,180,248,0.13)"
                        : "rgba(26,115,232,0.07)"
                      : "transparent",
                }}
              >
                <Typography
                  variant="caption"
                  color={parsedSearch.targetLine !== undefined ? "primary.main" : "text.secondary"}
                  fontWeight={600}
                  sx={{ fontFamily: '"JetBrains Mono", monospace' }}
                >
                  {parsedSearch.targetLine !== undefined
                    ? isZh
                      ? `↵ 跳转到当前文件第 ${parsedSearch.targetLine}${
                          parsedSearch.targetEndLine
                            ? `–${parsedSearch.targetEndLine}`
                            : ""
                        } 行`
                      : `↵ Jump to line ${parsedSearch.targetLine}${
                          parsedSearch.targetEndLine
                            ? `–${parsedSearch.targetEndLine}`
                            : ""
                        } in current file`
                    : isZh
                      ? "输入行号或区间（如 :250 或 :250-270）按 Enter 跳行"
                      : "Type a line or range (e.g. :250 or :250-270) and press Enter"}
                </Typography>
              </Box>
            ) : matchedFiles.length === 0 ? (
              <Box sx={{ px: 1.5, py: 2, textAlign: "center" }}>
                <Typography variant="caption" color="text.secondary">
                  {loadingFiles
                    ? isZh
                      ? "正在搜索工作区文件…"
                      : "Searching workspace files…"
                    : isZh
                      ? "没有匹配的文件"
                      : "No matching files"}
                </Typography>
              </Box>
            ) : (
              <Stack spacing={0.2}>
                {matchedFiles.map((entry, idx) => {
                  const active = idx === pickerActiveIdx;
                  return (
                    <Stack
                      key={entry.path}
                      data-explorer-file-idx={idx}
                      direction="row"
                      alignItems="center"
                      spacing={0.9}
                      onMouseEnter={() => setPickerActiveIdx(idx)}
                      onClick={() => handlePickFile(entry)}
                      sx={{
                        px: 1,
                        py: 0.55,
                        borderRadius: "8px",
                        cursor: "pointer",
                        bgcolor: active
                          ? (t) =>
                              t.palette.mode === "dark"
                                ? "rgba(138,180,248,0.15)"
                                : "rgba(26,115,232,0.08)"
                          : "transparent",
                      }}
                    >
                      <WorkspaceFileTypeIcon filePath={entry.path} fontSize={15} />
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <HighlightedFilePath
                          filePath={entry.path}
                          query={parsedSearch.fileQuery}
                          selected={active}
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
          </Paper>
        )}
      </Box>

      {/* Initial Workspace File List when no file is open yet */}
      {!selectedFilePath ? (
        <Paper
          variant="outlined"
          sx={{
            flex: 1,
            minHeight: 0,
            borderRadius: "13px",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          }}
        >
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
            sx={{
              px: 1.5,
              py: 0.9,
              borderBottom: "1px solid",
              borderColor: "divider",
              bgcolor: (t) =>
                t.palette.mode === "dark"
                  ? "rgba(255,255,255,0.02)"
                  : "rgba(248,250,253,0.85)",
            }}
          >
            <Stack direction="row" spacing={0.75} alignItems="center" sx={{ minWidth: 0 }}>
              <FolderOpenRoundedIcon sx={{ fontSize: 15, color: "primary.main" }} />
              <Typography variant="caption" fontWeight={600} color="text.secondary" noWrap>
                {isZh
                  ? "选择文件浏览源码（或点击对话中的代码文件链接直达目标行）"
                  : "Pick a file to inspect (or click file links in chat to jump to lines)"}
              </Typography>
            </Stack>
            {matchedFiles.length > 0 && (
              <Typography
                variant="caption"
                color="text.disabled"
                sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 10.5, flexShrink: 0 }}
              >
                {matchedFiles.length}
              </Typography>
            )}
          </Stack>

          {workspacePath && modifiedFiles.length > 0 && (
            <Box
              data-hando-modified-files-bar="true"
              sx={{
                px: 1.35,
                py: 0.85,
                borderBottom: "1px solid",
                borderColor: "divider",
                bgcolor: (t) =>
                  t.palette.mode === "dark"
                    ? "rgba(251, 191, 36, 0.04)"
                    : "rgba(245, 158, 11, 0.035)",
                flexShrink: 0,
              }}
            >
              <Stack
                direction="row"
                alignItems="center"
                spacing={0.6}
                sx={{ mb: 0.6 }}
              >
                <Typography
                  variant="caption"
                  fontWeight={700}
                  color="text.secondary"
                  sx={{ fontSize: 11, letterSpacing: "0.02em" }}
                >
                  {isZh ? "当前变更文件" : "Modified Files"}
                </Typography>
                <Chip
                  size="small"
                  label={modifiedFiles.length}
                  sx={{
                    height: 16,
                    fontSize: 10,
                    fontWeight: 700,
                    fontFamily: '"JetBrains Mono", monospace',
                    bgcolor: "action.hover",
                    color: "text.secondary",
                    "& .MuiChip-label": { px: 0.55 },
                  }}
                />
              </Stack>

              <Stack
                direction="row"
                spacing={0.6}
                flexWrap="wrap"
                useFlexGap
              >
                {modifiedFiles.map((entry) => {
                  const baseName = entry.path.split("/").pop() || entry.path;
                  return (
                    <Tooltip key={`mod-${entry.path}`} title={entry.path} enterDelay={250}>
                      <Box
                        component="button"
                        type="button"
                        onClick={() => handlePickFile(entry)}
                        sx={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 0.6,
                          px: 0.9,
                          py: 0.4,
                          maxWidth: "100%",
                          borderRadius: "8px",
                          border: "1px solid",
                          borderColor: "divider",
                          bgcolor: "background.paper",
                          color: "text.primary",
                          cursor: "pointer",
                          fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
                          fontSize: 11.5,
                          lineHeight: 1.3,
                          transition:
                            "border-color 140ms ease, background-color 140ms ease",
                          "&:hover": {
                            borderColor: "primary.main",
                            bgcolor: (t) =>
                              t.palette.mode === "dark"
                                ? "rgba(138, 180, 248, 0.10)"
                                : "rgba(26, 115, 232, 0.06)",
                          },
                        }}
                      >
                        <WorkspaceFileTypeIcon filePath={entry.path} fontSize={13.5} />
                        <Box
                          component="span"
                          sx={{
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            maxWidth: 180,
                            fontWeight: 600,
                          }}
                        >
                          {baseName}
                        </Box>
                        {entry.status && (
                          <GitStatusMicroBadge status={entry.status} isZh={isZh} />
                        )}
                      </Box>
                    </Tooltip>
                  );
                })}
              </Stack>
            </Box>
          )}

          <Box
            ref={initialListRef}
            sx={{ flex: 1, minHeight: 0, overflowY: "auto", p: 0.75 }}
          >
            {!workspacePath ? (
              <Box sx={{ py: 6, px: 2, textAlign: "center" }}>
                <Typography variant="body2" color="text.secondary">
                  {isZh ? "当前尚未关联本地工作区目录" : "No workspace directory selected"}
                </Typography>
              </Box>
            ) : matchedFiles.length === 0 ? (
              <Box sx={{ py: 6, px: 2, textAlign: "center" }}>
                {loadingFiles ? (
                  <Stack alignItems="center" spacing={1}>
                    <CircularProgress size={20} />
                    <Typography variant="caption" color="text.secondary">
                      {isZh ? "正在扫描工作区文件…" : "Indexing workspace files…"}
                    </Typography>
                  </Stack>
                ) : (
                  <Typography variant="body2" color="text.secondary" fontSize={13}>
                    {searchQuery
                      ? isZh
                        ? `未找到匹配「${searchQuery}」的文件`
                        : `No files matching "${searchQuery}"`
                      : isZh
                        ? "当前工作区暂无可展示文件"
                        : "No files found in workspace"}
                  </Typography>
                )}
              </Box>
            ) : (
              <Stack spacing={0.25}>
                {matchedFiles.map((entry, idx) => {
                  const active = idx === pickerActiveIdx;
                  return (
                    <Stack
                      key={entry.path}
                      data-explorer-file-idx={idx}
                      direction="row"
                      alignItems="center"
                      spacing={1}
                      onMouseEnter={() => setPickerActiveIdx(idx)}
                      onClick={() => handlePickFile(entry)}
                      sx={{
                        px: 1.15,
                        py: 0.65,
                        borderRadius: "9px",
                        cursor: "pointer",
                        bgcolor: active
                          ? (t) =>
                              t.palette.mode === "dark"
                                ? "rgba(138,180,248,0.12)"
                                : "rgba(26,115,232,0.065)"
                          : "transparent",
                        "&:hover": {
                          bgcolor: (t) =>
                            t.palette.mode === "dark"
                              ? "rgba(138,180,248,0.14)"
                              : "rgba(26,115,232,0.08)",
                        },
                      }}
                    >
                      <WorkspaceFileTypeIcon filePath={entry.path} fontSize={15.5} />
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <HighlightedFilePath
                          filePath={entry.path}
                          query={parsedSearch.fileQuery}
                          selected={active}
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
      ) : (
        /* Active File Viewer Card */
        <Paper
          variant="outlined"
          sx={{
            flex: 1,
            minHeight: 0,
            borderRadius: "13px",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          }}
        >
          {/* Breadcrumb + Metadata Badges + Copy / Cite Action Bar */}
          <Box
            sx={{
              px: 1.35,
              py: 0.9,
              borderBottom: "1px solid",
              borderColor: "divider",
              flexShrink: 0,
              bgcolor: (t) =>
                t.palette.mode === "dark"
                  ? "rgba(255,255,255,0.02)"
                  : "rgba(248,250,253,0.9)",
            }}
          >
            {/* Row 1: Clickable File Path Breadcrumb */}
            <Stack
              direction="row"
              alignItems="center"
              spacing={0.25}
              sx={{
                overflowX: "auto",
                scrollbarWidth: "none",
                "&::-webkit-scrollbar": { display: "none" },
                mb: 0.75,
              }}
            >
              <Tooltip title={isZh ? "返回工作区文件列表" : "Back to workspace file list"}>
                <IconButton
                  size="small"
                  onClick={() => {
                    setSelectedFilePath("");
                    setFileState(null);
                    setHighlightRange(null);
                  }}
                  sx={{ p: 0.35, mr: 0.25 }}
                >
                  <FolderOpenRoundedIcon sx={{ fontSize: 15, color: "primary.main" }} />
                </IconButton>
              </Tooltip>

              {breadcrumbSegments.map((seg, idx) => {
                const isLast = idx === breadcrumbSegments.length - 1;
                const folderPrefix = `${breadcrumbSegments.slice(0, idx + 1).join("/")}/`;
                return (
                  <Stack
                    key={`${idx}-${seg}`}
                    direction="row"
                    alignItems="center"
                    spacing={0.25}
                    sx={{ flexShrink: 0 }}
                  >
                    {idx > 0 && (
                      <ChevronRightRoundedIcon
                        sx={{ fontSize: 14, color: "text.disabled" }}
                      />
                    )}
                    {isLast ? (
                      <Stack direction="row" spacing={0.55} alignItems="center">
                        <WorkspaceFileTypeIcon filePath={seg} fontSize={14.5} />
                        <Typography
                          variant="caption"
                          fontWeight={700}
                          sx={{
                            fontSize: 12,
                            color: "text.primary",
                            fontFamily: '"JetBrains Mono", monospace',
                          }}
                        >
                          {seg}
                        </Typography>
                      </Stack>
                    ) : (
                      <Typography
                        variant="caption"
                        onClick={() => {
                          setSearchQuery(folderPrefix);
                          setPickerOpen(true);
                          searchInputRef.current?.focus();
                        }}
                        sx={{
                          fontSize: 11.5,
                          color: "text.secondary",
                          fontFamily: '"JetBrains Mono", monospace',
                          cursor: "pointer",
                          px: 0.35,
                          borderRadius: "4px",
                          "&:hover": {
                            color: "primary.main",
                            bgcolor: "action.hover",
                          },
                        }}
                      >
                        {seg}
                      </Typography>
                    )}
                  </Stack>
                );
              })}
            </Stack>

            {/* Row 2: Language / Lines / Selection Badges + Copy Path / Copy Code / Cite in Chat */}
            <Stack
              direction="row"
              alignItems="center"
              justifyContent="space-between"
              spacing={0.75}
              flexWrap="wrap"
              useFlexGap
            >
              <Stack direction="row" spacing={0.5} alignItems="center" flexWrap="wrap" useFlexGap>
                {isMarkdownFile && (
                  <Stack
                    direction="row"
                    spacing={0.3}
                    alignItems="center"
                    sx={{
                      p: 0.25,
                      mr: 0.25,
                      borderRadius: "999px",
                      bgcolor: (t) =>
                        t.palette.mode === "dark"
                          ? "rgba(0,0,0,0.32)"
                          : "rgba(15,23,42,0.06)",
                    }}
                  >
                    <Button
                      size="small"
                      data-hando-md-view="preview"
                      onClick={() => setMarkdownViewMode("preview")}
                      startIcon={
                        <VisibilityOutlinedIcon sx={{ fontSize: "12.5px !important" }} />
                      }
                      sx={{
                        minWidth: 0,
                        height: 21,
                        px: 0.9,
                        borderRadius: "999px",
                        fontSize: 10.5,
                        fontWeight: markdownViewMode === "preview" ? 650 : 500,
                        whiteSpace: "nowrap",
                        color:
                          markdownViewMode === "preview"
                            ? "primary.main"
                            : "text.secondary",
                        bgcolor:
                          markdownViewMode === "preview"
                            ? "background.paper"
                            : "transparent",
                        boxShadow:
                          markdownViewMode === "preview"
                            ? isDark
                              ? "0 1px 3px rgba(0,0,0,0.4)"
                              : "0 1px 2px rgba(15,23,42,0.08)"
                            : "none",
                        "& .MuiButton-startIcon": { mr: 0.4, ml: 0 },
                        "&:hover": {
                          bgcolor:
                            markdownViewMode === "preview"
                              ? "background.paper"
                              : "action.hover",
                        },
                      }}
                    >
                      {isZh ? "预览" : "Preview"}
                    </Button>
                    <Button
                      size="small"
                      data-hando-md-view="source"
                      onClick={() => {
                        setMarkdownViewMode("source");
                        if (highlightRange) {
                          setPendingScrollRange({
                            seq: Date.now(),
                            startLine: highlightRange.startLine,
                            endLine: highlightRange.endLine,
                          });
                        }
                      }}
                      startIcon={<CodeRoundedIcon sx={{ fontSize: "12.5px !important" }} />}
                      sx={{
                        minWidth: 0,
                        height: 21,
                        px: 0.9,
                        borderRadius: "999px",
                        fontSize: 10.5,
                        fontWeight: markdownViewMode === "source" ? 650 : 500,
                        whiteSpace: "nowrap",
                        color:
                          markdownViewMode === "source"
                            ? "primary.main"
                            : "text.secondary",
                        bgcolor:
                          markdownViewMode === "source"
                            ? "background.paper"
                            : "transparent",
                        boxShadow:
                          markdownViewMode === "source"
                            ? isDark
                              ? "0 1px 3px rgba(0,0,0,0.4)"
                              : "0 1px 2px rgba(15,23,42,0.08)"
                            : "none",
                        "& .MuiButton-startIcon": { mr: 0.4, ml: 0 },
                        "&:hover": {
                          bgcolor:
                            markdownViewMode === "source"
                              ? "background.paper"
                              : "action.hover",
                        },
                      }}
                    >
                      {isZh ? "源码" : "Source"}
                    </Button>
                  </Stack>
                )}
                {fileData?.language && (
                  <Chip
                    size="small"
                    variant="outlined"
                    label={fileData.language}
                    sx={{
                      height: 20,
                      fontSize: 10.5,
                      fontFamily: '"JetBrains Mono", monospace',
                      "& .MuiChip-label": { px: 0.7 },
                    }}
                  />
                )}
                {fileData && !fileData.isBinary && (
                  <>
                    <Chip
                      size="small"
                      label={
                        isZh ? `${fileData.totalLines} 行` : `${fileData.totalLines} lines`
                      }
                      sx={{
                        height: 20,
                        fontSize: 10.5,
                        fontFamily: '"JetBrains Mono", monospace',
                        bgcolor: "action.hover",
                        color: "text.secondary",
                        "& .MuiChip-label": { px: 0.7 },
                      }}
                    />
                    <Tooltip
                      title={
                        isZh
                          ? "输入行号或区间 (如 250 或 250-270) 按 Enter 跳行"
                          : "Type line or range (e.g. 250 or 250-270) and press Enter"
                      }
                    >
                      <InputBase
                        data-hando-goto-line="true"
                        value={gotoLineText}
                        onChange={(e) => setGotoLineText(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing) return;
                          if (e.key === "Enter") {
                            e.preventDefault();
                            const parsed = parseGotoLineInput(gotoLineText);
                            if (parsed) {
                              jumpToLineRange(parsed.startLine, parsed.endLine);
                              setGotoLineText("");
                            }
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            setGotoLineText("");
                            focusPaneRoot();
                          }
                        }}
                        placeholder={isZh ? ":行号" : ":Line"}
                        inputProps={{
                          "aria-label": isZh ? "跳转到行号" : "Go to line",
                        }}
                        sx={{
                          width: 68,
                          height: 20,
                          px: 0.75,
                          borderRadius: "6px",
                          border: "1px solid",
                          borderColor: "divider",
                          fontSize: 10.5,
                          fontFamily: '"JetBrains Mono", monospace',
                          color: "text.primary",
                          bgcolor: (t) =>
                            t.palette.mode === "dark"
                              ? "rgba(255,255,255,0.03)"
                              : "rgba(255,255,255,0.85)",
                          transition:
                            "border-color 140ms ease, background-color 140ms ease",
                          "&.Mui-focused": {
                            borderColor: "primary.main",
                            bgcolor: "background.paper",
                          },
                          "& input": {
                            p: 0,
                            "&::placeholder": {
                              opacity: 0.65,
                            },
                          },
                        }}
                      />
                    </Tooltip>
                    <Tooltip
                      title={
                        isZh
                          ? "在当前文件中查找 (⌘F)"
                          : "Find in current file (⌘F)"
                      }
                    >
                      <IconButton
                        size="small"
                        data-hando-file-find-toggle="true"
                        aria-label={
                          isZh ? "在当前文件中查找" : "Find in current file"
                        }
                        aria-pressed={findOpen}
                        onClick={() => {
                          if (
                            findOpen &&
                            !(isMarkdownFile && markdownViewMode === "preview")
                          ) {
                            closeFindBar();
                          } else {
                            openFindBar();
                          }
                        }}
                        sx={{
                          width: 24,
                          height: 20,
                          p: 0,
                          borderRadius: "6px",
                          border: "1px solid",
                          borderColor: findOpen ? "primary.main" : "divider",
                          color: findOpen ? "primary.main" : "text.secondary",
                          bgcolor: (t) =>
                            findOpen
                              ? t.palette.mode === "dark"
                                ? "rgba(138, 180, 248, 0.14)"
                                : "rgba(26, 115, 232, 0.08)"
                              : t.palette.mode === "dark"
                                ? "rgba(255,255,255,0.03)"
                                : "rgba(255,255,255,0.85)",
                          "&:hover": {
                            borderColor: "primary.main",
                            color: "primary.main",
                            bgcolor: (t) =>
                              t.palette.mode === "dark"
                                ? "rgba(138, 180, 248, 0.18)"
                                : "rgba(26, 115, 232, 0.10)",
                          },
                        }}
                      >
                        <SearchRoundedIcon sx={{ fontSize: 13.5 }} />
                      </IconButton>
                    </Tooltip>
                  </>
                )}
                {fileData?.truncated && (
                  <Chip
                    size="small"
                    color="warning"
                    variant="outlined"
                    label={isZh ? "大文件已截断预览" : "Truncated"}
                    sx={{ height: 20, fontSize: 10.5, "& .MuiChip-label": { px: 0.7 } }}
                  />
                )}
                {highlightRange && (
                  <Chip
                    size="small"
                    color="warning"
                    onClick={
                      isMarkdownFile && markdownViewMode === "preview"
                        ? () =>
                            jumpToLineRange(
                              highlightRange.startLine,
                              highlightRange.endLine,
                            )
                        : undefined
                    }
                    label={
                      highlightRange.startLine === highlightRange.endLine
                        ? `L${highlightRange.startLine}`
                        : `L${highlightRange.startLine}–L${highlightRange.endLine}`
                    }
                    onDelete={() => {
                      setHighlightRange(null);
                      selectionAnchorRef.current = null;
                    }}
                    sx={{
                      height: 20,
                      fontSize: 10.5,
                      fontWeight: 700,
                      fontFamily: '"JetBrains Mono", monospace',
                      bgcolor: (t) =>
                        t.palette.mode === "dark"
                          ? "rgba(251, 191, 36, 0.18)"
                          : "rgba(245, 158, 11, 0.15)",
                      color: (t) => (t.palette.mode === "dark" ? "#FCD34D" : "#B45309"),
                      "& .MuiChip-label": { px: 0.75 },
                      "& .MuiChip-deleteIcon": {
                        fontSize: 13,
                        color: "inherit",
                        opacity: 0.75,
                      },
                    }}
                  />
                )}
                {(isRangeOutOfPreview || isRangePartiallyTruncated) && (
                  <Chip
                    size="small"
                    color="warning"
                    variant="outlined"
                    label={
                      fileData?.truncated && isRangeOutOfPreview
                        ? isZh
                          ? `目标行超出 256KB 预览 (仅加载前 ${codeLines.length} 行)`
                          : `Exceeds 256KB preview (loaded 1–${codeLines.length})`
                        : isRangePartiallyTruncated
                          ? isZh
                            ? `区间部分超出 256KB 预览 (已截取至 L${codeLines.length})`
                            : `Partially truncated at L${codeLines.length}`
                          : isZh
                            ? `目标行超出文件总行数 (${codeLines.length} 行)`
                            : `Line out of bounds (${codeLines.length} lines)`
                    }
                    sx={{ height: 20, fontSize: 10.5, "& .MuiChip-label": { px: 0.7 } }}
                  />
                )}
              </Stack>

              <Stack direction="row" spacing={0.5} alignItems="center">
                <Tooltip title={isZh ? "复制相对路径" : "Copy file path"}>
                  <span>
                    <Button
                      size="small"
                      variant="outlined"
                      disabled={!displayRelativePath}
                      startIcon={
                        copiedKind === "path" ? (
                          <CheckRoundedIcon sx={{ fontSize: "13px !important" }} />
                        ) : (
                          <ContentCopyRoundedIcon sx={{ fontSize: "13px !important" }} />
                        )
                      }
                      onClick={() =>
                        triggerCopyFeedback("path", displayRelativePath || selectedFilePath)
                      }
                      sx={{
                        height: 24,
                        minWidth: 0,
                        px: 0.9,
                        borderRadius: "7px",
                        fontSize: 11,
                        borderColor: "divider",
                        color: copiedKind === "path" ? "success.main" : "text.secondary",
                      }}
                    >
                      {isZh ? "复制路径" : "Copy Path"}
                    </Button>
                  </span>
                </Tooltip>

                <Tooltip
                  title={
                    isRangeOutOfPreview
                      ? isZh
                        ? `目标行超出已加载预览，点击复制当前已加载源码 (1–${codeLines.length} 行)`
                        : `Target line exceeds loaded preview; click to copy loaded preview (L1–L${codeLines.length})`
                      : isRangePartiallyTruncated && highlightRange
                        ? isZh
                          ? `复制可用高亮区间代码 (L${highlightRange.startLine}-L${codeLines.length})`
                          : `Copy available highlighted lines (L${highlightRange.startLine}-L${codeLines.length})`
                        : highlightRange
                          ? isZh
                            ? `复制高亮区间代码 (L${highlightRange.startLine}${
                                highlightRange.endLine !== highlightRange.startLine
                                  ? `-L${highlightRange.endLine}`
                                  : ""
                              })`
                            : `Copy highlighted lines (L${highlightRange.startLine}${
                                highlightRange.endLine !== highlightRange.startLine
                                  ? `-L${highlightRange.endLine}`
                                  : ""
                              })`
                          : isZh
                            ? "复制完整文件源码"
                            : "Copy file code"
                  }
                >
                  <span>
                    <Button
                      size="small"
                      variant="outlined"
                      disabled={!fileData || fileData.isBinary}
                      startIcon={
                        copiedKind === "code" ? (
                          <CheckRoundedIcon sx={{ fontSize: "13px !important" }} />
                        ) : (
                          <ContentCopyRoundedIcon sx={{ fontSize: "13px !important" }} />
                        )
                      }
                      onClick={() => {
                        if (!fileData) return;
                        if (
                          highlightRange &&
                          codeLines.length > 0 &&
                          highlightRange.startLine <= codeLines.length
                        ) {
                          const clampedEnd = Math.min(codeLines.length, highlightRange.endLine);
                          const snippet = codeLines
                            .slice(Math.max(0, highlightRange.startLine - 1), clampedEnd)
                            .join("\n");
                          triggerCopyFeedback("code", snippet || fileData.content);
                        } else {
                          triggerCopyFeedback("code", fileData.content);
                        }
                      }}
                      sx={{
                        height: 24,
                        minWidth: 0,
                        px: 0.9,
                        borderRadius: "7px",
                        fontSize: 11,
                        borderColor: "divider",
                        color: copiedKind === "code" ? "success.main" : "text.secondary",
                      }}
                    >
                      {isZh ? "复制代码" : "Copy Code"}
                    </Button>
                  </span>
                </Tooltip>

                <Tooltip
                  title={
                    highlightRange
                      ? isZh
                        ? `将 \`${displayRelativePath}#L${highlightRange.startLine}${
                            highlightRange.endLine !== highlightRange.startLine
                              ? `-L${highlightRange.endLine}`
                              : ""
                          }\` 注入底部对话输入框`
                        : "Insert file & line range citation into chat composer"
                      : isZh
                        ? `将 \`${displayRelativePath}\` 注入底部对话输入框（点击行号可单选/Shift连选行区间）`
                        : "Insert file citation into chat composer (click line # to select lines)"
                  }
                >
                  <span>
                    <Button
                      size="small"
                      variant="contained"
                      disableElevation
                      disabled={!displayRelativePath && !selectedFilePath}
                      startIcon={<ReplyRoundedIcon sx={{ fontSize: "14px !important" }} />}
                      onClick={handleCiteCurrent}
                      sx={{
                        height: 24,
                        minWidth: 0,
                        px: 1,
                        borderRadius: "7px",
                        fontSize: 11,
                        fontWeight: 600,
                      }}
                    >
                      {isZh ? "引用到对话" : "Cite in Chat"}
                    </Button>
                  </span>
                </Tooltip>
              </Stack>
            </Stack>

            {/* Row 3: Compact In-File Find Bar */}
            {findOpen && fileData && !fileData.isBinary && (
              <Stack
                data-hando-file-find-bar="true"
                direction="row"
                alignItems="center"
                spacing={0.6}
                sx={{
                  mt: 0.75,
                  pt: 0.7,
                  borderTop: "1px dashed",
                  borderColor: "divider",
                }}
              >
                <Box
                  sx={{
                    flex: 1,
                    minWidth: 0,
                    maxWidth: 340,
                    display: "flex",
                    alignItems: "center",
                    gap: 0.65,
                    px: 0.9,
                    height: 26,
                    borderRadius: "7px",
                    border: "1px solid",
                    borderColor:
                      findQuery && findResult.matches.length === 0
                        ? "error.main"
                        : "primary.main",
                    bgcolor: (t) =>
                      t.palette.mode === "dark"
                        ? "rgba(18, 20, 26, 0.85)"
                        : "rgba(255, 255, 255, 0.96)",
                  }}
                >
                  <SearchRoundedIcon
                    sx={{ fontSize: 13.5, color: "text.secondary", flexShrink: 0 }}
                  />
                  <InputBase
                    data-hando-file-find-input="true"
                    inputRef={findInputRef}
                    autoFocus
                    fullWidth
                    value={findQuery}
                    onChange={(e) => handleFindQueryChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
                        return;
                      }
                      if (e.key === "Escape") {
                        e.preventDefault();
                        e.stopPropagation();
                        closeFindBar();
                        return;
                      }
                      if (e.key === "Enter") {
                        e.preventDefault();
                        e.stopPropagation();
                        stepFindMatch(e.shiftKey ? -1 : 1);
                      }
                    }}
                    placeholder={
                      isZh ? "在当前文件中查找…" : "Find in current file…"
                    }
                    inputProps={{
                      "aria-label": isZh
                        ? "在当前文件中查找"
                        : "Find in current file",
                    }}
                    sx={{
                      fontSize: 11.5,
                      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
                      "& input": { p: 0 },
                    }}
                  />
                  {findQuery && (
                    <IconButton
                      size="small"
                      aria-label={isZh ? "清空查找内容" : "Clear find query"}
                      onClick={() => {
                        handleFindQueryChange("");
                        findInputRef.current?.focus();
                      }}
                      sx={{ p: 0.2 }}
                    >
                      <CloseRoundedIcon sx={{ fontSize: 12.5 }} />
                    </IconButton>
                  )}
                </Box>

                <Typography
                  variant="caption"
                  data-hando-file-find-count="true"
                  sx={{
                    minWidth: 52,
                    px: 0.5,
                    textAlign: "center",
                    fontFamily: '"JetBrains Mono", monospace',
                    fontSize: 11,
                    fontWeight: 600,
                    whiteSpace: "nowrap",
                    color: !findQuery
                      ? "text.disabled"
                      : findResult.matches.length === 0
                        ? "error.main"
                        : "text.secondary",
                  }}
                >
                  {!findQuery
                    ? ""
                    : findResult.matches.length === 0
                      ? isZh
                        ? "无匹配"
                        : "0 / 0"
                      : `${safeActiveMatchIdx + 1} / ${
                          findResult.truncated
                            ? `${findResult.matches.length}+`
                            : findResult.matches.length
                        }`}
                </Typography>

                <Tooltip
                  title={
                    isZh ? "上一个匹配 (Shift+Enter)" : "Previous match (Shift+Enter)"
                  }
                >
                  <span>
                    <IconButton
                      size="small"
                      data-hando-file-find-prev="true"
                      aria-label={isZh ? "上一个匹配" : "Previous match"}
                      disabled={findResult.matches.length === 0}
                      onClick={() => stepFindMatch(-1)}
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
                      data-hando-file-find-next="true"
                      aria-label={isZh ? "下一个匹配" : "Next match"}
                      disabled={findResult.matches.length === 0}
                      onClick={() => stepFindMatch(1)}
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
                    data-hando-file-find-close="true"
                    aria-label={isZh ? "关闭查找栏" : "Close find bar"}
                    onClick={closeFindBar}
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
            )}
          </Box>

          {/* Markdown Preview Reader OR Monospace Source Reader Area */}
          {!loadingFile &&
          !fileError &&
          fileData &&
          isMarkdownFile &&
          markdownViewMode === "preview" ? (
            <Box
              ref={codeScrollRef}
              data-hando-md-preview="true"
              onClickCapture={handleMarkdownPreviewClickCapture}
              sx={{
                flex: 1,
                minHeight: 0,
                overflowY: "auto",
                px: 2.5,
                py: 2,
                bgcolor: (t) => (t.palette.mode === "dark" ? "#14171F" : "#FFFFFF"),
              }}
            >
              <ChatMarkdown content={fileData.content} onCopy={onCopy} isZh={isZh} />
            </Box>
          ) : (
            <Box
              ref={codeScrollRef}
              sx={{
                flex: 1,
                minHeight: 0,
                overflow: "auto",
                bgcolor: (t) => (t.palette.mode === "dark" ? "#12141A" : "#FAFBFE"),
              }}
            >
            {loadingFile && !fileData ? (
              <Stack
                alignItems="center"
                justifyContent="center"
                spacing={1.25}
                sx={{ py: 8, color: "text.secondary" }}
              >
                <CircularProgress size={22} />
                <Typography variant="caption" fontSize={12.5}>
                  {isZh ? "正在读取源码内容…" : "Loading file contents…"}
                </Typography>
              </Stack>
            ) : fileError ? (
              <Box sx={{ p: 2 }}>
                <Alert
                  severity="error"
                  variant="outlined"
                  sx={{ borderRadius: "10px" }}
                  action={
                    <Button
                      size="small"
                      color="inherit"
                      onClick={() => setFileRefreshNonce((v) => v + 1)}
                    >
                      {isZh ? "重试" : "Retry"}
                    </Button>
                  }
                >
                  {fileError}
                </Alert>
              </Box>
            ) : fileData?.isBinary ? (
              <Stack
                alignItems="center"
                justifyContent="center"
                spacing={1}
                sx={{ py: 8, px: 3, textAlign: "center", color: "text.secondary" }}
              >
                <MemoryRoundedIcon sx={{ fontSize: 28, opacity: 0.6 }} />
                <Typography variant="body2" fontWeight={600}>
                  {isZh ? "二进制文件暂不支持文本源码预览" : "Binary file cannot be displayed as text"}
                </Typography>
                <Typography
                  variant="caption"
                  color="text.disabled"
                  sx={{ fontFamily: '"JetBrains Mono", monospace' }}
                >
                  {fileData.path}
                </Typography>
              </Stack>
            ) : (
              <Box
                sx={{
                  minWidth: "100%",
                  width: "max-content",
                  py: 0.75,
                  fontFamily: '"JetBrains Mono", "SF Mono", Menlo, monospace',
                  fontSize: 12,
                  lineHeight: 1.62,
                  "& .hando-code-row": {
                    display: "grid",
                    gridTemplateColumns: `${gutterWidthPx}px minmax(0, 1fr)`,
                    alignItems: "stretch",
                  },
                  "& .hando-code-row:hover": {
                    bgcolor: isDark ? "rgba(255,255,255,0.025)" : "rgba(15,23,42,0.022)",
                  },
                  "& .hando-code-row.is-highlighted, & .hando-code-row[data-highlighted='true']": {
                    bgcolor: isDark
                      ? "rgba(251, 191, 36, 0.13)"
                      : "rgba(245, 158, 11, 0.12)",
                  },
                  "& .hando-code-row[data-highlighted='true'][data-range-start='true']": {
                    boxShadow: isDark
                      ? "inset 0 1px 0 rgba(251, 191, 36, 0.24)"
                      : "inset 0 1px 0 rgba(245, 158, 11, 0.22)",
                  },
                  "& .hando-code-row[data-highlighted='true'][data-range-end='true']": {
                    boxShadow: isDark
                      ? "inset 0 -1px 0 rgba(251, 191, 36, 0.24)"
                      : "inset 0 -1px 0 rgba(245, 158, 11, 0.22)",
                  },
                  "& .hando-code-row[data-highlighted='true'][data-range-start='true'][data-range-end='true']": {
                    boxShadow: isDark
                      ? "inset 0 1px 0 rgba(251, 191, 36, 0.24), inset 0 -1px 0 rgba(251, 191, 36, 0.24)"
                      : "inset 0 1px 0 rgba(245, 158, 11, 0.22), inset 0 -1px 0 rgba(245, 158, 11, 0.22)",
                  },
                  "& .hando-code-row.is-highlighted:hover, & .hando-code-row[data-highlighted='true']:hover": {
                    bgcolor: isDark
                      ? "rgba(251, 191, 36, 0.18)"
                      : "rgba(245, 158, 11, 0.17)",
                  },
                  "& .hando-code-gutter": {
                    position: "sticky",
                    left: 0,
                    zIndex: 2,
                    boxSizing: "border-box",
                    px: 1,
                    textAlign: "right",
                    WebkitUserSelect: "none",
                    userSelect: "none",
                    cursor: "pointer",
                    fontSize: 11,
                    fontWeight: 400,
                    color: "text.disabled",
                    borderLeft: "3px solid transparent",
                    borderRight: "1px solid",
                    borderRightColor: isDark
                      ? "rgba(255,255,255,0.06)"
                      : "rgba(15,23,42,0.06)",
                    bgcolor: isDark ? "#12141A" : "#FAFBFE",
                  },
                  "& .hando-code-row:hover .hando-code-gutter": {
                    bgcolor: isDark ? "#171A22" : "#F4F6FB",
                  },
                  "& .hando-code-row.is-highlighted .hando-code-gutter, & .hando-code-row[data-highlighted='true'] .hando-code-gutter": {
                    fontWeight: 700,
                    color: isDark ? "#FCD34D" : "#B45309",
                    borderLeftColor: "#F59E0B",
                    bgcolor: isDark ? "#292214" : "#FDF5E2",
                  },
                  "& .hando-code-row.is-highlighted:hover .hando-code-gutter, & .hando-code-row[data-highlighted='true']:hover .hando-code-gutter": {
                    bgcolor: isDark ? "#312815" : "#FBEFD4",
                  },
                  "& .hando-code-gutter:hover": {
                    color: "primary.main",
                  },
                  "& .hando-code-text": {
                    px: 1.5,
                    whiteSpace: "pre",
                    color: "text.primary",
                  },
                }}
              >
                {codeLines.map((lineText, idx) => {
                  const lineNum = idx + 1;
                  const isHighlighted =
                    highlightRange !== null &&
                    lineNum >= highlightRange.startLine &&
                    lineNum <= highlightRange.endLine;
                  const isRangeStart =
                    isHighlighted && lineNum === highlightRange!.startLine;
                  const isRangeEnd =
                    isHighlighted && lineNum === highlightRange!.endLine;
                  const rowSearchHighlight =
                    findOpen && findQuery && matchedLineNumbers.has(lineNum)
                      ? findQuery
                      : undefined;
                  const rowActiveMatchColStart =
                    activeMatch?.lineNumber === lineNum
                      ? activeMatch.colStart
                      : undefined;

                  return (
                    <CodeLineRow
                      key={lineNum}
                      lineNumber={lineNum}
                      lineText={lineText}
                      language={rowLanguage}
                      isHighlighted={isHighlighted}
                      isRangeStart={isRangeStart}
                      isRangeEnd={isRangeEnd}
                      gutterHint={gutterHint}
                      isDark={isDark}
                      searchHighlight={rowSearchHighlight}
                      activeMatchColStart={rowActiveMatchColStart}
                      onLineClick={handleLineNumberClick}
                    />
                  );
                })}
              </Box>
            )}
            </Box>
          )}
        </Paper>
      )}
    </Box>
  );
});
