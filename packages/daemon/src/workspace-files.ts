import { execFile } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type {
  GitFileStatusCode,
  TaskWorkspace,
  WorkspaceFileContentResponse,
  WorkspaceFileEntry,
} from "@hando/protocol";
import { isTrustedWorkspacePath } from "./git-service.js";
import { parseGitPorcelainStatus } from "./handoff-builder.js";

const execFileAsync = promisify(execFile);

const DEFAULT_LIST_LIMIT = 150;
const MAX_LIST_LIMIT = 1000;
const MAX_FALLBACK_SCAN_FILES = 3000;
const DEFAULT_MAX_FILE_BYTES = 262_144; // 256 KB
const BINARY_PROBE_BYTES = 8 * 1024; // 8 KB
const MAX_LINE_COUNT_SCAN_BYTES = 16 * 1024 * 1024; // 16 MB cap for newline counting

const IGNORED_FALLBACK_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  ".hando",
  "build",
  ".next",
  ".nuxt",
  ".output",
  ".svelte-kit",
  ".turbo",
  ".parcel-cache",
  ".cache",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "target",
  "vendor",
  ".idea",
  ".vscode",
]);

const EXT_TO_LANGUAGE: Record<string, string> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "jsx",
  ".json": "json",
  ".jsonc": "json",
  ".jsonl": "json",
  ".md": "markdown",
  ".mdx": "markdown",
  ".markdown": "markdown",
  ".py": "python",
  ".pyi": "python",
  ".go": "go",
  ".rs": "rust",
  ".css": "css",
  ".scss": "css",
  ".less": "css",
  ".html": "html",
  ".htm": "html",
  ".vue": "vue",
  ".svelte": "svelte",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".toml": "toml",
  ".sh": "shell",
  ".bash": "shell",
  ".zsh": "shell",
  ".fish": "shell",
  ".sql": "sql",
  ".java": "java",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".swift": "swift",
  ".c": "c",
  ".h": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".rb": "ruby",
  ".php": "php",
  ".xml": "xml",
  ".svg": "xml",
  ".graphql": "graphql",
  ".gql": "graphql",
  ".proto": "protobuf",
};

export class WorkspaceFileError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export function inferLanguageFromPath(filePath: string): string {
  const base = basename(filePath);
  const lowerBase = base.toLowerCase();
  if (lowerBase === "dockerfile" || lowerBase.startsWith("dockerfile.")) {
    return "dockerfile";
  }
  if (lowerBase === "makefile" || lowerBase === "gnumakefile") {
    return "makefile";
  }
  if (
    lowerBase === ".gitignore" ||
    lowerBase === ".dockerignore" ||
    lowerBase === ".env" ||
    lowerBase.startsWith(".env.")
  ) {
    return "shell";
  }

  const ext = extname(lowerBase);
  return EXT_TO_LANGUAGE[ext] ?? "plaintext";
}

function isSameOrSubpath(rootPath: string, candidatePath: string): boolean {
  const rel = relative(rootPath, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function runGit(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string }> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: 6000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { ok: true, stdout };
  } catch {
    return { ok: false, stdout: "" };
  }
}

function walkDirectoryFallback(
  rootDir: string,
  currentDir: string,
  out: WorkspaceFileEntry[],
  maxFiles = MAX_FALLBACK_SCAN_FILES,
): void {
  if (out.length >= maxFiles) return;
  let names: string[];
  try {
    names = readdirSync(currentDir);
  } catch {
    return;
  }
  names.sort((a, b) => a.localeCompare(b));

  for (const name of names) {
    if (out.length >= maxFiles) break;
    if (name === ".DS_Store") continue;
    const full = join(currentDir, name);
    let lst;
    try {
      lst = lstatSync(full);
    } catch {
      continue;
    }
    // Never follow symlinks during fallback directory walk
    if (lst.isSymbolicLink()) continue;

    if (lst.isDirectory()) {
      if (IGNORED_FALLBACK_DIRS.has(name)) continue;
      if (name.startsWith(".") && name !== ".github") continue;
      walkDirectoryFallback(rootDir, full, out, maxFiles);
    } else if (lst.isFile()) {
      const rel = relative(rootDir, full).split("\\").join("/");
      if (rel && !rel.startsWith("..")) {
        out.push({ path: rel, size: lst.size });
      }
    }
  }
}

