import test from "node:test";
import assert from "node:assert/strict";
import { HANDOFF_SCHEMA_VERSION, renderHandoffMarkdown, type HandoffPacket } from "./handoff.js";

const samplePacket: HandoffPacket = {
  schemaVersion: HANDOFF_SCHEMA_VERSION,
  id: "ho_test_01",
  createdAt: "2026-12-29T10:00:00.000Z",
  source: { taskId: "task_1", harnessId: "claude-code" },
  target: { harnessId: "codex" },
  taskBrief: {
    goal: "实现共享浏览器的人工接管控制",
    summary: "已完成 CDP 会话池与 MCP 桥接方案设计",
    decisions: ["Daemon 保持本地优先，默认绑定 127.0.0.1"],
    deadEnds: ["不要为每个 Harness 单独启动独立的无头浏览器"],
  },
  workspaceSnapshot: {
    repoPath: "/workspace/hando",
    branch: "feat/browser-stage",
    headCommit: "abc1234",
    changedFiles: ["packages/daemon/src/server.ts"],
    keyFiles: [{ path: "packages/protocol/src/stage.ts", note: "浏览器接管状态定义" }],
  },
  openItems: {
    blockers: ["需要限制 Screencast 帧率"],
    nextSteps: ["接通 Take Over / Hand Back 接口"],
    handoffNote: "请补齐状态切换的单元测试并验证边界条件。",
  },
  runtimeHandles: {
    browserCdpUrl: "http://127.0.0.1:9222",
    browserCurrentUrl: "http://127.0.0.1:4311",
    devServerUrls: ["http://127.0.0.1:4311"],
    mcpServers: ["hando-browser-mcp"],
  },
};

test("renderHandoffMarkdown defaults to Chinese and includes all four layers", () => {
  const md = renderHandoffMarkdown(samplePacket);
  assert.match(md, /^# 跨 Agent 交接包$/m);
  assert.doesNotMatch(md, /handoff\/v0\.1/);
  assert.match(md, /`claude-code`/);
  assert.match(md, /`codex`/);
  assert.match(md, /不要为每个 Harness 单独启动独立的无头浏览器/);
  assert.match(md, /packages\/protocol\/src\/stage\.ts/);
  assert.match(md, /http:\/\/127\.0\.0\.1:9222/);
});

test("renderHandoffMarkdown supports English locale", () => {
  const md = renderHandoffMarkdown(samplePacket, "en");
  assert.match(md, /^# Cross-Agent Handoff Packet$/m);
  assert.doesNotMatch(md, /handoff\/v0\.1/);
  assert.match(md, /## 1\. Task Brief/);
  assert.match(md, /## 4\. Shared Runtime Handles/);
});

test("renderHandoffMarkdown renders target_digest pre-read and source_summary sections", () => {
  const digestMd = renderHandoffMarkdown({
    ...samplePacket,
    strategy: "target_digest",
    historyFilePath: "/tmp/.hando/handoffs/history_task_1.md",
    historyTurnCount: 12,
  });
  assert.match(digestMd, /## 0\. 接棒前置必读/);
  assert.match(digestMd, /history_task_1\.md/);
  assert.match(digestMd, /共 12 轮/);

  const summaryMd = renderHandoffMarkdown({
    ...samplePacket,
    strategy: "source_summary",
    sourceSummaryMarkdown: "1. **已完成**：重构网关鉴权中间件\n2. **下一步**：补齐超时回归测试",
    historyFilePath: "/tmp/.hando/handoffs/history_task_1.md",
    historyTurnCount: 12,
  });
  assert.match(summaryMd, /### 原 Agent 深度交接总结/);
  assert.match(summaryMd, /重构网关鉴权中间件/);

  const emptyTurnDigestMd = renderHandoffMarkdown({
    ...samplePacket,
    strategy: "target_digest",
    historyFilePath: "/tmp/.hando/handoffs/history_empty.md",
    historyTurnCount: 0,
  });
  assert.doesNotMatch(emptyTurnDigestMd, /## 0\. 接棒前置必读/);
  assert.doesNotMatch(emptyTurnDigestMd, /history_empty\.md/);
});
