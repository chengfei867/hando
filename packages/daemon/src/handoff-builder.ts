import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type { HarnessRegistry } from "@hando/adapters";
import {
  HANDOFF_SCHEMA_VERSION,
  renderHandoffMarkdown,
  type GitChangedFile,
  type GitFileStatusCode,
  type HandoffContextStrategy,
  type HandoffLocale,
  type HandoffPacket,
  type HarnessId,
  type PlanStepItem,
  type TaskWorkspace,
  type UnifiedEvent,
} from "@hando/protocol";
import { reparseExternalSession } from "./session-importer.js";
import type { StateStore } from "./store.js";

const execFileAsync = promisify(execFile);

export interface GitWorkspaceSnapshot {
  repoPath: string;
  branch?: string;
  headCommit?: string;
  changedFiles: string[];
  changedFileDetails: GitChangedFile[];
  diffStat?: string;
  diffPreview?: string;
}

export interface BuildHandoffInput {
  packetId?: string;
  taskId: string;
  fromHarnessId: HarnessId;
  toHarnessId: HarnessId;
  sourceSessionId?: string;
  repoPath: string;
  worktreePath?: string;
  goal: string;
  summary?: string;
  strategy?: HandoffContextStrategy;
  historyFilePath?: string;
  historyTurnCount?: number;
  sourceSummaryMarkdown?: string;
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

export interface CleanedHistoryExport {
  filePath?: string;
  turnCount: number;
  charCount: number;
}

export interface SourceSummaryResult {
  ok: boolean;
  summaryMarkdown?: string;
  model?: string;
  durationMs: number;
  usedNativeSession: boolean;
  error?: string;
  suggestTargetDigest?: boolean;
}

async function runGit(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", args, { cwd, timeout: 3000 });
    return stdout.trim();
  } catch {
    return undefined;
  }
}

async function runGitExact(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: 6000,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return undefined;
  }
}

function unquotePorcelainPath(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s) as string;
    } catch {
      return s
        .slice(1, -1)
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\")
        .replace(/\\t/g, "\t")
        .replace(/\\n/g, "\n");
    }
  }
  return s;
}

function splitRenameArrow(rest: string): { oldPath: string; newPath: string } | null {
  if (rest.startsWith('"')) {
    let i = 1;
    while (i < rest.length) {
      if (rest[i] === "\\") {
        i += 2;
        continue;
      }
      if (rest[i] === '"') {
        const afterQuote = rest.slice(i + 1);
        if (afterQuote.startsWith(" -> ")) {
          return {
            oldPath: unquotePorcelainPath(rest.slice(0, i + 1)),
            newPath: unquotePorcelainPath(afterQuote.slice(4)),
          };
        }
        break;
      }
      i++;
    }
  }
  const arrowIdx = rest.indexOf(" -> ");
  if (arrowIdx === -1) return null;
  return {
    oldPath: unquotePorcelainPath(rest.slice(0, arrowIdx)),
    newPath: unquotePorcelainPath(rest.slice(arrowIdx + 4)),
  };
}

function mapPorcelainStatusCode(x: string, y: string): GitFileStatusCode {
  if (x === "?" && y === "?") return "?";
  if (x === "R" || y === "R") return "R";
  if (y === "D" || x === "D") return "D";
  if (x === "A" || y === "A" || x === "C" || y === "C") return "A";
  return "M";
}

export function parseGitPorcelainStatus(rawOutput: string | undefined): {
  changedFiles: string[];
  changedFileDetails: GitChangedFile[];
} {
  if (!rawOutput) {
    return { changedFiles: [], changedFileDetails: [] };
  }

  const changedFileDetails: GitChangedFile[] = [];
  for (const line of rawOutput.split(/\r?\n/)) {
    if (line.length < 4) continue;
    const x = line[0];
    const y = line[1];
    if (x === "!" && y === "!") continue;

    const rest = line.slice(3);
    const isRenameOrCopy = x === "R" || y === "R" || x === "C" || y === "C";
    let path = "";
    let oldPath: string | undefined;

    if (isRenameOrCopy) {
      const split = splitRenameArrow(rest);
      if (split) {
        oldPath = split.oldPath;
        path = split.newPath;
      } else {
        path = unquotePorcelainPath(rest);
      }
    } else {
      path = unquotePorcelainPath(rest);
    }

    if (!path) continue;
    const status = mapPorcelainStatusCode(x, y);
    const staged = x !== " " && x !== "?";
    changedFileDetails.push({
      path,
      ...(oldPath ? { oldPath } : {}),
      status,
      staged,
    });
  }

  return {
    changedFiles: changedFileDetails.map((d) => d.path),
    changedFileDetails,
  };
}

