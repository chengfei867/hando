import { defaultUrlTransform } from "react-markdown";

export interface ParsedFileLink {
  path: string;
  basename: string;
  startLine?: number;
  endLine?: number;
  lineLabel?: string;
}

export interface DetectedAtFileToken {
  query: string;
  start: number;
  end: number;
}

export interface PathHighlightSegment {
  text: string;
  matched: boolean;
}

export interface ParsedExplorerSearchQuery {
  fileQuery: string;
  targetLine?: number;
  targetEndLine?: number;
}

const RECOGNIZED_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".py",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".kts",
  ".swift",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
  ".cs",
  ".rb",
  ".php",
  ".sh",
  ".zsh",
  ".bash",
  ".md",
  ".mdx",
  ".json",
  ".jsonc",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".html",
  ".css",
  ".scss",
  ".less",
  ".sql",
  ".graphql",
  ".gql",
  ".proto",
  ".vue",
  ".svelte",
  ".astro",
  ".dockerfile",
  ".tf",
  ".lua",
  ".zig",
  ".ex",
  ".exs",
  ".prisma",
  ".svg",
]);

const RECOGNIZED_EXACT_FILENAMES: ReadonlySet<string> = new Set([
  "Dockerfile",
  "Makefile",
  "Justfile",
  "Gemfile",
  "Procfile",
  "CMakeLists.txt",
  "Cargo.toml",
  "Cargo.lock",
  "go.mod",
  "go.sum",
  "package.json",
  "tsconfig.json",
  "README.md",
  ".gitignore",
  ".dockerignore",
  ".editorconfig",
  ".npmrc",
  ".nvmrc",
  ".env.example",
]);

const BARE_DOMAIN_OR_RUNTIME_DENYLIST: ReadonlySet<string> = new Set([
  "node.js",
  "next.js",
  "nuxt.js",
  "vue.js",
  "react.js",
  "three.js",
  "angular.js",
  "express.js",
  "nest.js",
  "xterm.js",
  "d3.js",
  "p5.js",
  "chart.js",
  "highlight.js",
  "prism.js",
  "bun.sh",
  "esm.sh",
  "brew.sh",
  "cht.sh",
  "cursor.sh",
  "platform.sh",
  "docs.rs",
  "crates.rs",
  "lib.rs",
]);

