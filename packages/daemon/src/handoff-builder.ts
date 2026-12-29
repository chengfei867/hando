import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import {
  HANDOFF_SCHEMA_VERSION,
  renderHandoffMarkdown,
  type HandoffLocale,
  type HandoffPacket,
  type HarnessId,
  type UnifiedEvent,
} from "@hando/protocol";

const execFileAsync = promisify(execFile);

export interface GitWorkspaceSnapshot {
  repoPath: string;
  branch?: string;
  headCommit?: string;
  changedFiles: string[];
  diffStat?: string;
  diffPreview?: string;
}

export interface BuildHandoffInput {
  taskId: string;
  fromHarnessId: HarnessId;
  toHarnessId: HarnessId;
  repoPath: string;
  worktreePath?: string;
  goal: string;
  summary?: string;
  recentEvents?: UnifiedEvent[];
  decisions?: string[];
  deadEnds?: string[];
  blockers?: string[];
  nextSteps?: string[];
  handoffNote?: string;
  browserCdpUrl?: string;
  browserCurrentUrl?: string;
  locale?: HandoffLocale;
}

async function runGit(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", args, { cwd, timeout: 3000 });
    return stdout.trim();
  } catch {
    return undefined;
  }
}

export async function inspectGitWorkspace(cwd: string): Promise<GitWorkspaceSnapshot> {
  const [branch, headCommit, statusOutput, diffStat, rawDiff] = await Promise.all([
    runGit(cwd, ["branch", "--show-current"]),
    runGit(cwd, ["rev-parse", "--short", "HEAD"]),
    runGit(cwd, ["status", "--short"]),
    runGit(cwd, ["diff", "--stat"]),
    runGit(cwd, ["diff", "--no-color"]),
  ]);

  const changedFiles = statusOutput
    ? statusOutput
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => line.slice(2).trim())
    : [];

  return {
    repoPath: cwd,
    branch: branch || undefined,
    headCommit: headCommit || undefined,
    changedFiles,
    diffStat: diffStat || undefined,
    diffPreview: rawDiff ? rawDiff.slice(0, 10000) : undefined,
  };
}

function distillEventsSummary(events: UnifiedEvent[] | undefined, locale: HandoffLocale): string {
  if (!events || events.length === 0) {
    return locale === "zh"
      ? "已汇总当前任务上下文、Git 变更快照及共享浏览器现场，可交由目标 Harness 无缝接管。"
      : "Compiled current workspace context, live git snapshot, and shared browser handles for seamless handoff.";
  }

  const relevant = events
    .filter((e) => e.type === "user_message" || e.type === "assistant_message")
    .slice(-4);

  if (relevant.length === 0) {
    return locale === "zh"
      ? "工作区已初始化并同步实时 Git 快照，可直接交接给下一棒 Harness 继续推进。"
      : "Workspace initialized with live git snapshot and ready for the receiving harness.";
  }

  return relevant
    .map((e) => {
      const role =
        e.type === "user_message"
          ? locale === "zh"
            ? "用户"
            : "User"
          : e.harnessId;
      const body = e.type === "user_message" || e.type === "assistant_message" ? e.content : "";
      const clipped = body.replace(/\s+/g, " ").trim().slice(0, 160);
      return `[${role}] ${clipped}${body.length > 160 ? "…" : ""}`;
    })
    .join(" | ");
}

export async function buildHandoffPacket(
  input: BuildHandoffInput,
): Promise<{ packet: HandoffPacket; markdown: string }> {
  const locale = input.locale ?? "zh";
  const cwd = input.worktreePath || input.repoPath;
  const git = await inspectGitWorkspace(cwd);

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
      summary: input.summary?.trim() || distillEventsSummary(input.recentEvents, locale),
      decisions: input.decisions ?? [],
      deadEnds: input.deadEnds ?? [],
    },
    workspaceSnapshot: {
      repoPath: input.repoPath,
      worktreePath: input.worktreePath,
      branch: git.branch,
      headCommit: git.headCommit,
      changedFiles: git.changedFiles,
      diffStat: git.diffStat,
      keyFiles: git.changedFiles.slice(0, 8).map((path) => ({ path })),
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
      mcpServers: ["hando-browser"],
    },
  };

  return {
    packet,
    markdown: renderHandoffMarkdown(packet, locale),
  };
}
