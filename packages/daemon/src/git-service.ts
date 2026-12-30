import { execFile } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type {
  GitChangedFile,
  GitFileDiffResponse,
  GitFileStatusCode,
  TaskWorkspace,
} from "@hando/protocol";
import { parseGitPorcelainStatusZ } from "./handoff-builder.js";

const execFileAsync = promisify(execFile);
const MAX_DIFF_BYTES = 128 * 1024;
const COMMIT_MAX_DIFF_BYTES = 256 * 1024;
const COMMIT_SHOW_MAX_BUFFER_BYTES = 12 * 1024 * 1024;
const HUGE_UNTRACKED_THRESHOLD_BYTES = 256 * 1024;
const EXACT_LINE_COUNT_LIMIT_BYTES = 2 * 1024 * 1024;
const BINARY_PROBE_BYTES = 8 * 1024;
const COMMIT_SHA_REGEX = /^[0-9a-f]{7,40}$/i;

export type GitCommittedFileStatusCode = "M" | "A" | "D" | "R";

export interface GitCommitLogItem {
  sha: string;
  shortSha: string;
  subject: string;
  authorName: string;
  authoredAt: string;
}

export interface GitCommitLogResponse {
  available: boolean;
  branch?: string;
  commits: GitCommitLogItem[];
}

export interface GitCommitChangedFile {
  path: string;
  oldPath?: string;
  status: GitCommittedFileStatusCode;
}

export interface GitCommitSummaryResponse {
  sha: string;
  shortSha: string;
  subject: string;
  body?: string;
  authorName: string;
  authoredAt: string;
  diffStat: string;
  changedFiles: GitCommitChangedFile[];
}

export interface GitCommitFileDiffResponse {
  sha: string;
  file: string;
  path: string;
  oldPath?: string;
  status: GitCommittedFileStatusCode;
  isBinary: boolean;
  truncated: boolean;
  additions: number;
  deletions: number;
  diff: string;
}

export class GitServiceError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

function isSameOrSubpath(rootPath: string, candidatePath: string): boolean {
  const rel = relative(rootPath, candidatePath);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function isUncOrSchemePath(raw: string): boolean {
  return (
    raw.startsWith("\\\\") ||
    /^[\\/]{2}[^\\/]+/.test(raw) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)
  );
}

export interface TrustedRootEntry {
  resolved?: string;
  lexical?: string;
  real: string;
  lexicalPrefixes?: string[];
}

interface NormalizedTrustedRoot {
  entry: TrustedRootEntry;
  real: string;
  realAliases: string[];
  lexicalPrefixes: string[];
}

export function expandPlatformLexicalAliases(pathValue: string): string[] {
  if (process.platform !== "darwin") return [pathValue];
  const out = new Set<string>([pathValue]);
  if (pathValue === "/private/var" || pathValue.startsWith("/private/var/")) {
    out.add(pathValue.slice("/private".length));
  } else if (pathValue === "/var" || pathValue.startsWith("/var/")) {
    out.add(`/private${pathValue}`);
  }
  if (pathValue === "/private/tmp" || pathValue.startsWith("/private/tmp/")) {
    out.add(pathValue.slice("/private".length));
  } else if (pathValue === "/tmp" || pathValue.startsWith("/tmp/")) {
    out.add(`/private${pathValue}`);
  }
  return Array.from(out);
}

function normalizeTrustedRoots(roots: TrustedRootEntry[]): NormalizedTrustedRoot[] {
  return roots.map((entry) => {
    const baseLexical = entry.resolved ?? entry.lexical ?? entry.real;
    const prefixSet = new Set<string>(
      entry.lexicalPrefixes ?? [
        ...expandPlatformLexicalAliases(baseLexical),
        ...expandPlatformLexicalAliases(entry.real),
      ],
    );
    for (const p of Array.from(prefixSet)) {
      for (const alias of expandPlatformLexicalAliases(p)) {
        prefixSet.add(alias);
      }
    }
    return {
      entry,
      real: entry.real,
      realAliases: expandPlatformLexicalAliases(entry.real),
      lexicalPrefixes: Array.from(prefixSet),
    };
  });
}

export function collectTrustedRoots(
  workspaceRoot: string,
  tasks: TaskWorkspace[],
): Array<Required<Pick<TrustedRootEntry, "resolved" | "real" | "lexicalPrefixes">>> {
  const rawSet = new Set<string>();
  if (workspaceRoot?.trim()) rawSet.add(workspaceRoot.trim());
  for (const task of tasks) {
    if (task.repoPath?.trim()) rawSet.add(task.repoPath.trim());
    if (task.worktreePath?.trim()) rawSet.add(task.worktreePath.trim());
  }

  const roots: Array<Required<Pick<TrustedRootEntry, "resolved" | "real" | "lexicalPrefixes">>> =
    [];
  for (const raw of rawSet) {
    if (raw.includes("\0") || isUncOrSchemePath(raw)) continue;
    const resolved = resolve(raw);
    let real = resolved;
    try {
      real = realpathSync(resolved);
    } catch {
      real = resolved;
    }
    const prefixSet = new Set<string>([
      ...expandPlatformLexicalAliases(resolved),
      ...expandPlatformLexicalAliases(real),
    ]);
    roots.push({
      resolved,
      real,
      lexicalPrefixes: Array.from(prefixSet),
    });
  }
  return roots;
}

export function findMatchingTrustedRoot(
  candidatePath: string,
  trustedRoots: TrustedRootEntry[],
): { root: TrustedRootEntry; matchedPrefix: string; matchedCandidate: string } | null {
  const normalized = normalizeTrustedRoots(trustedRoots);
  for (const candidateAlias of expandPlatformLexicalAliases(candidatePath)) {
    for (const normRoot of normalized) {
      for (const prefix of normRoot.lexicalPrefixes) {
        if (isSameOrSubpath(prefix, candidateAlias)) {
          return {
            root: normRoot.entry,
            matchedPrefix: prefix,
            matchedCandidate: candidateAlias,
          };
        }
      }
    }
  }
  return null;
}