export function parseGitPorcelainStatusZ(raw: string | undefined): GitChangedFile[] {
  if (!raw) {
    return [];
  }

  const tokens = raw.split("\0");
  const changedFileDetails: GitChangedFile[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) continue;
    const x = entry[0];
    const y = entry[1];
    if (entry[2] !== " ") continue;
    if (x === "!" && y === "!") continue;

    // Never call .trim() on paths so filenames with leading or trailing spaces remain 100% lossless
    const path = entry.slice(3);
    let oldPath: string | undefined;
    if (x === "R" || y === "R" || x === "C" || y === "C") {
      // In `git status --porcelain=v1 -z`, renames/copies emit `XY <newPath>\0<oldPath>\0`
      const nextToken = i + 1 < tokens.length ? tokens[i + 1] : undefined;
      if (nextToken) {
        oldPath = nextToken;
      }
      i += 1;
    }

    if (!path) continue;
    const status = mapPorcelainStatusCode(x, y);
    const staged = x !== " " && x !== "?";
    changedFileDetails.push({
      path,
      ...(oldPath ? { oldPath } : {}),
      status,
      staged,
    });
  }

  return changedFileDetails;
}

export async function inspectGitWorkspace(cwd: string): Promise<GitWorkspaceSnapshot> {
  const [branch, headCommit, headVerified, statusOutput] = await Promise.all([
    runGit(cwd, ["branch", "--show-current"]),
    runGit(cwd, ["rev-parse", "--short", "HEAD"]),
    runGit(cwd, ["rev-parse", "--verify", "HEAD"]),
    runGitExact(cwd, ["-c", "core.quotepath=false", "status", "--porcelain=v1", "-z", "-uall"]),
  ]);

  const hasHead = Boolean(headVerified);
  const diffTargetArgs = hasHead ? ["HEAD"] : [];
  const [diffStat, rawDiff] = await Promise.all([
    runGit(cwd, ["-c", "core.quotepath=false", "diff", ...diffTargetArgs, "--stat"]),
    runGit(cwd, ["-c", "core.quotepath=false", "diff", ...diffTargetArgs, "--no-color"]),
  ]);

  const changedFileDetails = parseGitPorcelainStatusZ(statusOutput);
  const changedFiles = changedFileDetails.map((d) => d.path);

  return {
    repoPath: cwd,
    branch: branch || undefined,
    headCommit: headCommit || undefined,
    changedFiles,
    changedFileDetails,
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
    .filter(
      (e) =>
        (e.type === "user_message" || e.type === "assistant_message") &&
        e.content.trim().length > 0,
    )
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

function formatShortTime(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function clipBlock(text: string, maxChars: number, isZh = true): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  const suffix = isZh
    ? `…（本段过长已截断，原文共 ${clean.length} 字符）`
    : `…(segment truncated at ${maxChars} chars; original ${clean.length} chars)`;
  return `${clean.slice(0, maxChars)}\n\n${suffix}`;
}

function condenseIndexSnippet(text: string, maxLen = 88): string {
  const single = text.replace(/\s+/g, " ").trim();
  if (!single) return "";
  return single.length > maxLen ? `${single.slice(0, maxLen)}…` : single;
}

/**
 * Exports a clean, denoised Markdown archive of the entire source session
 * (all user prompts + assistant conclusions + compact tool-count summaries + top turn index,
 * never dropping early turns) so a receiving Agent can inspect the index and read all turns cleanly.
 */
export function exportCleanedSessionHistory(options: {
  task: TaskWorkspace;
  events: UnifiedEvent[];
  handoffsDir: string;
  locale?: HandoffLocale;
  writeToDisk?: boolean;
  packetId?: string;
}): CleanedHistoryExport {
  const { task, handoffsDir } = options;
  const isZh = (options.locale ?? "zh") === "zh";
  const MAX_SEGMENT_CHARS = 20_000;

  // Prefer full uncapped on-disk transcript when available for imported sessions
  let sourceEvents = options.events;
  if (task.importedFrom?.sourcePath) {
    const fullReparsed = reparseExternalSession(task.importedFrom, task.id, { maxEvents: 0 });
    if (fullReparsed && fullReparsed.events.length >= options.events.length) {
      sourceEvents = fullReparsed.events;
    }
  }

  let latestSteps: PlanStepItem[] | undefined;
  for (const evt of sourceEvents) {
    if (evt.type === "plan_steps" && evt.steps.length > 0) {
      latestSteps = evt.steps;
    }
  }

  const turnSections: string[] = [];
  const turnIndexEntries: Array<{
    turn: number;
    ts: string;
    userSummary: string;
    assistantSummary?: string;
  }> = [];
  let turnIndex = 0;
  let pendingTools: Map<string, number> = new Map();

  const flushToolsBadge = (): string => {
    if (pendingTools.size === 0) return "";
    const summary = Array.from(pendingTools.entries())
      .map(([name, count]) => (count > 1 ? `${name} ×${count}` : name))
      .join(isZh ? "、" : ", ");
    pendingTools = new Map();
    return isZh ? `> 执行工具：${summary}` : `> Tools used: ${summary}`;
  };

  for (const evt of sourceEvents) {
    if (evt.type === "tool_call") {
      pendingTools.set(evt.toolName, (pendingTools.get(evt.toolName) ?? 0) + 1);
      continue;
    }

    if (evt.type === "user_message") {
      const toolNote = flushToolsBadge();
      if (toolNote) {
        turnSections.push(toolNote);
      }
      const cleanBody = evt.content.replace(/\n*\[用户附带了本地图片[^\]]*\]/g, "").trim();
      if (!cleanBody && !evt.attachments?.length) continue;
      turnIndex++;
      const ts = formatShortTime(evt.timestamp);
      const secLines: string[] = [
        isZh
          ? `### [第 ${turnIndex} 轮] 用户${ts ? ` (${ts})` : ""}`
          : `### [Turn ${turnIndex}] User${ts ? ` (${ts})` : ""}`,
      ];
      if (cleanBody) {
        secLines.push(clipBlock(cleanBody, MAX_SEGMENT_CHARS, isZh));
      }
      if (evt.attachments?.length) {
        secLines.push(
          isZh
            ? `> 附带图片：${evt.attachments.map((a) => `\`${a.filePath}\``).join("、")}`
            : `> Attached images: ${evt.attachments.map((a) => `\`${a.filePath}\``).join(", ")}`,
        );
      }
      turnSections.push(secLines.join("\n\n"));
      turnIndexEntries.push({
        turn: turnIndex,
        ts,
        userSummary:
          condenseIndexSnippet(cleanBody) || (isZh ? "[图片消息]" : "[Image attachment]"),
      });
      continue;
    }

    if (evt.type === "assistant_message" && evt.content.trim()) {
      const toolNote = flushToolsBadge();
      const ts = formatShortTime(evt.timestamp);
      if (turnIndex === 0) {
        turnIndex = 1;
        turnIndexEntries.push({
          turn: 1,
          ts,
          userSummary: isZh ? "（导入初始回复）" : "(Initial assistant output)",
        });
      }
      const currentEntry = turnIndexEntries[turnIndexEntries.length - 1];
      if (currentEntry && !currentEntry.assistantSummary) {
        currentEntry.assistantSummary = condenseIndexSnippet(evt.content);
      } else if (currentEntry) {
        currentEntry.assistantSummary = condenseIndexSnippet(evt.content);
      }
      const secLines: string[] = [
        `#### ${evt.harnessId}${evt.model ? ` (${evt.model})` : ""}${ts ? ` · ${ts}` : ""}`,
      ];
      if (toolNote) secLines.push(toolNote);
      secLines.push(clipBlock(evt.content, MAX_SEGMENT_CHARS, isZh));
      turnSections.push(secLines.join("\n\n"));
    }
  }

  if (turnIndex === 0) {
    return {
      filePath: undefined,
      turnCount: 0,
      charCount: 0,
    };
  }

  const tailTools = flushToolsBadge();
  if (tailTools) {
    turnSections.push(tailTools);
  }

  const headerLines: string[] = [
    isZh ? `# 会话完整清洗历史：${task.title}` : `# Cleaned Session History: ${task.title}`,
    "",
    `- **Task ID**: \`${task.id}\``,
    `- **${isZh ? "来源 Harness" : "Source Harness"}**: \`${task.activeHarnessId}\``,
    `- **${isZh ? "工作区路径" : "Workspace"}**: \`${task.worktreePath || task.repoPath}\``,
    `- **${isZh ? "分支" : "Branch"}**: \`${task.branch ?? "main"}\``,
    `- **${isZh ? "总对话轮数" : "Total Turns"}**: ${turnIndex}`,
    `- **${isZh ? "导出时间" : "Exported At"}**: ${new Date().toISOString()}`,
    "",
  ];

  if (task.decisions.length > 0) {
    headerLines.push(
      isZh ? "## 已沉淀决策" : "## Confirmed Decisions",
      ...task.decisions.map((d) => `- ${d}`),
      "",
    );
  }
  if (task.deadEnds.length > 0) {
    headerLines.push(
      isZh ? "## 已排除避坑路线" : "## Dead Ends",
      ...task.deadEnds.map((d) => `- ${d}`),
      "",
    );
  }
  if (latestSteps && latestSteps.length > 0) {
    headerLines.push(
      isZh ? "## 最新任务步骤清单" : "## Latest Plan Steps",
      ...latestSteps.map((s) => `- [${s.status}] ${s.title}`),
      "",
    );
  }

  headerLines.push(
    isZh ? `## 轮次摘要索引（共 ${turnIndex} 轮）` : `## Turn Summary Index (${turnIndex} turns)`,
    ...turnIndexEntries.map((entry) => {
      if (isZh) {
        return `- **第 ${entry.turn} 轮**${entry.ts ? ` (${entry.ts})` : ""}：用户「${entry.userSummary}」${entry.assistantSummary ? ` → 回复「${entry.assistantSummary}」` : ""}`;
      }
      return `- **Turn ${entry.turn}**${entry.ts ? ` (${entry.ts})` : ""}: User "${entry.userSummary}"${entry.assistantSummary ? ` → Reply "${entry.assistantSummary}"` : ""}`;
    }),
    "",
    isZh ? "## 对话时间线（已去噪压缩工具输出）" : "## Conversation Timeline (Denoised)",
    "",
  );

  const headerText = headerLines.join("\n");
  const bodyText = turnSections.join("\n\n---\n\n");
  const finalDoc = `${headerText}${bodyText}\n`;

  const rawId = options.packetId?.trim() || task.id;
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const filePath = join(handoffsDir, `history_${safeId}.md`);

  if (options.writeToDisk !== false) {
    mkdirSync(handoffsDir, { recursive: true });
    writeFileSync(filePath, finalDoc, "utf-8");
  }

  return {
    filePath,
    turnCount: turnIndex,
    charCount: finalDoc.length,
  };
}

