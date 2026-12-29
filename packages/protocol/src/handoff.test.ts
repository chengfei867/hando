import test from "node:test";
import assert from "node:assert/strict";
import { HANDOFF_SCHEMA_VERSION, renderHandoffMarkdown, type HandoffPacket } from "./handoff.js";

test("renderHandoffMarkdown includes all four structured handoff layers", () => {
  const packet: HandoffPacket = {
    schemaVersion: HANDOFF_SCHEMA_VERSION,
    id: "ho_test_01",
    createdAt: "2026-12-29T10:00:00.000Z",
    source: { taskId: "task_1", harnessId: "claude-code" },
    target: { harnessId: "codex" },
    taskBrief: {
      goal: "Add browser takeover controls",
      summary: "Designed CDP session pool and MCP bridge",
      decisions: ["Keep daemon local-first on 127.0.0.1"],
      deadEnds: ["Do not spawn per-harness headless browsers"],
    },
    workspaceSnapshot: {
      repoPath: "/workspace/hando",
      branch: "feat/browser-stage",
      headCommit: "abc1234",
      changedFiles: ["packages/daemon/src/server.ts"],
      keyFiles: [{ path: "packages/protocol/src/stage.ts", note: "Browser takeover state types" }],
    },
    openItems: {
      blockers: ["Need screencast frame throttling"],
      nextSteps: ["Wire Take Over / Hand Back endpoints"],
      handoffNote: "Please implement unit tests for takeover state transitions.",
    },
    runtimeHandles: {
      browserCdpUrl: "http://127.0.0.1:9222",
      browserCurrentUrl: "http://127.0.0.1:4311",
      devServerUrls: ["http://127.0.0.1:4311"],
      mcpServers: ["hando-browser-mcp"],
    },
  };

  const md = renderHandoffMarkdown(packet);
  assert.match(md, /# Handoff Packet \(handoff\/v0\.1\)/);
  assert.match(md, /`claude-code`/);
  assert.match(md, /`codex`/);
  assert.match(md, /Do not spawn per-harness headless browsers/);
  assert.match(md, /packages\/protocol\/src\/stage\.ts/);
  assert.match(md, /http:\/\/127\.0\.0\.1:9222/);
});
