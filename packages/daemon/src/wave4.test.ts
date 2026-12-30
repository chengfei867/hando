import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import type { ForkCompareGroup, TaskWorkspace, UnifiedEvent } from "@hando/protocol";
import { createDaemonServer } from "./server.js";
import { StateStore } from "./store.js";

test("Wave 4: GET /api/tasks/:id/export supports markdown (zh/en), json archive with forkGroup, and 404 for unknown task", async () => {
  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-w4-export-"));

  // Pre-seed a rich session with decisions, deadEnds, plan_steps, tool calls, thinking, reply, and forkGroup
  const seedStore = new StateStore(process.cwd(), tempDataDir);
  const taskId = "task_export_01";
  const seededTask: TaskWorkspace = {
    id: taskId,
    title: "网关流式连接导出归档测试",
    repoPath: "/tmp/demo-repo",
    worktreePath: "/tmp/demo-repo/.hando/worktrees/task_export_01",
    branch: "hando/export-01",
    activeHarnessId: "claude-code",
    forkGroupId: "fork_exp_01",
    decisions: ["统一使用 UTF-8 流式增量解码", "导出头附带 Content-Disposition"],
    deadEnds: ["不要在内存中全量轮询大体积 JSONL"],
    status: "completed",
    createdAt: "2026-12-29T12:00:00.000Z",
    updatedAt: "2026-12-29T12:05:00.000Z",
  };
  const seededEvents: UnifiedEvent[] = [
    {
      id: "evt_e_1",
      taskId,
      harnessId: "claude-code",
      timestamp: "2026-12-29T12:01:00.000Z",
      type: "user_message",
      content: "请实现会话归档导出接口并补齐单元测试",
    },
    {
      id: "evt_e_2",
      taskId,
      harnessId: "claude-code",
      timestamp: "2026-12-29T12:01:02.000Z",
      type: "plan_steps",
      steps: [
        { title: "实现导出序列化器", status: "done" },
        { title: "验证中英双语与 JSON 格式", status: "in_progress" },
      ],
    },
    {
      id: "evt_e_3",
      taskId,
      harnessId: "claude-code",
      timestamp: "2026-12-29T12:01:03.000Z",
      type: "tool_call",
      toolName: "Read",
      inputSummary: "file_path: packages/daemon/src/server.ts",
    },
    {
      id: "evt_e_4",
      taskId,
      harnessId: "claude-code",
      timestamp: "2026-12-29T12:01:04.000Z",
      type: "tool_result",
      toolName: "Read",
      ok: true,
      outputSummary: "Read 200 lines",
    },
    {
      id: "evt_e_5",
      taskId,
      harnessId: "claude-code",
      timestamp: "2026-12-29T12:01:08.000Z",
      type: "assistant_message",
      model: "claude-sonnet-4-6",
      thinking: "先核对任务元信息、决策清单与折叠工具轨迹的排版结构。",
      content: "已完成 `/api/tasks/:id/export` 导出能力并生成完整时间线归档。",
      streaming: false,
      thinkingStreaming: false,
    },
  ];
  seedStore.addTask(seededTask, seededEvents);
  seedStore.addForkGroup({
    id: "fork_exp_01",
    prompt: "对比归档导出实现",
    leftTaskId: taskId,
    rightTaskId: "task_export_02",
    winnerTaskId: taskId,
    createdAt: "2026-12-29T12:00:00.000Z",
  });
  seedStore.flushSync();

  const { server, shutdown } = createDaemonServer({
    workspaceRoot: process.cwd(),
    dataDir: tempDataDir,
    cdpPort: 9631,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Default Markdown (zh) export
    const mdZhRes = await fetch(`${baseUrl}/api/tasks/${taskId}/export`);
    assert.equal(mdZhRes.status, 200);
    assert.match(mdZhRes.headers.get("content-type") ?? "", /text\/markdown/);
    assert.equal(
      mdZhRes.headers.get("content-disposition"),
      `attachment; filename="hando-${taskId}.md"`,
    );
    assert.equal(mdZhRes.headers.get("x-content-type-options"), "nosniff");
    const mdZh = await mdZhRes.text();
    assert.match(mdZh, /# 网关流式连接导出归档测试/);
    assert.match(mdZh, /## 已确认决策/);
    assert.match(mdZh, /统一使用 UTF-8 流式增量解码/);
    assert.match(mdZh, /## 已排除路线 \/ 避坑记录/);
    assert.match(mdZh, /## 最新步骤清单/);
    assert.match(mdZh, /\[x\] `done` 实现导出序列化器/);
    assert.match(mdZh, /工具调用（共 1 次：Read）/);
    assert.match(mdZh, /<summary>思考过程<\/summary>/);
    assert.match(mdZh, /已完成 `\/api\/tasks\/:id\/export` 导出能力/);

    // 2. English Markdown export (?format=markdown&locale=en)
    const mdEnRes = await fetch(`${baseUrl}/api/tasks/${taskId}/export?format=markdown&locale=en`);
    assert.equal(mdEnRes.status, 200);
    const mdEn = await mdEnRes.text();
    assert.match(mdEn, /## Confirmed Decisions/);
    assert.match(mdEn, /## Dead Ends & Pitfalls/);
    assert.match(mdEn, /## Latest Plan Steps/);
    assert.match(mdEn, /## Conversation Timeline/);
    assert.match(mdEn, /Tool Calls \(1: Read\)/);
    assert.match(mdEn, /<summary>Thinking Process<\/summary>/);
    assert.match(mdEn, /\(Selected Winner\)/);

    // 3. Structured JSON export (?format=json)
    const jsonRes = await fetch(`${baseUrl}/api/tasks/${taskId}/export?format=json`);
    assert.equal(jsonRes.status, 200);
    assert.match(jsonRes.headers.get("content-type") ?? "", /application\/json/);
    assert.equal(
      jsonRes.headers.get("content-disposition"),
      `attachment; filename="hando-${taskId}.json"`,
    );
    const jsonArchive = (await jsonRes.json()) as {
      exportedAt: string;
      task: TaskWorkspace;
      events: UnifiedEvent[];
      forkGroup: ForkCompareGroup | null;
    };
    assert.ok(Date.parse(jsonArchive.exportedAt) > 0);
    assert.equal(jsonArchive.task.id, taskId);
    assert.equal(jsonArchive.events.length, 5);
    assert.equal(jsonArchive.forkGroup?.id, "fork_exp_01");
    assert.equal(jsonArchive.forkGroup?.winnerTaskId, taskId);

    // 4. Unsupported format -> 400; Non-existent task -> 404
    const badFormatRes = await fetch(`${baseUrl}/api/tasks/${taskId}/export?format=xml`);
    assert.equal(badFormatRes.status, 400);

    const missingRes = await fetch(`${baseUrl}/api/tasks/task_does_not_exist/export`);
    assert.equal(missingRes.status, 404);
  } finally {
    await shutdown();
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});
