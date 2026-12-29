import { execFile, spawn } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface WorktreeResult {
  worktreePath: string;
  branch: string;
}

function slugify(input: string): string {
  const ascii = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return ascii || "task";
}

async function isGitRepo(cwd: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd,
      timeout: 3000,
    });
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

async function applyBinaryPatch(cwd: string, patchBuffer: Buffer): Promise<boolean> {
  const runApply = (extraArgs: string[]) =>
    new Promise<boolean>((resolveApply) => {
      const child = spawn("git", ["apply", "--whitespace=nowarn", ...extraArgs, "-"], {
        cwd,
        stdio: ["pipe", "ignore", "ignore"],
      });
      child.on("error", () => resolveApply(false));
      child.on("close", (code) => resolveApply(code === 0));
      child.stdin.on("error", () => {});
      child.stdin.end(patchBuffer);
    });

  if (await runApply([])) return true;
  return runApply(["--3way"]);
}

async function syncDirtyWorkspaceToWorktree(sourceCwd: string, worktreePath: string): Promise<void> {
  // 1. Sync tracked staged + unstaged diff relative to HEAD
  try {
    const { stdout: patchBuf } = await execFileAsync("git", ["diff", "--binary", "HEAD"], {
      cwd: sourceCwd,
      encoding: "buffer",
      maxBuffer: 32 * 1024 * 1024,
      timeout: 10000,
    });
    if (patchBuf.length > 0) {
      await applyBinaryPatch(worktreePath, patchBuf);
    }
  } catch {
    // Best-effort diff sync
  }

  // 2. Sync untracked small files (excluding .gitignore & .hando internal data)
  try {
    const { stdout: untrackedBuf } = await execFileAsync(
      "git",
      ["ls-files", "--others", "--exclude-standard", "-z"],
      {
        cwd: sourceCwd,
        encoding: "buffer",
        maxBuffer: 8 * 1024 * 1024,
        timeout: 5000,
      },
    );
    if (untrackedBuf.length === 0) return;

    const MAX_SINGLE_FILE_BYTES = 2 * 1024 * 1024;
    const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
    const MAX_FILES = 200;
    const resolvedWorktree = resolve(worktreePath);
    let copiedFiles = 0;
    let copiedBytes = 0;

    const rawPaths = untrackedBuf.toString("utf-8").split("\0").filter(Boolean);
    for (const relPath of rawPaths) {
      if (copiedFiles >= MAX_FILES || copiedBytes >= MAX_TOTAL_BYTES) break;
      if (relPath === ".hando" || relPath.startsWith(".hando/") || relPath.startsWith(".hando\\")) {
        continue;
      }
      const srcFile = resolve(sourceCwd, relPath);
      const destFile = resolve(resolvedWorktree, relPath);
      const relToWt = relative(resolvedWorktree, destFile);
      if (!relToWt || relToWt.startsWith("..") || isAbsolute(relToWt)) continue;

      try {
        const st = lstatSync(srcFile);
        if (!st.isFile() || st.isSymbolicLink()) continue;
        if (st.size > MAX_SINGLE_FILE_BYTES || copiedBytes + st.size > MAX_TOTAL_BYTES) continue;
        mkdirSync(dirname(destFile), { recursive: true });
        copyFileSync(srcFile, destFile);
        copiedFiles++;
        copiedBytes += st.size;
      } catch {
        // skip unreadable untracked entry
      }
    }
  } catch {
    // Best-effort untracked sync
  }
}

export async function createTaskWorktree(
  baseCwd: string,
  worktreesRoot: string,
  taskId: string,
  title: string,
): Promise<WorktreeResult | null> {
  if (!(await isGitRepo(baseCwd))) {
    return null;
  }

  mkdirSync(worktreesRoot, { recursive: true });
  const shortId = taskId.replace(/^task_/, "").slice(0, 8);
  const branch = `hando/${slugify(title)}-${shortId}`;
  const worktreePath = join(worktreesRoot, taskId);

  if (existsSync(worktreePath)) {
    return { worktreePath, branch };
  }

  await execFileAsync("git", ["worktree", "add", "-b", branch, worktreePath, "HEAD"], {
    cwd: baseCwd,
    timeout: 15000,
  });

  await syncDirtyWorkspaceToWorktree(baseCwd, worktreePath);

  return { worktreePath, branch };
}

export async function removeTaskWorktree(
  repoPath: string,
  worktreePath: string,
  branchHint?: string,
): Promise<void> {
  let detectedBranch = branchHint?.trim() || "";
  if (!detectedBranch && existsSync(worktreePath)) {
    try {
      const { stdout } = await execFileAsync("git", ["branch", "--show-current"], {
        cwd: worktreePath,
        timeout: 3000,
      });
      detectedBranch = stdout.trim();
    } catch {
      // ignore
    }
  }

  if (existsSync(worktreePath)) {
    try {
      await execFileAsync("git", ["worktree", "remove", "--force", worktreePath], {
        cwd: repoPath,
        timeout: 10000,
      });
    } catch {
      if (basename(dirname(resolve(worktreePath))) === "worktrees") {
        try {
          rmSync(worktreePath, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    }
  }

  try {
    await execFileAsync("git", ["worktree", "prune"], {
      cwd: repoPath,
      timeout: 5000,
    });
  } catch {
    // Best-effort prune
  }

  if (detectedBranch && detectedBranch.startsWith("hando/")) {
    try {
      await execFileAsync("git", ["branch", "-D", detectedBranch], {
        cwd: repoPath,
        timeout: 5000,
      });
    } catch {
      // Best-effort temporary branch deletion
    }
  }
}