function isInsideAnyRealTrustedRoot(
  candidateRealPath: string,
  normalizedRoots: NormalizedTrustedRoot[],
): boolean {
  for (const candidateAlias of expandPlatformLexicalAliases(candidateRealPath)) {
    for (const root of normalizedRoots) {
      for (const realPrefix of root.realAliases) {
        if (isSameOrSubpath(realPrefix, candidateAlias)) {
          return true;
        }
      }
    }
  }
  return false;
}

function splitPathSegmentsPreservingDots(rawPath: string): string[] {
  const parts = process.platform === "win32" ? rawPath.split(/[\\/]+/) : rawPath.split("/");
  return parts.filter((s) => s.length > 0);
}

/**
 * Segment-by-segment 32-hop `lstatSync` + `readlinkSync` symlink walker.
 * Verifies every existing ancestor AND every intermediate, chained, or dangling symlink
 * stays strictly within `trustedRoots`. Deterministically throws a 403 boundary error on
 * any escape regardless of whether the outside target exists or not (zero 403/400-vs-404 oracle).
 */
export function resolveSafeCandidateInTrustedRoots(
  candidatePath: string,
  trustedRootsInput: TrustedRootEntry[],
  createBoundaryError: (message: string) => Error = (msg) => new GitServiceError(403, msg),
): { exists: true; realPath: string } | { exists: false } {
  if (!candidatePath || candidatePath.includes("\0") || isUncOrSchemePath(candidatePath)) {
    throw createBoundaryError("Forbidden: requested file is outside trusted workspace");
  }

  const normalizedRoots = normalizeTrustedRoots(trustedRootsInput);
  const initialMatch = findMatchingTrustedRoot(candidatePath, trustedRootsInput);
  if (!initialMatch) {
    throw createBoundaryError("Forbidden: requested file is outside trusted workspace");
  }

  let currentReal = initialMatch.root.real;
  try {
    const rootLst = lstatSync(currentReal);
    if (rootLst.isSymbolicLink()) {
      let resolvedRootReal: string;
      try {
        resolvedRootReal = realpathSync(currentReal);
      } catch {
        const rawRootLink = readlinkSync(currentReal);
        if (!rawRootLink || rawRootLink.includes("\0") || isUncOrSchemePath(rawRootLink)) {
          throw createBoundaryError(
            "Forbidden: resolved file path escapes trusted workspace boundary",
          );
        }
        const linkTarget = isAbsolute(rawRootLink)
          ? resolve(rawRootLink)
          : resolve(dirname(currentReal), rawRootLink);
        if (!findMatchingTrustedRoot(linkTarget, trustedRootsInput)) {
          throw createBoundaryError(
            "Forbidden: resolved file path escapes trusted workspace boundary",
          );
        }
        return { exists: false };
      }
      if (!findMatchingTrustedRoot(resolvedRootReal, trustedRootsInput)) {
        throw createBoundaryError(
          "Forbidden: resolved file path escapes trusted workspace boundary",
        );
      }
      currentReal = resolvedRootReal;
    }
  } catch (err) {
    if (typeof (err as { statusCode?: unknown })?.statusCode === "number") throw err;
    return { exists: false };
  }

  const relFromPrefix = relative(initialMatch.matchedPrefix, initialMatch.matchedCandidate);
  if (
    relFromPrefix === ".." ||
    relFromPrefix.startsWith(`..${sep}`) ||
    isAbsolute(relFromPrefix)
  ) {
    throw createBoundaryError("Forbidden: resolved file path escapes trusted workspace boundary");
  }

  const queue: string[] = relFromPrefix
    ? splitPathSegmentsPreservingDots(relFromPrefix)
    : [];
  let symlinkHops = 0;

  while (queue.length > 0) {
    const seg = queue.shift()!;
    if (!seg || seg === ".") continue;

    if (seg === "..") {
      const parentReal = dirname(currentReal);
      if (!isInsideAnyRealTrustedRoot(parentReal, normalizedRoots)) {
        throw createBoundaryError(
          "Forbidden: resolved file path escapes trusted workspace boundary",
        );
      }
      currentReal = parentReal;
      continue;
    }

    const nextPath = join(currentReal, seg);
    if (!isInsideAnyRealTrustedRoot(nextPath, normalizedRoots)) {
      throw createBoundaryError(
        "Forbidden: resolved file path escapes trusted workspace boundary",
      );
    }

    let lst;
    try {
      lst = lstatSync(nextPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        let projected = nextPath;
        for (const remSeg of queue) {
          if (!remSeg || remSeg === ".") continue;
          projected = remSeg === ".." ? dirname(projected) : join(projected, remSeg);
          if (!isInsideAnyRealTrustedRoot(projected, normalizedRoots)) {
            throw createBoundaryError(
              "Forbidden: resolved file path escapes trusted workspace boundary",
            );
          }
        }
        return { exists: false };
      }
      if (code === "ELOOP") {
        throw createBoundaryError(
          "Forbidden: symlink loop detected while resolving workspace path",
        );
      }
      throw createBoundaryError("Forbidden: unable to verify workspace path boundary");
    }

    if (lst.isSymbolicLink()) {
      symlinkHops++;
      if (symlinkHops > 32) {
        throw createBoundaryError(
          "Forbidden: symlink resolution depth exceeded workspace boundary limit",
        );
      }
      let rawLink: string;
      try {
        rawLink = readlinkSync(nextPath);
      } catch {
        throw createBoundaryError(
          "Forbidden: unable to inspect symlink target within workspace",
        );
      }
      if (!rawLink || rawLink.includes("\0") || isUncOrSchemePath(rawLink)) {
        throw createBoundaryError(
          "Forbidden: resolved file path escapes trusted workspace boundary",
        );
      }

      if (isAbsolute(rawLink)) {
        // Preserve `..` segments after any intermediate component so symlinks like
        // `/ws/escape_dir/../secret` walk `escape_dir` before applying `..`
        const rawParts = splitPathSegmentsPreservingDots(rawLink);
        const dotDotIdx = rawParts.indexOf("..");
        const headParts = dotDotIdx === -1 ? rawParts : rawParts.slice(0, dotDotIdx);
        const tailParts = dotDotIdx === -1 ? [] : rawParts.slice(dotDotIdx);
        const headPath = resolve(parse(rawLink).root || sep, ...headParts);
        const linkMatch = findMatchingTrustedRoot(headPath, trustedRootsInput);
        if (!linkMatch) {
          throw createBoundaryError(
            "Forbidden: resolved file path escapes trusted workspace boundary",
          );
        }
        const linkRel = relative(linkMatch.matchedPrefix, linkMatch.matchedCandidate);
        const headSegments = linkRel ? splitPathSegmentsPreservingDots(linkRel) : [];
        currentReal = linkMatch.root.real;
        queue.unshift(...headSegments, ...tailParts);
        continue;
      }

      // Relative symlink from `currentReal` (canonical and symlink-free)
      const rawParts = splitPathSegmentsPreservingDots(rawLink);
      let baseReal = currentReal;
      let idx = 0;
      while (idx < rawParts.length) {
        if (rawParts[idx] === ".") {
          idx++;
        } else if (rawParts[idx] === "..") {
          baseReal = dirname(baseReal);
          idx++;
        } else {
          break;
        }
      }
      const restParts = rawParts.slice(idx);
      const dotDotIdx = restParts.indexOf("..");
      const headParts = dotDotIdx === -1 ? restParts : restParts.slice(0, dotDotIdx);
      const tailParts = dotDotIdx === -1 ? [] : restParts.slice(dotDotIdx);
      const headPath = resolve(baseReal, ...headParts);
      const linkMatch = findMatchingTrustedRoot(headPath, trustedRootsInput);
      if (!linkMatch) {
        throw createBoundaryError(
          "Forbidden: resolved file path escapes trusted workspace boundary",
        );
      }
      const linkRel = relative(linkMatch.matchedPrefix, linkMatch.matchedCandidate);
      const headSegments = linkRel ? splitPathSegmentsPreservingDots(linkRel) : [];
      currentReal = linkMatch.root.real;
      queue.unshift(...headSegments, ...tailParts);
      continue;
    }

    currentReal = nextPath;
  }

  let finalReal: string;
  try {
    finalReal = realpathSync(currentReal);
  } catch {
    return { exists: false };
  }
  if (!isInsideAnyRealTrustedRoot(finalReal, normalizedRoots)) {
    throw createBoundaryError(
      "Forbidden: resolved file path escapes trusted workspace boundary",
    );
  }

  return { exists: true, realPath: finalReal };
}