function buildSourceSummaryPrompt(options: {
  task: TaskWorkspace;
  toHarnessId: HarnessId;
  handoffNote?: string;
  historyFilePath?: string;
  usedNativeSession: boolean;
  locale: HandoffLocale;
}): string {
  const isZh = options.locale === "zh";
  const readHistoryHint =
    !options.usedNativeSession && options.historyFilePath
      ? isZh
        ? `\n请先只读查看历史记录文件 \`${options.historyFilePath}\` 以还原完整对话上下文。\n`
        : `\nFirst read the cleaned history file \`${options.historyFilePath}\` to recover full context.\n`
      : "";
  const extraGoal = options.handoffNote?.trim()
    ? isZh
      ? `\n用户补充的交接方向：${options.handoffNote.trim()}\n`
      : `\nUser handoff focus: ${options.handoffNote.trim()}\n`
    : "";

  if (isZh) {
    return [
      `你即将把当前任务「${options.task.title}」交接给下一位 AI 编程助手（\`${options.toHarnessId}\`）。`,
      "**严格约束：请保持纯只读，禁止修改任何文件，禁止执行写操作或 git commit/push，仅基于已有上下文直接输出一份高密度 Markdown 交接总结文档。**",
      readHistoryHint,
      extraGoal,
      "请严格按以下结构输出（简洁、高信息密度、带精确文件路径与关键结论，控制在 800~1500 字以内）：",
      "1. **当前阶段与已完成进展**（列清哪些已经做好、哪些已验证通过）",
      "2. **关键代码位置与改动要点**（精确到文件路径、核心函数/接口/配置）",
      "3. **已确认的技术决策与约束**（下一棒必须遵守的设计边界）",
      "4. **已排查的坑 / 排除的错误路线**（避免下一棒重复踩坑）",
      "5. **剩余待办与建议第一步**（明确接下来最该先做什么、跑什么命令验证）",
    ]
      .filter(Boolean)
      .join("\n");
  }

  return [
    `You are handing off task "${options.task.title}" to another AI coding agent (\`${options.toHarnessId}\`).`,
    "**STRICT RULE: Read-only only. Do NOT edit files or run mutating commands. Output ONLY a concise, high-signal Markdown handoff brief.**",
    readHistoryHint,
    extraGoal,
    "Use this exact structure (concise, concrete file paths and key conclusions):",
    "1. **Current Status & Completed Work**",
    "2. **Key Files & Code Pointers**",
    "3. **Confirmed Decisions & Constraints**",
    "4. **Dead Ends / Pitfalls Already Ruled Out**",
    "5. **Remaining Open Items & Recommended First Step**",
  ]
    .filter(Boolean)
    .join("\n");
}