const INLINE_CODE_FORBIDDEN_CHARS_RE = /[=;|&<>(){}[\]$*?"'`]/;

function normalizeParsedLineNumbers(
  firstRaw: string | undefined,
  secondRaw: string | undefined,
): { startLine?: number; endLine?: number; lineLabel?: string } {
  const first = firstRaw ? Number.parseInt(firstRaw, 10) : Number.NaN;
  const second = secondRaw ? Number.parseInt(secondRaw, 10) : Number.NaN;
  const firstValid = Number.isFinite(first) && first >= 1 ? first : undefined;
  const secondValid = Number.isFinite(second) && second >= 1 ? second : undefined;

  let startLine: number | undefined;
  let endLine: number | undefined;

  if (firstValid !== undefined && secondValid !== undefined) {
    const lo = Math.min(firstValid, secondValid);
    const hi = Math.max(firstValid, secondValid);
    startLine = lo;
    endLine = hi > lo ? hi : undefined;
  } else if (firstValid !== undefined) {
    startLine = firstValid;
  } else if (secondValid !== undefined) {
    startLine = secondValid;
  }

  const lineLabel =
    startLine !== undefined
      ? endLine !== undefined && endLine !== startLine
        ? `L${startLine}-L${endLine}`
        : `L${startLine}`
      : undefined;

  return { startLine, endLine, lineLabel };
}

function safeDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Parses `file:///...` links emitted in Markdown (with optional `#L12`, `#L12-L35`,
 * `#L12C4-L35C8`, or `#12-35` anchors) into decoded local filesystem paths and line ranges.
 */
export function parseFileLinkHref(href: string | null | undefined): ParsedFileLink | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!/^file:\/\//i.test(trimmed)) return null;

  const hashIdx = trimmed.indexOf("#");
  const urlWithoutHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const rawHash = hashIdx >= 0 ? trimmed.slice(hashIdx + 1).trim() : "";

  const qIdx = urlWithoutHash.indexOf("?");
  const cleanUrlPart = qIdx >= 0 ? urlWithoutHash.slice(0, qIdx) : urlWithoutHash;
  if (!/^file:\/\/(?:localhost)?\/(?!\/)/i.test(cleanUrlPart)) {
    return null;
  }

  let rawPathname = "";
  try {
    const parsedUrl = new URL(cleanUrlPart);
    if (parsedUrl.protocol.toLowerCase() !== "file:") return null;
    if (parsedUrl.hostname && parsedUrl.hostname.toLowerCase() !== "localhost") {
      return null;
    }
    rawPathname = parsedUrl.pathname;
  } catch {
    rawPathname = cleanUrlPart.replace(/^file:\/\/(?:localhost)?/i, "");
  }

  let decodedPath = safeDecodeUriComponent(rawPathname);
  if (/^\/[A-Za-z]:\//.test(decodedPath)) {
    decodedPath = decodedPath.slice(1);
  }
  if (!decodedPath || decodedPath.startsWith("//") || decodedPath.startsWith("\\\\")) {
    return null;
  }

  let startLine: number | undefined;
  let endLine: number | undefined;

  if (rawHash) {
    const lineMatch =
      /^L?(\d+)(?:[:C]\d+)?(?:[-\u2013\u2014]L?(\d+)(?:[:C]\d+)?)?$/i.exec(rawHash);
    if (lineMatch) {
      const norm = normalizeParsedLineNumbers(lineMatch[1], lineMatch[2]);
      startLine = norm.startLine;
      endLine = norm.endLine;
    }
  }

  const normalizedSlashes = decodedPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalizedSlashes.split("/");
  const basename = parts[parts.length - 1] || decodedPath;

  const lineLabel =
    startLine !== undefined
      ? endLine !== undefined && endLine !== startLine
        ? `L${startLine}-L${endLine}`
        : `L${startLine}`
      : undefined;

  return {
    path: decodedPath,
    basename,
    startLine,
    endLine,
    lineLabel,
  };
}

/**
 * URL sanitizer for `ReactMarkdown`: permits local `file:///...` and `file://localhost/...`
 * ONLY on link `href` attributes (never on `<img src>` or remote UNC hosts like `file://evil-host/...`),
 * and delegates all other protocols to `react-markdown`'s `defaultUrlTransform`.
 */
export function allowSafeAndFileUrlTransform(url: string, key?: string): string {
  const trimmed = url.trim();
  if (/^file:/i.test(trimmed)) {
    if (
      (key === undefined || key === "href") &&
      /^file:\/\/(?:localhost)?\/(?!\/)/i.test(trimmed) &&
      parseFileLinkHref(trimmed) !== null
    ) {
      return trimmed;
    }
    return "";
  }
  return defaultUrlTransform(url);
}

/**
 * Extracts an active `@<query>` workspace file mention token at the caret position.
 * Triggers only when `@` is at index 0 or immediately preceded by whitespace/newline,
 * avoiding false positives on emails (`user@domain.com`), backticks, or diff headers (`@@`).
 */
export function detectAtFileToken(
  text: string,
  caretPos: number | null | undefined,
): DetectedAtFileToken | null {
  if (!text) return null;
  const pos = Math.max(0, Math.min(text.length, caretPos ?? text.length));

  let start = pos;
  while (start > 0 && !/\s/.test(text[start - 1])) {
    start -= 1;
  }

  if (text[start] !== "@") return null;
  if (start > 0 && !/\s/.test(text[start - 1])) return null;

  const queryBeforeCaret = text.slice(start + 1, pos);
  if (queryBeforeCaret.startsWith("@") || queryBeforeCaret.includes("`")) {
    return null;
  }

  let end = pos;
  while (end < text.length && !/\s/.test(text[end]) && text[end] !== "`") {
    end += 1;
  }

  return {
    query: queryBeforeCaret,
    start,
    end,
  };
}

/**
 * Replaces an `@<query>` token (or inserts at `fallbackCaretPos`) with `` `relative/path` ``
 * and positions the caret smoothly after a trailing space for uninterrupted typing.
 */