function scoreSubsequenceFuzzy(target: string, query: string): number | null {
  let qi = 0;
  let firstMatch = -1;
  let lastMatch = -1;
  let consecutive = 0;

  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (target[ti] === query[qi]) {
      if (firstMatch === -1) firstMatch = ti;
      if (lastMatch !== -1 && ti === lastMatch + 1) {
        consecutive++;
      }
      lastMatch = ti;
      qi++;
    }
  }

  if (qi < query.length || firstMatch === -1 || lastMatch === -1) {
    return null;
  }

  const span = lastMatch - firstMatch + 1;
  return consecutive * 25 - (span - query.length) * 4 - firstMatch * 2;
}

/**
 * Relevance hierarchy:
 * 1. Exact filename / filename prefix (~30,000 - 40,000)
 * 2. Filename substring contains (~19,000 - 21,000)
 * 3. Full relative path substring contains (~9,000 - 14,000)
 * 4. Character-order subsequence fuzzy match (~500 - 5,500)
 */
export function scoreWorkspaceFileMatch(relPath: string, rawQuery: string): number | null {
  const cleanRaw = rawQuery.trim().replace(/^@+/, "").replace(/^\.\//, "").replace(/\\/g, "/");
  const q = cleanRaw.toLowerCase();
  if (!q) return 0;

  const normalizedPath = relPath.replace(/\\/g, "/");
  const lowerPath = normalizedPath.toLowerCase();
  const base = basename(normalizedPath);
  const lowerBase = base.toLowerCase();

  // Tier 1: Filename exact or exact prefix
  if (lowerBase === q) {
    const exactCaseBonus = base === cleanRaw ? 300 : 0;
    return 40_000 + exactCaseBonus - Math.min(normalizedPath.length, 400);
  }
  if (lowerBase.startsWith(q)) {
    const exactCaseBonus = base.startsWith(cleanRaw) ? 200 : 0;
    return (
      30_000 +
      exactCaseBonus -
      Math.min((lowerBase.length - q.length) * 12, 2000) -
      Math.min(normalizedPath.length, 400)
    );
  }

  // Tier 2: Filename substring contains
  const baseIdx = lowerBase.indexOf(q);
  if (baseIdx > 0) {
    const prevChar = lowerBase[baseIdx - 1];
    const boundaryBonus =
      prevChar === "-" || prevChar === "_" || prevChar === "." || prevChar === " " ? 250 : 0;
    return (
      20_000 +
      boundaryBonus -
      Math.min(baseIdx * 15, 1000) -
      Math.min((lowerBase.length - q.length) * 6, 800) -
      Math.min(normalizedPath.length, 400)
    );
  }

  // Tier 3: Full path substring contains
  const pathIdx = lowerPath.indexOf(q);
  if (pathIdx >= 0) {
    const suffixBonus =
      lowerPath === q ? 3000 : lowerPath.endsWith(`/${q}`) ? 2000 : pathIdx === 0 ? 800 : 0;
    return 10_000 + suffixBonus - Math.min(pathIdx * 5, 1500) - Math.min(normalizedPath.length, 400);
  }

  // Tier 4: Character-order subsequence fuzzy match (prefer basename subsequence over full-path subsequence)
  const baseSubseq = scoreSubsequenceFuzzy(lowerBase, q);
  if (baseSubseq !== null) {
    return Math.max(2500, 4500 + baseSubseq - Math.min(normalizedPath.length, 400));
  }

  const pathSubseq = scoreSubsequenceFuzzy(lowerPath, q);
  if (pathSubseq !== null) {
    return Math.max(100, 2000 + pathSubseq - Math.min(normalizedPath.length, 400));
  }

  return null;
}

export async function listWorkspaceFiles(options: {
  cwd: string;
  query?: string;
  limit?: number;
}): Promise<WorkspaceFileEntry[]> {
  if (!options.cwd || !options.cwd.trim()) {
    throw new WorkspaceFileError(400, "cwd is required");
  }
  const resolvedCwd = resolve(options.cwd.trim());
  if (!existsSync(resolvedCwd)) {
    throw new WorkspaceFileError(404, "Workspace directory not found");
  }
  let cwdStat;
  try {
    cwdStat = statSync(resolvedCwd);
  } catch {
    throw new WorkspaceFileError(404, "Workspace directory not found");
  }
  if (!cwdStat.isDirectory()) {
    throw new WorkspaceFileError(400, "Workspace path is not a directory");
  }

  const rawLimit = options.limit ?? DEFAULT_LIST_LIMIT;
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(MAX_LIST_LIMIT, Math.floor(rawLimit)))
    : DEFAULT_LIST_LIMIT;

  let candidates: WorkspaceFileEntry[] = [];

  const [lsRes, statusRes, prefixRes] = await Promise.all([
    runGit(resolvedCwd, [
      "-c",
      "core.quotepath=false",
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
    ]),
    runGit(resolvedCwd, ["-c", "core.quotepath=false", "status", "--porcelain=v1"]),
    runGit(resolvedCwd, ["rev-parse", "--show-prefix"]),
  ]);

  if (lsRes.ok) {
    const subPrefix = prefixRes.ok ? prefixRes.stdout.trim().replace(/\\/g, "/") : "";
    const statusByRelPath = new Map<string, GitFileStatusCode>();
    const untrackedDirPrefixes: string[] = [];

    if (statusRes.ok && statusRes.stdout.trim()) {
      const { changedFileDetails } = parseGitPorcelainStatus(
        statusRes.stdout.replace(/[\r\n]+$/, ""),
      );
      for (const item of changedFileDetails) {
        let relItemPath = item.path.replace(/\\/g, "/");
        if (subPrefix) {
          if (!relItemPath.startsWith(subPrefix)) continue;
          relItemPath = relItemPath.slice(subPrefix.length);
        }
        if (!relItemPath) continue;
        if (item.status === "?" && relItemPath.endsWith("/")) {
          untrackedDirPrefixes.push(relItemPath);
        } else {
          statusByRelPath.set(relItemPath, item.status);
        }
      }
    }

    const seen = new Set<string>();
    for (const rawLine of lsRes.stdout.split(/\r?\n/)) {
      const p = rawLine.trim().replace(/\\/g, "/");
      if (!p || seen.has(p)) continue;
      seen.add(p);

      let status = statusByRelPath.get(p);
      if (!status && untrackedDirPrefixes.length > 0) {
        if (untrackedDirPrefixes.some((dirPrefix) => p.startsWith(dirPrefix))) {
          status = "?";
        }
      }
      candidates.push(status ? { path: p, status } : { path: p });
    }

    // Include staged deletions or status entries no longer returned by ls-files --cached
    for (const [dirtyPath, dirtyStatus] of statusByRelPath.entries()) {
      if (!seen.has(dirtyPath) && !dirtyPath.endsWith("/")) {
        seen.add(dirtyPath);
        candidates.push({ path: dirtyPath, status: dirtyStatus });
      }
    }
  } else {
    walkDirectoryFallback(resolvedCwd, resolvedCwd, candidates, MAX_FALLBACK_SCAN_FILES);
  }

  const query = options.query?.trim() ?? "";
  let selected: WorkspaceFileEntry[];

  if (!query) {
    candidates.sort((a, b) => a.path.localeCompare(b.path));
    selected = candidates.slice(0, limit);
  } else {
    const scored: Array<{ entry: WorkspaceFileEntry; score: number }> = [];
    for (const entry of candidates) {
      const score = scoreWorkspaceFileMatch(entry.path, query);
      if (score !== null) {
        scored.push({ entry, score });
      }
    }
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.entry.path.localeCompare(b.entry.path);
    });
    selected = scored.slice(0, limit).map((s) => s.entry);
  }

  // Attach file size on the final bounded slice (<= limit) without statting the full repository
  return selected.map((entry) => {
    if (entry.size !== undefined) return entry;
    try {
      const full = resolve(resolvedCwd, entry.path);
      const lst = lstatSync(full);
      if (lst.isFile()) {
        return { ...entry, size: lst.size };
      }
    } catch {
      // deleted or unreadable file
    }
    return entry;
  });
}