export function isTrustedWorkspacePath(
  targetPath: string,
  workspaceRoot: string,
  tasks: TaskWorkspace[],
): boolean {
  if (typeof targetPath !== "string" || !targetPath || targetPath.includes("\0")) {
    return false;
  }
  const trimmedTarget = targetPath.trim();
  if (!trimmedTarget || isUncOrSchemePath(targetPath) || isUncOrSchemePath(trimmedTarget)) {
    return false;
  }

  // 1. Build pure lexical trusted prefixes FIRST from workspaceRoot and tasks (zero fs probes on targetPath!)
  const rawRootStrings = new Set<string>();
  if (workspaceRoot?.trim()) rawRootStrings.add(workspaceRoot.trim());
  for (const task of tasks) {
    if (task.repoPath?.trim()) rawRootStrings.add(task.repoPath.trim());
    if (task.worktreePath?.trim()) rawRootStrings.add(task.worktreePath.trim());
  }
  const validRawRoots = Array.from(rawRootStrings).filter(
    (r) => !r.includes("\0") && !isUncOrSchemePath(r),
  );
  if (validRawRoots.length === 0) {
    return false;
  }

  const pureLexicalPrefixes = new Set<string>();
  for (const rawRoot of validRawRoots) {
    for (const alias of expandPlatformLexicalAliases(resolve(rawRoot))) {
      pureLexicalPrefixes.add(alias);
    }
  }

  const resolvedTrimmed = resolve(trimmedTarget);
  const trimmedAliases = expandPlatformLexicalAliases(resolvedTrimmed);
  let lexicallyMatched = trimmedAliases.some((tAlias) =>
    Array.from(pureLexicalPrefixes).some((prefix) => isSameOrSubpath(prefix, tAlias)),
  );

  // Only inspect trusted roots' realpaths if needed (still ZERO filesystem calls on targetPath!)
  let trustedRoots: TrustedRootEntry[] | undefined;
  if (!lexicallyMatched) {
    trustedRoots = collectTrustedRoots(workspaceRoot, tasks);
    lexicallyMatched = findMatchingTrustedRoot(resolvedTrimmed, trustedRoots) !== null;
  }

  // Reject immediately with ZERO existsSync / lstatSync / statSync / realpathSync calls on targetPath
  if (!lexicallyMatched) {
    return false;
  }

  if (!trustedRoots) {
    trustedRoots = collectTrustedRoots(workspaceRoot, tasks);
  }

  const candidates: string[] = [];
  if (
    targetPath !== trimmedTarget &&
    !targetPath.startsWith(" ") &&
    !targetPath.startsWith("\t")
  ) {
    const resolvedRaw = resolve(targetPath);
    if (findMatchingTrustedRoot(resolvedRaw, trustedRoots) !== null) {
      candidates.push(resolvedRaw);
    }
  }
  if (!candidates.includes(resolvedTrimmed)) {
    candidates.push(resolvedTrimmed);
  }

  // 2. Only AFTER lexical containment passes, walk/verify symlinks & realpath against real trusted roots
  for (const candidate of candidates) {
    try {
      const walk = resolveSafeCandidateInTrustedRoots(candidate, trustedRoots);
      if (walk.exists || candidate === resolvedTrimmed) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

function validateSafeRelativeFilePath(cwd: string, rawRelPath: string): {
  resolvedCwd: string;
  resolvedFile: string;
  gitRelPath: string;
} {
  if (typeof rawRelPath !== "string") {
    throw new GitServiceError(400, "file parameter is required");
  }
  const trimmedRelPath = rawRelPath.trim();
  if (!trimmedRelPath || rawRelPath.includes("\0")) {
    throw new GitServiceError(400, "file parameter must be a non-empty relative path");
  }
  if (trimmedRelPath.startsWith("-") || rawRelPath.startsWith("-")) {
    throw new GitServiceError(400, "file path must not start with '-'");
  }
  if (
    isAbsolute(trimmedRelPath) ||
    isAbsolute(rawRelPath) ||
    isUncOrSchemePath(trimmedRelPath) ||
    isUncOrSchemePath(rawRelPath)
  ) {
    throw new GitServiceError(400, "file path must be relative to workspace");
  }

  const resolvedCwd = resolve(cwd);
  const prefixWithSep = resolvedCwd.endsWith(sep) ? resolvedCwd : `${resolvedCwd}${sep}`;

  const assertLexicallyInsideCwd = (candidateRel: string): string => {
    const candidateAbs = resolve(resolvedCwd, candidateRel);
    const relCheck = relative(resolvedCwd, candidateAbs);
    if (
      !candidateAbs.startsWith(prefixWithSep) ||
      !relCheck ||
      relCheck === ".." ||
      relCheck.startsWith(`..${sep}`) ||
      isAbsolute(relCheck)
    ) {
      throw new GitServiceError(400, "Invalid file path outside workspace boundary");
    }
    return candidateAbs;
  };

  assertLexicallyInsideCwd(trimmedRelPath);
  const resolvedFile = assertLexicallyInsideCwd(rawRelPath);
  const relCheck = relative(resolvedCwd, resolvedFile);

  let realCwd = resolvedCwd;
  try {
    if (existsSync(resolvedCwd)) {
      realCwd = realpathSync(resolvedCwd);
    }
  } catch {
    realCwd = resolvedCwd;
  }

  // Segment-by-segment 32-hop symlink verification (eliminates intermediate & chained symlink 400-vs-404 oracle)
  const walk = resolveSafeCandidateInTrustedRoots(
    resolvedFile,
    [{ lexical: resolvedCwd, resolved: resolvedCwd, real: realCwd }],
    () => new GitServiceError(403, "File path escapes workspace boundary"),
  );
  if (walk.exists && walk.realPath === realCwd) {
    throw new GitServiceError(403, "File path escapes workspace boundary");
  }

  const gitRelPath = process.platform === "win32" ? relCheck.split("\\").join("/") : relCheck;
  if (gitRelPath.startsWith("-")) {
    throw new GitServiceError(400, "Normalized file path must not start with '-'");
  }

  return { resolvedCwd, resolvedFile, gitRelPath };
}

function probeFileIsBinary(filePath: string): boolean {
  let fd: number | undefined;
  try {
    if (!existsSync(filePath)) return false;
    const st = statSync(filePath);
    if (!st.isFile() || st.size === 0) return false;
    const toRead = Math.min(st.size, BINARY_PROBE_BYTES);
    fd = openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(toRead);
    const bytesRead = readSync(fd, buf, 0, toRead, 0);
    return buf.subarray(0, bytesRead).includes(0);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

async function runGitCommand(
  cwd: string,
  args: string[],
  options?: { allowExitCode1?: boolean; maxBuffer?: number },
): Promise<{ ok: boolean; stdout: string }> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: 6000,
      maxBuffer: options?.maxBuffer ?? 8 * 1024 * 1024,
    });
    return { ok: true, stdout };
  } catch (err) {
    const e = err as { code?: number | string; stdout?: string | Buffer };
    const out =
      typeof e.stdout === "string"
        ? e.stdout
        : Buffer.isBuffer(e.stdout)
          ? e.stdout.toString("utf-8")
          : "";
    if (options?.allowExitCode1 && e.code === 1) {
      return { ok: true, stdout: out };
    }
    return { ok: false, stdout: out };
  }
}

function countDiffStats(diffText: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  let inHunk = false;

  for (const line of diffText.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }
    if (line.startsWith("@@ ")) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) {
      additions++;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions++;
    }
  }

  return { additions, deletions };
}