export function applyAtFileMention(
  text: string,
  token: DetectedAtFileToken | null,
  relativePath: string,
  fallbackCaretPos?: number | null,
): { text: string; caretPos: number } {
  const cleanRel = relativePath.trim().replace(/^`+|`+$/g, "");
  const backticked = `\`${cleanRel}\``;

  if (token) {
    const before = text.slice(0, token.start);
    const after = text.slice(token.end);
    if (after.startsWith(" ")) {
      const nextText = `${before}${backticked}${after}`;
      return {
        text: nextText,
        caretPos: before.length + backticked.length + 1,
      };
    }
    const inserted = `${backticked} `;
    return {
      text: `${before}${inserted}${after}`,
      caretPos: before.length + inserted.length,
    };
  }

  const pos = Math.max(0, Math.min(text.length, fallbackCaretPos ?? text.length));
  const before = text.slice(0, pos);
  const after = text.slice(pos);
  const needsLeadingSpace = before.length > 0 && !/\s$/.test(before);
  const prefix = needsLeadingSpace ? " " : "";
  const suffix = after.startsWith(" ") ? "" : " ";
  const nextText = `${before}${prefix}${backticked}${suffix}${after}`;
  const nextCaret = before.length + prefix.length + backticked.length + 1;
  return {
    text: nextText,
    caretPos: Math.min(nextText.length, nextCaret),
  };
}

/**
 * Splits a relative file path into highlighted vs normal text segments for `@file` and fuzzy file pickers.
 */
export function splitPathHighlightSegments(
  filePath: string,
  query: string,
): PathHighlightSegment[] {
  const q = query.trim().toLowerCase();
  if (!filePath) return [];
  if (!q) return [{ text: filePath, matched: false }];

  const lowerPath = filePath.toLowerCase();
  const lastSlash = lowerPath.lastIndexOf("/");
  const baseStart = lastSlash + 1;

  // Prefer contiguous match inside the filename basename first, then anywhere in path
  let matchIdx = lowerPath.indexOf(q, baseStart);
  if (matchIdx === -1) {
    matchIdx = lowerPath.indexOf(q);
  }

  if (matchIdx !== -1) {
    const segments: PathHighlightSegment[] = [];
    if (matchIdx > 0) {
      segments.push({ text: filePath.slice(0, matchIdx), matched: false });
    }
    segments.push({
      text: filePath.slice(matchIdx, matchIdx + q.length),
      matched: true,
    });
    if (matchIdx + q.length < filePath.length) {
      segments.push({ text: filePath.slice(matchIdx + q.length), matched: false });
    }
    return segments;
  }

  // Fallback: ordered fuzzy subsequence highlight
  const matchedIndices = new Set<number>();
  let qi = 0;
  for (let i = 0; i < lowerPath.length && qi < q.length; i++) {
    if (lowerPath[i] === q[qi]) {
      matchedIndices.add(i);
      qi += 1;
    }
  }

  if (qi < q.length || matchedIndices.size === 0) {
    return [{ text: filePath, matched: false }];
  }

  const segments: PathHighlightSegment[] = [];
  let runStart = 0;
  let runMatched = matchedIndices.has(0);

  for (let i = 1; i < filePath.length; i++) {
    const isMatched = matchedIndices.has(i);
    if (isMatched !== runMatched) {
      segments.push({ text: filePath.slice(runStart, i), matched: runMatched });
      runStart = i;
      runMatched = isMatched;
    }
  }
  segments.push({ text: filePath.slice(runStart), matched: runMatched });
  return segments;
}

function normalizeWindowsDriveCase(p: string): string {
  return /^[A-Za-z]:(?=\/|$)/.test(p) ? `${p[0].toLowerCase()}${p.slice(1)}` : p;
}

function stripTrailingSlashes(p: string): string {
  if (p === "/") return "/";
  return p.replace(/\/+$/, "");
}

/**
 * Converts an absolute file path inside `workspacePath` to a clean workspace-relative path.
 * Normalizes Windows backslashes (`\` -> `/`), strips trailing `/`, and compares
 * Windows drive-letter prefixes (`^[A-Za-z]:/`) case-insensitively.
 */
