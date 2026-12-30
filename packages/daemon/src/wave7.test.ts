import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { WebSocket } from "ws";
import type {
  DiscoveredExternalSession,
  SubagentSummary,
  TaskWorkspace,
  UnifiedEvent,
  WorkspaceFileContentResponse,
  WorkspaceFileEntry,
  WsServerMessage,
} from "@hando/protocol";
import { createDaemonServer } from "./server.js";
import { scanExternalSessions } from "./session-importer.js";
import { StateStore } from "./store.js";
import { discoverTaskSubagents, getSubagentTimeline } from "./subagent-inspector.js";

test("Wave 7.1: Codex collaboration.spawn_agent cross-midnight linking via parent_thread_id + recipient and full subagent timeline parsing", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave7-codex-"));
  const dataDir = join(tempRoot, "data");
  const codexRoot = join(tempRoot, "codex-sessions");
  const day1Dir = join(codexRoot, "2026", "12", "29");
  const day2Dir = join(codexRoot, "2026", "12", "30");
  mkdirSync(day1Dir, { recursive: true });
  mkdirSync(day2Dir, { recursive: true });

  const prevCodexEnv = process.env.HANDO_CODEX_SESSIONS_DIR;
  process.env.HANDO_CODEX_SESSIONS_DIR = codexRoot;

  const parentUuid = "01a2ffff-de01-7163-80c1-94ac19bb7777";
  const parentRolloutBasename = `rollout-2026-12-29T23-55-00-${parentUuid}`;
  const parentPath = join(day1Dir, `${parentRolloutBasename}.jsonl`);

  const child1aUuid = "01a2c278-8d9d-7652-92a9-bc4a34908f35";
  const childDup1Uuid = "01a2c280-1111-7000-8000-000000000001";
  const childDup2Uuid = "01a2c281-2222-7000-8000-000000000002";
  const childExtraUuid = "01a2c299-9999-7000-8000-000000000099";

  // Parent lives in 2026/12/29; children span 2026/12/29 and cross-midnight 2026/12/30!
  writeFileSync(
    parentPath,
    [
      JSON.stringify({
        timestamp: "2026-12-29T15:55:00.000Z",
        type: "session_meta",
        payload: {
          account_scoped: true,
          session_id: parentUuid,
          id: parentUuid,
          cwd: tempRoot,
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-29T15:55:05.000Z",
        type: "response_item",
        payload: {
          type: "function_call",
          id: "fc_1a",
          call_id: "call_1a",
          name: "spawn_agent",
          namespace: "collaboration",
          arguments: JSON.stringify({
            task_name: "pro_only_1a",
            message: "gAAAAABencrypted_parent_blob_should_not_leak",
          }),
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-29T15:55:06.000Z",
        type: "response_item",
        payload: {
          type: "function_call_output",
          call_id: "call_1a",
          output: JSON.stringify({ task_name: "/root/pro_only_1a" }),
        },
      }),
      // Duplicate task_name spawned twice
      JSON.stringify({
        timestamp: "2026-12-29T15:56:00.000Z",
        type: "response_item",
        payload: {
          type: "function_call",
          call_id: "call_dup_1",
          name: "collaboration.spawn_agent",
          arguments: JSON.stringify({
            task_name: "dup_worker",
            prompt: "第一轮并发检查",
          }),
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-29T15:56:01.000Z",
        type: "response_item",
        payload: {
          type: "function_call_output",
          call_id: "call_dup_1",
          output: JSON.stringify({ task_name: "/root/dup_worker" }),
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-29T16:02:00.000Z",
        type: "response_item",
        payload: {
          type: "function_call",
          call_id: "call_dup_2",
          name: "spawn_agent",
          namespace: "collaboration",
          arguments: JSON.stringify({
            task_name: "dup_worker",
            prompt: "第二轮回归检查",
          }),
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-29T16:02:01.000Z",
        type: "response_item",
        payload: {
          type: "function_call_output",
          call_id: "call_dup_2",
          output: JSON.stringify({ task_name: "/root/dup_worker" }),
        },
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  // Child 1a lives in next-day directory 2026/12/30 and includes a large >40KB developer preamble
  // before the first `agent_message` (mirroring real Codex collaboration rollouts!)
  const child1aPath = join(day2Dir, `rollout-2026-12-30T00-01-10-${child1aUuid}.jsonl`);
  const largeDeveloperPreamble = "You are Codex in multi-agent mode. " + "X".repeat(42_000);
  writeFileSync(
    child1aPath,
    [
      JSON.stringify({
        timestamp: "2026-12-30T00:01:10.000Z",
        type: "session_meta",
        payload: {
          account_scoped: true,
          session_id: parentUuid,
          id: child1aUuid,
          forked_from_id: parentUuid,
          parent_thread_id: parentUuid,
          timestamp: "2026-12-30T00:01:10.000Z",
          cwd: tempRoot,
        },
      }),
      // Line 1 inherited parent session_meta (from Codex forked_from_id) must NOT overwrite child1aUuid!
      JSON.stringify({
        timestamp: "2026-12-29T15:55:00.000Z",
        type: "session_meta",
        payload: {
          account_scoped: true,
          session_id: parentUuid,
          id: parentUuid,
          cwd: tempRoot,
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:01:10.100Z",
        type: "event_msg",
        payload: { type: "task_started" },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:01:10.200Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "developer",
          content: [{ type: "input_text", text: largeDeveloperPreamble }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:01:10.300Z",
        type: "event_msg",
        payload: {
          type: "thread_settings_applied",
          thread_id: child1aUuid,
          thread_settings: { model: "gpt-6.3-astra" },
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:01:10.400Z",
        type: "response_item",
        payload: {
          type: "agent_message",
          author: "/root",
          recipient: "/root/pro_only_1a",
          content: [
            {
              type: "input_text",
              text: "Message Type: NEW_TASK\nTask name: /root/pro_only_1a\nSender: /root\nPayload:\n请深度审查计费与并发归属路径",
            },
          ],
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:01:12.000Z",
        type: "response_item",
        payload: {
          type: "reasoning",
          summary: [{ type: "summary_text", text: "先通过 exec 检查 git diff 与并发锁边界" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:01:13.000Z",
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          name: "exec",
          input:
            'text(await tools.exec_command({cmd:"git diff --cached --stat && rg Lock",workdir:"/tmp/repo"}))\n',
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:01:14.000Z",
        type: "response_item",
        payload: {
          type: "custom_tool_call_output",
          output: "3 files changed",
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:01:15.000Z",
        type: "response_item",
        payload: {
          type: "function_call",
          name: "read_file",
          arguments: JSON.stringify({ path: "pkg/billing/quota.go" }),
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:01:16.000Z",
        type: "response_item",
        payload: {
          type: "function_call_output",
          output: "package billing",
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:01:18.000Z",
        type: "response_item",
        payload: {
          type: "reasoning",
          summary: [{ type: "summary_text", text: "确认重试分支幂等，准备回传 FINAL_ANSWER" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:01:20.000Z",
        type: "response_item",
        payload: {
          type: "agent_message",
          author: "/root/pro_only_1a",
          recipient: "/root",
          content: [
            {
              type: "output_text",
              text: "Message Type: FINAL_ANSWER\nTask name: /root\nSender: /root/pro_only_1a\nPayload:\n已完成 4 轮并发与计费复核，无 P0/P1 缺陷。",
            },
          ],
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:01:21.000Z",
        type: "event_msg",
        payload: {
          type: "task_complete",
          last_agent_message: "已完成 4 轮并发与计费复核，无 P0/P1 缺陷。",
        },
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  // Two children for duplicate task_name "dup_worker" across day1 and day2
  const childDup1Path = join(day1Dir, `rollout-2026-12-29T23-56-02-${childDup1Uuid}.jsonl`);
  writeFileSync(
    childDup1Path,
    [
      JSON.stringify({
        timestamp: "2026-12-29T15:56:02.000Z",
        type: "session_meta",
        payload: {
          session_id: parentUuid,
          id: childDup1Uuid,
          parent_thread_id: parentUuid,
          timestamp: "2026-12-29T15:56:02.000Z",
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-29T15:56:03.000Z",
        type: "response_item",
        payload: {
          type: "agent_message",
          author: "/root",
          recipient: "/root/dup_worker",
          content: [{ type: "input_text", text: "Message Type: NEW_TASK\nPayload:\n第一轮并发检查" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-29T15:56:05.000Z",
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          name: "exec",
          input: 'text(await tools.exec_command({cmd:"go test ./..."}))',
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-29T15:56:09.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "第一轮检查全部通过。" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-29T15:56:10.000Z",
        type: "event_msg",
        payload: { type: "task_complete" },
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  const childDup2Path = join(day2Dir, `rollout-2026-12-30T00-02-02-${childDup2Uuid}.jsonl`);
  writeFileSync(
    childDup2Path,
    [
      JSON.stringify({
        timestamp: "2026-12-30T00:02:02.000Z",
        type: "session_meta",
        payload: {
          session_id: parentUuid,
          id: childDup2Uuid,
          parent_thread_id: parentUuid,
          timestamp: "2026-12-30T00:02:02.000Z",
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:02:03.000Z",
        type: "response_item",
        payload: {
          type: "agent_message",
          author: "/root",
          recipient: "/root/dup_worker",
          content: [{ type: "input_text", text: "Message Type: NEW_TASK\nPayload:\n第二轮回归检查" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:02:06.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "第二轮回归零问题。" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:02:07.000Z",
        type: "event_msg",
        payload: { type: "task_complete" },
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  // Extra child linked ONLY via parent_thread_id (not explicitly matched by spawn_agent)
  const childExtraPath = join(day2Dir, `rollout-2026-12-30T00-05-00-${childExtraUuid}.jsonl`);
  writeFileSync(
    childExtraPath,
    [
      JSON.stringify({
        timestamp: "2026-12-30T00:05:00.000Z",
        type: "session_meta",
        payload: {
          session_id: parentUuid,
          id: childExtraUuid,
          parent_thread_id: parentUuid,
          timestamp: "2026-12-30T00:05:00.000Z",
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:05:01.000Z",
        type: "response_item",
        payload: {
          type: "agent_message",
          author: "/root",
          recipient: "/root/extra_audit_probe",
          content: [{ type: "input_text", text: "Message Type: NEW_TASK\nPayload:\n执行额外探针复核" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:05:04.000Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "额外探针复核通过。" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T00:05:05.000Z",
        type: "event_msg",
        payload: { type: "task_complete" },
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  try {
    // Note: externalId is intentionally the full filename `rollout-2026-12-29T23-55-00-...`
    // while child parent_thread_id is pure UUID `01a2bdf2-...`!
    const store = new StateStore(tempRoot, dataDir);
    const parentTask: TaskWorkspace = {
      id: "task_wave7_codex_parent",
      title: "Codex 89-Subagent Cross-Midnight Parent",
      repoPath: tempRoot,
      activeHarnessId: "codex",
      importedFrom: {
        harnessId: "codex",
        externalId: parentRolloutBasename,
        sourcePath: parentPath,
        importedAt: "2026-12-30T00:10:00Z",
      },
      decisions: [],
      deadEnds: [],
      status: "idle",
      createdAt: "2026-12-29T15:55:00Z",
      updatedAt: "2026-12-30T00:10:00Z",
    };
    store.addTask(parentTask, []);
    store.flushSync();

    const subagents = discoverTaskSubagents(parentTask);
    assert.equal(subagents.length, 4);

    const sub1a = subagents.find((s) => s.role === "pro_only_1a");
    assert.ok(sub1a, "pro_only_1a must be discovered and matched across midnight directory");
    assert.equal(sub1a.id, child1aUuid);
    assert.equal(sub1a.sourcePath, child1aPath);
    assert.equal(sub1a.model, "gpt-6.3-astra");
    assert.equal(sub1a.status, "completed");
    assert.ok(sub1a.stepCount >= 6, `expected real stepCount >= 6, got ${sub1a.stepCount}`);
    assert.match(sub1a.currentActivity ?? "", /已完成 4 轮并发与计费复核/);

    const dupSubs = subagents.filter((s) => s.role === "dup_worker");
    assert.equal(dupSubs.length, 2);
    assert.equal(dupSubs[0].id, childDup1Uuid);
    assert.equal(dupSubs[0].sourcePath, childDup1Path);
    assert.equal(dupSubs[1].id, childDup2Uuid);
    assert.equal(dupSubs[1].sourcePath, childDup2Path);

    const extraSub = subagents.find((s) => s.id === childExtraUuid);
    assert.ok(extraSub, "Unmatched parent_thread_id child rollout must also be linked");
    assert.equal(extraSub.role, "extra_audit_probe");
    assert.equal(extraSub.sourcePath, childExtraPath);
    assert.ok(extraSub.stepCount >= 2);

    // Inspect full parsed timeline of pro_only_1a via HTTP endpoint
    const { server, shutdown } = createDaemonServer({
      workspaceRoot: tempRoot,
      dataDir,
      cdpPort: 9841,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const res = await fetch(
        `http://127.0.0.1:${port}/api/tasks/${parentTask.id}/subagents/${child1aUuid}`,
      );
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        subagent: SubagentSummary;
        events: UnifiedEvent[];
      };

      assert.equal(data.subagent.id, child1aUuid);
      // 1. NEW_TASK inbound agent_message -> user_message
      assert.ok(
        data.events.some(
          (e) => e.type === "user_message" && e.content.includes("请深度审查计费与并发归属路径"),
        ),
      );
      // 2. reasoning before tool calls
      assert.ok(
        data.events.some(
          (e) =>
            e.type === "assistant_message" &&
            (e.thinking ?? "").includes("先通过 exec 检查 git diff 与并发锁边界"),
        ),
      );
      // 3. custom_tool_call (`exec`) AND function_call (`read_file`)
      assert.ok(
        data.events.some(
          (e) =>
            e.type === "tool_call" &&
            e.toolName === "exec" &&
            e.inputSummary.includes("git diff --cached --stat"),
        ),
      );
      assert.ok(
        data.events.some(
          (e) =>
            e.type === "tool_call" &&
            e.toolName === "read_file" &&
            e.inputSummary.includes("pkg/billing/quota.go"),
        ),
      );
      // 4. FINAL_ANSWER outbound agent_message -> assistant_message with attached reasoning
      assert.ok(
        data.events.some(
          (e) =>
            e.type === "assistant_message" &&
            e.content.includes("已完成 4 轮并发与计费复核，无 P0/P1 缺陷。") &&
            (e.thinking ?? "").includes("确认重试分支幂等"),
        ),
      );

      // Verify direct helper matches HTTP timeline
      const directTimeline = getSubagentTimeline(parentTask, child1aUuid);
      assert.equal(directTimeline.events.length, data.events.length);
    } finally {
      await shutdown();
    }
  } finally {
    if (prevCodexEnv === undefined) {
      delete process.env.HANDO_CODEX_SESSIONS_DIR;
    } else {
      process.env.HANDO_CODEX_SESSIONS_DIR = prevCodexEnv;
    }
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 7.2: scanExternalSessions and GET /api/import/scan filter out Codex, Antigravity, and Claude internal subagent logs", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave7-scan-"));
  const dataDir = join(tempRoot, "data");
  const codexRoot = join(tempRoot, "codex");
  const claudeRoot = join(tempRoot, "claude");
  const agyRoot = join(tempRoot, "agy-brain");
  mkdirSync(codexRoot, { recursive: true });
  mkdirSync(claudeRoot, { recursive: true });
  mkdirSync(agyRoot, { recursive: true });

  const prevCodex = process.env.HANDO_CODEX_SESSIONS_DIR;
  const prevClaude = process.env.HANDO_CLAUDE_PROJECTS_DIR;
  const prevAgy = process.env.HANDO_AGY_BRAIN_DIRS;
  process.env.HANDO_CODEX_SESSIONS_DIR = codexRoot;
  process.env.HANDO_CLAUDE_PROJECTS_DIR = claudeRoot;
  process.env.HANDO_AGY_BRAIN_DIRS = agyRoot;

  // 1. Codex: 1 user parent + 2 newer child rollouts (with parent_thread_id)
  const codexUserPath = join(codexRoot, "rollout-user-main.jsonl");
  writeFileSync(
    codexUserPath,
    [
      JSON.stringify({
        timestamp: "2026-12-30T01:00:00Z",
        type: "session_meta",
        payload: { id: "cx_top_user_1", session_id: "cx_top_user_1", cwd: tempRoot },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T01:00:01Z",
        type: "event_msg",
        payload: { type: "user_message", message: "构建后端模糊搜索接口" },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T01:00:05Z",
        type: "event_msg",
        payload: { type: "agent_message", message: "好的，开始实现。" },
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  for (let i = 1; i <= 2; i++) {
    const childPath = join(codexRoot, `rollout-child-${i}.jsonl`);
    writeFileSync(
      childPath,
      [
        JSON.stringify({
          timestamp: "2026-12-30T01:10:00Z",
          type: "session_meta",
          payload: {
            id: `cx_sub_noise_${i}`,
            session_id: "cx_top_user_1",
            parent_thread_id: "cx_top_user_1",
            cwd: tempRoot,
          },
        }),
        JSON.stringify({
          timestamp: "2026-12-30T01:10:01Z",
          type: "event_msg",
          payload: { type: "user_message", message: "内部子 Agent 任务不应出现在导入列表" },
        }),
      ].join("\n") + "\n",
      "utf-8",
    );
    const future = new Date(Date.now() + i * 1000);
    utimesSync(childPath, future, future);
  }

  // 2. Antigravity: 1 USER_EXPLICIT + 1 USER session (valid), plus 2 SYSTEM_MESSAGE-only subagents (noise)
  const writeAgySession = (cid: string, records: unknown[]) => {
    const dir = join(agyRoot, cid, ".system_generated", "logs");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "transcript.jsonl"),
      records.map((r) => JSON.stringify(r)).join("\n") + "\n",
      "utf-8",
    );
  };

  writeAgySession("agy-user-explicit-1", [
    {
      step_index: 0,
      source: "USER_EXPLICIT",
      type: "USER_INPUT",
      created_at: "2026-12-30T02:00:00Z",
      content: "<USER_REQUEST>主会话：请重构会话置顶与代码浏览面板</USER_REQUEST>",
    },
    {
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-30T02:00:05Z",
      content: "收到，立刻开始。",
    },
  ]);

  writeAgySession("agy-user-plain-2", [
    {
      step_index: 0,
      source: "USER",
      type: "USER_INPUT",
      created_at: "2026-12-30T02:01:00Z",
      content: "第二个真实用户 Antigravity 会话",
    },
    {
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-30T02:01:05Z",
      content: "已完成处理。",
    },
  ]);

  writeAgySession("agy-subagent-noise-1", [
    {
      step_index: 0,
      source: "SYSTEM",
      type: "SYSTEM_MESSAGE",
      created_at: "2026-12-30T02:02:00Z",
      content:
        "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-30T02:02:00Z sender=agy-user-explicit-1 priority=MESSAGE_PRIORITY_HIGH content=你是后端子 Agent，请只修改 daemon\n</SYSTEM_MESSAGE>",
    },
    {
      step_index: 1,
      source: "MODEL",
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-30T02:02:10Z",
      content: "子 Agent 执行完毕。",
    },
  ]);

  // 3. Claude Code: 1 top-level session + 2 subagents/agent-*.jsonl files
  const claudeProj = join(claudeRoot, "-tmp-hando-proj");
  mkdirSync(join(claudeProj, "cl_main_01", "subagents"), { recursive: true });
  mkdirSync(join(claudeProj, "subagents"), { recursive: true });

  writeFileSync(
    join(claudeProj, "cl_main_01.jsonl"),
    [
      JSON.stringify({
        sessionId: "cl_main_01",
        timestamp: "2026-12-30T03:00:00Z",
        type: "user",
        cwd: tempRoot,
        message: { content: "Claude 顶层用户会话" },
      }),
      JSON.stringify({
        sessionId: "cl_main_01",
        timestamp: "2026-12-30T03:00:04Z",
        type: "assistant",
        message: {
          model: "claude-sonnet-4-6",
          content: [{ type: "text", text: "顶层回复" }],
        },
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  for (const relSub of [
    join("cl_main_01", "subagents", "agent-sub1.jsonl"),
    join("subagents", "agent-sub2.jsonl"),
  ]) {
    writeFileSync(
      join(claudeProj, relSub),
      [
        JSON.stringify({
          sessionId: basenameForId(relSub),
          timestamp: "2026-12-30T03:05:00Z",
          type: "user",
          cwd: tempRoot,
          message: { content: "Claude 内部子 Agent 噪音" },
        }),
        JSON.stringify({
          timestamp: "2026-12-30T03:05:02Z",
          type: "assistant",
          message: {
            model: "claude-sonnet-4-6",
            content: [{ type: "text", text: "内部子任务结果" }],
          },
        }),
      ].join("\n") + "\n",
      "utf-8",
    );
  }

  function basenameForId(p: string): string {
    return p.split(/[\\/]/).pop()?.replace(/\.jsonl$/, "") ?? "sub";
  }

  const { server, shutdown } = createDaemonServer({
    workspaceRoot: tempRoot,
    dataDir,
    cdpPort: 9842,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  try {
    const directScanned = scanExternalSessions([], { maxPerHarness: 10 });
    const directIds = directScanned.map((s) => `${s.meta.harnessId}:${s.meta.externalId}`).sort();
    assert.deepEqual(directIds, [
      "agy:agy-user-explicit-1",
      "agy:agy-user-plain-2",
      "claude-code:cl_main_01",
      "codex:cx_top_user_1",
    ]);

    const apiRes = await fetch(`http://127.0.0.1:${port}/api/import/scan?limit=10`);
    assert.equal(apiRes.status, 200);
    const apiBody = (await apiRes.json()) as { sessions: DiscoveredExternalSession[] };
    const apiIds = apiBody.sessions.map((s) => `${s.harnessId}:${s.externalId}`).sort();
    assert.deepEqual(apiIds, [
      "agy:agy-user-explicit-1",
      "agy:agy-user-plain-2",
      "claude-code:cl_main_01",
      "codex:cx_top_user_1",
    ]);
  } finally {
    if (prevCodex === undefined) delete process.env.HANDO_CODEX_SESSIONS_DIR;
    else process.env.HANDO_CODEX_SESSIONS_DIR = prevCodex;
    if (prevClaude === undefined) delete process.env.HANDO_CLAUDE_PROJECTS_DIR;
    else process.env.HANDO_CLAUDE_PROJECTS_DIR = prevClaude;
    if (prevAgy === undefined) delete process.env.HANDO_AGY_BRAIN_DIRS;
    else process.env.HANDO_AGY_BRAIN_DIRS = prevAgy;

    await shutdown();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 7.3: PATCH /api/tasks/:id supports pinned boolean persistence and broadcasts task_updated", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave7-pin-"));
  const dataDir = join(tempRoot, "data");

  const { server, shutdown } = createDaemonServer({
    workspaceRoot: tempRoot,
    dataDir,
    cdpPort: 9843,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

  const updatedEvents: TaskWorkspace[] = [];
  ws.on("message", (raw) => {
    const parsed = JSON.parse(raw.toString("utf-8")) as WsServerMessage;
    if (parsed.type === "task_updated") {
      updatedEvents.push(parsed.task);
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });

  try {
    const createRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "置顶持久化测试会话", repoPath: tempRoot }),
    });
    assert.equal(createRes.status, 201);
    const { task: created } = (await createRes.json()) as { task: TaskWorkspace };
    assert.equal(created.pinned, undefined);

    // Pin session
    updatedEvents.length = 0;
    const pinRes = await fetch(`${baseUrl}/api/tasks/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(pinRes.status, 200);
    const { task: pinnedTask } = (await pinRes.json()) as { task: TaskWorkspace };
    assert.equal(pinnedTask.pinned, true);

    for (let i = 0; i < 20 && !updatedEvents.some((t) => t.id === created.id && t.pinned === true); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(
      updatedEvents.some((t) => t.id === created.id && t.pinned === true),
      "Expected task_updated WS broadcast with pinned: true",
    );

    // Unpin session
    const unpinRes = await fetch(`${baseUrl}/api/tasks/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: false }),
    });
    assert.equal(unpinRes.status, 200);
    const { task: unpinnedTask } = (await unpinRes.json()) as { task: TaskWorkspace };
    assert.equal(unpinnedTask.pinned, false);

    // Re-pin before shutdown to verify disk persistence across restart
    const repinRes = await fetch(`${baseUrl}/api/tasks/${created.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pinned: true }),
    });
    assert.equal(repinRes.status, 200);
  } finally {
    ws.close();
    await shutdown();
  }

  try {
    const reloadedStore = new StateStore(tempRoot, dataDir);
    const persisted = reloadedStore.getTasks().find((t) => t.title === "置顶持久化测试会话");
    assert.ok(persisted);
    assert.equal(persisted.pinned, true);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 7.4: /api/workspace/files fuzzy search + git status and /api/workspace/file safe source reading & sandbox enforcement", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave7-files-"));
  const dataDir = join(tempRoot, "data");
  const gitRepo = join(tempRoot, "git-repo");
  const plainWorkspace = join(tempRoot, "plain-workspace");
  const outsideDir = mkdtempSync(join(tmpdir(), "hando-wave7-outside-"));
  mkdirSync(gitRepo, { recursive: true });
  mkdirSync(plainWorkspace, { recursive: true });

  const outsideSecretFile = join(outsideDir, "secret.txt");
  writeFileSync(outsideSecretFile, "TOP_SECRET_DO_NOT_READ\n", "utf-8");

  // 1. Setup Git workspace with committed, modified (M), staged-added (A), untracked (?), ignored, binary, and >256KB UTF-8 files
  execFileSync("git", ["init"], { cwd: gitRepo });
  execFileSync("git", ["config", "user.email", "test@hando.local"], { cwd: gitRepo });
  execFileSync("git", ["config", "user.name", "Hando Test"], { cwd: gitRepo });

  mkdirSync(join(gitRepo, "src"), { recursive: true });
  mkdirSync(join(gitRepo, "docs"), { recursive: true });
  mkdirSync(join(gitRepo, "packages", "server-tools"), { recursive: true });
  mkdirSync(join(gitRepo, "packages", "web", "src"), { recursive: true });
  mkdirSync(join(gitRepo, "node_modules", "left-pad"), { recursive: true });
  mkdirSync(join(gitRepo, "assets"), { recursive: true });

  writeFileSync(join(gitRepo, ".gitignore"), "node_modules/\n", "utf-8");
  writeFileSync(join(gitRepo, "node_modules", "left-pad", "index.js"), "module.exports = {};\n", "utf-8");
  writeFileSync(join(gitRepo, "src", "server.ts"), "export const port = 4310;\n", "utf-8");
  writeFileSync(join(gitRepo, "docs", "server-guide.md"), "# Server Guide\n", "utf-8");
  writeFileSync(join(gitRepo, "src", "my-server-helper.ts"), "export function help() {}\n", "utf-8");
  writeFileSync(
    join(gitRepo, "packages", "server-tools", "index.ts"),
    "export const tools = true;\n",
    "utf-8",
  );
  writeFileSync(join(gitRepo, "src", "session-resolver.ts"), "export const ok = 1;\n", "utf-8");
  writeFileSync(
    join(gitRepo, "packages", "web", "src", "App.tsx"),
    "export function App() {\n  return <div>Hello Hando</div>;\n}\n",
    "utf-8",
  );

  execFileSync("git", ["add", "."], { cwd: gitRepo });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: gitRepo });

  // Modify src/server.ts -> status "M"
  writeFileSync(
    join(gitRepo, "src", "server.ts"),
    "export const port = 4310;\nexport const host = '127.0.0.1';\n",
    "utf-8",
  );
  // Stage new file src/added.py -> status "A"
  writeFileSync(join(gitRepo, "src", "added.py"), "def greet():\n    return 'hi'\n", "utf-8");
  execFileSync("git", ["add", "src/added.py"], { cwd: gitRepo });
  // Untracked file src/untracked.go -> status "?"
  writeFileSync(
    join(gitRepo, "src", "untracked.go"),
    "package main\n\nfunc main() {}\n",
    "utf-8",
  );
  // Binary file assets/icon.bin containing NUL bytes
  writeFileSync(join(gitRepo, "assets", "icon.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));

  // >256KB multi-byte UTF-8 file to test safe UTF-8 boundary truncation + accurate totalLines
  const cjkLine = "// 中文多字节安全截断验证行：🚀 架构演进与沙箱防护测试 1234567890\n";
  const repeatedCount = Math.ceil(300_000 / Buffer.byteLength(cjkLine, "utf-8"));
  writeFileSync(join(gitRepo, "docs", "large.ts"), cjkLine.repeat(repeatedCount), "utf-8");

  // Symlink inside gitRepo escaping to outsideSecretFile
  symlinkSync(outsideSecretFile, join(gitRepo, "src", "escape-symlink.ts"));

  // 2. Setup non-Git fallback workspace
  mkdirSync(join(plainWorkspace, "src"), { recursive: true });
  mkdirSync(join(plainWorkspace, "node_modules", "pkg"), { recursive: true });
  mkdirSync(join(plainWorkspace, "dist"), { recursive: true });
  mkdirSync(join(plainWorkspace, ".hando"), { recursive: true });
  mkdirSync(join(plainWorkspace, ".next"), { recursive: true });
  writeFileSync(join(plainWorkspace, "src", "lib.rs"), "pub fn add(a: i32, b: i32) -> i32 { a + b }\n", "utf-8");
  writeFileSync(join(plainWorkspace, "node_modules", "pkg", "index.js"), "ignored\n", "utf-8");
  writeFileSync(join(plainWorkspace, "dist", "bundle.js"), "ignored\n", "utf-8");
  writeFileSync(join(plainWorkspace, ".hando", "state.json"), "{}\n", "utf-8");
  writeFileSync(join(plainWorkspace, ".next", "build.json"), "{}\n", "utf-8");

  const { server, shutdown } = createDaemonServer({
    workspaceRoot: gitRepo,
    dataDir,
    cdpPort: 9844,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Register plainWorkspace as a trusted task repoPath
    const createPlainTaskRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Rust Plain Workspace", repoPath: plainWorkspace }),
    });
    assert.equal(createPlainTaskRes.status, 201);

    // A. Git file listing & status annotations
    const listAllRes = await fetch(
      `${baseUrl}/api/workspace/files?path=${encodeURIComponent(gitRepo)}&limit=120`,
    );
    assert.equal(listAllRes.status, 200);
    const { files: allGitFiles } = (await listAllRes.json()) as { files: WorkspaceFileEntry[] };

    assert.ok(!allGitFiles.some((f) => f.path.includes("node_modules")), "gitignored files excluded");
    assert.equal(allGitFiles.find((f) => f.path === "src/server.ts")?.status, "M");
    assert.equal(allGitFiles.find((f) => f.path === "src/added.py")?.status, "A");
    assert.equal(allGitFiles.find((f) => f.path === "src/untracked.go")?.status, "?");
    assert.equal(allGitFiles.find((f) => f.path === "packages/web/src/App.tsx")?.status, undefined);

    // B. Fuzzy search relevance ordering:
    // exact filename prefix (server.ts, server-guide.md) > filename contains (my-server-helper.ts)
    // > path contains (packages/server-tools/index.ts) > subsequence fuzzy (src/subagent-verify.ts)
    const fuzzyRes = await fetch(
      `${baseUrl}/api/workspace/files?path=${encodeURIComponent(gitRepo)}&q=server&limit=20`,
    );
    assert.equal(fuzzyRes.status, 200);
    const { files: ranked } = (await fuzzyRes.json()) as { files: WorkspaceFileEntry[] };
    const rankedPaths = ranked.map((f) => f.path);

    const idxExactPrefix = rankedPaths.indexOf("src/server.ts");
    const idxLongerPrefix = rankedPaths.indexOf("docs/server-guide.md");
    const idxBaseContains = rankedPaths.indexOf("src/my-server-helper.ts");
    const idxPathContains = rankedPaths.indexOf("packages/server-tools/index.ts");
    const idxSubseqFuzzy = rankedPaths.indexOf("src/session-resolver.ts");

    assert.ok(idxExactPrefix >= 0);
    assert.ok(idxLongerPrefix > idxExactPrefix);
    assert.ok(idxBaseContains > idxLongerPrefix);
    assert.ok(idxPathContains > idxBaseContains);
    assert.ok(idxSubseqFuzzy > idxPathContains);

    // C. Non-Git directory traversal fallback skips node_modules / dist / .hando / .next
    const plainListRes = await fetch(
      `${baseUrl}/api/workspace/files?path=${encodeURIComponent(plainWorkspace)}`,
    );
    assert.equal(plainListRes.status, 200);
    const { files: plainFiles } = (await plainListRes.json()) as { files: WorkspaceFileEntry[] };
    assert.deepEqual(
      plainFiles.map((f) => f.path),
      ["src/lib.rs"],
    );

    // D. Source file reading: relative path, absolute path, file:// URL with #L2-L3 anchor, binary, >256KB truncation
    const tsxRes = await fetch(
      `${baseUrl}/api/workspace/file?path=${encodeURIComponent(gitRepo)}&file=${encodeURIComponent("packages/web/src/App.tsx")}`,
    );
    assert.equal(tsxRes.status, 200);
    const { file: tsxFile } = (await tsxRes.json()) as { file: WorkspaceFileContentResponse };
    assert.equal(tsxFile.path, "packages/web/src/App.tsx");
    assert.equal(tsxFile.language, "tsx");
    assert.equal(tsxFile.isBinary, false);
    assert.equal(tsxFile.truncated, false);
    assert.equal(tsxFile.totalLines, 3);
    assert.match(tsxFile.content, /Hello Hando/);

    // Read via file:// URL with #L1-L2 fragment pointing to trusted secondary task workspace
    const rustFileUrl = `${pathToFileURL(join(plainWorkspace, "src", "lib.rs")).href}#L1-L2`;
    const fileUrlRes = await fetch(
      `${baseUrl}/api/workspace/file?path=${encodeURIComponent(gitRepo)}&file=${encodeURIComponent(rustFileUrl)}`,
    );
    assert.equal(fileUrlRes.status, 200);
    const { file: rustFile } = (await fileUrlRes.json()) as { file: WorkspaceFileContentResponse };
    assert.equal(rustFile.language, "rust");
    assert.equal(rustFile.totalLines, 1);
    assert.match(rustFile.content, /pub fn add/);

    // Binary file detection
    const binRes = await fetch(
      `${baseUrl}/api/workspace/file?path=${encodeURIComponent(gitRepo)}&file=${encodeURIComponent("assets/icon.bin")}`,
    );
    assert.equal(binRes.status, 200);
    const { file: binFile } = (await binRes.json()) as { file: WorkspaceFileContentResponse };
    assert.equal(binFile.isBinary, true);
    assert.equal(binFile.content, "");

    // >256KB safe UTF-8 truncation
    const largeRes = await fetch(
      `${baseUrl}/api/workspace/file?path=${encodeURIComponent(gitRepo)}&file=${encodeURIComponent("docs/large.ts")}`,
    );
    assert.equal(largeRes.status, 200);
    const { file: largeFile } = (await largeRes.json()) as { file: WorkspaceFileContentResponse };
    assert.equal(largeFile.language, "typescript");
    assert.equal(largeFile.truncated, true);
    assert.equal(largeFile.isBinary, false);
    assert.equal(largeFile.totalLines, repeatedCount);
    assert.ok(Buffer.byteLength(largeFile.content, "utf-8") <= 262_144);
    assert.ok(!largeFile.content.includes("\uFFFD"), "UTF-8 boundary must not split multi-byte chars");

    // E. Strict security sandbox checks (403 / 400)
    const untrustedListRes = await fetch(
      `${baseUrl}/api/workspace/files?path=${encodeURIComponent(outsideDir)}`,
    );
    assert.equal(untrustedListRes.status, 403);

    for (const forbiddenTarget of [
      "../../../etc/passwd",
      "/etc/passwd",
      "~/.ssh/id_rsa",
      outsideSecretFile,
      pathToFileURL(outsideSecretFile).href,
      "src/escape-symlink.ts",
    ]) {
      const res = await fetch(
        `${baseUrl}/api/workspace/file?path=${encodeURIComponent(gitRepo)}&file=${encodeURIComponent(forbiddenTarget)}`,
      );
      assert.equal(
        res.status,
        403,
        `Expected 403 Forbidden for target "${forbiddenTarget}", got ${res.status}`,
      );
    }

    // Directory target must return 400
    const dirTargetRes = await fetch(
      `${baseUrl}/api/workspace/file?path=${encodeURIComponent(gitRepo)}&file=src`,
    );
    assert.equal(dirTargetRes.status, 400);
  } finally {
    await shutdown();
    rmSync(tempRoot, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});
