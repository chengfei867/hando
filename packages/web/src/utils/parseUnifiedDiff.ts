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
