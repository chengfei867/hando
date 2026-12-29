import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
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

export async function createTaskWorktree(
  repoPath: string,
  worktreesRoot: string,
  taskId: string,
  title: string,
): Promise<WorktreeResult | null> {
  if (!(await isGitRepo(repoPath))) {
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
    cwd: repoPath,
    timeout: 15000,
  });

  return { worktreePath, branch };
}

export async function removeTaskWorktree(repoPath: string, worktreePath: string): Promise<void> {
  if (!existsSync(worktreePath)) return;
  try {
    await execFileAsync("git", ["worktree", "remove", "--force", worktreePath], {
      cwd: repoPath,
      timeout: 10000,
    });
  } catch {
    // Best effort cleanup
  }
}