function parseRequestedFileTarget(resolvedCwd: string, rawFile: string): string {
  if (typeof rawFile !== "string") {
    throw new WorkspaceFileError(400, "file parameter is required");
  }
  const trimmed = rawFile.trim();
  if (!trimmed || trimmed.includes("\0")) {
    throw new WorkspaceFileError(400, "file parameter must be a non-empty path");
  }

  let cleaned = trimmed;

  if (cleaned.startsWith("file://")) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(cleaned);
    } catch {
      throw new WorkspaceFileError(400, "Malformed file:// URL");
    }
    if (parsedUrl.protocol !== "file:") {
      throw new WorkspaceFileError(400, "Unsupported URL protocol");
    }
    parsedUrl.hash = "";
    parsedUrl.search = "";
    try {
      cleaned = fileURLToPath(parsedUrl);
    } catch {
      try {
        cleaned = decodeURIComponent(parsedUrl.pathname);
      } catch {
        throw new WorkspaceFileError(400, "Invalid file:// URL pathname");
      }
    }
  } else if (cleaned === "~" || cleaned.startsWith("~/")) {
    cleaned = join(homedir(), cleaned.slice(1));
  }

  const resolveCandidate = (p: string): string =>
    isAbsolute(p) ? resolve(p) : resolve(resolvedCwd, p);

  let candidate = resolveCandidate(cleaned);
  if (existsSync(candidate)) {
    return candidate;
  }

  // Strip optional #L10-L20 fragment or :10(:5) line suffix from chat links when literal path does not exist
  const withoutHash = cleaned.replace(/#L?\d+(?:-L?\d+)?$/i, "");
  if (withoutHash !== cleaned) {
    const hashCandidate = resolveCandidate(withoutHash);
    if (existsSync(hashCandidate)) return hashCandidate;
    candidate = hashCandidate;
  }

  const withoutLineCol = withoutHash.replace(/:\d+(?::\d+)?$/, "");
  if (withoutLineCol !== withoutHash && withoutLineCol.trim()) {
    const lineColCandidate = resolveCandidate(withoutLineCol);
    if (existsSync(lineColCandidate)) return lineColCandidate;
  }

  return candidate;
}