export function formatRelativeWorkspacePath(
  targetPath: string,
  workspacePath?: string,
): string {
  const cleanTarget = stripTrailingSlashes(targetPath.trim().replace(/\\/g, "/"));
  if (!cleanTarget) return "";
  if (!workspacePath) return cleanTarget;
  const cleanWs = stripTrailingSlashes(workspacePath.trim().replace(/\\/g, "/"));
  if (!cleanWs) return cleanTarget;

  const cmpTarget = normalizeWindowsDriveCase(cleanTarget);
  const cmpWs = normalizeWindowsDriveCase(cleanWs);
  if (cmpTarget === cmpWs) return ".";

  const prefix = cmpWs === "/" ? "/" : `${cmpWs}/`;
  if (cmpTarget.startsWith(prefix)) {
    return cleanTarget.slice(prefix.length);
  }
  return cleanTarget;
}

/**
 * Formats a code citation token for ChatComposer: `` `path#L10-L25` ``, `` `path#L10` ``, or `` `path` ``.
 */
export function formatFileCitation(
  filePath: string,
  range?: { startLine: number; endLine: number } | null,
): string {
  const clean = filePath.trim().replace(/^`+|`+$/g, "");
  if (!range || range.startLine < 1) {
    return `\`${clean}\``;
  }
  const start = Math.min(range.startLine, range.endLine);
  const end = Math.max(range.startLine, range.endLine);
  if (start === end) {
    return `\`${clean}#L${start}\``;
  }
  return `\`${clean}#L${start}-L${end}\``;
}

/**
 * Sorts tasks so `pinned: true` sessions always appear first.
 * - Without `latestTimestampByTask`: stably partitions pinned tasks ahead of unpinned tasks
 *   while preserving relative order within each group (zero sidebar jumpiness during live streaming).
 * - With `latestTimestampByTask`: sorts pinned tasks first, then orders by latest activity descending.
 */
export function sortWorkspaceTasks<
  T extends { id: string; pinned?: boolean; updatedAt?: string; createdAt?: string },
>(tasks: readonly T[], latestTimestampByTask?: Record<string, string>): T[] {
  if (tasks.length <= 1) return [...tasks];

  if (!latestTimestampByTask) {
    const pinned: T[] = [];
    const unpinned: T[] = [];
    for (const task of tasks) {
      if (task.pinned) {
        pinned.push(task);
      } else {
        unpinned.push(task);
      }
    }
    return [...pinned, ...unpinned];
  }

  return [...tasks].sort((a, b) => {
    const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned));
    if (pinDiff !== 0) return pinDiff;
    const ta = Date.parse(latestTimestampByTask[a.id] || a.updatedAt || a.createdAt || "") || 0;
    const tb = Date.parse(latestTimestampByTask[b.id] || b.updatedAt || b.createdAt || "") || 0;
    return tb - ta;
  });
}

/**
 * Parses backticked inline-code file & line references emitted by Codex CLI, Claude Code, etc.
 * Examples:
 * - `packages/daemon/src/handoff-builder.ts:288`
 * - `controllers/ax/sandbox_facade_extra.go:119–154` (ASCII `-`, en-dash `\u2013`, em-dash `\u2014`)
 * - `src/App.tsx#L10-L25`
 * - `README.md`
 */