function truncateUtf8Diff(rawDiff: string, maxBytes = MAX_DIFF_BYTES): {
  diff: string;
  truncated: boolean;
} {
  const buf = Buffer.from(rawDiff, "utf-8");
  if (buf.length <= maxBytes) {
    return { diff: rawDiff, truncated: false };
  }

  // Avoid cutting in the middle of a multi-byte UTF-8 sequence
  let end = maxBytes;
  while (end > 0 && (buf[end] & 0b1100_0000) === 0b1000_0000) {
    end--;
  }
  const sliced = buf.subarray(0, end).toString("utf-8");
  const lastNewline = sliced.lastIndexOf("\n");
  const cleanSlice = lastNewline > maxBytes * 0.5 ? sliced.slice(0, lastNewline + 1) : sliced;
  return {
    diff: cleanSlice,
    truncated: true,
  };
}

function trimIncompleteUtf8Tail(buf: Buffer, validBytes: number): number {
  if (validBytes <= 0) return 0;
  let start = validBytes - 1;
  while (start >= 0 && validBytes - start <= 4 && (buf[start] & 0b1100_0000) === 0b1000_0000) {
    start--;
  }
  if (start < 0 || validBytes - start > 4) {
    return validBytes;
  }
  const lead = buf[start];
  const expectedLen =
    lead < 0x80
      ? 1
      : (lead & 0b1110_0000) === 0b1100_0000
        ? 2
        : (lead & 0b1111_0000) === 0b1110_0000
          ? 3
          : (lead & 0b1111_1000) === 0b1111_0000
            ? 4
            : 1;
  return validBytes - start < expectedLen ? start : validBytes;
}

function countLinesInBuffer(buf: Buffer, length: number): number {
  let count = 0;
  let pos = 0;
  while (pos < length) {
    const idx = buf.indexOf(0x0a, pos);
    if (idx === -1 || idx >= length) break;
    count++;
    pos = idx + 1;
  }
  return count;
}