function collectTrustedRoots(
  workspaceRoot: string,
  tasks: TaskWorkspace[],
): Array<{ resolved: string; real: string }> {
  const rawSet = new Set<string>();
  if (workspaceRoot?.trim()) rawSet.add(workspaceRoot.trim());
  for (const task of tasks) {
    if (task.repoPath?.trim()) rawSet.add(task.repoPath.trim());
    if (task.worktreePath?.trim()) rawSet.add(task.worktreePath.trim());
  }

  const roots: Array<{ resolved: string; real: string }> = [];
  for (const raw of rawSet) {
    const resolved = resolve(raw);
    let real = resolved;
    if (existsSync(resolved)) {
      try {
        real = realpathSync(resolved);
      } catch {
        real = resolved;
      }
    }
    roots.push({ resolved, real });
  }
  return roots;
}

function isCandidateWithinTrustedRootsLexicallyOrViaAncestor(
  candidatePath: string,
  trustedRoots: Array<{ resolved: string; real: string }>,
): boolean {
  for (const root of trustedRoots) {
    if (isSameOrSubpath(root.resolved, candidatePath) || isSameOrSubpath(root.real, candidatePath)) {
      return true;
    }
  }

  // Handle macOS /var -> /private/var symlinked parent directories for non-existent paths
  let curr = dirname(candidatePath);
  const tailSegments: string[] = [basename(candidatePath)];
  for (let depth = 0; depth < 32; depth++) {
    if (existsSync(curr)) {
      try {
        const realAncestor = realpathSync(curr);
        const projected = resolve(realAncestor, ...tailSegments.reverse());
        return trustedRoots.some(
          (root) => isSameOrSubpath(root.real, projected) || isSameOrSubpath(root.resolved, projected),
        );
      } catch {
        return false;
      }
    }
    const parent = dirname(curr);
    if (parent === curr) break;
    tailSegments.push(basename(curr));
    curr = parent;
  }

  return false;
}

function countFileTotalLines(fd: number, fileSize: number): number {
  if (fileSize === 0) return 0;
  const scanLimit = Math.min(fileSize, MAX_LINE_COUNT_SCAN_BYTES);
  const chunkSize = 64 * 1024;
  const buf = Buffer.allocUnsafe(Math.min(chunkSize, scanLimit));
  let offset = 0;
  let newlines = 0;
  let lastByte = 0x0a;

  while (offset < scanLimit) {
    const toRead = Math.min(buf.length, scanLimit - offset);
    const bytesRead = readSync(fd, buf, 0, toRead, offset);
    if (bytesRead <= 0) break;
    for (let i = 0; i < bytesRead; i++) {
      if (buf[i] === 0x0a) newlines++;
    }
    lastByte = buf[bytesRead - 1];
    offset += bytesRead;
  }

  return newlines + (lastByte !== 0x0a ? 1 : 0);
}