export function parseInlineCodeFileReference(
  rawText: string | null | undefined,
): ParsedFileLink | null {
  if (!rawText) return null;
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.length > 240) return null;

  if (/^file:\/\//i.test(trimmed)) {
    return /\s/.test(trimmed) ? null : parseFileLinkHref(trimmed);
  }
  if (/\s/.test(trimmed)) return null;
  if (trimmed.startsWith("-") || trimmed.startsWith("@") || trimmed.startsWith("~")) {
    return null;
  }
  if (trimmed.includes("://")) return null;
  if (INLINE_CODE_FORBIDDEN_CHARS_RE.test(trimmed)) return null;

  let rawFilePath = trimmed;
  let startLine: number | undefined;
  let endLine: number | undefined;
  let lineLabel: string | undefined;

  const hashIdx = trimmed.indexOf("#");
  if (hashIdx >= 0) {
    rawFilePath = trimmed.slice(0, hashIdx);
    const rawHash = trimmed.slice(hashIdx + 1);
    const hashLineMatch =
      /^L?(\d+)(?:[:C]\d+)?(?:[-\u2013\u2014]L?(\d+)(?:[:C]\d+)?)?$/i.exec(rawHash);
    if (!hashLineMatch) {
      return null;
    }
    const norm = normalizeParsedLineNumbers(hashLineMatch[1], hashLineMatch[2]);
    startLine = norm.startLine;
    endLine = norm.endLine;
    lineLabel = norm.lineLabel;
  } else {
    const colonLineMatch =
      /:L?(\d+)(?::\d+)?(?:[-\u2013\u2014]L?(\d+)(?::\d+)?)?$/i.exec(trimmed);
    if (colonLineMatch && colonLineMatch.index > 0) {
      rawFilePath = trimmed.slice(0, colonLineMatch.index);
      const norm = normalizeParsedLineNumbers(colonLineMatch[1], colonLineMatch[2]);
      startLine = norm.startLine;
      endLine = norm.endLine;
      lineLabel = norm.lineLabel;
    }
  }

  if (
    !rawFilePath ||
    rawFilePath.endsWith("/") ||
    rawFilePath.includes("//") ||
    rawFilePath.includes("\\") ||
    rawFilePath.includes("...") ||
    rawFilePath.includes("#")
  ) {
    return null;
  }

  // Reject scheme-like prefixes (`node:fs`, `node:path`) while allowing Windows drive letters (`C:/...`)
  if (rawFilePath.includes(":") && !/^[A-Za-z]:\//.test(rawFilePath)) {
    return null;
  }

  // Reject IPv4/dotted numeric strings (`127.0.0.1`), semver strings (`v1.2.3`), and `localhost`
  if (
    rawFilePath.toLowerCase() === "localhost" ||
    /^\d+(?:\.\d+)+$/.test(rawFilePath) ||
    /^v\d+(?:\.\d+)+(?:[-+][0-9A-Za-z.-]+)?$/i.test(rawFilePath)
  ) {
    return null;
  }

  const segments = rawFilePath.split("/");
  const basename = segments[segments.length - 1] || "";
  if (!basename || basename === "." || basename === "..") {
    return null;
  }

  if (
    !rawFilePath.includes("/") &&
    startLine === undefined &&
    (BARE_DOMAIN_OR_RUNTIME_DENYLIST.has(basename.toLowerCase()) ||
      /^www\./i.test(basename))
  ) {
    return null;
  }

  const isExactWellKnown = RECOGNIZED_EXACT_FILENAMES.has(basename);
  let hasRecognizedExt = false;
  if (!isExactWellKnown) {
    const lastDot = basename.lastIndexOf(".");
    if (lastDot > 0) {
      const stem = basename.slice(0, lastDot);
      const ext = basename.slice(lastDot).toLowerCase();
      if (!/^\.+$/.test(stem) && RECOGNIZED_FILE_EXTENSIONS.has(ext)) {
        hasRecognizedExt = true;
      }
    }
  }

  if (!isExactWellKnown && !hasRecognizedExt) {
    return null;
  }

  return {
    path: rawFilePath,
    basename,
    startLine,
    endLine,
    lineLabel,
  };
}

/**
 * Splits a Code Browser search query into a clean fuzzy `fileQuery` and optional `targetLine` / `targetEndLine`.
 * Supports `:250`, `:250-270`, `App.tsx:128`, and `src/server.ts#L40-L55`.
 */
