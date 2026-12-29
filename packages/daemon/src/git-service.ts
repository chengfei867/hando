import { execFile } from "node:child_process";
import { closeSync, existsSync, lstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type {
  GitChangedFile,
  GitFileDiffResponse,
  GitFileStatusCode,
  TaskWorkspace,
} from "@hando/protocol";
import { parseGitPorcelainStatus } from "./handoff-builder.js";

const execFileAsync = promisify(execFile);
const MAX_DIFF_BYTES = 128 * 1024;
const BINARY_PROBE_BYTES = 8 * 1024;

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
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function isTrustedWorkspacePath(
  targetPath: string,
  workspaceRoot: string,
  tasks: TaskWorkspace[],
): boolean {
  if (!targetPath || !targetPath.trim()) return false;
  const resolvedTarget = resolve(targetPath.trim());
  const targetExists = existsSync(resolvedTarget);
  let realTarget: string | undefined;
  if (targetExists) {
    try {
      realTarget = realpathSync(resolvedTarget);
    } catch {
      return false;
    }
  }

  const rawRoots = new Set<string>([workspaceRoot]);
  for (const task of tasks) {
    if (task.repoPath?.trim()) rawRoots.add(task.repoPath.trim());
    if (task.worktreePath?.trim()) rawRoots.add(task.worktreePath.trim());
  }

  for (const root of rawRoots) {
    const resolvedRoot = resolve(root);
    const rootExists = existsSync(resolvedRoot);
    let realRoot: string | undefined;
    if (rootExists) {
      try {
        realRoot = realpathSync(resolvedRoot);
      } catch {
        realRoot = undefined;
      }
    }

    const lexicalMatch = isSameOrSubpath(resolvedRoot, resolvedTarget);
    const realMatch = Boolean(realRoot && realTarget && isSameOrSubpath(realRoot, realTarget));

    if (!lexicalMatch && !realMatch) {
      continue;
    }
    // If target exists on disk, ensure symlinks do not escape outside realRoot
    if (targetExists) {
      const effectiveRoot = realRoot ?? resolvedRoot;
      if (!realTarget || !isSameOrSubpath(effectiveRoot, realTarget)) {
        continue;
      }
    }
    return true;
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
  const relPath = rawRelPath.trim();
  if (!relPath || relPath.includes("\0")) {
    throw new GitServiceError(400, "file parameter must be a non-empty relative path");
  }
  if (relPath.startsWith("-")) {
    throw new GitServiceError(400, "file path must not start with '-'");
  }
  if (isAbsolute(relPath)) {
    throw new GitServiceError(400, "file path must be relative to workspace");
  }

  const resolvedCwd = resolve(cwd);
  const resolvedFile = resolve(resolvedCwd, relPath);
  const prefixWithSep = resolvedCwd.endsWith(sep) ? resolvedCwd : `${resolvedCwd}${sep}`;
  const relCheck = relative(resolvedCwd, resolvedFile);
  if (
    !resolvedFile.startsWith(prefixWithSep) ||
    !relCheck ||
    relCheck.startsWith("..") ||
    isAbsolute(relCheck)
  ) {
    throw new GitServiceError(400, "Invalid file path outside workspace boundary");
  }

  // Prevent symlink escape when reading file directly from disk
  try {
    if (existsSync(resolvedFile)) {
      const lst = lstatSync(resolvedFile);
      if (lst.isSymbolicLink()) {
        const realCwd = existsSync(resolvedCwd) ? realpathSync(resolvedCwd) : resolvedCwd;
        const realCwdPrefix = realCwd.endsWith(sep) ? realCwd : `${realCwd}${sep}`;
        const realFile = realpathSync(resolvedFile);
        if (!realFile.startsWith(realCwdPrefix)) {
          throw new GitServiceError(400, "Symlink target points outside workspace boundary");
        }
      } else {
        const realCwd = existsSync(resolvedCwd) ? realpathSync(resolvedCwd) : resolvedCwd;
        const realCwdPrefix = realCwd.endsWith(sep) ? realCwd : `${realCwd}${sep}`;
        const realFile = realpathSync(resolvedFile);
        if (!realFile.startsWith(realCwdPrefix)) {
          throw new GitServiceError(400, "Resolved file path escapes workspace boundary");
        }
      }
    }
  } catch (err) {
    if (err instanceof GitServiceError) throw err;
  }

  const gitRelPath = relCheck.split("\\").join("/");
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
  ]);
  const { changedFileDetails } = parseGitPorcelainStatus(
    statusRes.stdout.replace(/[\r\n]+$/, ""),
  );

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

  if (existsSync(resolvedFile)) {
    try {
      if (statSync(resolvedFile).isDirectory()) {
        throw new GitServiceError(400, "file path must point to a file, not a directory");
      }
    } catch (err) {
      if (err instanceof GitServiceError) throw err;
    }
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
    const isBinary = probeFileIsBinary(resolvedFile);
    if (isBinary) {
      return {
        path: gitRelPath,
        status: "?",
        isBinary: true,
        truncated: false,
        additions: 0,
        deletions: 0,
        diff: "",
      };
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
      status: "?",
      isBinary: false,
      truncated,
      additions,
      deletions,
      diff,
    };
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
    const [cachedRes, worktreeRes] = await Promise.all([
      runGitCommand(resolvedCwd, [
        "-c",
        "core.quotepath=false",
        "diff",
        "--no-color",
        "--cached",
        `-U${contextLines}`,
        "--",
        gitRelPath,
      ]),
      runGitCommand(resolvedCwd, [
        "-c",
        "core.quotepath=false",
        "diff",
        "--no-color",
        `-U${contextLines}`,
        "--",
        gitRelPath,
      ]),
    ]);
    rawDiff = [cachedRes.stdout.trimEnd(), worktreeRes.stdout.trimEnd()]
      .filter(Boolean)
      .join("\n");
    if (rawDiff) rawDiff += "\n";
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
