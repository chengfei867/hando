import { execFile } from "node:child_process";
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readlinkSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type {
  GitFileStatusCode,
  TaskWorkspace,
  WorkspaceFileContentResponse,
  WorkspaceFileEntry,
} from "@hando/protocol";
import { isTrustedWorkspacePath } from "./git-service.js";

const execFileAsync = promisify(execFile);

const DEFAULT_LIST_LIMIT = 150;
const MAX_LIST_LIMIT = 1000;
const MAX_FALLBACK_SCAN_FILES = 3000;
const MAX_FALLBACK_DEPTH = 12;
const MAX_FALLBACK_VISITED_DIRS = 1500;
const MAX_FALLBACK_FILES_PER_DIR_SLICE = 200;
const CANDIDATE_CACHE_TTL_MS = 1500;
const CANDIDATE_CACHE_MAX_WORKSPACES = 32;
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
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function normalizeWorkspaceRelPath(relPath: string): string {
  return process.platform === "win32" ? relPath.replace(/\\/g, "/") : relPath;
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

function mapPorcelainStatusCode(x: string, y: string): GitFileStatusCode {
  if (x === "?" && y === "?") return "?";
  if (x === "R" || y === "R") return "R";
  if (y === "D" || x === "D") return "D";
  if (x === "A" || y === "A" || x === "C" || y === "C") return "A";
  return "M";
}

function parseGitPorcelainStatusZ(
  rawOutput: string,
): Array<{ path: string; status: GitFileStatusCode }> {
  if (!rawOutput) return [];
  const tokens = rawOutput.split("\0");
  const details: Array<{ path: string; status: GitFileStatusCode }> = [];

  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    if (entry[2] !== " ") continue;
    if (x === "!" && y === "!") continue;

    const filePath = entry.slice(3);
    // In `git status --porcelain=v1 -z`, renames/copies emit `XY <new_path>\0<old_path>\0`
    if (x === "R" || y === "R" || x === "C" || y === "C") {
      i += 1;
    }
    if (filePath) {
      details.push({
        path: filePath,
        status: mapPorcelainStatusCode(x, y),
      });
    }
  }

  return details;
}

type BfsQueueItem =
  | { kind: "dir"; dir: string; depth: number }
  | { kind: "files"; entries: WorkspaceFileEntry[] };