export function parseExplorerSearchQuery(raw: string): ParsedExplorerSearchQuery {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { fileQuery: "" };
  }

  const pureLineMatch =
    /^[:#]L?(\d+)(?:[:C]\d+)?(?:[-\u2013\u2014]L?(\d+)(?:[:C]\d+)?)?$/i.exec(trimmed);
  if (pureLineMatch) {
    const norm = normalizeParsedLineNumbers(pureLineMatch[1], pureLineMatch[2]);
    return {
      fileQuery: "",
      ...(norm.startLine !== undefined ? { targetLine: norm.startLine } : {}),
      ...(norm.endLine !== undefined ? { targetEndLine: norm.endLine } : {}),
    };
  }

  const hashLineMatch =
    /^(.*?)#L?(\d+)(?:[:C]\d+)?(?:[-\u2013\u2014]L?(\d+)(?:[:C]\d+)?)?$/i.exec(trimmed);
  if (hashLineMatch) {
    const fileQuery = hashLineMatch[1].trim();
    const norm = normalizeParsedLineNumbers(hashLineMatch[2], hashLineMatch[3]);
    return {
      fileQuery,
      ...(norm.startLine !== undefined ? { targetLine: norm.startLine } : {}),
      ...(norm.endLine !== undefined ? { targetEndLine: norm.endLine } : {}),
    };
  }

  const colonLineMatch =
    /:L?(\d+)(?::\d+)?(?:[-\u2013\u2014]L?(\d+)(?::\d+)?)?$/i.exec(trimmed);
  if (colonLineMatch && colonLineMatch.index > 0) {
    const fileQuery = trimmed.slice(0, colonLineMatch.index).trim();
    const norm = normalizeParsedLineNumbers(colonLineMatch[1], colonLineMatch[2]);
    return {
      fileQuery,
      ...(norm.startLine !== undefined ? { targetLine: norm.startLine } : {}),
      ...(norm.endLine !== undefined ? { targetEndLine: norm.endLine } : {}),
    };
  }

  const incompleteSuffixMatch = /^(.*?)(?::L?|#L?)$/i.exec(trimmed);
  if (incompleteSuffixMatch) {
    return { fileQuery: incompleteSuffixMatch[1].trim() };
  }

  return { fileQuery: trimmed };
}

/**
 * Parses a compact Go-To-Line input value (`250`, `:250`, `250-270`, `L250–L270`) into 1-based line bounds.
 */
export function parseGotoLineInput(
  raw: string,
): { startLine: number; endLine?: number } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match =
    /^[:#]?L?(\d+)(?:[:C]\d+)?(?:[-\u2013\u2014]L?(\d+)(?:[:C]\d+)?)?$/i.exec(trimmed);
  if (!match) return null;
  const norm = normalizeParsedLineNumbers(match[1], match[2]);
  if (norm.startLine === undefined) return null;
  return {
    startLine: norm.startLine,
    ...(norm.endLine !== undefined ? { endLine: norm.endLine } : {}),
  };
}

export interface InFileCodeMatch {
  lineNumber: number;
  colStart: number;
  colEnd: number;
}

/**
 * Pure O(N) literal case-insensitive substring search across source file lines.
 * Never constructs a `RegExp` from `rawQuery` (safe on `(`, `[`, `*`, `\`, etc.) and caps
 * stored match objects at `maxMatches` (`500` by default) while computing `totalMatches` and `truncated`.
 */
export function findInFileCodeMatches(
  lines: string[],
  rawQuery: string,
  maxMatches = 500,
): { matches: InFileCodeMatch[]; totalMatches: number; truncated: boolean } {
  if (!rawQuery || rawQuery.length === 0 || lines.length === 0) {
    return { matches: [], totalMatches: 0, truncated: false };
  }

  const needle = rawQuery.toLowerCase();
  const needleLen = needle.length;
  if (needleLen === 0) {
    return { matches: [], totalMatches: 0, truncated: false };
  }

  const step = Math.max(1, needleLen);
  const cap = Math.max(0, Math.floor(maxMatches));
  const matches: InFileCodeMatch[] = [];
  let totalMatches = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length < needleLen) continue;
    const lowerLine = line.toLowerCase();
    let fromIdx = 0;
    let idx = lowerLine.indexOf(needle, fromIdx);
    while (idx !== -1) {
      totalMatches += 1;
      if (matches.length < cap) {
        matches.push({
          lineNumber: i + 1,
          colStart: idx,
          colEnd: idx + needleLen,
        });
      }
      fromIdx = idx + step;
      idx = lowerLine.indexOf(needle, fromIdx);
    }
  }

  return {
    matches,
    totalMatches,
    truncated: totalMatches > cap,
  };
}