export function readWorkspaceFile(options: {
  cwd: string;
  file: string;
  workspaceRoot: string;
  tasks: TaskWorkspace[];
  maxBytes?: number;
}): WorkspaceFileContentResponse {
  if (!options.cwd || !options.cwd.trim()) {
    throw new WorkspaceFileError(400, "cwd is required");
  }
  const resolvedCwd = resolve(options.cwd.trim());
  if (!isTrustedWorkspacePath(resolvedCwd, options.workspaceRoot, options.tasks)) {
    throw new WorkspaceFileError(403, "Untrusted workspace path");
  }

  const trustedRoots = collectTrustedRoots(options.workspaceRoot, options.tasks);
  const candidatePath = parseRequestedFileTarget(resolvedCwd, options.file);

  // Reject untrusted paths BEFORE checking existence so outside file existence is never leaked
  if (!isCandidateWithinTrustedRootsLexicallyOrViaAncestor(candidatePath, trustedRoots)) {
    throw new WorkspaceFileError(403, "Forbidden: requested file is outside trusted workspace");
  }

  if (!existsSync(candidatePath)) {
    throw new WorkspaceFileError(404, "File not found");
  }

  let realTargetPath: string;
  try {
    realTargetPath = realpathSync(candidatePath);
  } catch {
    throw new WorkspaceFileError(404, "File not found");
  }

  // Enforce realpathSync sandbox against symlink escape (e.g. workspace symlink -> /etc/passwd or ~/.ssh)
  const insideRealRoot =
    isTrustedWorkspacePath(realTargetPath, options.workspaceRoot, options.tasks) &&
    trustedRoots.some((root) => isSameOrSubpath(root.real, realTargetPath));

  if (!insideRealRoot) {
    throw new WorkspaceFileError(
      403,
      "Forbidden: resolved file path escapes trusted workspace boundary",
    );
  }

  let st;
  try {
    st = statSync(realTargetPath);
  } catch {
    throw new WorkspaceFileError(404, "File not found");
  }
  if (!st.isFile()) {
    throw new WorkspaceFileError(400, "Target path must be a regular file");
  }

  const realCwd = existsSync(resolvedCwd) ? realpathSync(resolvedCwd) : resolvedCwd;
  let displayPath: string;
  if (isSameOrSubpath(realCwd, realTargetPath) && realTargetPath !== realCwd) {
    displayPath = relative(realCwd, realTargetPath).split("\\").join("/");
  } else {
    const matchingRoot = trustedRoots.find(
      (root) => isSameOrSubpath(root.real, realTargetPath) && realTargetPath !== root.real,
    );
    displayPath = matchingRoot
      ? relative(matchingRoot.real, realTargetPath).split("\\").join("/")
      : basename(realTargetPath);
  }

  const language = inferLanguageFromPath(realTargetPath);
  const maxBytes =
    typeof options.maxBytes === "number" && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : DEFAULT_MAX_FILE_BYTES;

  if (st.size === 0) {
    return {
      path: displayPath,
      absPath: realTargetPath,
      language,
      totalLines: 0,
      truncated: false,
      isBinary: false,
      content: "",
    };
  }

  let fd: number | undefined;
  try {
    fd = openSync(realTargetPath, "r");

    // 1. Probe first 8KB for NUL byte (\0) to detect binary files
    const probeLen = Math.min(st.size, BINARY_PROBE_BYTES);
    const probeBuf = Buffer.allocUnsafe(probeLen);
    const probedBytes = readSync(fd, probeBuf, 0, probeLen, 0);
    if (probeBuf.subarray(0, probedBytes).includes(0)) {
      return {
        path: displayPath,
        absPath: realTargetPath,
        language,
        totalLines: 0,
        truncated: false,
        isBinary: true,
        content: "",
      };
    }

    // 2. Read up to maxBytes (+1 continuation probe byte) for safe UTF-8 truncation
    const truncated = st.size > maxBytes;
    const readCap = Math.min(st.size, maxBytes + 4);
    const contentBuf = Buffer.allocUnsafe(readCap);
    const contentBytesRead = readSync(fd, contentBuf, 0, readCap, 0);

    let sliceEnd = Math.min(contentBytesRead, maxBytes);
    if (truncated && sliceEnd < contentBytesRead) {
      // If byte at `sliceEnd` is a UTF-8 continuation byte (10xxxxxx), step back to avoid splitting a codepoint
      while (sliceEnd > 0 && (contentBuf[sliceEnd] & 0b1100_0000) === 0b1000_0000) {
        sliceEnd--;
      }
    }

    const content = contentBuf.subarray(0, sliceEnd).toString("utf-8");
    const totalLines = countFileTotalLines(fd, st.size);

    return {
      path: displayPath,
      absPath: realTargetPath,
      language,
      totalLines,
      truncated,
      isBinary: false,
      content,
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