function synthesizeHugeAdditionDiff(options: {
  resolvedFile: string;
  fileSize: number;
  gitRelPath: string;
  status: GitFileStatusCode;
  oldPath?: string;
}): GitFileDiffResponse {
  const { resolvedFile, fileSize, gitRelPath, status, oldPath } = options;
  let fd: number | undefined;
  try {
    fd = openSync(resolvedFile, "r");
    const toRead = Math.min(fileSize, MAX_DIFF_BYTES);
    const headBuf = Buffer.allocUnsafe(toRead);
    const bytesRead = readSync(fd, headBuf, 0, toRead, 0);

    let additions = countLinesInBuffer(headBuf, bytesRead);
    let lastByte = bytesRead > 0 ? headBuf[bytesRead - 1] : 0x0a;

    // For moderately large files (<= 2MB), count remaining newline bytes in 64KB chunks without
    // allocating strings; for multi-megabyte files (> 2MB), stop immediately after the 128KB prefix read.
    if (fileSize > bytesRead && fileSize <= EXACT_LINE_COUNT_LIMIT_BYTES) {
      const chunkBuf = Buffer.allocUnsafe(64 * 1024);
      let offset = bytesRead;
      while (offset < fileSize) {
        const want = Math.min(chunkBuf.length, fileSize - offset);
        const got = readSync(fd, chunkBuf, 0, want, offset);
        if (got <= 0) break;
        additions += countLinesInBuffer(chunkBuf, got);
        lastByte = chunkBuf[got - 1];
        offset += got;
      }
      if (fileSize > 0 && lastByte !== 0x0a) {
        additions += 1;
      }
    } else if (bytesRead > 0 && lastByte !== 0x0a) {
      additions += 1;
    }

    const utf8SafeLen = trimIncompleteUtf8Tail(headBuf, bytesRead);
    let prefixText = headBuf.subarray(0, utf8SafeLen).toString("utf-8");
    if (bytesRead < fileSize) {
      const lastNl = prefixText.lastIndexOf("\n");
      if (lastNl > 0) {
        prefixText = prefixText.slice(0, lastNl);
      }
    } else if (prefixText.endsWith("\n")) {
      prefixText = prefixText.slice(0, -1);
    }

    const rawLines = prefixText.length > 0 ? prefixText.split(/\r?\n/) : [];
    const totalAdditions = Math.max(additions, rawLines.length);
    const headerLines = [
      `diff --git a/${gitRelPath} b/${gitRelPath}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${gitRelPath}`,
      `@@ -0,0 +1,${totalAdditions} @@`,
    ];
    const synthesized = `${headerLines.join("\n")}\n${rawLines.map((l) => `+${l}`).join("\n")}\n`;
    const { diff } = truncateUtf8Diff(synthesized, MAX_DIFF_BYTES);

    return {
      path: gitRelPath,
      ...(oldPath ? { oldPath } : {}),
      status,
      isBinary: false,
      truncated: true,
      additions: totalAdditions,
      deletions: 0,
      diff,
    };
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

async function buildWorkingTreeAdditionDiff(options: {
  resolvedCwd: string;
  resolvedFile: string;
  gitRelPath: string;
  status: GitFileStatusCode;
  oldPath?: string;
  contextLines: number;
}): Promise<GitFileDiffResponse> {
  const { resolvedCwd, resolvedFile, gitRelPath, status, oldPath, contextLines } = options;
  const isBinary = probeFileIsBinary(resolvedFile);
  if (isBinary) {
    return {
      path: gitRelPath,
      ...(oldPath ? { oldPath } : {}),
      status,
      isBinary: true,
      truncated: false,
      additions: 0,
      deletions: 0,
      diff: "",
    };
  }

  let st;
  try {
    st = statSync(resolvedFile);
  } catch {
    throw new GitServiceError(404, `File not found: ${gitRelPath}`);
  }

  if (st.size > HUGE_UNTRACKED_THRESHOLD_BYTES) {
    return synthesizeHugeAdditionDiff({
      resolvedFile,
      fileSize: st.size,
      gitRelPath,
      status,
      oldPath,
    });
  }

  const noIndexRes = await runGitCommand(
    resolvedCwd,
    [
      "-c",
      "core.quotepath=false",
      "diff",
      "--no-color",
      "--no-index",
      `-U${contextLines}`,
      "--",
      "/dev/null",
      gitRelPath,
    ],
    { allowExitCode1: true },
  );

  const rawDiff = noIndexRes.stdout;
  const { additions, deletions } = countDiffStats(rawDiff);
  const { diff, truncated } = truncateUtf8Diff(rawDiff);
  return {
    path: gitRelPath,
    ...(oldPath ? { oldPath } : {}),
    status,
    isBinary: false,
    truncated,
    additions,
    deletions,
    diff,
  };
}

async function detectFileStatusInRepo(
  resolvedCwd: string,
  resolvedFile: string,
  gitRelPath: string,
): Promise<{ status: GitFileStatusCode; oldPath?: string }> {
  const statusRes = await runGitCommand(resolvedCwd, [
    "-c",
    "core.quotepath=false",
    "status",
    "--porcelain=v1",
    "-z",
    "-uall",
  ]);
  const changedFileDetails = parseGitPorcelainStatusZ(statusRes.stdout);

  const exact = changedFileDetails.find((item) => item.path === gitRelPath);
  if (exact) {
    return { status: exact.status, oldPath: exact.oldPath };
  }

  // Handle untracked file inside an untracked directory (porcelain reports "?? dir/")
  const untrackedDirMatch = changedFileDetails.find(
    (item) => item.status === "?" && item.path.endsWith("/") && gitRelPath.startsWith(item.path),
  );
  if (untrackedDirMatch) {
    return { status: "?" };
  }

  const trackedCheck = await runGitCommand(resolvedCwd, [
    "ls-files",
    "--error-unmatch",
    "--",
    gitRelPath,
  ]);
  if (!trackedCheck.ok) {
    if (existsSync(resolvedFile)) {
      return { status: "?" };
    }
    throw new GitServiceError(404, `File not found in workspace: ${gitRelPath}`);
  }

  return { status: "M" };
}

export async function inspectGitFileDiff(options: {
  cwd: string;
  file: string;
  contextLines?: number;
}): Promise<GitFileDiffResponse> {
  const { resolvedCwd, resolvedFile, gitRelPath } = validateSafeRelativeFilePath(
    options.cwd,
    options.file,
  );
  const rawContext = options.contextLines ?? 3;
  const contextLines = Number.isFinite(rawContext)
    ? Math.max(0, Math.min(50, Math.floor(rawContext)))
    : 3;

  let isDirectoryOnDisk = false;
  if (existsSync(resolvedFile)) {
    try {
      isDirectoryOnDisk = statSync(resolvedFile).isDirectory();
    } catch {
      isDirectoryOnDisk = false;
    }
  }

  // Handle tracked git submodules / gitlinks or tracked directory entries gracefully without HTTP 400
  if (isDirectoryOnDisk) {
    const trackedDirCheck = await runGitCommand(resolvedCwd, [
      "ls-files",
      "--error-unmatch",
      "--",
      gitRelPath,
    ]);
    if (!trackedDirCheck.ok) {
      throw new GitServiceError(400, "file path must point to a file, not a directory");
    }

    const [statusRes, headCheck] = await Promise.all([
      runGitCommand(resolvedCwd, [
        "-c",
        "core.quotepath=false",
        "status",
        "--porcelain=v1",
        "-z",
        "--",
        gitRelPath,
      ]),
      runGitCommand(resolvedCwd, ["rev-parse", "--verify", "HEAD"]),
    ]);
    const changedFileDetails = parseGitPorcelainStatusZ(statusRes.stdout);
    const dirEntry = changedFileDetails.find(
      (item) => item.path === gitRelPath || item.path.replace(/\/+$/, "") === gitRelPath,
    );
    const dirStatus: GitFileStatusCode = dirEntry?.status ?? "M";
    const diffArgs = headCheck.ok
      ? [
          "-c",
          "core.quotepath=false",
          "diff",
          "--no-color",
          `-U${contextLines}`,
          "HEAD",
          "--",
          gitRelPath,
        ]
      : [
          "-c",
          "core.quotepath=false",
          "diff",
          "--no-color",
          "--cached",
          `-U${contextLines}`,
          "--",
          gitRelPath,
        ];
    const diffRes = await runGitCommand(resolvedCwd, diffArgs);
    const rawDiff = diffRes.stdout;
    const { additions, deletions } = countDiffStats(rawDiff);
    const { diff, truncated } = truncateUtf8Diff(rawDiff);
    return {
      path: gitRelPath,
      status: dirStatus,
      isBinary: false,
      truncated,
      additions,
      deletions,
      diff,
    };
  }

  const { status, oldPath } = await detectFileStatusInRepo(
    resolvedCwd,
    resolvedFile,
    gitRelPath,
  );

  // Untracked new file (?)
  if (status === "?") {
    if (!existsSync(resolvedFile)) {
      throw new GitServiceError(404, `Untracked file not found: ${gitRelPath}`);
    }
    return buildWorkingTreeAdditionDiff({
      resolvedCwd,
      resolvedFile,
      gitRelPath,
      status: "?",
      contextLines,
    });
  }

  // Tracked file (M / A / D / R)
  const fileBinaryOnDisk = probeFileIsBinary(resolvedFile);
  const headCheck = await runGitCommand(resolvedCwd, ["rev-parse", "--verify", "HEAD"]);

  let rawDiff = "";
  let validOldPath: string | undefined;
  if (oldPath) {
    try {
      validOldPath = validateSafeRelativeFilePath(resolvedCwd, oldPath).gitRelPath;
    } catch {
      validOldPath = undefined;
    }
  }

  if (headCheck.ok) {
    const pathspecs =
      status === "R" && validOldPath && validOldPath !== gitRelPath
        ? [validOldPath, gitRelPath]
        : [gitRelPath];
    const diffArgs = [
      "-c",
      "core.quotepath=false",
      "diff",
      "--no-color",
      ...(pathspecs.length > 1 ? ["-M15%"] : []),
      `-U${contextLines}`,
      "HEAD",
      "--",
      ...pathspecs,
    ];
    const res = await runGitCommand(resolvedCwd, diffArgs);
    rawDiff = res.stdout;
  } else {
    // Unborn-HEAD initial repository: diff /dev/null directly against the working-tree file when
    // present so files with both staged and unstaged edits never emit duplicate hunks!
    if (existsSync(resolvedFile)) {
      return buildWorkingTreeAdditionDiff({
        resolvedCwd,
        resolvedFile,
        gitRelPath,
        status,
        oldPath: validOldPath,
        contextLines,
      });
    }
    const cachedRes = await runGitCommand(resolvedCwd, [
      "-c",
      "core.quotepath=false",
      "diff",
      "--no-color",
      "--cached",
      `-U${contextLines}`,
      "--",
      gitRelPath,
    ]);
    rawDiff = cachedRes.stdout;
  }

  const isBinary =
    fileBinaryOnDisk ||
    /^Binary files .+ differ$/m.test(rawDiff) ||
    rawDiff.includes("GIT binary patch");

  if (isBinary) {
    const { diff, truncated } = truncateUtf8Diff(rawDiff);
    return {
      path: gitRelPath,
      ...(validOldPath ? { oldPath: validOldPath } : {}),
      status,
      isBinary: true,
      truncated,
      additions: 0,
      deletions: 0,
      diff,
    };
  }

  const { additions, deletions } = countDiffStats(rawDiff);
  const { diff, truncated } = truncateUtf8Diff(rawDiff);

  return {
    path: gitRelPath,
    ...(validOldPath ? { oldPath: validOldPath } : {}),
    status,
    isBinary: false,
    truncated,
    additions,
    deletions,
    diff,
  };
}

export const getWorkspaceFileDiff = inspectGitFileDiff;

async function runGitBufferCommand(
  cwd: string,
  args: string[],
  maxBuffer = COMMIT_SHOW_MAX_BUFFER_BYTES,
): Promise<{ ok: boolean; stdout: Buffer; overflowed: boolean }> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      encoding: "buffer",
      timeout: 8000,
      maxBuffer,
    });
    return {
      ok: true,
      stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout),
      overflowed: false,
    };
  } catch (err) {
    const e = err as { code?: number | string; stdout?: Buffer | string };
    const buf = Buffer.isBuffer(e.stdout)
      ? e.stdout
      : typeof e.stdout === "string"
        ? Buffer.from(e.stdout, "utf-8")
        : Buffer.alloc(0);
    if (e.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      return { ok: true, stdout: buf, overflowed: true };
    }
    return { ok: false, stdout: buf, overflowed: false };
  }
}

