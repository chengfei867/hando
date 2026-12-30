export type DiffLineType = "add" | "del" | "ctx" | "meta";

export interface ParsedDiffLine {
  type: DiffLineType;
  oldLine?: number;
  newLine?: number;
  content: string;
}

export interface ParsedDiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  sectionHint?: string;
  lines: ParsedDiffLine[];
}

export type DiffLine = ParsedDiffLine;
export type DiffHunk = ParsedDiffHunk;

export interface InDiffMatch {
  hunkIndex: number;
  lineIndex: number;
  colStart: number;
  colEnd: number;
}

export interface ParsedUnifiedDiff {
  oldPath?: string;
  newPath?: string;
  isRenamed: boolean;
  isNewFile: boolean;
  isDeletedFile: boolean;
  isBinary: boolean;
  metaHeaders: string[];
  hunks: ParsedDiffHunk[];
  additions: number;
  deletions: number;
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/;

function cleanDiffHeaderPath(raw: string, prefix: "a/" | "b/"): string | undefined {
  let trimmed = raw.trim();
  const tabIdx = trimmed.indexOf("\t");
  if (tabIdx !== -1) {
    trimmed = trimmed.slice(0, tabIdx).trim();
  }
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    trimmed = trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (!trimmed || trimmed === "/dev/null") {
    return undefined;
  }
  if (trimmed.startsWith(prefix)) {
    return trimmed.slice(prefix.length);
  }
  return trimmed;
}

function unquoteGitPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return trimmed;
}

/**
 * Pure Unified Diff parser producing structured hunks with exact dual line numbers
 * (`oldLine` / `newLine`), `+additions` / `-deletions` counts, rename metadata, and binary flags.
 */
export function parseUnifiedDiff(rawDiff: string): ParsedUnifiedDiff {
  const result: ParsedUnifiedDiff = {
    isRenamed: false,
    isNewFile: false,
    isDeletedFile: false,
    isBinary: false,
    metaHeaders: [],
    hunks: [],
    additions: 0,
    deletions: 0,
  };

  if (!rawDiff || !rawDiff.trim()) {
    return result;
  }

  const normalized = rawDiff.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rawLines = normalized.endsWith("\n")
    ? normalized.slice(0, -1).split("\n")
    : normalized.split("\n");

  let currentHunk: ParsedDiffHunk | null = null;
  let oldCursor = 0;
  let newCursor = 0;

  for (const line of rawLines) {
    const hunkMatch = line.match(HUNK_HEADER_RE);
    if (hunkMatch) {
      const oldStart = Number(hunkMatch[1]);
      const oldCount = hunkMatch[2] !== undefined ? Number(hunkMatch[2]) : 1;
      const newStart = Number(hunkMatch[3]);
      const newCount = hunkMatch[4] !== undefined ? Number(hunkMatch[4]) : 1;
      const sectionHint = hunkMatch[5]?.trim() || undefined;

      currentHunk = {
        header: line,
        oldStart,
        oldCount,
        newStart,
        newCount,
        sectionHint,
        lines: [],
      };
      result.hunks.push(currentHunk);
      oldCursor = oldStart;
      newCursor = newStart;
      continue;
    }

    // A new `diff --git` block resets hunk mode (supports multi-file diff previews cleanly)
    if (line.startsWith("diff --git ")) {
      currentHunk = null;
      result.metaHeaders.push(line);
      continue;
    }

    if (!currentHunk) {
      if (line.startsWith("new file mode ")) {
        result.isNewFile = true;
        result.metaHeaders.push(line);
      } else if (line.startsWith("deleted file mode ")) {
        result.isDeletedFile = true;
        result.metaHeaders.push(line);
      } else if (line.startsWith("rename from ")) {
        result.isRenamed = true;
        result.oldPath = unquoteGitPath(line.slice("rename from ".length));
        result.metaHeaders.push(line);
      } else if (line.startsWith("rename to ")) {
        result.isRenamed = true;
        result.newPath = unquoteGitPath(line.slice("rename to ".length));
        result.metaHeaders.push(line);
      } else if (
        (line.startsWith("Binary files ") && line.endsWith(" differ")) ||
        line === "GIT binary patch"
      ) {
        result.isBinary = true;
        result.metaHeaders.push(line);
      } else if (line.startsWith("--- ")) {
        const rawOld = line.slice(4);
        if (rawOld.trim() === "/dev/null") {
          result.isNewFile = true;
        } else if (!result.oldPath) {
          result.oldPath = cleanDiffHeaderPath(rawOld, "a/");
        }
        result.metaHeaders.push(line);
      } else if (line.startsWith("+++ ")) {
        const rawNew = line.slice(4);
        if (rawNew.trim() === "/dev/null") {
          result.isDeletedFile = true;
        } else if (!result.newPath) {
          result.newPath = cleanDiffHeaderPath(rawNew, "b/");
        }
        result.metaHeaders.push(line);
      } else if (line.trim().length > 0) {
        result.metaHeaders.push(line);
      }
      continue;
    }

    // Inside a hunk
    if (line.startsWith("+")) {
      currentHunk.lines.push({
        type: "add",
        newLine: newCursor++,
        content: line.slice(1),
      });
      result.additions += 1;
    } else if (line.startsWith("-")) {
      currentHunk.lines.push({
        type: "del",
        oldLine: oldCursor++,
        content: line.slice(1),
      });
      result.deletions += 1;
    } else if (line.startsWith(" ")) {
      currentHunk.lines.push({
        type: "ctx",
        oldLine: oldCursor++,
        newLine: newCursor++,
        content: line.slice(1),
      });
    } else if (line.startsWith("\\")) {
      currentHunk.lines.push({
        type: "meta",
        content: line,
      });
    } else if (line === "") {
      // Tolerate blank context lines whose leading space was stripped
      currentHunk.lines.push({
        type: "ctx",
        oldLine: oldCursor++,
        newLine: newCursor++,
        content: "",
      });
    } else {
      currentHunk.lines.push({
        type: "meta",
        content: line,
      });
    }
  }

  return result;
}

