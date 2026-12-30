import test from "node:test";
import assert from "node:assert/strict";
import type {
  HarnessQuotaSnapshot,
  SubagentSummary,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";
import {
  FALLBACK_HARNESS_LABELS,
  formatTaskStatus,
  isImeComposing,
  isMacPlatform,
  localizeDelegationPrefix,
  localizeQuickRootLabel,
  localizeQuotaSnapshot,
  localizeSystemNotice,
} from "./i18n.js";
import {
  isFindKeyShortcut,
} from "./utils/keyboardHelpers.js";
import { sanitizeNormalBufferPtyInput } from "./utils/terminalHelpers.js";
import {
  buildDiffPatchFilename,
  findInUnifiedDiff,
  parseUnifiedDiff,
} from "./utils/parseUnifiedDiff.js";
import { groupTimelineEvents } from "./utils/groupTimelineEvents.js";
import {
  buildSessionMarkdown,
  buildSubagentReportMarkdown,
  doesPlanStepsMatchQuery,
  doesTimelineContainEventId,
  doesTurnTraceMatchQuery,
  escapeNestedDetailsClose,
  matchesSearchQuery,
  matchTimelineItems,
  resolveTimelineSearchJump,
  sanitizeMarkdownFilename,
} from "./utils/exportSessionMarkdown.js";
import {
  formatSearchMatchKindLabel,
  parseCrossTaskSearchResponse,
  splitSearchSnippetHighlight,
} from "./utils/crossTaskSearchHelpers.js";
import {
  classifyNoticeRecovery,
  findPrecedingUserPrompt,
  findPrecedingUserTurn,
  getStandaloneTurnFailureText,
} from "./utils/timelineRetryHelpers.js";
import {
  filterSubagents,
  formatSubagentActivity,
  formatSubagentDuration,
  formatSubagentStatus,
  getDefaultInspectSubagent,
  getTaskSessionWatchKey,
  hasActiveSubagent,
  mergeSubagentSummary,
  rebindPromotedSubagentId,
  selectCurrentTurnSubagents,
  shouldWatchTaskSession,
  summarizeSubagents,
} from "./utils/subagentHelpers.js";
import {
  detectSlashToken,
  interpolatePromptTemplate,
} from "./utils/slashHelpers.js";
import {
  allowSafeAndFileUrlTransform,
  applyAtFileMention,
  detectAtFileToken,
  findInFileCodeMatches,
  formatFileCitation,
  formatRelativeWorkspacePath,
  parseExplorerSearchQuery,
  parseFileLinkHref,
  parseGotoLineInput,
  parseInlineCodeFileReference,
  sortWorkspaceTasks,
  splitPathHighlightSegments,
} from "./utils/workspaceFileHelpers.js";
import {
  buildCommitReviewPrompt,
  formatConciseCommitTimestamp,
  normalizeGitCommitDetailResponse,
  normalizeGitCommitFileDiffResponse,
  normalizeGitLogResponse,
  normalizeGitStatusCode,
  parseInlineCommitShaReference,
  setBoundedCacheEntry,
} from "./utils/gitCommitHelpers.js";
import {
  cleanMermaidLabel,
  parseMermaidDiagram,
} from "./utils/mermaidParser.js";
import {
  buildFlowchartLayout,
  buildSequenceLayout,
} from "./utils/mermaidLayout.js";
import {
  buildMermaidSvgFilename,
  serializeStandaloneSvg,
} from "./utils/mermaidExportHelpers.js";
import {
  formatOverviewRelativeTime,
  selectOverviewQuickResumeTasks,
} from "./utils/overviewHelpers.js";

test("i18n: localizeQuotaSnapshot translates buckets, metrics, summaries, and notes accurately", () => {
  assert.equal(localizeQuotaSnapshot(undefined, false), undefined);

  const rawSnap: HarnessQuotaSnapshot = {
    harnessId: "agy",
    status: "ok",
    summary: "周 72% · 每日 85% · 今日 128k tok",
    primaryPercent: 72,
    planLabel: "API / 代理模式",
    buckets: [
      { id: "b_5h", label: "5 小时剩余", remainingPercent: 84 },
      { id: "b_wk", label: "每周剩余", remainingPercent: 72 },
    ],
    metrics: [
      { label: "今日用量", value: "128k", sublabel: "输出 24.5k · 缓存 92k" },
      { label: "近 7 日", value: "1.4M", sublabel: "3 个活跃会话" },
      { label: "最近上下文", value: "64k", sublabel: "1 次模型回复" },
      { label: "主窗口剩余", value: "84%", sublabel: "占比 16%" },
    ],
    note: "未检测到 agy / duagy 可执行文件",
    checkedAt: "2026-12-30T03:00:00.000Z",
  };

  // Chinese mode scrubs internal binary shorthand while preserving Chinese labels
  const zhSnap = localizeQuotaSnapshot(rawSnap, true);
  assert.ok(zhSnap);
  assert.equal(zhSnap.buckets[0].label, "5 小时剩余");
  assert.equal(zhSnap.note, "未检测到 Antigravity CLI 可执行文件");

  // English mode translates all quota fields cleanly
  const enSnap = localizeQuotaSnapshot(rawSnap, false);
  assert.ok(enSnap);
  assert.equal(enSnap.planLabel, "API / Proxy");
  assert.equal(enSnap.summary, "Wk 72% · Daily 85% · Today 128k tok");
  assert.equal(enSnap.buckets[0].label, "5h Remaining");
  assert.equal(enSnap.buckets[1].label, "Weekly Remaining");
  assert.equal(enSnap.metrics[0].label, "Today");
  assert.equal(enSnap.metrics[0].sublabel, "Out 24.5k · Cache 92k");
  assert.equal(enSnap.metrics[1].label, "Last 7 Days");
  assert.equal(enSnap.metrics[1].sublabel, "3 active sessions");
  assert.equal(enSnap.metrics[2].label, "Latest Context");
  assert.equal(enSnap.metrics[2].sublabel, "1 model turn");
  assert.equal(enSnap.metrics[3].sublabel, "16% used");
  assert.equal(enSnap.note, "Antigravity CLI binary was not detected on PATH.");
});

test("i18n: formatTaskStatus and localizeQuickRootLabel support zh and en", () => {
  assert.equal(formatTaskStatus("idle", true), "空闲");
  assert.equal(formatTaskStatus("idle", false), "Idle");
  assert.equal(formatTaskStatus("running", true), "运行中");
  assert.equal(formatTaskStatus("running", false), "Running");
  assert.equal(formatTaskStatus("waiting_approval", true), "待审批");
  assert.equal(formatTaskStatus("waiting_approval", false), "Awaiting Approval");
  assert.equal(formatTaskStatus("blocked", true), "已阻塞");
  assert.equal(formatTaskStatus("blocked", false), "Blocked");
  assert.equal(formatTaskStatus("completed", true), "已完成");
  assert.equal(formatTaskStatus("completed", false), "Completed");
  assert.equal(formatTaskStatus("failed", true), "执行失败");
  assert.equal(formatTaskStatus("failed", false), "Failed");

  assert.equal(localizeQuickRootLabel("当前工作区", false), "Current Workspace");
  assert.equal(localizeQuickRootLabel("主目录 (~)", false), "Home (~)");
  assert.equal(localizeQuickRootLabel("当前工作区", true), "当前工作区");
  assert.equal(localizeQuickRootLabel("hando", false), "hando");
});

test("parseUnifiedDiff: computes dual line numbers and +/- stats across multiple hunks", () => {
  const multiHunkDiff = [
    "diff --git a/src/server.ts b/src/server.ts",
    "index 1234567..89abcde 100644",
    "--- a/src/server.ts",
    "+++ b/src/server.ts",
    "@@ -10,4 +10,5 @@ function bootstrap() {",
    " const host = '127.0.0.1';",
    "-const port = 3000;",
    "+const port = 4310;",
    "+const strictOrigin = true;",
    " return { host, port };",
    " }",
    "@@ -40,3 +41,2 @@ export function shutdown() {",
    " closeSockets();",
    "-console.log('debug shutdown');",
    " return true;",
    "\\ No newline at end of file",
  ].join("\n");

  const parsed = parseUnifiedDiff(multiHunkDiff);
  assert.equal(parsed.oldPath, "src/server.ts");
  assert.equal(parsed.newPath, "src/server.ts");
  assert.equal(parsed.isRenamed, false);
  assert.equal(parsed.isNewFile, false);
  assert.equal(parsed.isBinary, false);
  assert.equal(parsed.additions, 2);
  assert.equal(parsed.deletions, 2);
  assert.equal(parsed.hunks.length, 2);

  const [h1, h2] = parsed.hunks;
  assert.equal(h1.oldStart, 10);
  assert.equal(h1.oldCount, 4);
  assert.equal(h1.newStart, 10);
  assert.equal(h1.newCount, 5);
  assert.equal(h1.sectionHint, "function bootstrap() {");

  assert.deepEqual(
    h1.lines.map((l) => [l.type, l.oldLine ?? null, l.newLine ?? null, l.content]),
    [
      ["ctx", 10, 10, "const host = '127.0.0.1';"],
      ["del", 11, null, "const port = 3000;"],
      ["add", null, 11, "const port = 4310;"],
      ["add", null, 12, "const strictOrigin = true;"],
      ["ctx", 12, 13, "return { host, port };"],
      ["ctx", 13, 14, "}"],
    ],
  );

  assert.equal(h2.oldStart, 40);
  assert.equal(h2.newStart, 41);
  assert.deepEqual(
    h2.lines.map((l) => [l.type, l.oldLine ?? null, l.newLine ?? null, l.content]),
    [
      ["ctx", 40, 41, "closeSockets();"],
      ["del", 41, null, "console.log('debug shutdown');"],
      ["ctx", 42, 42, "return true;"],
      ["meta", null, null, "\\ No newline at end of file"],
    ],
  );
});

test("parseUnifiedDiff: parses untracked/new files, renames, and binary notices", () => {
  const untrackedDiff = [
    "diff --git a/src/utils/newHelper.ts b/src/utils/newHelper.ts",
    "new file mode 100644",
    "--- /dev/null",
    "+++ b/src/utils/newHelper.ts",
    "@@ -0,0 +1,3 @@",
    "+export const VERSION = 1;",
    "+export function ping() {",
    "+  return 'pong';",
    ",",
  ]
    .slice(0, -1)
    .join("\n");

  const parsedNew = parseUnifiedDiff(untrackedDiff);
  assert.equal(parsedNew.isNewFile, true);
  assert.equal(parsedNew.oldPath, undefined);
  assert.equal(parsedNew.newPath, "src/utils/newHelper.ts");
  assert.equal(parsedNew.additions, 3);
  assert.equal(parsedNew.deletions, 0);
  assert.deepEqual(
    parsedNew.hunks[0].lines.map((l) => [l.type, l.oldLine ?? null, l.newLine ?? null]),
    [
      ["add", null, 1],
      ["add", null, 2],
      ["add", null, 3],
    ],
  );

  const renameDiff = [
    "diff --git a/src/legacy.ts b/src/modern.ts",
    "similarity index 91%",
    "rename from src/legacy.ts",
    "rename to src/modern.ts",
    "--- a/src/legacy.ts",
    "+++ b/src/modern.ts",
    "@@ -1,2 +1,2 @@",
    "-export const legacy = true;",
    "+export const modern = true;",
    " export const shared = 42;",
  ].join("\n");

  const parsedRename = parseUnifiedDiff(renameDiff);
  assert.equal(parsedRename.isRenamed, true);
  assert.equal(parsedRename.oldPath, "src/legacy.ts");
  assert.equal(parsedRename.newPath, "src/modern.ts");
  assert.equal(parsedRename.additions, 1);
  assert.equal(parsedRename.deletions, 1);

  const binaryDiff = [
    "diff --git a/assets/icon.png b/assets/icon.png",
    "Binary files a/assets/icon.png and b/assets/icon.png differ",
  ].join("\n");
  assert.equal(parseUnifiedDiff(binaryDiff).isBinary, true);
  assert.deepEqual(parseUnifiedDiff("").hunks, []);
});

test("groupTimelineEvents: merges thinking/tool traces and preserves object reference identity for unchanged historical turns", () => {
  const user1: UnifiedEvent = {
    id: "u1",
    taskId: "t_cache",
    harnessId: "claude-code",
    timestamp: "2026-12-30T01:00:00.000Z",
    type: "user_message",
    content: "检查鉴权中间件并修复边界条件",
  };
  const think1: UnifiedEvent = {
    id: "a1_think",
    taskId: "t_cache",
    harnessId: "claude-code",
    timestamp: "2026-12-30T01:00:01.000Z",
    type: "assistant_message",
    thinking: "先阅读 auth.ts 并运行现有测试",
    content: "",
    model: "claude-sonnet-4-5",
  };
  const toolCall1: UnifiedEvent = {
    id: "tc1",
    taskId: "t_cache",
    harnessId: "claude-code",
    timestamp: "2026-12-30T01:00:02.000Z",
    type: "tool_call",
    toolName: "read_file",
    inputSummary: "src/auth.ts",
  };
  const toolRes1: UnifiedEvent = {
    id: "tr1",
    taskId: "t_cache",
    harnessId: "claude-code",
    timestamp: "2026-12-30T01:00:03.000Z",
    type: "tool_result",
    toolName: "read_file",
    ok: true,
    outputSummary: "Read 120 lines",
  };
  const plan1: UnifiedEvent = {
    id: "ps1",
    taskId: "t_cache",
    harnessId: "claude-code",
    timestamp: "2026-12-30T01:00:04.000Z",
    type: "plan_steps",
    steps: [
      { title: "阅读 auth.ts", status: "done" },
      { title: "补齐空 token 校验", status: "in_progress" },
    ],
  };
  const reply1: UnifiedEvent = {
    id: "a1_final",
    taskId: "t_cache",
    harnessId: "claude-code",
    timestamp: "2026-12-30T01:00:05.000Z",
    type: "assistant_message",
    content: "已完成空 token 边界修复并通过验证。",
  };

  const firstPass = groupTimelineEvents([user1, think1, toolCall1, toolRes1, plan1, reply1]);
  assert.equal(firstPass.length, 2);
  assert.equal(firstPass[0].kind, "event");
  assert.equal(firstPass[1].kind, "assistant_turn");

  if (firstPass[1].kind === "assistant_turn") {
    assert.equal(firstPass[1].model, "claude-sonnet-4-5");
    assert.equal(firstPass[1].traceEntries.length, 2);
    assert.equal(firstPass[1].traceEntries[0].kind, "thinking");
    assert.equal(firstPass[1].traceEntries[1].kind, "tool");
    if (firstPass[1].traceEntries[1].kind === "tool") {
      assert.equal(firstPass[1].traceEntries[1].toolName, "read_file");
      assert.equal(firstPass[1].traceEntries[1].outputSummary, "Read 120 lines");
      assert.equal(firstPass[1].traceEntries[1].ok, true);
    }
    assert.equal(firstPass[1].latestPlanSteps?.length, 2);
    assert.equal(firstPass[1].replies.length, 1);
  }

  // Append a second turn with streaming patches: historical turn 1 MUST preserve strict `===` identity!
  const user2: UnifiedEvent = {
    id: "u2",
    taskId: "t_cache",
    harnessId: "codex",
    timestamp: "2026-12-30T01:01:00.000Z",
    type: "user_message",
    content: "接力补充并发压测用例",
  };
  const reply2Chunk1: UnifiedEvent = {
    id: "a2_stream",
    taskId: "t_cache",
    harnessId: "codex",
    timestamp: "2026-12-30T01:01:01.000Z",
    type: "assistant_message",
    content: "正在编写并发压测…",
    streaming: true,
  };

  const secondPass = groupTimelineEvents([
    user1,
    think1,
    toolCall1,
    toolRes1,
    plan1,
    reply1,
    user2,
    reply2Chunk1,
  ]);
  assert.equal(secondPass.length, 4);
  assert.equal(secondPass[0], firstPass[0], "Unchanged user wrapper should keep === identity");
  assert.equal(secondPass[1], firstPass[1], "Unchanged historical AssistantTurnGroup should keep === identity");
});

test("exportSessionMarkdown & matchTimelineItems: exports structured Markdown and matches full-text timeline queries", () => {
  assert.equal(sanitizeMarkdownFilename("  Fix: Web/Diff * <Arena>? "), "hando-Fix-Web-Diff-Arena.md");
  assert.equal(sanitizeMarkdownFilename("   "), "hando-session.md");

  const task: TaskWorkspace = {
    id: "task_export_1",
    title: "Git Diff 代码审阅工作台",
    repoPath: "/workspace/hando",
    worktreePath: "/workspace/hando/.hando/worktrees/task_export_1",
    branch: "hando/diff-review",
    activeHarnessId: "codex",
    decisions: ["单文件 Diff 采用 AbortController 防止连点竞态"],
    deadEnds: ["不要一次性拉取所有未跟踪大文件的完整内容"],
    status: "completed",
    createdAt: "2026-12-30T02:00:00.000Z",
    updatedAt: "2026-12-30T02:10:00.000Z",
  };

  const events: UnifiedEvent[] = [
    {
      id: "evt_welcome_1",
      taskId: task.id,
      harnessId: "codex",
      timestamp: "2026-12-30T02:00:00.000Z",
      type: "system_notice",
      level: "info",
      message: "Welcome notice ignored by export and search",
    },
    {
      id: "evt_ho_inject",
      taskId: task.id,
      harnessId: "codex",
      timestamp: "2026-12-30T02:00:05.000Z",
      type: "user_message",
      isHandoffPayload: true,
      handoffPacketId: "ho_99",
      content: "# 跨 Agent 交接包\n\n## 4. 共享运行现场",
    },
    {
      id: "evt_u1",
      taskId: task.id,
      harnessId: "codex",
      timestamp: "2026-12-30T02:01:00.000Z",
      type: "user_message",
      content: "请实现双行号 Diff 视图并支持 Hunk 折叠",
      attachments: [
        {
          id: "att_1",
          kind: "image",
          name: "diff-mockup.png",
          mimeType: "image/png",
          filePath: "/tmp/diff-mockup.png",
          url: "/api/attachments/att_1",
          size: 2048,
        },
      ],
    },
    {
      id: "evt_tc_1",
      taskId: task.id,
      harnessId: "codex",
      timestamp: "2026-12-30T02:01:05.000Z",
      type: "tool_call",
      toolName: "write_file",
      inputSummary: "packages/web/src/utils/parseUnifiedDiff.ts",
    },
    {
      id: "evt_tr_1",
      taskId: task.id,
      harnessId: "codex",
      timestamp: "2026-12-30T02:01:06.000Z",
      type: "tool_result",
      toolName: "write_file",
      ok: true,
      outputSummary: "Created parseUnifiedDiff.ts",
    },
    {
      id: "evt_steps_1",
      taskId: task.id,
      harnessId: "codex",
      timestamp: "2026-12-30T02:01:07.000Z",
      type: "plan_steps",
      steps: [
        { title: "实现 parseUnifiedDiff 纯函数", status: "done" },
        { title: "接入 DiffStagePane 折叠交互", status: "done" },
      ],
    },
    {
      id: "evt_a1",
      taskId: task.id,
      harnessId: "codex",
      timestamp: "2026-12-30T02:01:12.000Z",
      type: "assistant_message",
      thinking: "需要兼容未跟踪新文件与重命名状态码",
      content: "已完成 `parseUnifiedDiff` 与三列双行号 Diff 视图。",
    },
  ];

  const items = groupTimelineEvents(events);
  const getLabel = (id: string) => FALLBACK_HARNESS_LABELS[id] ?? id;

  const md = buildSessionMarkdown({
    task,
    items,
    harnessModels: { codex: "gpt-5.3-codex" },
    getHarnessLabel: getLabel,
    isZh: true,
  });

  assert.match(md, /^# Git Diff 代码审阅工作台$/m);
  assert.match(md, /Codex CLI \(`gpt-5\.3-codex`\)/);
  assert.match(md, /## 已确认设计决策/);
  assert.match(md, /AbortController 防止连点竞态/);
  assert.match(md, /## 避坑清单/);
  assert.match(md, /不要一次性拉取所有未跟踪大文件/);
  assert.match(md, /<details><summary>展开完整交接上下文包<\/summary>/);
  assert.match(md, /<details><summary>思考与工具轨迹 \(思考过程 · 1 次工具调用 · 2 项步骤\)<\/summary>/);
  assert.match(md, /- ✓ `write_file` — packages\/web\/src\/utils\/parseUnifiedDiff\.ts/);
  assert.match(md, /- \[x\] 实现 parseUnifiedDiff 纯函数 _\(done\)_/);
  assert.match(md, /diff-mockup\.png/);
  assert.doesNotMatch(md, /Welcome notice ignored/);

  // Timeline search matcher checks
  assert.deepEqual(matchTimelineItems(items, "   "), []);
  assert.deepEqual(matchTimelineItems(items, "Welcome notice"), []);
  assert.deepEqual(matchTimelineItems(items, "diff-mockup.png"), [2]);
  assert.deepEqual(matchTimelineItems(items, "parseUnifiedDiff.ts"), [3]);
  assert.deepEqual(matchTimelineItems(items, "未跟踪新文件"), [3]);
  assert.deepEqual(matchTimelineItems(items, "DiffStagePane 折叠"), [3]);
});

test("subagentHelpers: tracks active subagent status, watch eligibility, reference-stable merges, and bilingual labels", () => {
  assert.equal(hasActiveSubagent(undefined), false);
  assert.equal(hasActiveSubagent([]), false);
  assert.equal(summarizeSubagents([]).total, 0);

  const subDone: SubagentSummary = {
    id: "sub_1",
    parentTaskId: "task_parent",
    harnessId: "agy",
    role: "Protocol Architect",
    typeName: "self",
    status: "completed",
    currentActivity: "已完成",
    stepCount: 6,
    updatedAt: "2026-12-30T03:30:00.000Z",
  };
  const subRunning: SubagentSummary = {
    id: "sub_2",
    parentTaskId: "task_parent",
    harnessId: "agy",
    role: "Frontend Workbench Engineer",
    typeName: "self",
    status: "running",
    currentActivity: "edit_file: SubagentActivityBar.tsx",
    stepCount: 9,
    updatedAt: "2026-12-30T03:35:00.000Z",
  };
  const subFailed: SubagentSummary = {
    id: "sub_3",
    parentTaskId: "task_parent",
    harnessId: "agy",
    role: "Sandbox Researcher",
    typeName: "research",
    status: "failed",
    stepCount: 2,
    updatedAt: "2026-12-30T03:32:00.000Z",
  };

  assert.equal(hasActiveSubagent([subDone, subFailed]), false);
  assert.equal(hasActiveSubagent([subDone, subRunning, subFailed]), true);

  const summary = summarizeSubagents([subDone, subRunning, subFailed]);
  assert.equal(summary.total, 3);
  assert.equal(summary.runningCount, 1);
  assert.equal(summary.completedCount, 1);
  assert.equal(summary.failedCount, 1);
  assert.equal(summary.hasRunning, true);
  assert.equal(summary.firstRunningId, "sub_2");
  assert.equal(summary.defaultInspectId, "sub_2");

  const finishedSummary = summarizeSubagents([subDone, subFailed]);
  assert.equal(finishedSummary.hasRunning, false);
  assert.equal(finishedSummary.defaultInspectId, "sub_1");

  // Reference stability on identical merge vs new reference on changed activity/stepCount
  const initialList = [subDone, subRunning];
  const unchangedMerge = mergeSubagentSummary(initialList, { ...subRunning });
  assert.equal(unchangedMerge, initialList, "Identical subagent summary must preserve array reference");

  const progressed = mergeSubagentSummary(initialList, {
    ...subRunning,
    stepCount: 10,
    currentActivity: "run_command: pnpm test",
  });
  assert.notEqual(progressed, initialList);
  assert.equal(progressed[1].stepCount, 10);

  const appended = mergeSubagentSummary(initialList, subFailed);
  assert.equal(appended.length, 3);

  // Session watch eligibility: both imported sessions and native harnessSessions tasks qualify
  const baseTask: TaskWorkspace = {
    id: "t_plain",
    title: "Plain Unstarted Task",
    repoPath: "/workspace/hando",
    activeHarnessId: "agy",
    decisions: [],
    deadEnds: [],
    status: "idle",
    createdAt: "2026-12-30T03:00:00.000Z",
    updatedAt: "2026-12-30T03:00:00.000Z",
  };
  assert.equal(shouldWatchTaskSession(null), false);
  assert.equal(shouldWatchTaskSession(baseTask), false);
  assert.equal(getTaskSessionWatchKey(baseTask), "");

  const nativeAgyTask: TaskWorkspace = {
    ...baseTask,
    id: "t_native_agy",
    harnessSessions: { agy: "conv_agy_12345" },
  };
  assert.equal(shouldWatchTaskSession(nativeAgyTask), true);
  assert.match(getTaskSessionWatchKey(nativeAgyTask), /agy:conv_agy_12345/);

  const importedTask: TaskWorkspace = {
    ...baseTask,
    id: "t_imported",
    importedFrom: {
      harnessId: "agy",
      externalId: "ext_99",
      sourcePath: "/Users/test/.duagy/brain/ext_99/transcript.jsonl",
      importedAt: "2026-12-30T03:10:00.000Z",
    },
  };
  assert.equal(shouldWatchTaskSession(importedTask), true);
  assert.match(getTaskSessionWatchKey(importedTask), /transcript\.jsonl/);

  // Bilingual status & activity formatting
  assert.equal(formatSubagentStatus("running", true), "工作中");
  assert.equal(formatSubagentStatus("running", false), "Running");
  assert.equal(formatSubagentStatus("killed", true), "已终止");
  assert.equal(formatSubagentStatus("killed", false), "Stopped");
  assert.equal(formatSubagentActivity(subDone, false), "Completed");
  assert.equal(formatSubagentActivity(subRunning, false), "edit_file: SubagentActivityBar.tsx");
  assert.equal(formatSubagentActivity(subFailed, true), "子任务执行异常中断");

  // Massive subagent status & keyword filtering
  const subKilled: SubagentSummary = {
    ...subFailed,
    id: "sub_4",
    role: "Cancelled Worker",
    status: "killed",
  };
  const pool = [subDone, subRunning, subFailed, subKilled];
  assert.equal(filterSubagents(pool, "all", "", true).length, 4);
  assert.deepEqual(
    filterSubagents(pool, "running", "", true).map((s) => s.id),
    ["sub_2"],
  );
  assert.deepEqual(
    filterSubagents(pool, "completed", "", true).map((s) => s.id),
    ["sub_1"],
  );
  assert.deepEqual(
    filterSubagents(pool, "abnormal", "", true).map((s) => s.id),
    ["sub_3", "sub_4"],
  );
  assert.deepEqual(
    filterSubagents(pool, "all", "SubagentActivityBar", false).map((s) => s.id),
    ["sub_2"],
  );
  assert.deepEqual(
    filterSubagents(pool, "abnormal", "researcher", false).map((s) => s.id),
    ["sub_3"],
  );
});

test("parseFileLinkHref & formatFileCitation: parses file://...#L10-L25 links, decodes UTF-8 paths, and formats citations", () => {
  const rangeLink = parseFileLinkHref(
    "file:///Users/chengfei08/workspace/hando/packages/web/src/App.tsx#L10-L25",
  );
  assert.deepEqual(rangeLink, {
    path: "/Users/chengfei08/workspace/hando/packages/web/src/App.tsx",
    basename: "App.tsx",
    startLine: 10,
    endLine: 25,
    lineLabel: "L10-L25",
  });

  const singleLine = parseFileLinkHref(
    "file:///Users/chengfei08/workspace/hando/packages/web/src/main.tsx#L18",
  );
  assert.deepEqual(singleLine, {
    path: "/Users/chengfei08/workspace/hando/packages/web/src/main.tsx",
    basename: "main.tsx",
    startLine: 18,
    endLine: undefined,
    lineLabel: "L18",
  });

  // URL-encoded spaces & Chinese filename + reversed line/column anchor (#L35C8-L12C2 -> 12..35)
  const encodedReversed = parseFileLinkHref(
    "file:///Users/dev/my%20workspace/src/%E4%BB%A3%E7%A0%81%E6%B5%8F%E8%A7%88.tsx#L35C8-L12C2",
  );
  assert.deepEqual(encodedReversed, {
    path: "/Users/dev/my workspace/src/代码浏览.tsx",
    basename: "代码浏览.tsx",
    startLine: 12,
    endLine: 35,
    lineLabel: "L12-L35",
  });

  // Windows drive path & plain numeric range (#15-20)
  const winLink = parseFileLinkHref("file:///C:/Users/dev/app.ts#15-20");
  assert.deepEqual(winLink, {
    path: "C:/Users/dev/app.ts",
    basename: "app.ts",
    startLine: 15,
    endLine: 20,
    lineLabel: "L15-L20",
  });

  // Plain file:// without hash
  const plainFile = parseFileLinkHref("file://localhost/workspace/hando/README.md");
  assert.deepEqual(plainFile, {
    path: "/workspace/hando/README.md",
    basename: "README.md",
    startLine: undefined,
    endLine: undefined,
    lineLabel: undefined,
  });

  // Non-file links must return null so normal target="_blank" behavior is preserved
  assert.equal(
    parseFileLinkHref("https://github.com/org/repo/blob/main/src/App.tsx#L10-L25"),
    null,
  );
  assert.equal(parseFileLinkHref("mailto:dev@example.com"), null);
  assert.equal(parseFileLinkHref(""), null);
  assert.equal(parseFileLinkHref(null), null);

  assert.equal(
    formatRelativeWorkspacePath(
      "/Users/chengfei08/workspace/hando/packages/web/src/App.tsx",
      "/Users/chengfei08/workspace/hando/",
    ),
    "packages/web/src/App.tsx",
  );
  assert.equal(
    formatFileCitation("packages/web/src/App.tsx", { startLine: 10, endLine: 25 }),
    "`packages/web/src/App.tsx#L10-L25`",
  );
  assert.equal(
    formatFileCitation("packages/web/src/App.tsx", { startLine: 14, endLine: 14 }),
    "`packages/web/src/App.tsx#L14`",
  );
  assert.equal(formatFileCitation("packages/web/src/App.tsx", null), "`packages/web/src/App.tsx`");
});

test("detectAtFileToken & applyAtFileMention: extracts @file cursor tokens accurately and replaces with backticked path", () => {
  // Leading @ at start of input
  assert.deepEqual(detectAtFileToken("@", 1), {
    query: "",
    start: 0,
    end: 1,
  });
  assert.deepEqual(detectAtFileToken("@App.tsx", 8), {
    query: "App.tsx",
    start: 0,
    end: 8,
  });

  // After space or newline, including mid-token caret
  const midSentence = "请检查 @subagent 的筛选逻辑";
  assert.deepEqual(detectAtFileToken(midSentence, 13), {
    query: "subagent",
    start: 4,
    end: 13,
  });
  assert.deepEqual(detectAtFileToken(midSentence, 9), {
    query: "suba",
    start: 4,
    end: 13,
  });

  const multiLine = "第一行说明\n@server.ts";
  assert.deepEqual(detectAtFileToken(multiLine, multiLine.length), {
    query: "server.ts",
    start: 6,
    end: 16,
  });

  // Must NOT trigger on emails, backticked tokens, @@ diff headers, or caret outside @token
  assert.equal(detectAtFileToken("contact user@example.com", 24), null);
  assert.equal(detectAtFileToken("已引用 `@App.tsx`", 13), null);
  assert.equal(detectAtFileToken("@@ -10,4 +10,5 @@", 2), null);
  assert.equal(detectAtFileToken(midSentence, 2), null);

  // Replacement when @<query> is at end of input -> appends trailing space for smooth continuation
  const atEndText = "请阅读 @App";
  const endToken = detectAtFileToken(atEndText, atEndText.length);
  const replacedEnd = applyAtFileMention(
    atEndText,
    endToken,
    "packages/web/src/App.tsx",
  );
  assert.equal(replacedEnd.text, "请阅读 `packages/web/src/App.tsx` ");
  assert.equal(replacedEnd.caretPos, replacedEnd.text.length);

  // Replacement when followed by an existing space -> does not double-insert spaces
  const midToken = detectAtFileToken(midSentence, 13);
  const replacedMid = applyAtFileMention(
    midSentence,
    midToken,
    "packages/web/src/components/SubagentActivityBar.tsx",
  );
  assert.equal(
    replacedMid.text,
    "请检查 `packages/web/src/components/SubagentActivityBar.tsx` 的筛选逻辑",
  );
  assert.equal(
    replacedMid.text.slice(0, replacedMid.caretPos),
    "请检查 `packages/web/src/components/SubagentActivityBar.tsx` ",
  );

  // Path highlight segmentation prefers filename basename match
  const segs = splitPathHighlightSegments("packages/app-shell/src/App.tsx", "app");
  assert.deepEqual(segs, [
    { text: "packages/app-shell/src/", matched: false },
    { text: "App", matched: true },
    { text: ".tsx", matched: false },
  ]);
});

test("sortWorkspaceTasks: prioritizes pinned sessions at top of workspace folders and command palette", () => {
  const tasks = [
    {
      id: "t1",
      title: "Unpinned Newest",
      pinned: false,
      updatedAt: "2026-12-30T04:00:00.000Z",
    },
    {
      id: "t2",
      title: "Pinned First",
      pinned: true,
      updatedAt: "2026-12-30T02:00:00.000Z",
    },
    {
      id: "t3",
      title: "Unpinned Older",
      updatedAt: "2026-12-30T01:00:00.000Z",
    },
    {
      id: "t4",
      title: "Pinned Second",
      pinned: true,
      updatedAt: "2026-12-30T03:00:00.000Z",
    },
  ];

  // Sidebar folder sort: pinned tasks move to top while preserving relative order within pinned & unpinned groups
  const folderSorted = sortWorkspaceTasks(tasks);
  assert.deepEqual(
    folderSorted.map((t) => t.id),
    ["t2", "t4", "t1", "t3"],
  );

  // Command palette sort with latestTimestampByTask: pinned tasks first (newest first), then unpinned (newest first)
  const paletteSorted = sortWorkspaceTasks(tasks, {
    t1: "2026-12-30T04:00:00.000Z",
    t2: "2026-12-30T02:00:00.000Z",
    t3: "2026-12-30T05:00:00.000Z",
    t4: "2026-12-30T03:30:00.000Z",
  });
  assert.deepEqual(
    paletteSorted.map((t) => t.id),
    ["t4", "t2", "t3", "t1"],
  );
});

test("detectSlashToken: matches slash commands while ignoring pasted Unix file paths and // comments", () => {
  assert.deepEqual(detectSlashToken("/", 1), { token: "", remainder: "" });
  assert.deepEqual(detectSlashToken("/review", 7), { token: "review", remainder: "" });
  assert.deepEqual(detectSlashToken("/review src/App.tsx", 7), {
    token: "review",
    remainder: "src/App.tsx",
  });
  // Caret moved past the leading slash token into remainder -> null
  assert.equal(detectSlashToken("/review src/App.tsx", 12), null);
  // Multi-line or non-slash text -> null
  assert.equal(detectSlashToken("hello /review", 13), null);
  assert.equal(detectSlashToken("/review\nnext line", 4), null);
  // Unix file paths & double-slash comments MUST return null immediately
  assert.equal(detectSlashToken("/Users/foo/bar.ts", 17), null);
  assert.equal(detectSlashToken("/Users/chengfei08/workspace/hando/App.tsx", 10), null);
  assert.equal(detectSlashToken("/etc/hosts check", 5), null);
  assert.equal(detectSlashToken("//comment", 9), null);
});

test("interpolatePromptTemplate: replaces {{branch}}, {{workspace}}, and {{changed_files}} safely", () => {
  const tpl =
    "Review branch {{branch}} in {{ workspace }} focusing on: {{changed_files}}";
  const rendered = interpolatePromptTemplate(tpl, {
    branch: "feat/arena-diff",
    workspace: "/Users/dev/$HOME/hando",
    changedFiles: ["packages/web/src/App.tsx", "packages/web/src/i18n.ts"],
    isZh: false,
  });
  assert.equal(
    rendered,
    "Review branch feat/arena-diff in /Users/dev/$HOME/hando focusing on: packages/web/src/App.tsx, packages/web/src/i18n.ts",
  );

  // Empty changedFiles fallback in EN & ZH
  assert.equal(
    interpolatePromptTemplate("Branch={{branch}} Files={{changed_files}}", {
      isZh: false,
    }),
    "Branch=main Files=(no uncommitted changes)",
  );
  assert.equal(
    interpolatePromptTemplate("分支={{branch}} 变更={{changed_files}}", {
      branch: "hando/task-1",
      changedFiles: [],
      isZh: true,
    }),
    "分支=hando/task-1 变更=(无未提交变更)",
  );
});

test("formatSubagentActivity, formatSubagentDuration & localizeSystemNotice: zero Chinese leakage when isZh = false", () => {
  const cjkRegex = /[\u4e00-\u9fff]/;

  const backendSubagentActivities = [
    "正在思考…",
    "正在思考下一步…",
    "已完成",
    "已完成任务",
    "已完成并向主会话回传结果",
    "子 Agent 执行遇到异常错误",
    "子 Agent 超时未完成",
    "已被主控会话终止",
    "正在启动子 Agent…",
    "已完成子任务",
    "子 Agent 执行中断",
    "已派发子 Agent 任务…",
    "已完成派发",
    "子任务执行失败",
    "正在执行子任务…",
    "已派发子 Agent 任务：检查协议边界",
    "调用工具: read_file",
    "执行命令：pnpm test",
  ];

  const baseSub: SubagentSummary = {
    id: "sub_en_check",
    parentTaskId: "task_1",
    harnessId: "agy",
    role: "Verifier",
    status: "running",
    stepCount: 3,
    startedAt: "2026-12-30T04:00:00.000Z",
    updatedAt: "2026-12-30T04:02:18.000Z",
  };

  for (const rawAct of backendSubagentActivities) {
    // Strip intentional Chinese payload in prefix test when checking prefix translation
    const sample =
      rawAct === "已派发子 Agent 任务：检查协议边界"
        ? "已派发子 Agent 任务：audit protocol"
        : rawAct;
    const enText = formatSubagentActivity(
      { ...baseSub, currentActivity: sample },
      false,
    );
    assert.ok(enText.length > 0);
    assert.equal(
      cjkRegex.test(enText),
      false,
      `Expected zero Chinese in EN formatSubagentActivity("${sample}"), got "${enText}"`,
    );
  }

  for (const st of ["running", "completed", "failed", "killed"] as const) {
    const fallbackEn = formatSubagentActivity(
      { ...baseSub, status: st, currentActivity: undefined },
      false,
    );
    assert.equal(cjkRegex.test(fallbackEn), false);
  }

  assert.equal(
    formatSubagentDuration("2026-12-30T04:00:00.000Z", "2026-12-30T04:00:14.000Z"),
    "14s",
  );
  assert.equal(
    formatSubagentDuration("2026-12-30T04:00:00.000Z", "2026-12-30T04:02:18.000Z"),
    "2m 18s",
  );

  const backendSystemNotices = [
    "已创建独立 Git Worktree 隔离工作区（分支 hando/feat-1）",
    "已创建独立 Git Worktree 隔离工作区…",
    "已手动停止当前 Agent 执行。",
    "已打断上一轮执行，正在立即处理你补充的新指令…",
    "已打断上一轮并立即执行新指令…",
    "原生会话已结束（退出码 0）。",
    "原生会话已结束…",
    "本机未检测到 OpenCode（期望命令：opencode）。请安装后刷新探测，或切换到已安装的 Harness。",
    "DeepSeek Harness 为交互式 TUI Harness，请点击右侧「交互终端」启动原生会话；你刚刚输入的指令已记录到时间线，交接时会自动保留。",
    "Codex CLI 执行结束（异常）：退出码 1",
    "Antigravity 执行出错：Rate limit exceeded",
    "基于会话「Auth Refactor」创建分叉对比 Branch A（分支 hando/fork-a）",
    "空白上下文分叉对比 Branch B（分支 hando/fork-b）",
  ];

  for (const notice of backendSystemNotices) {
    const translated = localizeSystemNotice(notice, false);
    assert.notEqual(translated, notice);
    assert.equal(
      cjkRegex.test(translated),
      false,
      `Expected zero Chinese in EN localizeSystemNotice("${notice}"), got "${translated}"`,
    );
    // Preserve verbatim when isZh = true
    assert.equal(localizeSystemNotice(notice, true), notice);
  }
});

test("exportSessionMarkdown & keyboardHelpers: escapes nested </details>, matches traces, and guards Safari IME 229", () => {
  assert.equal(
    escapeNestedDetailsClose("Before </details> and </DETAILS > after"),
    "Before &lt;/details> and &lt;/DETAILS > after",
  );

  const task: TaskWorkspace = {
    id: "task_nested_details",
    title: "Nested Details Escape Verification",
    repoPath: "/workspace/hando",
    branch: "main",
    activeHarnessId: "claude-code",
    decisions: [],
    deadEnds: [],
    status: "completed",
    createdAt: "2026-12-30T05:00:00.000Z",
    updatedAt: "2026-12-30T05:01:00.000Z",
  };

  const events: UnifiedEvent[] = [
    {
      id: "ho_nested",
      taskId: task.id,
      harnessId: "claude-code",
      timestamp: "2026-12-30T05:00:01.000Z",
      type: "user_message",
      isHandoffPayload: true,
      content: "# Handoff Packet\nEmbedded closing tag: </details>\nEnd of packet",
    },
    {
      id: "tc_nested",
      taskId: task.id,
      harnessId: "claude-code",
      timestamp: "2026-12-30T05:00:02.000Z",
      type: "tool_call",
      toolName: "edit_file",
      inputSummary: "Replaced <details>foo</details> in README.md",
    },
    {
      id: "a_nested",
      taskId: task.id,
      harnessId: "claude-code",
      timestamp: "2026-12-30T05:00:05.000Z",
      type: "assistant_message",
      thinking: "Inspecting literal </details> inside markdown export",
      content: "All `<details>` blocks are properly balanced.",
    },
  ];

  const items = groupTimelineEvents(events);
  const md = buildSessionMarkdown({
    task,
    items,
    harnessModels: {},
    getHarnessLabel: (id) => FALLBACK_HARNESS_LABELS[id] ?? id,
    isZh: false,
  });

  // Exactly 2 outer <details><summary> tags and 2 outer </details> tags; all inner ones are escaped
  const openCount = (md.match(/<details><summary>/g) ?? []).length;
  const closeCount = (md.match(/<\/details>/gi) ?? []).length;
  const escapedCloseCount = (md.match(/&lt;\/details>/gi) ?? []).length;
  assert.equal(openCount, 2);
  assert.equal(closeCount, 2);
  assert.equal(escapedCloseCount, 3);

  // Verify trace & plan step search helpers and subagent report markdown builder
  const turnItem = items[1];
  assert.equal(turnItem.kind, "assistant_turn");
  if (turnItem.kind === "assistant_turn") {
    assert.equal(doesTurnTraceMatchQuery(turnItem, "README.md"), true);
    assert.equal(doesTurnTraceMatchQuery(turnItem, "properly balanced"), false);
  }
  assert.equal(
    doesPlanStepsMatchQuery([{ title: "Verify Vite build chunks", status: "done" }], "vite"),
    true,
  );

  const subReport = buildSubagentReportMarkdown({
    subagent: {
      id: "sub_rep_1",
      parentTaskId: task.id,
      harnessId: "agy",
      role: "Frontend Auditor",
      typeName: "self",
      status: "completed",
      currentActivity: "已完成任务",
      stepCount: 5,
      startedAt: "2026-12-30T05:00:00.000Z",
      updatedAt: "2026-12-30T05:00:42.000Z",
    },
    parentTaskTitle: task.title,
    items,
    harnessModels: { agy: "gemini-2.5-pro" },
    getHarnessLabel: (id) => FALLBACK_HARNESS_LABELS[id] ?? id,
    isZh: false,
  });
  assert.match(subReport, /# Frontend Auditor/);
  assert.match(subReport, /Completed · Step 5 · 42s/);
  assert.match(subReport, /Task completed/);

  // Safari IME keyCode === 229 & platform check helpers
  assert.equal(isImeComposing({ isComposing: false, keyCode: 13 }), false);
  assert.equal(isImeComposing({ nativeEvent: { isComposing: true, keyCode: 13 } }), true);
  assert.equal(isImeComposing({ nativeEvent: { isComposing: false, keyCode: 229 } }), true);
  assert.equal(isImeComposing({ keyCode: 229 }), true);
  assert.equal(isMacPlatform({ platform: "MacIntel", userAgent: "" }), true);
  assert.equal(isMacPlatform({ platform: "Linux x86_64", userAgent: "X11; Linux" }), false);
});

test("localizeDelegationPrefix: translates [NEW_TASK] 父会话委派子任务 & [FINAL_ANSWER] cleanly in EN mode", () => {
  const cjkRegex = /[\u4e00-\u9fff]/;

  const rawBare = "[NEW_TASK] 父会话委派子任务";
  assert.equal(localizeDelegationPrefix(rawBare, false), "[NEW_TASK] Delegated subagent task");
  assert.equal(localizeDelegationPrefix(rawBare, true), rawBare);

  const rawWithRecipient = "[NEW_TASK] 父会话委派子任务 (/root/pro_only_1a)";
  const enWithRecipient = localizeDelegationPrefix(rawWithRecipient, false);
  assert.equal(enWithRecipient, "[NEW_TASK] Delegated subagent task (/root/pro_only_1a)");
  assert.equal(cjkRegex.test(enWithRecipient), false);

  const rawFinal = "[FINAL_ANSWER] 子任务已完成并向父会话回传结果 (/root)";
  const enFinal = localizeDelegationPrefix(rawFinal, false);
  assert.equal(enFinal, "[FINAL_ANSWER] Subagent final answer (/root)");
  assert.equal(cjkRegex.test(enFinal), false);

  const rawFollowUp = "[FOLLOW_UP] 父会话追问子任务: verify retry edge case";
  const enFollowUp = localizeDelegationPrefix(rawFollowUp, false);
  assert.equal(enFollowUp, "[FOLLOW_UP] Delegated follow-up instruction: verify retry edge case");
  assert.equal(cjkRegex.test(enFollowUp), false);

  // Also verify Subagent startup timeout notice and Markdown report export in EN mode have 0% Chinese
  assert.equal(
    localizeSystemNotice("子 Agent 启动超时未响应", false),
    "Subagent timed out during startup",
  );

  const subEvents: UnifiedEvent[] = [
    {
      id: "evt_sub_u1",
      taskId: "task_codex_parent",
      harnessId: "codex",
      timestamp: "2026-12-30T05:10:00.000Z",
      type: "user_message",
      content: "[NEW_TASK] 父会话委派子任务 (/root/explorer_2)",
    },
    {
      id: "evt_sub_a1",
      taskId: "task_codex_parent",
      harnessId: "codex",
      timestamp: "2026-12-30T05:10:15.000Z",
      type: "assistant_message",
      content: "Audit passed with zero P0 issues.",
    },
  ];
  const reportEn = buildSubagentReportMarkdown({
    subagent: {
      id: "sub_codex_2",
      parentTaskId: "task_codex_parent",
      harnessId: "codex",
      role: "Explorer 2",
      status: "completed",
      currentActivity: "已完成子任务",
      stepCount: 4,
      startedAt: "2026-12-30T05:10:00.000Z",
      updatedAt: "2026-12-30T05:10:15.000Z",
    },
    parentTaskTitle: "Billing Concurrency Audit",
    items: groupTimelineEvents(subEvents),
    harnessModels: { codex: "gpt-5.3-codex" },
    getHarnessLabel: (id) => FALLBACK_HARNESS_LABELS[id] ?? id,
    isZh: false,
  });
  assert.match(reportEn, /\[NEW_TASK\] Delegated subagent task \(\/root\/explorer_2\)/);
  assert.equal(cjkRegex.test(reportEn), false);
});

test("crossTaskSearchHelpers: parses search payloads, formats matchKind badges, and highlights snippets", () => {
  const sampleHit = {
    taskId: "t_search_1",
    taskTitle: "Auth Token Refresh",
    harnessId: "claude-code",
    repoPath: "/workspace/hando",
    branch: "feat/auth",
    pinned: true,
    updatedAt: "2026-12-30T05:20:00.000Z",
    matchKind: "tool_call",
    eventId: "evt_tc_9",
    snippet: "read_file: packages/daemon/src/harness-runner.ts",
    matchIndex: 31,
    matchLength: 14,
  };

  assert.equal(parseCrossTaskSearchResponse(null).length, 0);
  assert.equal(parseCrossTaskSearchResponse({ hits: [sampleHit, { invalid: true }] }).length, 1);
  assert.equal(parseCrossTaskSearchResponse({ results: [sampleHit] }).length, 1);
  assert.equal(parseCrossTaskSearchResponse([sampleHit]).length, 1);

  const parsed = parseCrossTaskSearchResponse({ hits: [sampleHit] })[0];
  assert.equal(parsed.taskId, "t_search_1");
  assert.equal(parsed.matchKind, "tool_call");
  assert.equal(parsed.pinned, true);

  // Bilingual micro-badge labels for all matchKinds
  assert.equal(formatSearchMatchKindLabel("user_message", true), "对话");
  assert.equal(formatSearchMatchKindLabel("assistant_message", false), "Chat");
  assert.equal(formatSearchMatchKindLabel("thinking", true), "思考");
  assert.equal(formatSearchMatchKindLabel("thinking", false), "Thought");
  assert.equal(formatSearchMatchKindLabel("tool_call", true), "工具");
  assert.equal(formatSearchMatchKindLabel("tool_call", false), "Tool");
  assert.equal(formatSearchMatchKindLabel("decision", true), "决策");
  assert.equal(formatSearchMatchKindLabel("decision", false), "Decision");
  assert.equal(formatSearchMatchKindLabel("dead_end", true), "避坑");
  assert.equal(formatSearchMatchKindLabel("dead_end", false), "Dead End");
  assert.equal(formatSearchMatchKindLabel("handoff", true), "交接");
  assert.equal(formatSearchMatchKindLabel("handoff", false), "Handoff");
  assert.equal(formatSearchMatchKindLabel("subagent", true), "子 Agent");
  assert.equal(formatSearchMatchKindLabel("subagent", false), "Subagent");
  assert.equal(formatSearchMatchKindLabel("error", true), "报错");
  assert.equal(formatSearchMatchKindLabel("error", false), "Error");

  // Exact [matchIndex, matchIndex + matchLength] highlight segmentation
  const segs = splitSearchSnippetHighlight(
    sampleHit.snippet,
    sampleHit.matchIndex,
    sampleHit.matchLength,
  );
  assert.deepEqual(segs, [
    { text: "read_file: packages/daemon/src/", matched: false },
    { text: "harness-runner", matched: true },
    { text: ".ts", matched: false },
  ]);

  // Localized EN snippet fallback highlight when prefix length shifts
  const delegatedSegsEn = splitSearchSnippetHighlight(
    "[NEW_TASK] 父会话委派子任务 (/root/worker_7)",
    21,
    14,
    { fallbackQuery: "worker_7", isZh: false },
  );
  assert.deepEqual(delegatedSegsEn, [
    { text: "[NEW_TASK] Delegated subagent task (", matched: false },
    { text: "/root/worker_7", matched: true },
    { text: ")", matched: false },
  ]);

  // Multi-token search query matching
  assert.equal(
    matchesSearchQuery("Checked harness-runner retry queue handling", "harness retry"),
    true,
  );
  assert.equal(
    matchesSearchQuery("Checked harness-runner retry queue handling", "harness missing"),
    false,
  );
});

test("timelineRetryHelpers: resolves preceding user prompt and classifies error/interrupted banners & standalone turn failures", () => {
  const events: UnifiedEvent[] = [
    {
      id: "u_first",
      taskId: "t_retry",
      harnessId: "codex",
      timestamp: "2026-12-30T05:00:00.000Z",
      type: "user_message",
      content: "第一轮成功的指令",
    },
    {
      id: "a_first",
      taskId: "t_retry",
      harnessId: "codex",
      timestamp: "2026-12-30T05:00:04.000Z",
      type: "assistant_message",
      content: "第一轮已完成。",
    },
    {
      id: "u_second",
      taskId: "t_retry",
      harnessId: "codex",
      timestamp: "2026-12-30T05:01:00.000Z",
      type: "user_message",
      content: "  请重构 WebSocket 重连退避逻辑并补齐单测  ",
    },
    {
      id: "tc_fail",
      taskId: "t_retry",
      harnessId: "codex",
      timestamp: "2026-12-30T05:01:02.000Z",
      type: "tool_call",
      toolName: "run_command",
      inputSummary: "pnpm test",
    },
    {
      id: "tr_fail",
      taskId: "t_retry",
      harnessId: "codex",
      timestamp: "2026-12-30T05:01:03.000Z",
      type: "tool_result",
      toolName: "run_command",
      ok: false,
      outputSummary: "ERR_SOCKET_TIMEOUT",
    },
    {
      id: "err_notice",
      taskId: "t_retry",
      harnessId: "codex",
      timestamp: "2026-12-30T05:01:04.000Z",
      type: "system_notice",
      level: "error",
      message: "Codex CLI 执行结束（异常）：退出码 1",
    },
  ];

  const items = groupTimelineEvents(events);
  // items: [0]=u_first, [1]=turn_1, [2]=u_second, [3]=turn_2 (failed tool), [4]=err_notice
  assert.equal(items.length, 5);
  assert.equal(
    findPrecedingUserPrompt(items, 4),
    "请重构 WebSocket 重连退避逻辑并补齐单测",
  );
  assert.equal(findPrecedingUserPrompt(items, 1), "第一轮成功的指令");
  assert.equal(findPrecedingUserPrompt(items, 0), null);

  assert.deepEqual(classifyNoticeRecovery(events[5]), {
    isErrorBanner: true,
    isInterruptedBanner: false,
  });
  assert.deepEqual(
    classifyNoticeRecovery({
      id: "warn_stop",
      taskId: "t_retry",
      harnessId: "codex",
      timestamp: "2026-12-30T05:02:00.000Z",
      type: "system_notice",
      level: "warn",
      message: "已手动停止当前 Agent 执行。",
    }),
    {
      isErrorBanner: false,
      isInterruptedBanner: true,
    },
  );
  assert.deepEqual(
    classifyNoticeRecovery({
      id: "info_wt",
      taskId: "t_retry",
      harnessId: "codex",
      timestamp: "2026-12-30T05:02:00.000Z",
      type: "system_notice",
      level: "info",
      message: "已创建独立 Git Worktree 隔离工作区…",
    }),
    {
      isErrorBanner: false,
      isInterruptedBanner: false,
    },
  );

  // Because items[4] IS an error system_notice right after items[3], standalone turn failure returns null (no duplicate banner!)
  assert.equal(getStandaloneTurnFailureText(items, 3, false, false), null);

  // Without trailing system_notice (e.g. imported aborted CLI session), standalone turn failure surfaces the tool error cleanly
  const importedAbortedItems = groupTimelineEvents(events.slice(0, 5));
  assert.equal(
    getStandaloneTurnFailureText(importedAbortedItems, 3, false, false),
    "run_command: ERR_SOCKET_TIMEOUT",
  );
  // While still running, do not show premature failure banner
  assert.equal(getStandaloneTurnFailureText(importedAbortedItems, 3, true, false), null);
});

test("allowSafeAndFileUrlTransform & parseFileLinkHref: enforces local-only file:// hrefs and blocks <img src>, UNC hosts, and XSS schemes", () => {
  // Valid local file:/// and file://localhost/ on href (or undefined key)
  assert.equal(
    allowSafeAndFileUrlTransform("file:///Users/a/b.ts#L10", "href"),
    "file:///Users/a/b.ts#L10",
  );
  assert.equal(
    allowSafeAndFileUrlTransform("  file:///Users/a/b.ts#L10-L25  ", "href"),
    "file:///Users/a/b.ts#L10-L25",
  );
  assert.equal(
    allowSafeAndFileUrlTransform("file:///Users/a/b.ts#L10"),
    "file:///Users/a/b.ts#L10",
  );
  assert.equal(
    allowSafeAndFileUrlTransform("file://localhost/Users/a/b.ts#L3", "href"),
    "file://localhost/Users/a/b.ts#L3",
  );

  // MUST block file:// on <img src> or any non-href attribute!
  assert.equal(allowSafeAndFileUrlTransform("file:///Users/a/b.png", "src"), "");
  assert.equal(allowSafeAndFileUrlTransform("file://localhost/Users/a/b.png", "src"), "");

  // MUST block remote UNC authority/hostname in both allowSafeAndFileUrlTransform and parseFileLinkHref!
  assert.equal(parseFileLinkHref("file://evil-host/share/a.ts"), null);
  assert.equal(parseFileLinkHref("file://remote-host/share/a.ts#L10"), null);
  assert.equal(parseFileLinkHref("file:////evil-host/share/a.ts"), null);
  assert.equal(allowSafeAndFileUrlTransform("file://evil-host/share/a.ts", "href"), "");
  assert.equal(allowSafeAndFileUrlTransform("file://evil-host/share/a.ts"), "");
  assert.equal(allowSafeAndFileUrlTransform("file:////evil-host/share/a.ts", "href"), "");

  // MUST block XSS schemes while preserving standard https:// links
  assert.equal(allowSafeAndFileUrlTransform("javascript:alert(1)", "href"), "");
  assert.equal(allowSafeAndFileUrlTransform("JAVASCRIPT:alert(1)"), "");
  assert.equal(allowSafeAndFileUrlTransform("data:text/html,<script>alert(1)</script>", "href"), "");
  assert.equal(
    allowSafeAndFileUrlTransform("https://example.com/docs#intro", "href"),
    "https://example.com/docs#intro",
  );
});

test("rebindPromotedSubagentId: seamlessly promotes pending_* and codex_sub_* IDs to real transcript UUIDs by role/typeName", () => {
  const existingDone: SubagentSummary = {
    id: "11111111-1111-4111-8111-111111111111",
    parentTaskId: "task_1",
    harnessId: "agy",
    role: "Protocol Architect",
    typeName: "self",
    status: "completed",
    stepCount: 5,
    updatedAt: "2026-12-30T05:30:00.000Z",
  };
  const pendingFrontend: SubagentSummary = {
    id: "pending_4_0",
    parentTaskId: "task_1",
    harnessId: "agy",
    role: "Frontend Perf Engineer",
    typeName: "self",
    prompt: "Optimize 10k-line FileExplorerStagePane",
    status: "running",
    stepCount: 1,
    updatedAt: "2026-12-30T05:31:00.000Z",
  };
  const pendingResearcher: SubagentSummary = {
    id: "pending_4_1",
    parentTaskId: "task_1",
    harnessId: "agy",
    role: "Security Auditor",
    typeName: "research",
    status: "running",
    stepCount: 1,
    updatedAt: "2026-12-30T05:31:01.000Z",
  };

  const prevList = [existingDone, pendingFrontend, pendingResearcher];

  // Unchanged ID stays untouched
  assert.equal(
    rebindPromotedSubagentId(prevList, prevList, "pending_4_0"),
    "pending_4_0",
  );

  // Simultaneous promotion of two pending_* subagents -> matches the exact inspected one by role!
  const promotedFrontend: SubagentSummary = {
    ...pendingFrontend,
    id: "8d0160e2-224d-4308-98d8-2896b46fb117",
    stepCount: 4,
  };
  const promotedResearcher: SubagentSummary = {
    ...pendingResearcher,
    id: "9f998877-3344-4556-8999-aabbccddeeff",
    stepCount: 3,
  };
  const nextList = [existingDone, promotedFrontend, promotedResearcher];

  assert.equal(
    rebindPromotedSubagentId(prevList, nextList, "pending_4_0"),
    "8d0160e2-224d-4308-98d8-2896b46fb117",
  );
  assert.equal(
    rebindPromotedSubagentId(prevList, nextList, "pending_4_1"),
    "9f998877-3344-4556-8999-aabbccddeeff",
  );

  // Match by typeName when role is empty on placeholder
  const codexPlaceholder: SubagentSummary = {
    id: "codex_sub_1_explorer",
    parentTaskId: "task_2",
    harnessId: "codex",
    role: "",
    typeName: "explorer",
    status: "running",
    stepCount: 1,
    updatedAt: "2026-12-30T05:32:00.000Z",
  };
  const codexPromoted: SubagentSummary = {
    ...codexPlaceholder,
    id: "019415a0-1234-7000-8000-abcdef012345",
    role: "Codebase Explorer",
  };
  assert.equal(
    rebindPromotedSubagentId([codexPlaceholder], [codexPromoted], "codex_sub_1_explorer"),
    "019415a0-1234-7000-8000-abcdef012345",
  );

  // Fallback to getDefaultInspectSubagent (running first, else first item) when unknown ID disappears
  assert.equal(getDefaultInspectSubagent(nextList)?.id, "8d0160e2-224d-4308-98d8-2896b46fb117");
  assert.equal(
    rebindPromotedSubagentId([existingDone], nextList, "vanished_unknown_id"),
    "8d0160e2-224d-4308-98d8-2896b46fb117",
  );
  assert.equal(rebindPromotedSubagentId(prevList, [], "pending_4_0"), null);
});

test("parseInlineCodeFileReference: parses Codex/Claude inline code file:line spans (including Unicode en-dash) and rejects URLs, npm packages, flags, IPs, and code expressions", () => {
  // Single line with colon
  assert.deepEqual(
    parseInlineCodeFileReference("packages/daemon/src/handoff-builder.ts:288"),
    {
      path: "packages/daemon/src/handoff-builder.ts",
      basename: "handoff-builder.ts",
      startLine: 288,
      endLine: undefined,
      lineLabel: "L288",
    },
  );

  // Line range with Unicode en-dash (\u2013)
  assert.deepEqual(
    parseInlineCodeFileReference("controllers/ax/sandbox_facade_extra.go:119\u2013154"),
    {
      path: "controllers/ax/sandbox_facade_extra.go",
      basename: "sandbox_facade_extra.go",
      startLine: 119,
      endLine: 154,
      lineLabel: "L119-L154",
    },
  );

  // Hash #L10-L25 range
  assert.deepEqual(parseInlineCodeFileReference("src/App.tsx#L10-L25"), {
    path: "src/App.tsx",
    basename: "App.tsx",
    startLine: 10,
    endLine: 25,
    lineLabel: "L10-L25",
  });

  // Root well-known filenames & bare source files
  assert.deepEqual(parseInlineCodeFileReference("README.md"), {
    path: "README.md",
    basename: "README.md",
    startLine: undefined,
    endLine: undefined,
    lineLabel: undefined,
  });
  assert.deepEqual(parseInlineCodeFileReference("Dockerfile:14"), {
    path: "Dockerfile",
    basename: "Dockerfile",
    startLine: 14,
    endLine: undefined,
    lineLabel: "L14",
  });

  // Line:column and reversed :L55-L40 normalization
  assert.deepEqual(parseInlineCodeFileReference("src/server.ts:42:9"), {
    path: "src/server.ts",
    basename: "server.ts",
    startLine: 42,
    endLine: undefined,
    lineLabel: "L42",
  });
  assert.deepEqual(parseInlineCodeFileReference("src/server.ts:L55-L40"), {
    path: "src/server.ts",
    basename: "server.ts",
    startLine: 40,
    endLine: 55,
    lineLabel: "L40-L55",
  });

  // Delegates local file:// URIs to parseFileLinkHref
  assert.deepEqual(
    parseInlineCodeFileReference("file:///workspace/hando/README.md#L3-L8"),
    {
      path: "/workspace/hando/README.md",
      basename: "README.md",
      startLine: 3,
      endLine: 8,
      lineLabel: "L3-L8",
    },
  );

  // Strict rejections: URLs, @scope/pkg, host:port, CLI flags, node: builtins, operators/expressions, versions, domains
  const rejectedInputs = [
    "https://github.com/foo/bar.ts",
    "http://localhost:4310/index.html",
    "@hando/web",
    "@mui/material",
    "127.0.0.1:4310",
    "localhost:4311",
    "example.com",
    "v1.2.3",
    "--port=4310",
    "-p",
    "node:fs",
    "node:path",
    "a/b + c",
    "arr[0].ts",
    "render(App.tsx)",
    "Node.js",
    "xterm.js",
    "bun.sh",
    "",
    "   ",
    `src/${"a".repeat(250)}.ts`,
  ];

  for (const bad of rejectedInputs) {
    assert.equal(
      parseInlineCodeFileReference(bad),
      null,
      `Expected parseInlineCodeFileReference(${JSON.stringify(bad)}) to return null`,
    );
  }
});

test("parseExplorerSearchQuery & parseGotoLineInput: extracts :line, :start-end, file:line, and file#Lstart-Lend cleanly", () => {
  assert.deepEqual(parseExplorerSearchQuery(":250"), {
    fileQuery: "",
    targetLine: 250,
  });
  assert.deepEqual(parseExplorerSearchQuery(":250-270"), {
    fileQuery: "",
    targetLine: 250,
    targetEndLine: 270,
  });
  assert.deepEqual(parseExplorerSearchQuery(":270\u2013250"), {
    fileQuery: "",
    targetLine: 250,
    targetEndLine: 270,
  });
  assert.deepEqual(parseExplorerSearchQuery("App.tsx:128"), {
    fileQuery: "App.tsx",
    targetLine: 128,
  });
  assert.deepEqual(parseExplorerSearchQuery("src/server.ts#L40-L55"), {
    fileQuery: "src/server.ts",
    targetLine: 40,
    targetEndLine: 55,
  });
  // Mid-typing trailing colon keeps fileQuery stable without breaking fuzzy search
  assert.deepEqual(parseExplorerSearchQuery("App.tsx:"), {
    fileQuery: "App.tsx",
  });
  assert.deepEqual(parseExplorerSearchQuery("  FileExplorerStagePane.tsx  "), {
    fileQuery: "FileExplorerStagePane.tsx",
  });

  // Compact Go-To-Line toolbar input parser
  assert.deepEqual(parseGotoLineInput("250"), { startLine: 250 });
  assert.deepEqual(parseGotoLineInput(":250-270"), {
    startLine: 250,
    endLine: 270,
  });
  assert.deepEqual(parseGotoLineInput("L30\u2013L15"), {
    startLine: 15,
    endLine: 30,
  });
  assert.equal(parseGotoLineInput(""), null);
  assert.equal(parseGotoLineInput("abc"), null);
});

test("findPrecedingUserTurn: preserves multimodal attachments, stops on image-only turns without leaking Turn 1, and respects handoff boundaries", () => {
  const imageAttachment = {
    id: "att_img_2",
    kind: "image" as const,
    name: "crash-screenshot.png",
    mimeType: "image/png",
    filePath: "/tmp/crash-screenshot.png",
    url: "/api/attachments/att_img_2",
    size: 4096,
  };

  // 1. Image-only Turn 2 MUST return `{ prompt: "", attachments: [imageAttachment] }` and NEVER skip back to Turn 1's text!
  const imageOnlyEvents: UnifiedEvent[] = [
    {
      id: "u_turn1",
      taskId: "t_mm",
      harnessId: "claude-code",
      timestamp: "2026-12-30T06:00:00.000Z",
      type: "user_message",
      content: "Turn 1 historical prompt that must never leak",
    },
    {
      id: "a_turn1",
      taskId: "t_mm",
      harnessId: "claude-code",
      timestamp: "2026-12-30T06:00:03.000Z",
      type: "assistant_message",
      content: "Turn 1 completed.",
    },
    {
      id: "u_turn2_img",
      taskId: "t_mm",
      harnessId: "claude-code",
      timestamp: "2026-12-30T06:01:00.000Z",
      type: "user_message",
      content: "   ",
      attachments: [
        imageAttachment,
        { ...imageAttachment, id: "att_invalid", url: "" },
      ],
    },
    {
      id: "tc_turn2",
      taskId: "t_mm",
      harnessId: "claude-code",
      timestamp: "2026-12-30T06:01:02.000Z",
      type: "tool_call",
      toolName: "analyze_screenshot",
      inputSummary: "crash-screenshot.png",
    },
    {
      id: "err_turn2",
      taskId: "t_mm",
      harnessId: "claude-code",
      timestamp: "2026-12-30T06:01:04.000Z",
      type: "system_notice",
      level: "error",
      message: "Claude Code exited with code 1",
    },
  ];

  const mmItems = groupTimelineEvents(imageOnlyEvents);
  // mmItems: [0]=u_turn1, [1]=turn_1, [2]=u_turn2_img, [3]=turn_2, [4]=err_turn2
  assert.deepEqual(findPrecedingUserTurn(mmItems, 4), {
    prompt: "",
    attachments: [imageAttachment],
  });
  assert.equal(findPrecedingUserPrompt(mmItems, 4), "");

  // Empty user_message with NO valid replayable attachments also stops immediately (returns null, never leaks Turn 1)
  const emptyTurnEvents: UnifiedEvent[] = [
    imageOnlyEvents[0],
    imageOnlyEvents[1],
    {
      id: "u_turn2_empty",
      taskId: "t_mm",
      harnessId: "claude-code",
      timestamp: "2026-12-30T06:01:00.000Z",
      type: "user_message",
      content: "   ",
      attachments: [{ ...imageAttachment, id: "att_no_url", url: "" }],
    },
    imageOnlyEvents[4],
  ];
  const emptyTurnItems = groupTimelineEvents(emptyTurnEvents);
  assert.equal(findPrecedingUserTurn(emptyTurnItems, 3), null);

  // 2. Stops immediately at `handoff_created` boundary without crossing into previous agent's prompt
  const handoffBoundaryEvents: UnifiedEvent[] = [
    {
      id: "u_before_ho",
      taskId: "t_ho",
      harnessId: "claude-code",
      timestamp: "2026-12-30T06:02:00.000Z",
      type: "user_message",
      content: "Previous agent prompt before handoff",
    },
    {
      id: "ho_evt",
      taskId: "t_ho",
      harnessId: "claude-code",
      timestamp: "2026-12-30T06:02:10.000Z",
      type: "handoff_created",
      packetId: "ho_101",
      fromHarnessId: "claude-code",
      toHarnessId: "codex",
      mode: "transfer",
    },
    {
      id: "err_after_ho",
      taskId: "t_ho",
      harnessId: "codex",
      timestamp: "2026-12-30T06:02:12.000Z",
      type: "system_notice",
      level: "error",
      message: "Codex CLI failed to start",
    },
  ];
  const hoItems = groupTimelineEvents(handoffBoundaryEvents);
  assert.equal(findPrecedingUserTurn(hoItems, 2), null);

  // 3. Stops if passing > 1 assistant_turn before hitting a user_message
  const multiAssistantEvents: UnifiedEvent[] = [
    {
      id: "u_old",
      taskId: "t_gap",
      harnessId: "codex",
      timestamp: "2026-12-30T06:03:00.000Z",
      type: "user_message",
      content: "Old prompt across two assistant turns",
    },
    {
      id: "a_gap_1",
      taskId: "t_gap",
      harnessId: "codex",
      timestamp: "2026-12-30T06:03:01.000Z",
      type: "assistant_message",
      content: "First turn",
    },
    {
      id: "appr_gap",
      taskId: "t_gap",
      harnessId: "codex",
      timestamp: "2026-12-30T06:03:02.000Z",
      type: "approval_request",
      approvalId: "appr_1",
      action: "exec",
      detail: "rm -rf dist",
    },
    {
      id: "a_gap_2",
      taskId: "t_gap",
      harnessId: "codex",
      timestamp: "2026-12-30T06:03:03.000Z",
      type: "assistant_message",
      content: "Second turn",
    },
    {
      id: "err_gap",
      taskId: "t_gap",
      harnessId: "codex",
      timestamp: "2026-12-30T06:03:04.000Z",
      type: "system_notice",
      level: "error",
      message: "Failed",
    },
  ];
  const gapItems = groupTimelineEvents(multiAssistantEvents);
  assert.equal(findPrecedingUserTurn(gapItems, 4), null);
});

test("resolveTimelineSearchJump: resolves exact targetEventId ordinal across multiple hits and falls back cleanly on cross-context multi-token queries", () => {
  const events: UnifiedEvent[] = [
    {
      id: "u_1",
      taskId: "t_jump",
      harnessId: "codex",
      timestamp: "2026-12-30T06:10:00.000Z",
      type: "user_message",
      content: "Inspect warm_pool_policy startup latency",
    },
    {
      id: "tc_1",
      taskId: "t_jump",
      harnessId: "codex",
      timestamp: "2026-12-30T06:10:01.000Z",
      type: "tool_call",
      toolName: "read_file",
      inputSummary: "pkg/pool/warm_pool_policy.go",
    },
    {
      id: "a_1",
      taskId: "t_jump",
      harnessId: "codex",
      timestamp: "2026-12-30T06:10:02.000Z",
      type: "assistant_message",
      content: "Checked initial warm_pool_policy defaults.",
    },
    {
      id: "u_2",
      taskId: "t_jump",
      harnessId: "codex",
      timestamp: "2026-12-30T06:11:00.000Z",
      type: "user_message",
      content: "Now tighten idle eviction threshold",
    },
    {
      id: "tc_2",
      taskId: "t_jump",
      harnessId: "codex",
      timestamp: "2026-12-30T06:11:01.000Z",
      type: "tool_call",
      toolName: "edit_file",
      inputSummary: "Updated warm_pool_policy scaleDownTTL",
    },
    {
      id: "tr_2",
      taskId: "t_jump",
      harnessId: "codex",
      timestamp: "2026-12-30T06:11:02.000Z",
      type: "tool_result",
      toolName: "edit_file",
      ok: true,
      outputSummary: "Patched warm_pool_policy.go",
    },
    {
      id: "a_2",
      taskId: "t_jump",
      harnessId: "codex",
      timestamp: "2026-12-30T06:11:03.000Z",
      type: "assistant_message",
      thinking: "Verifying warm_pool_policy invariants",
      content: "Updated scaleDownTTL and verified tests.",
    },
  ];

  const items = groupTimelineEvents(events);
  // items: [0]=u_1 (matches), [1]=turn_tc_1 (matches), [2]=u_2 (no match), [3]=turn_tc_2 (matches)
  assert.deepEqual(matchTimelineItems(items, "warm_pool_policy"), [0, 1, 3]);

  // 1. Exact targetEventId ordinal resolution for 2nd/3rd hits (reply, tool_call, merged tool_result)
  assert.deepEqual(resolveTimelineSearchJump(items, "warm_pool_policy", "a_1"), {
    effectiveQuery: "warm_pool_policy",
    ordinal: 1,
  });
  assert.deepEqual(resolveTimelineSearchJump(items, "warm_pool_policy", "a_2"), {
    effectiveQuery: "warm_pool_policy",
    ordinal: 2,
  });
  assert.deepEqual(resolveTimelineSearchJump(items, "warm_pool_policy", "tc_2"), {
    effectiveQuery: "warm_pool_policy",
    ordinal: 2,
  });
  assert.deepEqual(resolveTimelineSearchJump(items, "warm_pool_policy", "tr_2"), {
    effectiveQuery: "warm_pool_policy",
    ordinal: 2,
  });

  // 2. Multi-token cross-context query ("ax-apiserver warm_pool_policy") where "ax-apiserver" is in repoPath/branch
  assert.deepEqual(
    resolveTimelineSearchJump(
      items,
      "ax-apiserver warm_pool_policy",
      "a_2",
      "warm_pool_policy",
    ),
    {
      effectiveQuery: "warm_pool_policy",
      ordinal: 2,
    },
  );

  // Fallback via matching whitespace tokens even without snippetMatchText
  assert.deepEqual(
    resolveTimelineSearchJump(items, "ax-apiserver scaleDownTTL", "tc_2"),
    {
      effectiveQuery: "scaleDownTTL",
      ordinal: 0,
    },
  );
});

test("formatRelativeWorkspacePath: normalizes Windows backslashes, trailing slashes, and drive-letter casing", () => {
  assert.equal(
    formatRelativeWorkspacePath(
      "c:/Users/dev/repo/src/App.tsx",
      "C:\\Users\\dev\\repo",
    ),
    "src/App.tsx",
  );
  assert.equal(
    formatRelativeWorkspacePath(
      "C:\\Users\\dev\\repo\\packages\\web\\src\\main.tsx",
      "c:/Users/dev/repo/",
    ),
    "packages/web/src/main.tsx",
  );
  assert.equal(
    formatRelativeWorkspacePath("c:/Users/dev/repo/", "C:\\Users\\dev\\repo\\"),
    ".",
  );
  assert.equal(
    formatRelativeWorkspacePath("D:\\other\\file.ts", "C:\\Users\\dev\\repo"),
    "D:/other/file.ts",
  );
});

test("gitCommitHelpers: formatConciseCommitTimestamp formats same-year MM-DD HH:mm, cross-year YYYY-MM-DD HH:mm, and invalid strings cleanly", () => {
  // Deterministic UTC+8 (+480 min) checks
  assert.equal(
    formatConciseCommitTimestamp("2026-12-30T06:40:15.000Z", {
      nowYear: 2026,
      utcOffsetMinutes: 480,
    }),
    "12-30 14:40",
  );
  assert.equal(
    formatConciseCommitTimestamp("2025-04-08T01:05:00.000Z", {
      nowYear: 2026,
      utcOffsetMinutes: 480,
    }),
    "2025-04-08 09:05",
  );
  // ISO string with explicit +08:00 timezone
  assert.equal(
    formatConciseCommitTimestamp("2026-12-30T14:40:00+08:00", {
      nowYear: 2026,
      utcOffsetMinutes: 480,
    }),
    "12-30 14:40",
  );
  // Empty and unparseable strings
  assert.equal(formatConciseCommitTimestamp(""), "");
  assert.equal(formatConciseCommitTimestamp("   "), "");
  assert.equal(formatConciseCommitTimestamp("not-a-timestamp"), "not-a-timestamp");
});

test("gitCommitHelpers: buildCommitReviewPrompt cites shortSha, subject, changed files, and single-file diff snippets bilingually", () => {
  const changedFiles = [
    { path: "packages/web/src/components/DiffStagePane.tsx", status: "M" as const },
    {
      path: "packages/web/src/utils/gitCommitHelpers.ts",
      status: "A" as const,
    },
    {
      path: "packages/web/src/utils/modern.ts",
      oldPath: "packages/web/src/utils/legacy.ts",
      status: "R" as const,
    },
  ];

  // 1. Overview commit review prompt (Chinese)
  const zhOverview = buildCommitReviewPrompt({
    shortSha: "a1b2c3d",
    subject: "feat(web): add interactive git commit diff inspector",
    changedFiles,
    isZh: true,
  });
  assert.match(zhOverview, /`a1b2c3d`/);
  assert.match(zhOverview, /feat\(web\): add interactive git commit diff inspector/);
  assert.match(zhOverview, /涉及的 3 个变更文件/);
  assert.match(zhOverview, /- \[M\] `packages\/web\/src\/components\/DiffStagePane\.tsx`/);
  assert.match(
    zhOverview,
    /- \[R\] `packages\/web\/src\/utils\/legacy\.ts -> packages\/web\/src\/utils\/modern\.ts`/,
  );

  // 2. Overview commit review prompt (English) with >20 files overflow
  const manyFiles = Array.from({ length: 23 }, (_, i) => ({
    path: `src/file_${i + 1}.ts`,
    status: "M" as const,
  }));
  const enOverview = buildCommitReviewPrompt({
    shortSha: "f00baa9",
    subject: "refactor(core): tighten workspace path checks",
    changedFiles: manyFiles,
    isZh: false,
  });
  assert.match(enOverview, /Please review Git commit `f00baa9`/);
  assert.match(enOverview, /across 23 changed files:/);
  assert.match(enOverview, /…and 3 more changed files/);

  // 3. Single-file commit review prompt with inline diff snippet (Chinese & English)
  const sampleDiff = [
    "@@ -10,2 +10,3 @@",
    " const mode = 'working';",
    "+const allowCommits = true;",
  ].join("\n");
  const zhSingleFile = buildCommitReviewPrompt({
    shortSha: "a1b2c3d",
    subject: "feat(web): add interactive git commit diff inspector",
    selectedFile: "packages/web/src/components/DiffStagePane.tsx",
    selectedFileStatus: "M",
    additions: 1,
    deletions: 0,
    rawDiff: sampleDiff,
    isBinary: false,
    isZh: true,
  });
  assert.match(zhSingleFile, /Git 提交 `a1b2c3d`/);
  assert.match(zhSingleFile, /文件 `packages\/web\/src\/components\/DiffStagePane\.tsx`/);
  assert.match(zhSingleFile, /\+1 \/ -0/);
  assert.match(zhSingleFile, /```diff\n@@ -10,2 \+10,3 @@/);

  // Binary or oversized diffs omit inline ```diff fence cleanly
  const enBinaryFile = buildCommitReviewPrompt({
    shortSha: "a1b2c3d",
    subject: "chore: update logo",
    selectedFile: "assets/logo.png",
    selectedFileOldPath: "assets/old-logo.png",
    selectedFileStatus: "R",
    rawDiff: "Binary files differ",
    isBinary: true,
    isZh: false,
  });
  assert.match(enBinaryFile, /`assets\/logo\.png` \(assets\/old-logo\.png -> assets\/logo\.png\)/);
  assert.match(enBinaryFile, /Git commit `a1b2c3d` \(chore: update logo\)/);
  assert.doesNotMatch(enBinaryFile, /```diff/);
});

test("gitCommitHelpers: normalizers and setBoundedCacheEntry handle flat/wrapped API payloads and LRU eviction", () => {
  assert.equal(normalizeGitStatusCode("R100"), "R");
  assert.equal(normalizeGitStatusCode("A"), "A");
  assert.equal(normalizeGitStatusCode("D"), "D");
  assert.equal(normalizeGitStatusCode(""), "M");

  const log = normalizeGitLogResponse({
    available: true,
    branch: "main",
    commits: [
      {
        sha: "1234567890abcdef1234567890abcdef12345678",
        shortSha: "1234567",
        subject: "feat: wave 14 commit log",
        authorName: "Alice",
        authoredAt: "2026-12-30T06:40:00Z",
      },
    ],
  });
  assert.equal(log.available, true);
  assert.equal(log.branch, "main");
  assert.equal(log.commits.length, 1);
  assert.equal(log.commits[0].shortSha, "1234567");

  const detail = normalizeGitCommitDetailResponse({
    sha: "1234567890abcdef1234567890abcdef12345678",
    shortSha: "1234567",
    subject: "feat: wave 14 commit log",
    body: "Detailed body line 1\nDetailed body line 2\n\n",
    authorName: "Alice",
    authoredAt: "2026-12-30T06:40:00Z",
    diffStat: " 1 file changed, 12 insertions(+)",
    changedFiles: [{ path: "src/index.ts", status: "M" }],
  });
  assert.equal(detail.body, "Detailed body line 1\nDetailed body line 2");
  assert.equal(detail.changedFiles.length, 1);
  assert.equal(detail.changedFiles[0].status, "M");

  const fileDiff = normalizeGitCommitFileDiffResponse(
    {
      sha: "1234567890abcdef",
      file: "src/index.ts",
      status: "M",
      isBinary: false,
      truncated: false,
      diff: "@@ -1,1 +1,2 @@\n export const a = 1;\n+export const b = 2;",
    },
    "1234567890abcdef",
    "src/index.ts",
  );
  assert.equal(fileDiff.file, "src/index.ts");
  assert.equal(fileDiff.status, "M");
  assert.match(fileDiff.diff, /\+export const b = 2;/);

  // Bounded cache evicts oldest and refreshes updated keys
  const cache = new Map<string, number>();
  setBoundedCacheEntry(cache, "k1", 1, 2);
  setBoundedCacheEntry(cache, "k2", 2, 2);
  setBoundedCacheEntry(cache, "k1", 10, 2); // refreshes k1 recency so k2 is now oldest
  setBoundedCacheEntry(cache, "k3", 3, 2);
  assert.deepEqual(Array.from(cache.entries()), [
    ["k1", 10],
    ["k3", 3],
  ]);
});

test("gitCommitHelpers: parseInlineCommitShaReference accepts 7..40 mixed hex SHAs and rejects pure numbers, hex-letter English words, uppercase, short tokens, and paths", () => {
  // Valid inline commit SHAs (7..40 lowercase hex with >=1 digit AND >=1 a-f letter)
  assert.equal(parseInlineCommitShaReference("302e658"), "302e658");
  assert.equal(parseInlineCommitShaReference("  f4814c2  "), "f4814c2");
  assert.equal(parseInlineCommitShaReference("bff0e979a"), "bff0e979a");
  assert.equal(
    parseInlineCommitShaReference("302e658abcdef1234567890abcdef1234567890a"),
    "302e658abcdef1234567890abcdef1234567890a",
  );

  // Zero-false-positive rejections
  assert.equal(parseInlineCommitShaReference("1234567"), null);
  assert.equal(parseInlineCommitShaReference("12345678"), null);
  assert.equal(parseInlineCommitShaReference("deadbeef"), null);
  assert.equal(parseInlineCommitShaReference("feedback"), null);
  assert.equal(parseInlineCommitShaReference("facade"), null);
  assert.equal(parseInlineCommitShaReference("defaced"), null);
  assert.equal(parseInlineCommitShaReference("cabbage"), null);
  assert.equal(parseInlineCommitShaReference("302E658"), null);
  assert.equal(parseInlineCommitShaReference("f4814c"), null);
  assert.equal(
    parseInlineCommitShaReference("302e658abcdef1234567890abcdef1234567890ab"),
    null,
  );
  assert.equal(parseInlineCommitShaReference("src/a.ts"), null);
  assert.equal(parseInlineCommitShaReference("302e658:10"), null);
  assert.equal(parseInlineCommitShaReference(""), null);
  assert.equal(parseInlineCommitShaReference(null), null);
  assert.equal(parseInlineCommitShaReference(undefined), null);
});

test("exportSessionMarkdown: doesTimelineContainEventId detects user events, assistant replies, tool calls/results, and plan steps", () => {
  const events: UnifiedEvent[] = [
    {
      id: "u_old",
      taskId: "t_sync",
      harnessId: "codex",
      timestamp: "2026-12-30T06:50:00.000Z",
      type: "user_message",
      content: "Check parseInlineCommitShaReference",
    },
    {
      id: "tc_old",
      taskId: "t_sync",
      harnessId: "codex",
      timestamp: "2026-12-30T06:50:01.000Z",
      type: "tool_call",
      toolName: "read_file",
      inputSummary: "gitCommitHelpers.ts",
    },
    {
      id: "tr_old",
      taskId: "t_sync",
      harnessId: "codex",
      timestamp: "2026-12-30T06:50:02.000Z",
      type: "tool_result",
      toolName: "read_file",
      ok: true,
      outputSummary: "384 lines",
    },
    {
      id: "a_old",
      taskId: "t_sync",
      harnessId: "codex",
      timestamp: "2026-12-30T06:50:03.000Z",
      type: "assistant_message",
      content: "Reviewed gitCommitHelpers.ts",
    },
  ];

  const items = groupTimelineEvents(events);
  assert.equal(doesTimelineContainEventId(items, "u_old"), true);
  assert.equal(doesTimelineContainEventId(items, "tc_old"), true);
  assert.equal(doesTimelineContainEventId(items, "tr_old"), true);
  assert.equal(doesTimelineContainEventId(items, "a_old"), true);
  assert.equal(doesTimelineContainEventId(items, "a_newer_on_disk"), false);
  assert.equal(doesTimelineContainEventId(items, ""), false);
  assert.equal(doesTimelineContainEventId(items, undefined), false);
});

test("parseMermaidDiagram: parses Hando README.md flowchart TB architecture diagram with subgraphs, quoted labels, and bidirectional edges", () => {
  const readmeArchMermaid = `
flowchart TB
  subgraph Web["Web Workbench (@hando/web · React 19 + MUI MD3)"]
    Left["左侧导航栏: 工作台总览入口 · 三级会话树与置顶 · 实时额度与 Token 面板"]
    Center["主画布: 流式时间线 · 92+ 子 Agent 实时透视抽屉 · 失败轮次一键重试 · 双栏分叉竞技场"]
    Right["右侧四合一工作台: 共享 Chromium 舞台 · 保活 PTY 终端 · 双模式双行号 Git Diff · 代码浏览 Files"]
    Tools["极客工具链: ⌘K/⌘⇧F 跨会话全文搜索 · ⌘F 会话检索 · @file 引用 · 动态 / 模板 · ? 快捷键"]
  end

  subgraph Daemon["Local Control-Plane Daemon (@hando/daemon · HTTP + WebSocket)"]
    Runner["Harness Runner: 结构化流解析 · 并发队列 · ⌘+Enter 即时打断"]
    Handoff["Handoff Engine: 原 Agent 总结 · 新 Agent 消化全量历史 · 快速快照"]
    Sync["Session Importer · Subagent Inspector & Cross-Task Search: 按需监听与全文检索"]
    GitSvc["Git · Worktree & File Explorer: 独立分支隔离 · 未提交与历史提交 Diff · 工作区源码检索"]
    StageSvc["Shared Stage: Playwright/CDP 浏览器 + 内置 Browser MCP + PTY 会话管理"]
  end

  subgraph Contracts["Protocol & Adapters (@hando/protocol · @hando/adapters)"]
    Adapters["统一适配器注册表 · 真实模型型号探测 · 剩余配额与本地用量采集"]
  end

  subgraph Harnesses["本机已安装的 AI Agent CLI"]
    H1["Codex CLI"]
    H2["Claude Code"]
    H3["Antigravity"]
    H4["DeepSeek Harness"]
    H5["OpenCode"]
  end

  Web <-->|"HTTP REST + WebSocket 实时事件流"| Daemon
  Daemon --> Contracts
  Contracts <--> Harnesses
`;

  const parsed = parseMermaidDiagram(readmeArchMermaid);
  assert.equal(parsed.kind, "flowchart");
  if (parsed.kind !== "flowchart") return;

  assert.equal(parsed.direction, "TB");
  assert.equal(parsed.subgraphs.length, 4);
  assert.deepEqual(
    parsed.subgraphs.map((sg) => [sg.id, sg.title, sg.nodeIds.length]),
    [
      ["Web", "Web Workbench (@hando/web · React 19 + MUI MD3)", 4],
      ["Daemon", "Local Control-Plane Daemon (@hando/daemon · HTTP + WebSocket)", 5],
      ["Contracts", "Protocol & Adapters (@hando/protocol · @hando/adapters)", 1],
      ["Harnesses", "本机已安装的 AI Agent CLI", 5],
    ],
  );

  assert.equal(parsed.nodes.length, 15);
  const leftNode = parsed.nodes.find((n) => n.id === "Left");
  assert.ok(leftNode);
  assert.equal(leftNode.subgraphId, "Web");
  assert.equal(leftNode.shape, "rect");
  assert.match(leftNode.label[0], /^左侧导航栏:/);

  assert.equal(parsed.edges.length, 3);
  assert.deepEqual(parsed.edges[0], {
    from: "Web",
    to: "Daemon",
    label: "HTTP REST + WebSocket 实时事件流",
    lineStyle: "solid",
    arrowStart: true,
    arrowEnd: true,
  });
  assert.deepEqual(parsed.edges[1], {
    from: "Daemon",
    to: "Contracts",
    label: undefined,
    lineStyle: "solid",
    arrowStart: false,
    arrowEnd: true,
  });
  assert.deepEqual(parsed.edges[2], {
    from: "Contracts",
    to: "Harnesses",
    label: undefined,
    lineStyle: "solid",
    arrowStart: true,
    arrowEnd: true,
  });
});

test("parseMermaidDiagram: parses flowchart LR shapes, edge labels, cycles, &-groups, comments, frontmatter, and style directives cleanly", () => {
  const cyclicFlow = `---
title: Handoff Retry Cycle
---
%%{init: {'theme': 'neutral'}}%%
flowchart LR
  %% Full-line comment should be stripped
  Start(["Start Run"]) --> Check{Decision}
  Check -->|Yes| Store[("Local Cache<br/>SQLite / JSON")] ==> Done(Complete)
  Check -.->|Fallback| Start
  A & B -- Merge --> Check
  classDef accent fill:#e8f0fe,stroke:#1a73e8
  class Start,Done accent
  style Check stroke-width:2px
  linkStyle 0 stroke:#1a73e8
`;

  const parsed = parseMermaidDiagram(cyclicFlow);
  assert.equal(parsed.kind, "flowchart");
  if (parsed.kind !== "flowchart") return;

  assert.equal(parsed.direction, "LR");
  const byId = new Map(parsed.nodes.map((n) => [n.id, n]));
  assert.equal(byId.get("Start")?.shape, "stadium");
  assert.deepEqual(byId.get("Start")?.label, ["Start Run"]);
  assert.equal(byId.get("Check")?.shape, "diamond");
  assert.deepEqual(byId.get("Check")?.label, ["Decision"]);
  assert.equal(byId.get("Store")?.shape, "cylinder");
  assert.deepEqual(byId.get("Store")?.label, ["Local Cache", "SQLite / JSON"]);
  assert.equal(byId.get("Done")?.shape, "round");
  assert.equal(byId.get("A")?.shape, "rect");
  assert.equal(byId.get("B")?.shape, "rect");

  // Start->Check, Check->Store, Store==>Done, Check-.->Start, A-->Check, B-->Check
  assert.equal(parsed.edges.length, 6);
  assert.deepEqual(parsed.edges[1], {
    from: "Check",
    to: "Store",
    label: "Yes",
    lineStyle: "solid",
    arrowStart: false,
    arrowEnd: true,
  });
  assert.deepEqual(parsed.edges[2], {
    from: "Store",
    to: "Done",
    label: undefined,
    lineStyle: "thick",
    arrowStart: false,
    arrowEnd: true,
  });
  assert.deepEqual(parsed.edges[3], {
    from: "Check",
    to: "Start",
    label: "Fallback",
    lineStyle: "dotted",
    arrowStart: false,
    arrowEnd: true,
  });
  assert.equal(parsed.edges[4].label, "Merge");
  assert.equal(parsed.edges[5].label, "Merge");

  // Multi-line label cap at 3 lines
  assert.deepEqual(cleanMermaidLabel("L1<br/>L2<br>L3\\nL4"), ["L1", "L2", "L3 …"]);
});

test("parseMermaidDiagram: parses sequenceDiagram with participant/actor, autonumber, ->> / -->>, self-messages, Note over, and control blocks", () => {
  const seqSource = `
sequenceDiagram
  autonumber
  actor User as 开发者
  participant Web as Web Workbench
  participant Daemon as Hando Daemon

  User->>+Web: 点击「跨 Agent 交接」
  Web->>Daemon: POST /api/tasks/:id/handoffs
  Daemon->>Daemon: 构建无损上下文快照
  Note over Web,Daemon: WebSocket 实时流式推送事件
  alt target_digest 模式
    Daemon-->>-Web: 200 OK (完整清洗历史路径)
  else quick_snapshot 模式
    Daemon--)Web: 200 OK (0 Token 快照)
  end
  Daemon-xCLI: 超时旧进程安全回收
`;

  const parsed = parseMermaidDiagram(seqSource);
  assert.equal(parsed.kind, "sequence");
  if (parsed.kind !== "sequence") return;

  assert.equal(parsed.autonumber, true);
  // 3 declared + 1 implicit participant (`CLI`)
  assert.equal(parsed.participants.length, 4);
  assert.equal(parsed.participants[0].id, "User");
  assert.equal(parsed.participants[0].actor, true);
  assert.deepEqual(parsed.participants[0].label, ["开发者"]);
  assert.equal(parsed.participants[1].id, "Web");
  assert.deepEqual(parsed.participants[1].label, ["Web Workbench"]);
  assert.equal(parsed.participants[3].id, "CLI");

  // 6 messages + 1 Note over = 7 items (alt/else/end flattened cleanly)
  assert.equal(parsed.items.length, 7);

  const selfMsg = parsed.items[2];
  assert.equal(selfMsg.kind, "message");
  if (selfMsg.kind === "message") {
    assert.equal(selfMsg.from, "Daemon");
    assert.equal(selfMsg.to, "Daemon");
    assert.equal(selfMsg.number, 3);
    assert.deepEqual(selfMsg.text, ["构建无损上下文快照"]);
  }

  const noteItem = parsed.items[3];
  assert.deepEqual(noteItem, {
    kind: "note",
    placement: "over",
    participants: ["Web", "Daemon"],
    text: ["WebSocket 实时流式推送事件"],
  });

  const dashedReply = parsed.items[4];
  assert.equal(dashedReply.kind, "message");
  if (dashedReply.kind === "message") {
    assert.equal(dashedReply.lineStyle, "dashed");
    assert.equal(dashedReply.arrowHead, "filled");
    assert.equal(dashedReply.number, 4);
  }

  const crossMsg = parsed.items[6];
  assert.equal(crossMsg.kind, "message");
  if (crossMsg.kind === "message") {
    assert.equal(crossMsg.arrowHead, "cross");
    assert.equal(crossMsg.to, "CLI");
  }
});

test("parseMermaidDiagram: returns { kind: 'unsupported' } cleanly on erDiagram, pie, gantt, empty, or node-less inputs", () => {
  assert.equal(parseMermaidDiagram("").kind, "unsupported");
  assert.equal(parseMermaidDiagram("   \n  %% only comments \n ").kind, "unsupported");

  const er = parseMermaidDiagram("erDiagram\n  TASK ||--o{ EVENT : contains");
  assert.equal(er.kind, "unsupported");
  if (er.kind === "unsupported") {
    assert.equal(er.diagramType, "erDiagram");
  }

  const pie = parseMermaidDiagram('pie title Quotas\n  "Codex" : 60\n  "Claude" : 40');
  assert.equal(pie.kind, "unsupported");
  if (pie.kind === "unsupported") {
    assert.equal(pie.diagramType, "pie");
  }

  assert.equal(parseMermaidDiagram("flowchart TD\n  %% empty body").kind, "unsupported");
  assert.equal(
    parseMermaidDiagram("sequenceDiagram\n  participant A\n  participant B").kind,
    "unsupported",
  );
});

test("buildFlowchartLayout & buildSequenceLayout: compute deterministic non-overlapping coordinates for cyclic graphs, README subgraphs, and hyphenated sequence actors", () => {
  // 1. Pure cycle A --> B --> C --> A terminates cleanly with finite positive coordinates
  const pureCycle = parseMermaidDiagram(
    "flowchart LR\n  A([Init]) --> B{Loop?} -->|Continue| C[Step] -.->|Repeat| A\n  C --> C",
  );
  assert.equal(pureCycle.kind, "flowchart");
  if (pureCycle.kind === "flowchart") {
    const layout = buildFlowchartLayout(pureCycle);
    assert.ok(layout.width > 100 && Number.isFinite(layout.width));
    assert.ok(layout.height > 60 && Number.isFinite(layout.height));
    assert.equal(layout.nodes.length, 3);
    assert.equal(layout.edges.length, 4);
    for (const node of layout.nodes) {
      assert.ok(Number.isFinite(node.x) && Number.isFinite(node.y));
      assert.ok(node.w > 0 && node.h > 0);
    }
  }

  // 2. Subgraph hierarchy keeps all child nodes strictly bounded inside their parent subgraph box
  const subFlow = parseMermaidDiagram(
    'flowchart TB\n  subgraph LayerA["Frontend"]\n    N1["Sidebar"]\n    N2["Canvas"]\n  end\n  subgraph LayerB["Daemon"]\n    N3["Runner"]\n  end\n  LayerA <-->|WS| LayerB',
  );
  assert.equal(subFlow.kind, "flowchart");
  if (subFlow.kind === "flowchart") {
    const layout = buildFlowchartLayout(subFlow);
    const sgA = layout.subgraphs.find((s) => s.id === "LayerA")!;
    const sgB = layout.subgraphs.find((s) => s.id === "LayerB")!;
    assert.ok(sgA && sgB);
    assert.ok(sgB.y >= sgA.y + sgA.h + 40, "LayerB must be stacked cleanly below LayerA");
    for (const cid of ["N1", "N2"]) {
      const child = layout.nodes.find((n) => n.id === cid)!;
      assert.ok(child.x >= sgA.x && child.x + child.w <= sgA.x + sgA.w);
      assert.ok(child.y >= sgA.y && child.y + child.h <= sgA.y + sgA.h);
    }
  }

  // 3. Hyphenated harness participant IDs in sequenceDiagram + layout bounds
  const hyphenSeq = parseMermaidDiagram(
    "sequenceDiagram\n  claude-code->>codex-cli: Handoff context\n  Note right of codex-cli: Worktree synced\n  codex-cli-->>claude-code: Completed",
  );
  assert.equal(hyphenSeq.kind, "sequence");
  if (hyphenSeq.kind === "sequence") {
    assert.deepEqual(
      hyphenSeq.participants.map((p) => p.id),
      ["claude-code", "codex-cli"],
    );
    const seqLayout = buildSequenceLayout(hyphenSeq);
    assert.ok(seqLayout.width > 200 && Number.isFinite(seqLayout.width));
    assert.ok(seqLayout.height > 120 && Number.isFinite(seqLayout.height));
    assert.equal(seqLayout.participants.length, 2);
    assert.equal(seqLayout.rows.length, 3);
  }
});

test("buildFlowchartLayout: bows multi-rank skip-edges around intermediate obstacles and keeps Bezier midpoint labels inside normalized SVG bounds", () => {
  // 1. Canonical 3-rank horizontal skip-edge: A --> B --> C plus A -->|WebSocket| C
  const parsedLr = parseMermaidDiagram(
    "flowchart LR\n  A --> B --> C\n  A -->|WebSocket| C",
  );
  assert.equal(parsedLr.kind, "flowchart");
  if (parsedLr.kind === "flowchart") {
    const layout = buildFlowchartLayout(parsedLr);
    assert.equal(layout.viewBox, `0 0 ${layout.width} ${layout.height}`);

    const nodeB = layout.nodes.find((n) => n.id === "B");
    const skipEdge = layout.edges.find((e) => e.label === "WebSocket");
    assert.ok(nodeB, "Intermediate node B must exist");
    assert.ok(skipEdge, "Labeled skip-edge A -> C must exist");

    // Verify (labelX, labelY) is strictly OUTSIDE intermediate node B's bounding box [B.x, B.x + B.w] × [B.y, B.y + B.h]
    const insideNodeB =
      skipEdge.labelX >= nodeB.x &&
      skipEdge.labelX <= nodeB.x + nodeB.w &&
      skipEdge.labelY >= nodeB.y &&
      skipEdge.labelY <= nodeB.y + nodeB.h;
    assert.equal(
      insideNodeB,
      false,
      `Skip-edge label (${skipEdge.labelX}, ${skipEdge.labelY}) must lie outside intermediate node B [${nodeB.x}..${nodeB.x + nodeB.w}] × [${nodeB.y}..${nodeB.y + nodeB.h}]`,
    );

    // Even the full pill rect around (labelX, labelY) must not overlap node B
    const pillOverlapB =
      skipEdge.labelX + skipEdge.labelW / 2 > nodeB.x &&
      skipEdge.labelX - skipEdge.labelW / 2 < nodeB.x + nodeB.w &&
      skipEdge.labelY + skipEdge.labelH / 2 > nodeB.y &&
      skipEdge.labelY - skipEdge.labelH / 2 < nodeB.y + nodeB.h;
    assert.equal(pillOverlapB, false, "Skip-edge label pill box must completely clear intermediate node B");

    // Verify (labelX, labelY) and pill box are strictly inside [0..layout.width] × [0..layout.height]
    assert.ok(
      skipEdge.labelX >= 0 &&
        skipEdge.labelX <= layout.width &&
        skipEdge.labelY >= 0 &&
        skipEdge.labelY <= layout.height,
      `Skip-edge label (${skipEdge.labelX}, ${skipEdge.labelY}) must sit inside [0..${layout.width}] × [0..${layout.height}]`,
    );
    assert.ok(
      skipEdge.labelX - skipEdge.labelW / 2 >= 0 &&
        skipEdge.labelX + skipEdge.labelW / 2 <= layout.width &&
        skipEdge.labelY - skipEdge.labelH / 2 >= 0 &&
        skipEdge.labelY + skipEdge.labelH / 2 <= layout.height,
      "Full skip-edge label pill must not be clipped by SVG viewBox",
    );
  }

  // 2. 4-rank LR topology with forward skip-edge AND backward cycle edge: arcs bow on opposite sides without collision
  const parsedWave16 = parseMermaidDiagram(
    "flowchart LR\n  UI --> Stage --> Runner --> Watcher\n  UI -->|WebSocket /ws| Runner\n  Watcher -.->|Reconnect| UI",
  );
  assert.equal(parsedWave16.kind, "flowchart");
  if (parsedWave16.kind === "flowchart") {
    const layout = buildFlowchartLayout(parsedWave16);
    const stageNode = layout.nodes.find((n) => n.id === "Stage")!;
    const forwardSkip = layout.edges.find((e) => e.label === "WebSocket /ws")!;
    const backwardArc = layout.edges.find((e) => e.label === "Reconnect")!;
    assert.ok(stageNode && forwardSkip && backwardArc);
    assert.ok(
      forwardSkip.labelY + forwardSkip.labelH / 2 < stageNode.y,
      "Forward skip-edge arches cleanly above intermediate row",
    );
    assert.ok(
      backwardArc.labelY - backwardArc.labelH / 2 > stageNode.y + stageNode.h,
      "Backward edge arches cleanly below intermediate row",
    );
    assert.ok(
      forwardSkip.labelY > 0 && backwardArc.labelY < layout.height,
      "Both top and bottom arcs remain inside normalized [0..height] viewBox",
    );
  }

  // 3. Vertical TB skip-edge also clears intermediate node B horizontally and stays inside [0..width] × [0..height]
  const parsedTb = parseMermaidDiagram(
    "flowchart TB\n  A --> B --> C\n  A -->|Direct RPC| C",
  );
  assert.equal(parsedTb.kind, "flowchart");
  if (parsedTb.kind === "flowchart") {
    const layout = buildFlowchartLayout(parsedTb);
    const nodeB = layout.nodes.find((n) => n.id === "B")!;
    const skipEdge = layout.edges.find((e) => e.label === "Direct RPC")!;
    assert.ok(nodeB && skipEdge);
    const insideB =
      skipEdge.labelX >= nodeB.x &&
      skipEdge.labelX <= nodeB.x + nodeB.w &&
      skipEdge.labelY >= nodeB.y &&
      skipEdge.labelY <= nodeB.y + nodeB.h;
    assert.equal(insideB, false);
    assert.ok(
      skipEdge.labelX - skipEdge.labelW / 2 >= 0 &&
        skipEdge.labelX + skipEdge.labelW / 2 <= layout.width &&
        skipEdge.labelY >= 0 &&
        skipEdge.labelY <= layout.height,
    );
  }
});

test("parseMermaidDiagram & buildFlowchartLayout: O(N) linear scan prevents ReDoS on 4000-space lines, supports quoted arrows in edge labels, and resolves forward-referenced subgraphs cleanly", () => {
  // 1. Adversarial whitespace/dash runs without closing arrow MUST complete in < 25ms (previously >10,000ms)
  const t0 = performance.now();
  const payloads = [
    `flowchart TD\nA --${" ".repeat(4000)}B`,
    `flowchart TD\nA <--${" ".repeat(4000)}B`,
    `flowchart TD\nA -.${" ".repeat(4000)}B`,
    `flowchart TD\nA ==${" ".repeat(4000)}B`,
    `flowchart TD\nA -- ${"word ".repeat(800)}`,
    `flowchart TD\nA ${"-- ".repeat(1500)}`,
  ];
  for (const p of payloads) {
    parseMermaidDiagram(p);
  }
  const elapsedMs = performance.now() - t0;
  assert.ok(
    elapsedMs < 25,
    `Expected adversarial inline-edge ReDoS suite to finish in < 25ms, took ${elapsedMs.toFixed(2)}ms`,
  );

  // Oversized >64KB source returns unsupported immediately
  const oversized = parseMermaidDiagram(`flowchart TD\n${"A --> B\n".repeat(9000)}`);
  assert.equal(oversized.kind, "unsupported");

  // 2. Quoted inline edge label containing an inner `-->` token parses intact without splitting at inner arrow
  const quotedArrowLabel = parseMermaidDiagram(
    'flowchart LR\n  A["Start"] -- "50% --> 100%" --> B["Finish"]\n  B -. v1.2 .-> C["Done"]',
  );
  assert.equal(quotedArrowLabel.kind, "flowchart");
  if (quotedArrowLabel.kind === "flowchart") {
    assert.deepEqual(
      quotedArrowLabel.nodes.map((n) => n.id),
      ["A", "B", "C"],
    );
    assert.equal(quotedArrowLabel.edges[0].label, "50% --> 100%");
    assert.equal(quotedArrowLabel.edges[0].to, "B");
    assert.equal(quotedArrowLabel.edges[1].label, "v1.2");
    assert.equal(quotedArrowLabel.edges[1].to, "C");
  }

  // 3. Forward-referenced subgraphs (both top-level edge BEFORE subgraph blocks AND cross-subgraph forward edge)
  const forwardSubgraphs = parseMermaidDiagram(`
flowchart TB
  Client --> Server
  subgraph Client["Client Layer"]
    UI["Browser"] --> Server
  end
  subgraph Server["Server Layer"]
    API["REST API"] --> DB[("SQLite")]
  end
  Server["Ignored Duplicate Explicit Shape"]
`);
  assert.equal(forwardSubgraphs.kind, "flowchart");
  if (forwardSubgraphs.kind === "flowchart") {
    const nodeIds = forwardSubgraphs.nodes.map((n) => n.id);
    // Neither Client nor Server may appear as phantom nodes in nodes[]
    assert.equal(nodeIds.includes("Client"), false);
    assert.equal(nodeIds.includes("Server"), false);
    assert.deepEqual(nodeIds, ["UI", "API", "DB"]);

    const clientSg = forwardSubgraphs.subgraphs.find((s) => s.id === "Client")!;
    const serverSg = forwardSubgraphs.subgraphs.find((s) => s.id === "Server")!;
    assert.deepEqual(clientSg.nodeIds, ["UI"]);
    assert.deepEqual(serverSg.nodeIds, ["API", "DB"]);

    const layout = buildFlowchartLayout(forwardSubgraphs);
    const clientBox = layout.subgraphs.find((s) => s.id === "Client")!;
    const serverBox = layout.subgraphs.find((s) => s.id === "Server")!;
    const uiBox = layout.nodes.find((n) => n.id === "UI")!;
    const apiBox = layout.nodes.find((n) => n.id === "API")!;
    assert.ok(uiBox.x >= clientBox.x && uiBox.x + uiBox.w <= clientBox.x + clientBox.w);
    assert.ok(uiBox.y >= clientBox.y && uiBox.y + uiBox.h <= clientBox.y + clientBox.h);
    assert.ok(apiBox.x >= serverBox.x && apiBox.x + apiBox.w <= serverBox.x + serverBox.w);
    assert.ok(apiBox.y >= serverBox.y && apiBox.y + apiBox.h <= serverBox.y + serverBox.h);
    assert.ok(serverBox.y >= clientBox.y + clientBox.h + 40);
  }
});

test("serializeStandaloneSvg & buildMermaidSvgFilename: exports valid standalone SVG with xmlns, background rect, stripped flex/auto styles, and safe color sanitization", () => {
  assert.equal(buildMermaidSvgFilename("flowchart"), "hando-flowchart.svg");
  assert.equal(buildMermaidSvgFilename("sequence"), "hando-sequence.svg");

  const browserOuterHtml =
    '<svg role="img" aria-label="Mermaid Flowchart" width="680" height="420" viewBox="0 0 680 420" style="display: block; max-width: 100%; height: auto; font-family: &quot;Google Sans&quot;, Inter, sans-serif;"><defs></defs><g><text x="20" y="30">Node</text></g></svg>';

  const exportedDark = serializeStandaloneSvg(browserOuterHtml, {
    backgroundColor: "#12151E",
    paddingRx: 12,
  });

  assert.ok(exportedDark.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.equal(exportedDark.includes("max-width"), false);
  assert.equal(exportedDark.includes("height: auto"), false);
  assert.ok(exportedDark.includes("font-family: &quot;Google Sans&quot;, Inter, sans-serif"));
  assert.ok(
    exportedDark.includes('<rect x="0" y="0" width="680" height="420" rx="12" fill="#12151E" />'),
  );

  // Existing xmlns is never duplicated, and malicious backgroundColor falls back to #FFFFFF
  const withXmlns = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="60"><g/></svg>';
  const sanitized = serializeStandaloneSvg(withXmlns, {
    backgroundColor: '" onload="alert(1)',
    paddingRx: -5,
  });
  assert.equal((sanitized.match(/xmlns=/g) || []).length, 1);
  assert.equal(sanitized.includes("onload"), false);
  assert.ok(sanitized.includes('fill="#FFFFFF"'));
  assert.ok(sanitized.includes('rx="12"'));
});

test("findInFileCodeMatches: performs fast O(N) literal case-insensitive search safe against regex metacharacters and caps stored matches cleanly", () => {
  const sampleLines = [
    "import { parseMermaidDiagram } from './mermaidParser.js';",
    "const regexChars = '([*+?.\\\\^$|])'; // ([*+?.",
    "export function ParseMermaid() { return parseMermaidDiagram(''); }",
  ];

  // Empty query returns 0 matches
  assert.deepEqual(findInFileCodeMatches(sampleLines, ""), {
    matches: [],
    totalMatches: 0,
    truncated: false,
  });

  // Case-insensitive multi-hit per line
  const res = findInFileCodeMatches(sampleLines, "parseMermaid");
  assert.equal(res.totalMatches, 3);
  assert.equal(res.truncated, false);
  assert.deepEqual(res.matches, [
    { lineNumber: 1, colStart: 9, colEnd: 21 },
    { lineNumber: 3, colStart: 16, colEnd: 28 },
    { lineNumber: 3, colStart: 40, colEnd: 52 },
  ]);

  // Special regex characters never throw or backtrack
  const special = findInFileCodeMatches(sampleLines, "([*+?.");
  assert.equal(special.totalMatches, 2);
  assert.equal(special.matches[0].lineNumber, 2);
  assert.equal(special.matches[1].lineNumber, 2);

  // 10,000-line benchmark with maxMatches cap = 500 completes in < 20ms
  const bigLines = Array.from({ length: 10_000 }, (_, i) => `const item_${i} = computeValue(a, b, a);`);
  const t0 = performance.now();
  const capped = findInFileCodeMatches(bigLines, "a", 500);
  const dt = performance.now() - t0;
  assert.equal(capped.matches.length, 500);
  assert.equal(capped.totalMatches, 30_000);
  assert.equal(capped.truncated, true);
  assert.ok(dt < 25, `Expected 10k-line findInFileCodeMatches < 25ms, took ${dt.toFixed(2)}ms`);
});

test("8th-round hardening: sequence -x / Note over / unclosed %%{ O(N) bounds, English apostrophes in flowchart labels, and tall intermediate subgraph skip-edge clearance", () => {
  // 1. Adversarial <64KB sequence & directive inputs (previously 3.2s - 5.0s) complete in < 25ms
  const t0 = performance.now();
  parseMermaidDiagram(`sequenceDiagram\na${"-x".repeat(25000)}!`);
  parseMermaidDiagram(`sequenceDiagram\nNote over ${" ".repeat(63800)}:`);
  parseMermaidDiagram(`${"%%{".repeat(20000)}\nflowchart TD\nA --> B`);
  const elapsed = performance.now() - t0;
  assert.ok(
    elapsed < 25,
    `Expected adversarial sequence/directive ReDoS suite < 25ms, took ${elapsed.toFixed(2)}ms`,
  );

  // Hyphenated actors containing `-x` still resolve cleanly
  const hyphenX = parseMermaidDiagram("sequenceDiagram\n  service-x->>api-x: ping\n  api-x--xservice-x: cancel");
  assert.equal(hyphenX.kind, "sequence");
  if (hyphenX.kind === "sequence") {
    assert.deepEqual(
      hyphenX.participants.map((p) => p.id),
      ["service-x", "api-x"],
    );
    assert.equal(hyphenX.items.length, 2);
  }

  // 2. Unquoted English apostrophes (`User's`, `Don't`) in node & edge labels never swallow delimiters
  const apostropheFlow = parseMermaidDiagram(
    "flowchart LR\n  A[User's Browser] -->|User's click| B[Agent's Daemon]\n  B -- Don't block --> C[Done]",
  );
  assert.equal(apostropheFlow.kind, "flowchart");
  if (apostropheFlow.kind === "flowchart") {
    assert.deepEqual(
      apostropheFlow.nodes.map((n) => n.id),
      ["A", "B", "C"],
    );
    assert.deepEqual(apostropheFlow.nodes[0].label, ["User's Browser"]);
    assert.equal(apostropheFlow.edges[0].label, "User's click");
    assert.equal(apostropheFlow.edges[1].label, "Don't block");
  }

  // 3. Multi-rank skip-edge bowing over a tall near-endpoint subgraph clears the entire subgraph box across all t samples
  const tallSubSkip = parseMermaidDiagram(`
flowchart LR
  A[Start] --> SG --> B2[Step 2] --> B3[Step 3] --> C[End]
  subgraph SG[Tall Subgraph]
    S1[Row 1]
    S2[Row 2]
    S3[Row 3]
  end
  A -->|Skip Tall SG| C
`);
  assert.equal(tallSubSkip.kind, "flowchart");
  if (tallSubSkip.kind === "flowchart") {
    const layout = buildFlowchartLayout(tallSubSkip);
    const sgBox = layout.subgraphs.find((s) => s.id === "SG")!;
    const skipEdge = layout.edges.find((e) => e.label === "Skip Tall SG")!;
    assert.ok(sgBox && skipEdge);
    // Parse `M x0 y0 C cx1 cy1, cx2 cy2, x3 y3` and verify 15 interior Bezier points clear sgBox
    const nums = (skipEdge.path.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
    assert.equal(nums.length, 8);
    const [x0, y0, cx1, cy1, cx2, cy2, x3, y3] = nums;
    for (let s = 1; s <= 15; s++) {
      const t = s / 16;
      const mt = 1 - t;
      const bx = mt ** 3 * x0 + 3 * mt ** 2 * t * cx1 + 3 * mt * t ** 2 * cx2 + t ** 3 * x3;
      const by = mt ** 3 * y0 + 3 * mt ** 2 * t * cy1 + 3 * mt * t ** 2 * cy2 + t ** 3 * y3;
      const insideSg =
        bx >= sgBox.x && bx <= sgBox.x + sgBox.w && by >= sgBox.y && by <= sgBox.y + sgBox.h;
      assert.equal(
        insideSg,
        false,
        `Sample t=${t.toFixed(2)} (${bx.toFixed(1)}, ${by.toFixed(1)}) must not slice inside SG [${sgBox.x}..${sgBox.x + sgBox.w}] × [${sgBox.y}..${sgBox.y + sgBox.h}]`,
      );
    }
  }
});

test("findInUnifiedDiff & buildDiffPatchFilename: literal O(N) diff search across hunks and sanitized .diff patch filenames", () => {
  const diff = parseUnifiedDiff(
    [
      "diff --git a/packages/web/src/App.tsx b/packages/web/src/App.tsx",
      "--- a/packages/web/src/App.tsx",
      "+++ b/packages/web/src/App.tsx",
      "@@ -10,2 +10,3 @@",
      " const alpha = 1;",
      "-const regexTest = '([*+?.';",
      "+const regexTest = '([*+?. updated';",
      "@@ -40,1 +41,2 @@",
      " export default ALPHA;",
      "+// alpha lower & ALPHA upper",
    ].join("\n"),
  );

  assert.deepEqual(findInUnifiedDiff(diff.hunks, ""), {
    matches: [],
    totalMatches: 0,
    truncated: false,
  });

  const alphaHits = findInUnifiedDiff(diff.hunks, "alpha");
  assert.equal(alphaHits.totalMatches, 4);
  assert.equal(alphaHits.truncated, false);
  assert.equal(alphaHits.matches[0].hunkIndex, 0);
  assert.equal(alphaHits.matches[1].hunkIndex, 1);

  // Regex metacharacters never throw or backtrack
  const specialHits = findInUnifiedDiff(diff.hunks, "([*+?.");
  assert.equal(specialHits.totalMatches, 2);

  assert.equal(buildDiffPatchFilename("packages/web/src/App.tsx"), "App.tsx.diff");
  assert.equal(
    buildDiffPatchFilename("packages/web/src/App.tsx", "7bf061799abcdef"),
    "7bf0617-App.tsx.diff",
  );
  assert.equal(buildDiffPatchFilename("///"), "changes.diff");
});

test("selectOverviewQuickResumeTasks & formatOverviewRelativeTime: prioritizes running (incl. active subagents) -> pinned -> newest timestamp", () => {
  const baseTask = (
    id: string,
    updatedAt: string,
    pinned = false,
  ): TaskWorkspace => ({
    id,
    title: `Task ${id}`,
    repoPath: "/workspace/hando",
    branch: "main",
    activeHarnessId: "codex",
    decisions: [],
    deadEnds: [],
    pinned,
    status: "idle",
    createdAt: "2026-12-30T01:00:00.000Z",
    updatedAt,
  });

  const tasks = [
    baseTask("t_newest_unpinned", "2026-12-30T08:00:00.000Z", false),
    baseTask("t_older_pinned", "2026-12-30T03:00:00.000Z", true),
    baseTask("t_subagent_active", "2026-12-30T02:00:00.000Z", false),
    baseTask("t_direct_running", "2026-12-30T04:00:00.000Z", false),
  ];

  const subagentsByTask: Record<string, SubagentSummary[]> = {
    t_subagent_active: [
      {
        id: "sub_1",
        parentTaskId: "t_subagent_active",
        harnessId: "codex",
        role: "Worker",
        status: "running",
        stepCount: 4,
        startedAt: "2026-12-30T02:00:00.000Z",
        updatedAt: "2026-12-30T02:01:00.000Z",
      },
    ],
  };

  const ordered = selectOverviewQuickResumeTasks({
    tasks,
    runningTaskIds: new Set(["t_direct_running"]),
    subagentsByTask,
    limit: 6,
  });

  assert.deepEqual(
    ordered.map((i) => i.task.id),
    ["t_direct_running", "t_subagent_active", "t_older_pinned", "t_newest_unpinned"],
  );
  assert.equal(ordered[1].isRunning, true);
  assert.equal(ordered[1].activeSubagentCount, 1);

  const nowMs = Date.parse("2026-12-30T08:30:00.000Z");
  assert.equal(formatOverviewRelativeTime("2026-12-30T08:29:40.000Z", nowMs, true), "刚刚");
  assert.equal(formatOverviewRelativeTime("2026-12-30T08:29:40.000Z", nowMs, false), "just now");
  assert.equal(formatOverviewRelativeTime("2026-12-30T08:15:00.000Z", nowMs, true), "15m 前");
  assert.equal(formatOverviewRelativeTime("2026-12-30T06:30:00.000Z", nowMs, false), "2h ago");
  assert.equal(formatOverviewRelativeTime("invalid", nowMs, true), "");
});

test("9th-round hardening: negative-origin sequence SVG viewBox background rect, O(N) escaped-quote memo (<15ms on 31k escaped quotes), and macOS Cocoa Ctrl+F safety", () => {
  // 1. Negative-origin sequenceDiagram viewBox (e.g. Note left of Alice -> vx < 0, vy = -22) anchors <rect x=vx y=vy>
  const seq = parseMermaidDiagram("sequenceDiagram\n  Note left of Alice: Auth token\n  Alice->>Bob: Hello");
  assert.equal(seq.kind, "sequence");
  if (seq.kind === "sequence") {
    const layout = buildSequenceLayout(seq);
    const [vx, vy, vw, vh] = layout.viewBox.split(/\s+/).map(Number);
    assert.ok(vx < 0 && vy < 0, `Expected negative viewBox origin, got ${layout.viewBox}`);
    const svg = serializeStandaloneSvg(
      `<svg width="${layout.width}" height="${layout.height}" viewBox="${layout.viewBox}"><g/></svg>`,
      { backgroundColor: "#12151C", paddingRx: 12 },
    );
    assert.ok(
      svg.includes(`<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" rx="12" fill="#12151C" />`),
      `Expected viewBox-anchored background rect, got: ${svg}`,
    );
  }

  // 2. Repeated backslash-escaped quotes without an unescaped closing quote MUST finish in < 20ms (previously 4,298ms)
  const t0 = performance.now();
  parseMermaidDiagram(`flowchart TD\nA["${'\\"'.repeat(31000)}]`);
  parseMermaidDiagram(`sequenceDiagram\n${'\\"'.repeat(31500)}`);
  const dt = performance.now() - t0;
  assert.ok(dt < 20, `Expected 31k escaped-quote payloads < 20ms, took ${dt.toFixed(2)}ms`);

  // 3. isFindKeyShortcut allows Meta+F on macOS, Ctrl+F on Windows/Linux, and never hijacks macOS Cocoa Ctrl+F in inputs or Cmd+Ctrl+F
  const macNav = { platform: "MacIntel", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)" };
  const winNav = { platform: "Win32", userAgent: "Mozilla/5.0 (Windows NT 10.0)" };
  assert.equal(
    isFindKeyShortcut(
      { key: "f", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, target: null },
      macNav,
    ),
    true,
  );
  assert.equal(
    isFindKeyShortcut(
      { key: "f", metaKey: true, ctrlKey: true, shiftKey: false, altKey: false, target: null },
      macNav,
    ),
    false,
  );
  assert.equal(
    isFindKeyShortcut(
      { key: "f", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false, target: null },
      winNav,
    ),
    true,
  );
});

test("selectCurrentTurnSubagents clears finished subagents from earlier turns while keeping current-turn and running subagents", () => {
  const turn1Done: SubagentSummary = {
    id: "sub_turn1_done",
    parentTaskId: "task_1",
    harnessId: "agy",
    role: "Turn 1 Researcher",
    status: "completed",
    stepCount: 5,
    startedAt: "2026-12-30T08:00:10.000Z",
    updatedAt: "2026-12-30T08:02:00.000Z",
  };
  const turn1BgRunning: SubagentSummary = {
    id: "sub_turn1_still_running",
    parentTaskId: "task_1",
    harnessId: "agy",
    role: "Long Background Monitor",
    status: "running",
    stepCount: 3,
    startedAt: "2026-12-30T08:01:00.000Z",
    updatedAt: "2026-12-30T08:03:00.000Z",
  };
  const turn2Done: SubagentSummary = {
    id: "sub_turn2_done",
    parentTaskId: "task_1",
    harnessId: "agy",
    role: "Turn 2 Reviewer",
    status: "completed",
    stepCount: 4,
    startedAt: "2026-12-30T08:10:05.000Z",
    updatedAt: "2026-12-30T08:11:20.000Z",
  };

  const eventsTurn2NoNewSubagents: UnifiedEvent[] = [
    {
      id: "u1",
      taskId: "task_1",
      harnessId: "agy",
      timestamp: "2026-12-30T08:00:00.000Z",
      type: "user_message",
      content: "第一轮任务：请调研方案",
    },
    {
      id: "a1",
      taskId: "task_1",
      timestamp: "2026-12-30T08:02:30.000Z",
      type: "assistant_message",
      harnessId: "agy",
      content: "第一轮调研已完成",
    },
    {
      id: "u2",
      taskId: "task_1",
      harnessId: "agy",
      timestamp: "2026-12-30T08:10:00.000Z",
      type: "user_message",
      content: "第二轮任务：把页面精简一下",
    },
  ];

  // Once Turn 2 starts and has no subagents, Turn 1's completed subagents disappear completely
  assert.deepEqual(selectCurrentTurnSubagents([turn1Done], eventsTurn2NoNewSubagents), []);

  // Actively running subagents are always retained, alongside Turn 2's own subagents
  assert.deepEqual(
    selectCurrentTurnSubagents(
      [turn1Done, turn1BgRunning, turn2Done],
      eventsTurn2NoNewSubagents,
    ).map((s) => s.id),
    ["sub_turn1_still_running", "sub_turn2_done"],
  );
});

test("sanitizeNormalBufferPtyInput blocks leaked SGR mouse-move bursts on normal shell buffer while preserving TUI alternate buffer mouse input", () => {
  const sgrBurst = "\x1b[<35;88;1M\x1b[<35;86;2M\x1b[<0;42;10m\x1b[I\x1b[O";
  assert.equal(sanitizeNormalBufferPtyInput(sgrBurst, "normal"), "");
  assert.equal(
    sanitizeNormalBufferPtyInput(`git status\x1b[<35;70;12M\r`, "normal"),
    "git status\r",
  );
  // Inside alternate-screen TUIs (vim, claude, ducc, codex, htop), mouse events pass through untouched
  assert.equal(sanitizeNormalBufferPtyInput(sgrBurst, "alternate"), sgrBurst);
  // Arrow keys & normal ANSI cursor keys on normal buffer MUST remain untouched
  assert.equal(sanitizeNormalBufferPtyInput("\x1b[A\x1b[B", "normal"), "\x1b[A\x1b[B");
});