export function parseGitDiffTreeNameStatusZ(raw: string | undefined): GitCommitChangedFile[] {
  if (!raw) {
    return [];
  }

  const tokens = raw.split("\0");
  const changedFiles: GitCommitChangedFile[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const statusToken = tokens[i];
    if (!statusToken) continue;

    const code = statusToken[0];
    if (code === "R" || code === "C") {
      const oldPath = i + 1 < tokens.length ? tokens[i + 1] : "";
      const newPath = i + 2 < tokens.length ? tokens[i + 2] : "";
      i += 2;
      if (!newPath) continue;
      changedFiles.push({
        path: newPath,
        ...(oldPath ? { oldPath } : {}),
        status: code === "R" ? "R" : "A",
      });
      continue;
    }

    const path = i + 1 < tokens.length ? tokens[i + 1] : "";
    i += 1;
    if (!path) continue;

    const status: GitCommittedFileStatusCode =
      code === "A" ? "A" : code === "D" ? "D" : "M";
    changedFiles.push({
      path,
      status,
    });
  }

  return changedFiles;
}

export async function inspectGitCommitLog(
  cwd: string,
  limit = 20,
): Promise<GitCommitLogResponse> {
  const safeLimit =
    typeof limit === "number" && Number.isFinite(limit)
      ? Math.max(1, Math.min(50, Math.floor(limit)))
      : 20;
  const resolvedCwd = resolve(cwd);
  if (!existsSync(resolvedCwd)) {
    return { available: false, commits: [] };
  }

  const [gitDirRes, branchRes, headRes] = await Promise.all([
    runGitCommand(resolvedCwd, ["rev-parse", "--git-dir"]),
    runGitCommand(resolvedCwd, ["branch", "--show-current"]),
    runGitCommand(resolvedCwd, ["rev-parse", "--verify", "HEAD"]),
  ]);

  if (!gitDirRes.ok) {
    return { available: false, commits: [] };
  }

  const branch = branchRes.ok ? branchRes.stdout.trim() || undefined : undefined;
  if (!headRes.ok) {
    return {
      available: true,
      ...(branch ? { branch } : {}),
      commits: [],
    };
  }

  const logRes = await runGitCommand(resolvedCwd, [
    "log",
    "-n",
    String(safeLimit),
    "--format=%H%x1f%h%x1f%s%x1f%an%x1f%aI%x1e",
  ]);
  if (!logRes.ok) {
    return {
      available: true,
      ...(branch ? { branch } : {}),
      commits: [],
    };
  }

  const commits: GitCommitLogItem[] = [];
  for (const rawRecord of logRes.stdout.split("\x1e")) {
    const cleanRecord = rawRecord.replace(/^[\r\n]+|[\r\n]+$/g, "");
    if (!cleanRecord) continue;
    const parts = cleanRecord.split("\x1f");
    if (parts.length < 5) continue;
    const sha = parts[0].trim();
    const shortSha = parts[1].trim();
    const authoredAt = parts[parts.length - 1].trim();
    const authorName = parts[parts.length - 2];
    const subject = parts.slice(2, parts.length - 2).join("\x1f");
    if (!sha) continue;
    commits.push({
      sha,
      shortSha: shortSha || sha.slice(0, 7),
      subject,
      authorName,
      authoredAt,
    });
  }

  return {
    available: true,
    ...(branch ? { branch } : {}),
    commits,
  };
}

