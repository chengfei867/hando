import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import {
  HANDOFF_SCHEMA_VERSION,
  renderHandoffMarkdown,
  type HandoffPacket,
  type HarnessId,
} from "@hando/protocol";

const execFileAsync = promisify(execFile);

export interface BuildHandoffInput {
  taskId: string;
  fromHarnessId: HarnessId;
  toHarnessId: HarnessId;
  repoPath: string;
  worktreePath?: string;
  goal: string;
  summary: string;
  decisions?: string[];
  deadEnds?: string[];
  blockers?: string[];
  nextSteps?: string[];
  handoffNote?: string;
  browserCdpUrl?: string;
  browserCurrentUrl?: string;
}

async function runGit(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", args, { cwd, timeout: 3000 });
    return stdout.trim();
  } catch {
    return undefined;
  }
}

export async function buildHandoffPacket(
  input: BuildHandoffInput,
): Promise<{ packet: HandoffPacket; markdown: string }> {
  const cwd = input.worktreePath || input.repoPath;
  const [branch, headCommit, statusOutput, diffStat] = await Promise.all([
    runGit(cwd, ["branch", "--show-current"]),
    runGit(cwd, ["rev-parse", "--short", "HEAD"]),
    runGit(cwd, ["status", "--short"]),
    runGit(cwd, ["diff", "--stat"]),
  ]);

  const changedFiles = statusOutput
    ? statusOutput
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => line.slice(2).trim())
    : [];

  const packet: HandoffPacket = {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    id: `ho_${randomUUID().slice(0, 8)}`,
    createdAt: new Date().toISOString(),
    source: {
      taskId: input.taskId,
      harnessId: input.fromHarnessId,
    },
    target: {
      harnessId: input.toHarnessId,
    },
    taskBrief: {
      goal: input.goal,
      summary: input.summary,
      decisions: input.decisions ?? [],
      deadEnds: input.deadEnds ?? [],
    },
    workspaceSnapshot: {
      repoPath: input.repoPath,
      worktreePath: input.worktreePath,
      branch: branch || undefined,
      headCommit: headCommit || undefined,
      changedFiles,
      diffStat: diffStat || undefined,
      keyFiles: changedFiles.slice(0, 8).map((path) => ({ path })),
    },
    openItems: {
      blockers: input.blockers ?? [],
      nextSteps: input.nextSteps ?? [],
      handoffNote: input.handoffNote,
    },
    runtimeHandles: {
      browserCdpUrl: input.browserCdpUrl,
      browserCurrentUrl: input.browserCurrentUrl,
      devServerUrls: ["http://127.0.0.1:4311"],
      mcpServers: ["hando-browser-mcp"],
    },
  };

  return {
    packet,
    markdown: renderHandoffMarkdown(packet),
  };
}