function parseStreamSummaryChunk(
  harnessId: HarnessId,
  line: string,
  state: {
    text: string;
    finalResult: string;
    model?: string;
    error?: string;
  },
): void {
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }

  if (harnessId === "claude-code" || harnessId === "ducc") {
    if (obj.type === "system" && typeof obj.model === "string") {
      state.model = obj.model;
    } else if (obj.type === "stream_event" && obj.event && typeof obj.event === "object") {
      const ev = obj.event as Record<string, unknown>;
      if (ev.type === "content_block_delta" && ev.delta && typeof ev.delta === "object") {
        const delta = ev.delta as Record<string, unknown>;
        if (delta.type === "text_delta" && typeof delta.text === "string") {
          state.text += delta.text;
        }
      }
    } else if (obj.type === "assistant" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as { model?: unknown; content?: Array<Record<string, unknown>> };
      if (typeof msg.model === "string") state.model = msg.model;
      if (!state.text) {
        const joined = (msg.content ?? [])
          .filter((b) => b.type === "text" && typeof b.text === "string")
          .map((b) => b.text as string)
          .join("\n");
        if (joined.trim()) state.finalResult = joined.trim();
      }
    } else if (obj.type === "result") {
      if (obj.is_error === true && typeof obj.result === "string" && obj.result.trim()) {
        state.error = obj.result.trim();
      } else if (typeof obj.result === "string" && obj.result.trim()) {
        state.finalResult = obj.result.trim();
      }
    }
    return;
  }

  if (harnessId === "codex") {
    if (typeof obj.model === "string") state.model = obj.model;
    if (
      (obj.type === "item.completed" || obj.type === "item.updated") &&
      obj.item &&
      typeof obj.item === "object"
    ) {
      const item = obj.item as Record<string, unknown>;
      if (item.type === "agent_message" && typeof item.text === "string" && item.text.trim()) {
        state.finalResult = item.text.trim();
      }
    } else if (obj.type === "turn.failed" && obj.error && typeof obj.error === "object") {
      const msg = (obj.error as { message?: unknown }).message;
      if (typeof msg === "string" && msg.trim()) state.error = msg.trim();
    }
    return;
  }

  if (harnessId === "agy") {
    if (obj.event === "step_update" && obj.step_update && typeof obj.step_update === "object") {
      const su = obj.step_update as Record<string, unknown>;
      if (typeof su.model === "string") state.model = su.model;
      if (typeof su.text_delta === "string" && su.text_delta) {
        state.text += su.text_delta;
      }
    } else if (obj.event === "result" && obj.result && typeof obj.result === "object") {
      const res = obj.result as Record<string, unknown>;
      if (typeof res.response === "string" && res.response.trim()) {
        state.finalResult = res.response.trim();
      }
      if (res.status === "ERROR" && typeof res.error === "string" && res.error.trim()) {
        state.error = res.error.trim();
      }
    }
    return;
  }

  if (harnessId === "opencode") {
    if (obj.type === "text") {
      const part = obj.part as { text?: unknown } | undefined;
      if (typeof part?.text === "string") state.text += part.text;
      else if (typeof obj.text === "string") state.text += obj.text;
    }
  }
}