function walkDirectoryFallbackBfs(
  rootDir: string,
  out: WorkspaceFileEntry[],
  maxFiles = MAX_FALLBACK_SCAN_FILES,
  maxDepth = MAX_FALLBACK_DEPTH,
  maxVisitedDirs = MAX_FALLBACK_VISITED_DIRS,
): void {
  const queue: BfsQueueItem[] = [{ kind: "dir", dir: rootDir, depth: 0 }];
  let queueHead = 0;
  let visitedDirs = 0;

  while (queueHead < queue.length && out.length < maxFiles) {
    const item = queue[queueHead++];

    if (item.kind === "files") {
      const slice = item.entries.slice(0, MAX_FALLBACK_FILES_PER_DIR_SLICE);
      for (const fileEntry of slice) {
        if (out.length >= maxFiles) break;
        out.push(fileEntry);
      }
      if (out.length < maxFiles && item.entries.length > MAX_FALLBACK_FILES_PER_DIR_SLICE) {
        queue.push({
          kind: "files",
          entries: item.entries.slice(MAX_FALLBACK_FILES_PER_DIR_SLICE),
        });
      }
      continue;
    }

    if (visitedDirs >= maxVisitedDirs) continue;
    visitedDirs++;

    let names: string[];
    try {
      names = readdirSync(item.dir);
    } catch {
      continue;
    }
    names.sort((a, b) => a.localeCompare(b));

    const dirFiles: WorkspaceFileEntry[] = [];

    for (const name of names) {
      if (name === ".DS_Store") continue;
      const full = join(item.dir, name);
      let lst;
      try {
        lst = lstatSync(full);
      } catch {
        continue;
      }
      // Never follow symlinks during fallback directory walk
      if (lst.isSymbolicLink()) continue;

      if (lst.isDirectory()) {
        if (item.depth >= maxDepth) continue;
        if (IGNORED_FALLBACK_DIRS.has(name)) continue;
        if (name.startsWith(".") && name !== ".github") continue;
        queue.push({ kind: "dir", dir: full, depth: item.depth + 1 });
      } else if (lst.isFile()) {
        if (isSameOrSubpath(rootDir, full) && full !== rootDir) {
          const rel = normalizeWorkspaceRelPath(relative(rootDir, full));
          if (rel) {
            dirFiles.push({ path: rel, size: lst.size });
          }
        }
      }
    }

    const immediateCount = Math.min(dirFiles.length, MAX_FALLBACK_FILES_PER_DIR_SLICE);
    for (let i = 0; i < immediateCount && out.length < maxFiles; i++) {
      out.push(dirFiles[i]);
    }
    if (out.length < maxFiles && dirFiles.length > MAX_FALLBACK_FILES_PER_DIR_SLICE) {
      queue.push({
        kind: "files",
        entries: dirFiles.slice(MAX_FALLBACK_FILES_PER_DIR_SLICE),
      });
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

interface CachedWorkspaceCandidates {
  candidates: WorkspaceFileEntry[];
  expiresAt: number;
}

const workspaceCandidatesCache = new Map<string, CachedWorkspaceCandidates>();
const workspaceCandidatesInFlight = new Map<string, Promise<WorkspaceFileEntry[]>>();

export function clearWorkspaceFilesCache(): void {
  workspaceCandidatesCache.clear();
  workspaceCandidatesInFlight.clear();
}

async function scanWorkspaceCandidatesUncached(resolvedCwd: string): Promise<WorkspaceFileEntry[]> {
  const candidates: WorkspaceFileEntry[] = [];

  const [lsRes, statusRes, prefixRes] = await Promise.all([
    runGit(resolvedCwd, [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
    ]),
    runGit(resolvedCwd, ["status", "--porcelain=v1", "-z", "-uall"]),
    runGit(resolvedCwd, ["rev-parse", "--show-prefix"]),
  ]);

  if (lsRes.ok) {
    const subPrefix = prefixRes.ok
      ? normalizeWorkspaceRelPath(prefixRes.stdout.replace(/[\r\n]+$/, ""))
      : "";
    const statusByRelPath = new Map<string, GitFileStatusCode>();
    const untrackedDirPrefixes: string[] = [];

    if (statusRes.ok && statusRes.stdout) {
      const changedFileDetails = parseGitPorcelainStatusZ(statusRes.stdout);
      for (const item of changedFileDetails) {
        let relItemPath = normalizeWorkspaceRelPath(item.path);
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
    for (const rawEntry of lsRes.stdout.split("\0")) {
      if (!rawEntry) continue;
      const p = normalizeWorkspaceRelPath(rawEntry);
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
    walkDirectoryFallbackBfs(resolvedCwd, candidates, MAX_FALLBACK_SCAN_FILES);
  }

  candidates.sort((a, b) => a.path.localeCompare(b.path));
  return candidates;
}

async function getWorkspaceCandidatesCached(resolvedCwd: string): Promise<WorkspaceFileEntry[]> {
  const now = Date.now();
  const cached = workspaceCandidatesCache.get(resolvedCwd);
  if (cached) {
    if (cached.expiresAt > now) {
      workspaceCandidatesCache.delete(resolvedCwd);
      workspaceCandidatesCache.set(resolvedCwd, cached);
      return cached.candidates;
    }
    workspaceCandidatesCache.delete(resolvedCwd);
  }

  const existingFlight = workspaceCandidatesInFlight.get(resolvedCwd);
  if (existingFlight) {
    return existingFlight;
  }

  const flight = scanWorkspaceCandidatesUncached(resolvedCwd)
    .then((candidates) => {
      workspaceCandidatesCache.delete(resolvedCwd);
      workspaceCandidatesCache.set(resolvedCwd, {
        candidates,
        expiresAt: Date.now() + CANDIDATE_CACHE_TTL_MS,
      });
      while (workspaceCandidatesCache.size > CANDIDATE_CACHE_MAX_WORKSPACES) {
        const oldestKey = workspaceCandidatesCache.keys().next().value;
        if (oldestKey === undefined) break;
        workspaceCandidatesCache.delete(oldestKey);
      }
      return candidates;
    })
    .finally(() => {
      if (workspaceCandidatesInFlight.get(resolvedCwd) === flight) {
        workspaceCandidatesInFlight.delete(resolvedCwd);
      }
    });

  workspaceCandidatesInFlight.set(resolvedCwd, flight);
  return flight;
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

  const candidates = await getWorkspaceCandidatesCached(resolvedCwd);

  const query = options.query?.trim() ?? "";
  let selected: WorkspaceFileEntry[];

  if (!query) {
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

interface TrustedRootEntry {
  resolved: string;
  real: string;
  lexicalPrefixes: string[];
}

function buildDarwinLexicalAliases(pathValue: string): string[] {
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

function collectTrustedRoots(
  workspaceRoot: string,
  tasks: TaskWorkspace[],
): TrustedRootEntry[] {
  const rawSet = new Set<string>();
  if (workspaceRoot?.trim()) rawSet.add(workspaceRoot.trim());
  for (const task of tasks) {
    if (task.repoPath?.trim()) rawSet.add(task.repoPath.trim());
    if (task.worktreePath?.trim()) rawSet.add(task.worktreePath.trim());
  }

  const roots: TrustedRootEntry[] = [];
  for (const raw of rawSet) {
    const resolved = resolve(raw);
    let real = resolved;
    try {
      real = realpathSync(resolved);
    } catch {
      real = resolved;
    }
    const prefixSet = new Set<string>([
      ...buildDarwinLexicalAliases(resolved),
      ...buildDarwinLexicalAliases(real),
    ]);
    roots.push({
      resolved,
      real,
      lexicalPrefixes: Array.from(prefixSet),
    });
  }
  return roots;
}

function findMatchingTrustedRoot(
  candidatePath: string,
  trustedRoots: TrustedRootEntry[],
): { root: TrustedRootEntry; matchedPrefix: string } | null {
  for (const root of trustedRoots) {
    for (const prefix of root.lexicalPrefixes) {
      if (isSameOrSubpath(prefix, candidatePath)) {
        return { root, matchedPrefix: prefix };
      }
    }
  }
  return null;
}

function expandLexicalCandidatesForRawTarget(
  resolvedCwd: string,
  rawTarget: string,
): string[] {
  let cleaned = rawTarget;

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
  } else if (
    cleaned === "~" ||
    cleaned.startsWith("~/") ||
    (process.platform === "win32" && cleaned.startsWith("~\\"))
  ) {
    cleaned = join(homedir(), cleaned.slice(1));
  }

  const resolveCandidate = (p: string): string =>
    isAbsolute(p) ? resolve(p) : resolve(resolvedCwd, p);

  const out: string[] = [];
  const pushUnique = (p: string) => {
    if (!out.includes(p)) out.push(p);
  };

  pushUnique(resolveCandidate(cleaned));

  // Pure lexical stripping of optional #L10-L20 fragment or :10(:5) line suffix from chat links
  const withoutHash = cleaned.replace(/#L?\d+(?:-L?\d+)?$/i, "");
  if (withoutHash !== cleaned && withoutHash.length > 0) {
    pushUnique(resolveCandidate(withoutHash));
  }

  const withoutLineCol = withoutHash.replace(/:\d+(?::\d+)?$/, "");
  if (withoutLineCol !== withoutHash && withoutLineCol.trim().length > 0) {
    pushUnique(resolveCandidate(withoutLineCol));
  }

  return out;
}

/**
 * Pure lexical candidate generation: NEVER touches the filesystem (`existsSync` / `statSync`).
 * Returns ordered candidate paths `[literal, withoutHash, withoutLineCol]`.
 */
function parseRequestedFileTarget(
  resolvedCwd: string,
  rawFile: string,
  trustedRoots: TrustedRootEntry[],
): string[] {
  if (typeof rawFile !== "string") {
    throw new WorkspaceFileError(400, "file parameter is required");
  }
  const trimmed = rawFile.trim();
  if (!trimmed || rawFile.includes("\0")) {
    throw new WorkspaceFileError(400, "file parameter must be a non-empty path");
  }

  // Reject POSIX UNC-like network paths (`\\host\share\...`) lexically before any resolution
  if (process.platform !== "win32" && /^\\\\[^\\/]+(?:[\\/]|$)/.test(trimmed)) {
    return [];
  }

  const trimmedCandidates = expandLexicalCandidatesForRawTarget(resolvedCwd, trimmed);

  // Support in-workspace relative filenames that genuinely start or end with spaces,
  // while never allowing whitespace-padded external paths (e.g. " /etc/passwd" or " ../secret")
  // to masquerade as in-workspace paths.
  if (
    rawFile !== trimmed &&
    !trimmed.startsWith("file://") &&
    trimmed !== "~" &&
    !trimmed.startsWith("~/") &&
    !(process.platform === "win32" && trimmed.startsWith("~\\")) &&
    !isAbsolute(trimmed) &&
    !/^\\\\[^\\/]+(?:[\\/]|$)/.test(rawFile) &&
    trimmedCandidates.some((c) => findMatchingTrustedRoot(c, trustedRoots) !== null)
  ) {
    const literalCandidates = expandLexicalCandidatesForRawTarget(resolvedCwd, rawFile);
    const merged: string[] = [];
    for (const c of [...literalCandidates, ...trimmedCandidates]) {
      if (!merged.includes(c)) merged.push(c);
    }
    return merged;
  }

  return trimmedCandidates;
}

/**
 * Walks down from the matching trusted root to `candidatePath`, verifying every existing
 * ancestor AND every symlink (including dangling symlinks whose targets do not exist)
 * stays strictly within `trustedRoots`. Throws 403 Forbidden on any escape regardless of
 * whether the outside target exists or not.
 */
function resolveSafeCandidateInTrustedRoots(
  candidatePath: string,
  trustedRoots: TrustedRootEntry[],
): { exists: true; realPath: string } | { exists: false } {
  const initialMatch = findMatchingTrustedRoot(candidatePath, trustedRoots);
  if (!initialMatch) {
    throw new WorkspaceFileError(403, "Forbidden: requested file is outside trusted workspace");
  }

  let currentReal = initialMatch.root.real;
  try {
    const rootLst = lstatSync(currentReal);
    if (rootLst.isSymbolicLink()) {
      currentReal = realpathSync(currentReal);
      if (!findMatchingTrustedRoot(currentReal, trustedRoots)) {
        throw new WorkspaceFileError(
          403,
          "Forbidden: resolved file path escapes trusted workspace boundary",
        );
      }
    }
  } catch (err) {
    if (err instanceof WorkspaceFileError) throw err;
    return { exists: false };
  }

  const relFromPrefix = relative(initialMatch.matchedPrefix, candidatePath);
  const queue: string[] = relFromPrefix ? relFromPrefix.split(sep).filter(Boolean) : [];
  let symlinkHops = 0;

  while (queue.length > 0) {
    const seg = queue.shift()!;
    if (seg === ".") continue;

    const nextPath = resolve(currentReal, seg);
    if (!trustedRoots.some((r) => isSameOrSubpath(r.real, nextPath))) {
      throw new WorkspaceFileError(
        403,
        "Forbidden: resolved file path escapes trusted workspace boundary",
      );
    }

    let lst;
    try {
      lst = lstatSync(nextPath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        const projected = queue.length > 0 ? resolve(nextPath, ...queue) : nextPath;
        if (!trustedRoots.some((r) => isSameOrSubpath(r.real, projected))) {
          throw new WorkspaceFileError(
            403,
            "Forbidden: resolved file path escapes trusted workspace boundary",
          );
        }
        return { exists: false };
      }
      if (code === "ELOOP") {
        throw new WorkspaceFileError(
          403,
          "Forbidden: symlink loop detected while resolving workspace path",
        );
      }
      throw new WorkspaceFileError(403, "Forbidden: unable to verify workspace path boundary");
    }

    if (lst.isSymbolicLink()) {
      symlinkHops++;
      if (symlinkHops > 32) {
        throw new WorkspaceFileError(
          403,
          "Forbidden: symlink resolution depth exceeded workspace boundary limit",
        );
      }
      let rawLink: string;
      try {
        rawLink = readlinkSync(nextPath);
      } catch {
        throw new WorkspaceFileError(
          403,
          "Forbidden: unable to inspect symlink target within workspace",
        );
      }
      const resolvedLinkTarget = isAbsolute(rawLink)
        ? resolve(rawLink)
        : resolve(dirname(nextPath), rawLink);
      const linkMatch = findMatchingTrustedRoot(resolvedLinkTarget, trustedRoots);
      if (!linkMatch) {
        throw new WorkspaceFileError(
          403,
          "Forbidden: resolved file path escapes trusted workspace boundary",
        );
      }
      const linkRel = relative(linkMatch.matchedPrefix, resolvedLinkTarget);
      const linkSegments = linkRel ? linkRel.split(sep).filter(Boolean) : [];
      currentReal = linkMatch.root.real;
      queue.unshift(...linkSegments);
      continue;
    }

    currentReal = nextPath;
  }

  try {
    lstatSync(currentReal);
  } catch {
    return { exists: false };
  }

  return { exists: true, realPath: currentReal };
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
  const rawCandidates = parseRequestedFileTarget(resolvedCwd, options.file, trustedRoots);

  // 1. Filter candidates FIRST through pure lexical containment inside trustedRoots
  const lexicallyTrustedCandidates = rawCandidates.filter(
    (candidate) => findMatchingTrustedRoot(candidate, trustedRoots) !== null,
  );
  if (lexicallyTrustedCandidates.length === 0) {
    throw new WorkspaceFileError(403, "Forbidden: requested file is outside trusted workspace");
  }

  // 2. Verify ancestor & symlink containment (including dangling symlinks) BEFORE returning 404
  let realTargetPath: string | undefined;
  for (const candidatePath of lexicallyTrustedCandidates) {
    const resolved = resolveSafeCandidateInTrustedRoots(candidatePath, trustedRoots);
    if (resolved.exists) {
      realTargetPath = resolved.realPath;
      break;
    }
  }

  if (!realTargetPath) {
    throw new WorkspaceFileError(404, "File not found");
  }

  // Enforce final realpathSync sandbox against symlink escape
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

  let realCwd = resolvedCwd;
  try {
    realCwd = realpathSync(resolvedCwd);
  } catch {
    realCwd = resolvedCwd;
  }
  let displayPath: string;
  if (isSameOrSubpath(realCwd, realTargetPath) && realTargetPath !== realCwd) {
    displayPath = normalizeWorkspaceRelPath(relative(realCwd, realTargetPath));
  } else {
    const matchingRoot = trustedRoots.find(
      (root) => isSameOrSubpath(root.real, realTargetPath) && realTargetPath !== root.real,
    );
    displayPath = matchingRoot
      ? normalizeWorkspaceRelPath(relative(matchingRoot.real, realTargetPath))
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
      // If byte at `sliceEnd` is a UTF-8 continuation byte (10xxxxxx), step back at most 3 bytes
      // so non-UTF-8 files with long 0x80..0xBF runs never lose thousands of bytes.
      let steppedBack = 0;
      while (sliceEnd > 0 && steppedBack < 3 && (contentBuf[sliceEnd] & 0xc0) === 0x80) {
        sliceEnd--;
        steppedBack++;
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