async function listCommitChangedFiles(
  resolvedCwd: string,
  sha: string,
): Promise<{ changedFiles: GitCommitChangedFile[]; usedFirstParentFallback: boolean }> {
  const diffTreeRes = await runGitCommand(resolvedCwd, [
    "-c",
    "core.quotepath=false",
    "diff-tree",
    "--relative",
    "--root",
    "--no-commit-id",
    "--name-status",
    "-r",
    "-z",
    "-M",
    sha,
  ]);
  const parsed = parseGitDiffTreeNameStatusZ(diffTreeRes.stdout);
  if (parsed.length > 0) {
    return { changedFiles: parsed, usedFirstParentFallback: false };
  }

  // Fallback for multi-parent merge commits where default `diff-tree` emits empty output
  const mergeShowRes = await runGitCommand(resolvedCwd, [
    "-c",
    "core.quotepath=false",
    "show",
    "-m",
    "--first-parent",
    "--relative",
    "--format=",
    "--name-status",
    "-z",
    "-M",
    sha,
  ]);
  const mergeParsed = parseGitDiffTreeNameStatusZ(mergeShowRes.stdout);
  return {
    changedFiles: mergeParsed,
    usedFirstParentFallback: mergeParsed.length > 0,
  };
}

export async function inspectGitCommitDetail(
  cwd: string,
  sha: string,
  relFile?: undefined | "",
): Promise<GitCommitSummaryResponse>;
export async function inspectGitCommitDetail(
  cwd: string,
  sha: string,
  relFile: string,
): Promise<GitCommitFileDiffResponse>;
export async function inspectGitCommitDetail(
  cwd: string,
  sha: string,
  relFile?: string,
): Promise<GitCommitSummaryResponse | GitCommitFileDiffResponse>;
export async function inspectGitCommitDetail(
  cwd: string,
  sha: string,
  relFile?: string,
): Promise<GitCommitSummaryResponse | GitCommitFileDiffResponse> {
  if (typeof sha !== "string" || !COMMIT_SHA_REGEX.test(sha)) {
    throw new GitServiceError(400, "Invalid commit SHA");
  }

  const hasFile = relFile !== undefined && relFile !== "";
  const validatedFile = hasFile ? validateSafeRelativeFilePath(cwd, relFile) : undefined;
  const resolvedCwd = validatedFile ? validatedFile.resolvedCwd : resolve(cwd);

  if (!existsSync(resolvedCwd)) {
    throw new GitServiceError(404, "Commit not found");
  }

  const typeRes = await runGitCommand(resolvedCwd, ["cat-file", "-t", sha]);
  if (!typeRes.ok || typeRes.stdout.trim() !== "commit") {
    throw new GitServiceError(404, "Commit not found");
  }

  // Mode A: Commit metadata + diffStat + changedFiles summary
  if (!validatedFile) {
    const [metaRes, changedRes] = await Promise.all([
      runGitCommand(resolvedCwd, [
        "show",
        "-s",
        "--format=%H%x1f%h%x1f%s%x1f%b%x1f%an%x1f%aI",
        sha,
      ]),
      listCommitChangedFiles(resolvedCwd, sha),
    ]);

    if (!metaRes.ok) {
      throw new GitServiceError(404, "Commit not found");
    }

    const statArgs = changedRes.usedFirstParentFallback
      ? [
          "-c",
          "core.quotepath=false",
          "show",
          "-m",
          "--first-parent",
          "--relative",
          "--root",
          "--stat",
          "--format=",
          "--no-color",
          sha,
        ]
      : [
          "-c",
          "core.quotepath=false",
          "show",
          "--relative",
          "--root",
          "--stat",
          "--format=",
          "--no-color",
          sha,
        ];
    const statRes = await runGitCommand(resolvedCwd, statArgs);

    const parts = metaRes.stdout.split("\x1f");
    const fullSha = parts[0]?.trim() || sha;
    const shortSha = parts[1]?.trim() || fullSha.slice(0, 7);
    const subject = parts[2] ?? "";
    const rawBody = (parts[3] ?? "").trim();
    const authorName = parts[4] ?? "";
    const authoredAt = (parts[5] ?? "").trim();
    const diffStat = statRes.ok ? statRes.stdout.replace(/[\r\n]+$/, "") : "";

    return {
      sha: fullSha,
      shortSha,
      subject,
      ...(rawBody ? { body: rawBody } : {}),
      authorName,
      authoredAt,
      diffStat,
      changedFiles: changedRes.changedFiles,
    };
  }

  // Mode B: Per-file commit diff
  const { gitRelPath } = validatedFile;
  const [revRes, changedRes] = await Promise.all([
    runGitCommand(resolvedCwd, ["rev-parse", "--verify", `${sha}^{commit}`]),
    listCommitChangedFiles(resolvedCwd, sha),
  ]);
  const fullSha = revRes.ok ? revRes.stdout.trim() || sha : sha;

  const matchedEntry =
    changedRes.changedFiles.find((item) => item.path === gitRelPath) ??
    changedRes.changedFiles.find((item) => item.oldPath === gitRelPath);

  let validOldPath: string | undefined;
  if (matchedEntry?.oldPath) {
    try {
      validOldPath = validateSafeRelativeFilePath(resolvedCwd, matchedEntry.oldPath).gitRelPath;
    } catch {
      validOldPath = undefined;
    }
  }

  const canIncludeOldPathspec =
    matchedEntry?.status === "R" &&
    validOldPath !== undefined &&
    validOldPath !== gitRelPath &&
    !changedRes.changedFiles.some((f) => f !== matchedEntry && f.path === validOldPath);

  const pathspecs = canIncludeOldPathspec ? [validOldPath!, gitRelPath] : [gitRelPath];
  const baseShowArgs = [
    "-c",
    "core.quotepath=false",
    "--literal-pathspecs",
    "show",
    ...(changedRes.usedFirstParentFallback ? ["-m", "--first-parent"] : []),
    "--relative",
    "--format=",
    "--find-renames",
    "--unified=3",
    "--root",
    "--no-color",
    sha,
    "--",
    ...pathspecs,
  ];

  const showRes = await runGitBufferCommand(resolvedCwd, baseShowArgs);
  const rawBuf = showRes.stdout;
  const status: GitCommittedFileStatusCode = matchedEntry?.status ?? "M";

  const probeLen = Math.min(rawBuf.length, BINARY_PROBE_BYTES);
  const hasNullByte = rawBuf.subarray(0, probeLen).includes(0);
  if (hasNullByte) {
    return {
      sha: fullSha,
      file: gitRelPath,
      path: gitRelPath,
      ...(validOldPath ? { oldPath: validOldPath } : {}),
      status,
      isBinary: true,
      truncated: false,
      additions: 0,
      deletions: 0,
      diff: "",
    };
  }

  const exceedsCap = showRes.overflowed || rawBuf.length > COMMIT_MAX_DIFF_BYTES;
  const sliceBytes = exceedsCap
    ? trimIncompleteUtf8Tail(rawBuf, Math.min(rawBuf.length, COMMIT_MAX_DIFF_BYTES))
    : rawBuf.length;
  const diffText = rawBuf.subarray(0, sliceBytes).toString("utf-8");

  const isBinary =
    /^Binary files .+ differ$/m.test(diffText) || diffText.includes("GIT binary patch");

  if (isBinary) {
    return {
      sha: fullSha,
      file: gitRelPath,
      path: gitRelPath,
      ...(validOldPath ? { oldPath: validOldPath } : {}),
      status,
      isBinary: true,
      truncated: exceedsCap,
      additions: 0,
      deletions: 0,
      diff: diffText,
    };
  }

  const { additions, deletions } = countDiffStats(diffText);
  return {
    sha: fullSha,
    file: gitRelPath,
    path: gitRelPath,
    ...(validOldPath ? { oldPath: validOldPath } : {}),
    status,
    isBinary: false,
    truncated: exceedsCap,
    additions,
    deletions,
    diff: diffText,
  };
}