/**
 * Pure O(N) literal case-insensitive substring search across parsed unified diff hunks.
 * Never constructs `new RegExp(rawQuery)` so special characters (`(`, `[`, `*`, `\`, etc.)
 * never throw or backtrack. Caps stored matches at `maxMatches` (`300` by default)
 * while tracking exact `totalMatches` and `truncated: totalMatches > cap`.
 */
export function findInUnifiedDiff(
  hunks: DiffHunk[],
  rawQuery: string,
  maxMatches = 300,
): { matches: InDiffMatch[]; totalMatches: number; truncated: boolean } {
  if (!rawQuery || rawQuery.length === 0 || !Array.isArray(hunks) || hunks.length === 0) {
    return { matches: [], totalMatches: 0, truncated: false };
  }

  const needle = rawQuery.toLowerCase();
  const needleLen = needle.length;
  if (needleLen === 0) {
    return { matches: [], totalMatches: 0, truncated: false };
  }

  const step = Math.max(1, needleLen);
  const cap = Math.max(0, Math.floor(maxMatches));
  const matches: InDiffMatch[] = [];
  let totalMatches = 0;

  for (let hIdx = 0; hIdx < hunks.length; hIdx++) {
    const lines = hunks[hIdx]?.lines;
    if (!lines || lines.length === 0) continue;

    for (let lIdx = 0; lIdx < lines.length; lIdx++) {
      const content = lines[lIdx]?.content;
      if (!content || content.length < needleLen) continue;

      const lowerContent = content.toLowerCase();
      let fromIdx = 0;
      let idx = lowerContent.indexOf(needle, fromIdx);
      while (idx !== -1) {
        totalMatches += 1;
        if (matches.length < cap) {
          matches.push({
            hunkIndex: hIdx,
            lineIndex: lIdx,
            colStart: idx,
            colEnd: idx + needleLen,
          });
        }
        fromIdx = idx + step;
        idx = lowerContent.indexOf(needle, fromIdx);
      }
    }
  }

  return {
    matches,
    totalMatches,
    truncated: totalMatches > cap,
  };
}

/**
 * Builds a safe downloadable `.diff` patch filename from `filePath` and optional `commitSha`.
 * Strips directory slashes, replaces unsafe characters `[^A-Za-z0-9._-]` with `-` (fallback `"changes"`),
 * and prefixes the first 7 hex chars of `commitSha` when provided (e.g. `"7bf0617-App.tsx.diff"`).
 */
export function buildDiffPatchFilename(filePath: string, commitSha?: string): string {
  const cleanedPath = (filePath ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const rawBase = cleanedPath.includes("/")
    ? cleanedPath.slice(cleanedPath.lastIndexOf("/") + 1)
    : cleanedPath;
  const sanitizedBase = rawBase
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  const safeBase =
    !sanitizedBase || /^\.+$/.test(sanitizedBase) ? "changes" : sanitizedBase;

  const trimmedSha = (commitSha ?? "").trim();
  let shortSha = "";
  if (trimmedSha) {
    if (/^[0-9a-fA-F]+$/.test(trimmedSha)) {
      shortSha = trimmedSha.slice(0, 7).toLowerCase();
    } else {
      const hexRun = /[0-9a-fA-F]{7,}/.exec(trimmedSha);
      shortSha = hexRun
        ? hexRun[0].slice(0, 7).toLowerCase()
        : trimmedSha
            .replace(/[^A-Za-z0-9._-]/g, "")
            .replace(/^-+|-+$/g, "")
            .slice(0, 7)
            .toLowerCase();
    }
  }

  return shortSha ? `${shortSha}-${safeBase}.diff` : `${safeBase}.diff`;
}