/**
 * Invokes the Source Agent in traceless read-only mode (`readonly: true, ephemeral: true`)
 * to write a high-fidelity handoff summary document without mutating workspace or polluting session history.
 */
export async function generateSourceAgentSummary(options: {
  task: TaskWorkspace;
  sourceHarnessId: HarnessId;
  toHarnessId: HarnessId;
  handoffNote?: string;
  historyFilePath?: string;
  locale: HandoffLocale;
  registry: HarnessRegistry;
  store: StateStore;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<SourceSummaryResult> {
  const startedAt = Date.now();
  const { task, sourceHarnessId, registry, store } = options;

  if (options.signal?.aborted) {
    return {
      ok: false,
      durationMs: Date.now() - startedAt,
      usedNativeSession: false,
      error: options.locale === "en" ? "Summary generation aborted." : "已取消生成交接总结。",
      suggestTargetDigest: true,
    };
  }

  const adapter = registry.get(sourceHarnessId);
  if (!adapter) {
    return {
      ok: false,
      durationMs: Date.now() - startedAt,
      usedNativeSession: false,
      error: `未找到来源 Harness 适配器：${sourceHarnessId}`,
      suggestTargetDigest: true,
    };
  }

  const detection = await adapter.detect();
  if (!detection.installed) {
    return {
      ok: false,
      durationMs: Date.now() - startedAt,
      usedNativeSession: false,
      error: `本机未检测到 ${adapter.descriptor.displayName}，无法由原 Agent 生成总结。`,
      suggestTargetDigest: true,
    };
  }

  if (
    sourceHarnessId !== "claude-code" &&
    sourceHarnessId !== "ducc" &&
    sourceHarnessId !== "codex" &&
    sourceHarnessId !== "agy"
  ) {
    return {
      ok: false,
      durationMs: Date.now() - startedAt,
      usedNativeSession: false,
      error: `${adapter.descriptor.displayName} 暂不支持无头自动总结，建议切换为「新 Agent 读取完整历史」。`,
      suggestTargetDigest: true,
    };
  }

  const nativeSessionId =
    task.harnessSessions?.[sourceHarnessId] ??
    (task.importedFrom?.harnessId === sourceHarnessId ? task.importedFrom.externalId : undefined);
  // Only resume native sessions on adapters that support traceless/ephemeral resume
  // (--no-session-persistence on Claude Code, --ephemeral on Codex). For agy, run single-shot
  // read-only against the cleaned history file so the user's real transcript.jsonl is never polluted!
  const supportsTracelessResume =
    sourceHarnessId === "claude-code" ||
    sourceHarnessId === "ducc" ||
    sourceHarnessId === "codex";
  const effectiveSessionId = supportsTracelessResume ? nativeSessionId : undefined;
  const usedNativeSession = Boolean(effectiveSessionId);

  const prompt = buildSourceSummaryPrompt({
    task,
    toHarnessId: options.toHarnessId,
    handoffNote: options.handoffNote,
    historyFilePath: options.historyFilePath,
    usedNativeSession,
    locale: options.locale,
  });

  const cwd = task.worktreePath || task.repoPath;
  const additionalDirs = options.historyFilePath ? [dirname(options.historyFilePath)] : undefined;

  const plan = await adapter.buildLaunchPlan({
    cwd,
    prompt,
    model: store.getHarnessModel(sourceHarnessId),
    transport: "stream-json",
    sessionId: effectiveSessionId,
    additionalDirs,
    readonly: true,
    ephemeral: true,
  });

  if (options.signal?.aborted) {
    return {
      ok: false,
      durationMs: Date.now() - startedAt,
      usedNativeSession,
      error: options.locale === "en" ? "Summary generation aborted." : "已取消生成交接总结。",
      suggestTargetDigest: true,
    };
  }

  const commandPath =
    detection.binaryPath && detection.binaryName === plan.command
      ? detection.binaryPath
      : plan.command;

  const timeoutMs = options.timeoutMs ?? 95_000;

  return new Promise<SourceSummaryResult>((resolve) => {
    const proc = spawn(commandPath, plan.args, {
      cwd: plan.cwd,
      env: { ...process.env, ...plan.env, FORCE_COLOR: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const parsedState: { text: string; finalResult: string; model?: string; error?: string } = {
      text: "",
      finalResult: "",
    };
    let stdoutRemainder = "";
    let stderrBuf = "";
    let settled = false;
    let killEscalationTimer: NodeJS.Timeout | undefined;

    const terminateSummaryChild = () => {
      if (proc.exitCode !== null || proc.signalCode !== null) return;
      try {
        proc.kill("SIGTERM");
      } catch {
        // ignore
      }
      if (!killEscalationTimer) {
        killEscalationTimer = setTimeout(() => {
          killEscalationTimer = undefined;
          if (proc.exitCode === null && proc.signalCode === null) {
            try {
              proc.kill("SIGKILL");
            } catch {
              // ignore
            }
          }
        }, 1500);
        killEscalationTimer.unref?.();
      }
    };

    const onAbort = () => {
      terminateSummaryChild();
      finish({
        ok: false,
        durationMs: Date.now() - startedAt,
        usedNativeSession,
        error: options.locale === "en" ? "Summary generation aborted." : "已取消生成交接总结。",
        suggestTargetDigest: true,
      });
    };

    const finish = (result: SourceSummaryResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
      options.signal.addEventListener("abort", onAbort, { once: true });
    }

    const timer = setTimeout(() => {
      terminateSummaryChild();
      finish({
        ok: false,
        durationMs: Date.now() - startedAt,
        usedNativeSession,
        error: `${adapter.descriptor.displayName} 生成交接总结超时（>${Math.round(timeoutMs / 1000)}s），可切换为「新 Agent 读取完整历史」。`,
        suggestTargetDigest: true,
      });
    }, timeoutMs);
    timer.unref?.();

    proc.stdout?.on("data", (buf: Buffer) => {
      stdoutRemainder += buf.toString("utf-8");
      let nl = stdoutRemainder.indexOf("\n");
      while (nl !== -1) {
        const line = stdoutRemainder.slice(0, nl).trim();
        stdoutRemainder = stdoutRemainder.slice(nl + 1);
        if (line) parseStreamSummaryChunk(sourceHarnessId, line, parsedState);
        nl = stdoutRemainder.indexOf("\n");
      }
    });

    proc.stderr?.on("data", (buf: Buffer) => {
      stderrBuf += buf.toString("utf-8");
      if (stderrBuf.length > 16 * 1024) {
        stderrBuf = stderrBuf.slice(-16 * 1024);
      }
    });

    proc.on("error", (err) => {
      if (killEscalationTimer) {
        clearTimeout(killEscalationTimer);
        killEscalationTimer = undefined;
      }
      finish({
        ok: false,
        durationMs: Date.now() - startedAt,
        usedNativeSession,
        error: `${adapter.descriptor.displayName} 启动失败：${err.message}`,
        suggestTargetDigest: true,
      });
    });

    proc.on("close", (code) => {
      if (killEscalationTimer) {
        clearTimeout(killEscalationTimer);
        killEscalationTimer = undefined;
      }
      if (stdoutRemainder.trim()) {
        parseStreamSummaryChunk(sourceHarnessId, stdoutRemainder.trim(), parsedState);
      }

      const summary = (parsedState.finalResult || parsedState.text).trim();
      if (summary) {
        finish({
          ok: true,
          summaryMarkdown: summary,
          model: parsedState.model,
          durationMs: Date.now() - startedAt,
          usedNativeSession,
        });
        return;
      }

      const errMsg =
        parsedState.error ||
        stderrBuf.trim().slice(-400) ||
        `${adapter.descriptor.displayName} 未返回有效总结内容（退出码 ${code}）`;
      finish({
        ok: false,
        durationMs: Date.now() - startedAt,
        usedNativeSession,
        error: errMsg,
        suggestTargetDigest: true,
      });
    });
  });
}

export async function buildHandoffPacket(
  input: BuildHandoffInput,
): Promise<{ packet: HandoffPacket; markdown: string }> {
  const locale = input.locale ?? "zh";
  const cwd = input.worktreePath || input.repoPath;
  const git = await inspectGitWorkspace(cwd);

  const packet: HandoffPacket = {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    id: input.packetId ?? `ho_${randomUUID().slice(0, 8)}`,
    createdAt: new Date().toISOString(),
    strategy: input.strategy,
    historyFilePath: input.historyFilePath,
    historyTurnCount: input.historyTurnCount,
    sourceSummaryMarkdown: input.sourceSummaryMarkdown?.trim() || undefined,
    source: {
      taskId: input.taskId,
      harnessId: input.fromHarnessId,
      sessionId: input.sourceSessionId,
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
