import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import type {
  SubagentSummary,
  TaskWorkspace,
  UnifiedEvent,
  WsServerMessage,
} from "@hando/protocol";
import { createDaemonServer } from "./server.js";
import { StateStore } from "./store.js";
import { discoverTaskSubagents, getSubagentTimeline } from "./subagent-inspector.js";

test("Antigravity subagent discovery, child-only live WS updates, subagent_watch timeline streaming, and kill_all / error status semantics", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-subagent-test-"));
  const dataDir = join(tempRoot, "data");
  const brainDir = join(tempRoot, "brain");

  const makeAgyTranscriptPath = (cid: string): string => {
    const dir = join(brainDir, cid, ".system_generated", "logs");
    mkdirSync(dir, { recursive: true });
    return join(dir, "transcript.jsonl");
  };

  const parentCid = "parent-agy-01";
  const subRunningCid = "sub-running-01";
  const subCompletedCid = "sub-completed-02";

  const parentTranscript = makeAgyTranscriptPath(parentCid);
  const subRunningTranscript = makeAgyTranscriptPath(subRunningCid);
  const subCompletedTranscript = makeAgyTranscriptPath(subCompletedCid);

  // 1. Seed subagent 1 (actively running a read_file tool call)
  writeFileSync(
    subRunningTranscript,
    [
      JSON.stringify({
        step_index: 0,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        created_at: "2026-12-30T03:40:00Z",
        content:
          "The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-30T03:40:00Z sender=parent-agy-01 priority=MESSAGE_PRIORITY_HIGH content=请实现子 Agent 实时状态监控并补齐单测\n</SYSTEM_MESSAGE>",
      }),
      JSON.stringify({
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-30T03:40:03Z",
        model: "gemini-4-carbon-high",
        thinking: "先读取服务端路由与会话监听器结构",
        tool_calls: [
          {
            name: "update_steps",
            args: {
              steps: JSON.stringify([
                { title: "阅读服务端代码", status: "in_progress" },
                { title: "编写单元测试", status: "pending" },
              ]),
            },
          },
          {
            name: "read_file",
            args: {
              Path: '"packages/daemon/src/server.ts"',
            },
          },
        ],
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  // 2. Seed subagent 2 (already completed with final plain-text response)
  writeFileSync(
    subCompletedTranscript,
    [
      JSON.stringify({
        step_index: 0,
        source: "SYSTEM",
        type: "SYSTEM_MESSAGE",
        created_at: "2026-12-30T03:38:00Z",
        content:
          "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-30T03:38:00Z sender=parent-agy-01 priority=MESSAGE_PRIORITY_HIGH content=请审计静态托管与附件沙箱路径安全性\n</SYSTEM_MESSAGE>",
      }),
      JSON.stringify({
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-30T03:38:05Z",
        model: "gemini-4-neon-xhigh",
        thinking: "核查 realpathSync 与符号链接拦截分支",
        tool_calls: [
          {
            name: "read_file",
            args: { Path: '"packages/daemon/src/git-service.ts"' },
          },
        ],
      }),
      JSON.stringify({
        step_index: 2,
        source: "MODEL",
        type: "GENERIC",
        created_at: "2026-12-30T03:38:06Z",
        content: "Showing lines 1-120 of git-service.ts",
      }),
      JSON.stringify({
        step_index: 3,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-30T03:38:12Z",
        model: "gemini-4-neon-xhigh",
        thinking: "所有边界分支均已覆盖，汇总输出审计结论",
        content: "已完成全量路径边界审计，未发现目录穿越或符号链接逃逸风险。",
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  // 3. Seed parent transcript invoking both subagents
  writeFileSync(
    parentTranscript,
    [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-30T03:37:50Z",
        content: "<USER_REQUEST>请并行派遣子 Agent 实现监控特性并完成安全审计</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-30T03:37:55Z",
        model: "gemini-4-neon-xhigh",
        thinking: "拆分后端实现与安全审计两个并行子任务",
        tool_calls: [
          {
            name: "invoke_subagent",
            args: {
              Role: '"Backend Monitor Engineer"',
              TypeName: '"self"',
              Prompt: '"请实现子 Agent 实时状态监控并补齐单测"',
            },
          },
          {
            name: "invoke_subagent",
            args: {
              Role: '"Security Boundary Auditor"',
              TypeName: '"research"',
              Prompt: '"请审计静态托管与附件沙箱路径安全性"',
            },
          },
        ],
      }),
      JSON.stringify({
        step_index: 2,
        type: "GENERIC",
        created_at: "2026-12-30T03:37:58Z",
        content: `Created At: 2026-12-30T03:37:58Z\nCreated the following subagent:\n{\n  "conversationId": "${subRunningCid}",\n  "logAbsoluteUri": "${pathToFileURL(subRunningTranscript).href}"\n}`,
      }),
      JSON.stringify({
        step_index: 3,
        type: "GENERIC",
        created_at: "2026-12-30T03:37:59Z",
        content: `Created At: 2026-12-30T03:37:59Z\nCreated the following subagent:\n{\n  "conversationId": "${subCompletedCid}",\n  "logAbsoluteUri": "${pathToFileURL(subCompletedTranscript).href}"\n}`,
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  const taskId = "task_parent_sub_01";
  const store = new StateStore(process.cwd(), dataDir);
  const seededTask: TaskWorkspace = {
    id: taskId,
    title: "并行派遣子 Agent 测试会话",
    repoPath: process.cwd(),
    branch: "main",
    activeHarnessId: "agy",
    decisions: [],
    deadEnds: [],
    importedFrom: {
      harnessId: "agy",
      externalId: parentCid,
      sourcePath: parentTranscript,
      importedAt: "2026-12-30T03:40:05Z",
    },
    status: "idle",
    createdAt: "2026-12-30T03:37:50Z",
    updatedAt: "2026-12-30T03:40:05Z",
  };
  store.addTask(seededTask, []);
  store.flushSync();

  const { server, shutdown } = createDaemonServer({
    workspaceRoot: process.cwd(),
    dataDir,
    cdpPort: 9811,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

  const subagentListUpdates: Array<Extract<WsServerMessage, { type: "task_subagents_updated" }>> = [];
  const subagentTimelineSyncs: Array<Extract<WsServerMessage, { type: "subagent_events_synced" }>> = [];

  const waitForWs = <T extends WsServerMessage["type"]>(
    type: T,
    predicate: (msg: Extract<WsServerMessage, { type: T }>) => boolean,
    timeoutMs = 5000,
  ): Promise<Extract<WsServerMessage, { type: T }>> =>
    new Promise((resolve, reject) => {
      const existing = (
        type === "task_subagents_updated" ? subagentListUpdates : subagentTimelineSyncs
      ) as Array<Extract<WsServerMessage, { type: T }>>;
      const foundIdx = existing.findIndex(predicate);
      if (foundIdx >= 0) {
        resolve(existing.splice(foundIdx, 1)[0]);
        return;
      }

      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for WS ${type}`)),
        timeoutMs,
      );
      const onMessage = (raw: Buffer) => {
        const parsed = JSON.parse(raw.toString("utf-8")) as WsServerMessage;
        if (parsed.type === type && predicate(parsed as Extract<WsServerMessage, { type: T }>)) {
          clearTimeout(timer);
          ws.off("message", onMessage);
          resolve(parsed as Extract<WsServerMessage, { type: T }>);
        }
      };
      ws.on("message", onMessage);
    });

  ws.on("message", (raw) => {
    const parsed = JSON.parse(raw.toString("utf-8")) as WsServerMessage;
    if (parsed.type === "task_subagents_updated") {
      subagentListUpdates.push(parsed);
    } else if (parsed.type === "subagent_events_synced") {
      subagentTimelineSyncs.push(parsed);
    }
  });

  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });

  try {
    // 1. Verify GET /api/tasks includes subagentsByTask & GET /api/tasks/:id/subagents returns 1 running + 1 completed
    const tasksRes = await fetch(`${baseUrl}/api/tasks`);
    assert.equal(tasksRes.status, 200);
    const tasksData = (await tasksRes.json()) as {
      subagentsByTask: Record<string, SubagentSummary[]>;
    };
    assert.equal(tasksData.subagentsByTask[taskId]?.length, 2);

    const listRes = await fetch(`${baseUrl}/api/tasks/${taskId}/subagents`);
    assert.equal(listRes.status, 200);
    const listData = (await listRes.json()) as {
      taskId: string;
      subagents: SubagentSummary[];
    };
    assert.equal(listData.taskId, taskId);
    assert.equal(listData.subagents.length, 2);

    const runningSub = listData.subagents.find((s) => s.id === subRunningCid);
    const completedSub = listData.subagents.find((s) => s.id === subCompletedCid);
    assert.ok(runningSub);
    assert.ok(completedSub);

    assert.equal(runningSub.role, "Backend Monitor Engineer");
    assert.equal(runningSub.typeName, "self");
    assert.equal(runningSub.status, "running");
    assert.equal(runningSub.model, "gemini-4-carbon-high");
    assert.match(runningSub.currentActivity ?? "", /read_file:\s*packages\/daemon\/src\/server\.ts/);

    assert.equal(completedSub.role, "Security Boundary Auditor");
    assert.equal(completedSub.typeName, "research");
    assert.equal(completedSub.status, "completed");
    assert.equal(completedSub.model, "gemini-4-neon-xhigh");
    assert.match(completedSub.currentActivity ?? "", /已完成全量路径边界审计/);

    // 2. Verify GET /api/tasks/:id/subagents/:subagentId returns full thinking + tool_call + reply stream
    const detailRes = await fetch(
      `${baseUrl}/api/tasks/${taskId}/subagents/${subCompletedCid}`,
    );
    assert.equal(detailRes.status, 200);
    const detailData = (await detailRes.json()) as {
      taskId: string;
      subagent: SubagentSummary;
      events: UnifiedEvent[];
    };
    assert.equal(detailData.subagent.id, subCompletedCid);
    assert.ok(
      detailData.events.some(
        (e) => e.type === "user_message" && e.content.includes("请审计静态托管与附件沙箱路径安全性"),
      ),
    );
    assert.ok(
      detailData.events.some(
        (e) =>
          e.type === "assistant_message" &&
          (e.thinking ?? "").includes("核查 realpathSync 与符号链接拦截分支"),
      ),
    );
    assert.ok(
      detailData.events.some(
        (e) => e.type === "tool_call" && e.toolName === "read_file",
      ),
    );
    assert.ok(
      detailData.events.some(
        (e) =>
          e.type === "assistant_message" &&
          e.content.includes("已完成全量路径边界审计") &&
          (e.thinking ?? "").includes("汇总输出审计结论"),
      ),
    );

    const missingSubRes = await fetch(`${baseUrl}/api/tasks/${taskId}/subagents/not-exist`);
    assert.equal(missingSubRes.status, 404);

    // 3. Subscribe via WebSocket: session_watch + subagent_watch on running subagent
    ws.send(JSON.stringify({ type: "session_watch", taskId }));
    const initSubListMsg = await waitForWs(
      "task_subagents_updated",
      (m) => m.taskId === taskId && m.subagents.length === 2,
    );
    assert.equal(
      initSubListMsg.subagents.find((s) => s.id === subRunningCid)?.status,
      "running",
    );

    ws.send(
      JSON.stringify({
        type: "subagent_watch",
        taskId,
        subagentId: subRunningCid,
      }),
    );
    const initTimelineMsg = await waitForWs(
      "subagent_events_synced",
      (m) => m.taskId === taskId && m.subagentId === subRunningCid && m.watching === true,
    );
    assert.ok(initTimelineMsg.events.some((e) => e.type === "plan_steps"));
    assert.ok(
      initTimelineMsg.events.some((e) => e.type === "tool_call" && e.toolName === "read_file"),
    );

    // 4. Parent transcript.jsonl DOES NOT MOVE! Only append new tool call & then final completion to child transcript.jsonl!
    subagentListUpdates.length = 0;
    subagentTimelineSyncs.length = 0;

    const nextToolListPromise = waitForWs(
      "task_subagents_updated",
      (m) =>
        m.taskId === taskId &&
        Boolean(
          m.subagents
            .find((s) => s.id === subRunningCid)
            ?.currentActivity?.includes("run_command: 执行子 Agent 单元测试"),
        ),
    );
    const nextToolTimelinePromise = waitForWs(
      "subagent_events_synced",
      (m) =>
        m.subagentId === subRunningCid &&
        m.events.some((e) => e.type === "tool_call" && e.toolName === "run_command"),
    );

    appendFileSync(
      subRunningTranscript,
      [
        JSON.stringify({
          step_index: 2,
          source: "MODEL",
          type: "GENERIC",
          created_at: "2026-12-30T03:40:10Z",
          content: "Showing lines 1-200 of server.ts",
        }),
        JSON.stringify({
          step_index: 3,
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-30T03:40:12Z",
          model: "gemini-4-carbon-high",
          thinking: "代码已就绪，开始运行单元测试验证",
          tool_calls: [
            {
              name: "run_command",
              args: {
                CommandLine: '"pnpm --filter @hando/daemon test"',
                toolSummary: '"执行子 Agent 单元测试"',
              },
            },
          ],
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    const [updatedListDuringTool, updatedTimelineDuringTool] = await Promise.all([
      nextToolListPromise,
      nextToolTimelinePromise,
    ]);
    assert.equal(
      updatedListDuringTool.subagents.find((s) => s.id === subRunningCid)?.status,
      "running",
    );
    assert.ok(
      updatedTimelineDuringTool.events.some(
        (e) =>
          e.type === "assistant_message" &&
          (e.thinking ?? "").includes("代码已就绪，开始运行单元测试验证"),
      ),
    );

    // Now append final completion response to child transcript (still without touching parent transcript!)
    const completedListPromise = waitForWs(
      "task_subagents_updated",
      (m) =>
        m.taskId === taskId &&
        m.subagents.find((s) => s.id === subRunningCid)?.status === "completed",
    );
    const completedTimelinePromise = waitForWs(
      "subagent_events_synced",
      (m) =>
        m.subagentId === subRunningCid &&
        m.subagent.status === "completed" &&
        m.events.some(
          (e) =>
            e.type === "assistant_message" &&
            e.content.includes("子 Agent 实时追踪与时间线流式推送已全部验证通过"),
        ),
    );

    appendFileSync(
      subRunningTranscript,
      [
        JSON.stringify({
          step_index: 4,
          source: "MODEL",
          type: "GENERIC",
          created_at: "2026-12-30T03:40:18Z",
          content: "Command exited with code 0.",
        }),
        JSON.stringify({
          step_index: 5,
          source: "MODEL",
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-30T03:40:20Z",
          model: "gemini-4-carbon-high",
          thinking: "单测全部通过，输出最终结论",
          content: "子 Agent 实时追踪与时间线流式推送已全部验证通过！",
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    const [finalListMsg, finalTimelineMsg] = await Promise.all([
      completedListPromise,
      completedTimelinePromise,
    ]);
    const nowCompletedSub = finalListMsg.subagents.find((s) => s.id === subRunningCid);
    assert.equal(nowCompletedSub?.status, "completed");
    assert.match(nowCompletedSub?.currentActivity ?? "", /子 Agent 实时追踪与时间线流式推送已全部验证通过/);
    assert.equal(finalTimelineMsg.subagent.status, "completed");

    // Unwatch subagent drawer
    ws.send(JSON.stringify({ type: "subagent_unwatch", taskId, subagentId: subRunningCid }));

    // 5. Verify kill_all preserves already-"completed" subagents, marks mid-run killed subagent as "killed", and error as "failed"
    const subMidKillCid = "sub-mid-killed-03";
    const subMidKillTranscript = makeAgyTranscriptPath(subMidKillCid);
    writeFileSync(
      subMidKillTranscript,
      [
        JSON.stringify({
          step_index: 0,
          type: "USER_INPUT",
          created_at: "2026-12-30T03:41:00Z",
          content: "长耗时探测任务",
        }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-30T03:41:02Z",
          tool_calls: [{ name: "run_command", args: { CommandLine: "sleep 30" } }],
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    appendFileSync(
      parentTranscript,
      [
        JSON.stringify({
          step_index: 4,
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-30T03:41:00Z",
          tool_calls: [
            {
              name: "invoke_subagent",
              args: { Role: "Long Runner", TypeName: "self", Prompt: "长耗时探测任务" },
            },
          ],
        }),
        JSON.stringify({
          step_index: 5,
          type: "GENERIC",
          created_at: "2026-12-30T03:41:01Z",
          content: `Created the following subagent:\n{"conversationId":"${subMidKillCid}","logAbsoluteUri":"${pathToFileURL(subMidKillTranscript).href}"}`,
        }),
        JSON.stringify({
          step_index: 6,
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-30T03:41:05Z",
          tool_calls: [{ name: "manage_subagents", args: { Action: '"kill_all"' } }],
        }),
        JSON.stringify({
          step_index: 7,
          type: "SYSTEM_MESSAGE",
          created_at: "2026-12-30T03:41:06Z",
          content:
            '<SYSTEM_MESSAGE>\n[Message] sender=system content=The subagent Crash Worker (self) with id "sub-crashed-04" encountered an error\n</SYSTEM_MESSAGE>',
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    const postKillRes = await fetch(`${baseUrl}/api/tasks/${taskId}/subagents`);
    const postKillData = (await postKillRes.json()) as { subagents: SubagentSummary[] };
    assert.equal(
      postKillData.subagents.find((s) => s.id === subRunningCid)?.status,
      "completed",
      "Completed subagent must remain completed after manage_subagents(kill_all)",
    );
    assert.equal(
      postKillData.subagents.find((s) => s.id === subCompletedCid)?.status,
      "completed",
      "Completed subagent must remain completed after manage_subagents(kill_all)",
    );
    assert.equal(
      postKillData.subagents.find((s) => s.id === subMidKillCid)?.status,
      "killed",
      "Unfinished subagent terminated by kill_all must be marked killed",
    );
    assert.equal(
      postKillData.subagents.find((s) => s.id === "sub-crashed-04")?.status,
      "failed",
      "Subagent reporting executor error must be marked failed",
    );
  } finally {
    ws.close();
    await shutdown();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Background keep-alive monitor after session_unwatch, plus Codex spawn_agent and Claude Task subagent inspection", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-subagent-multi-"));
  const dataDir = join(tempRoot, "data");
  const agyBrainRoot = join(tempRoot, "agy-brain");
  const prevAgyEnv = process.env.HANDO_AGY_BRAIN_DIRS;
  process.env.HANDO_AGY_BRAIN_DIRS = agyBrainRoot;

  // 1. Native Hando task (no importedFrom, resolved via harnessSessions.agy)
  const nativeParentCid = "native-agy-parent";
  const bgSubCid = "bg-sub-worker";
  const nativeParentDir = join(agyBrainRoot, nativeParentCid, ".system_generated", "logs");
  const bgSubDir = join(agyBrainRoot, bgSubCid, ".system_generated", "logs");
  mkdirSync(nativeParentDir, { recursive: true });
  mkdirSync(bgSubDir, { recursive: true });

  const nativeParentPath = join(nativeParentDir, "transcript.jsonl");
  const bgSubPath = join(bgSubDir, "transcript.jsonl");

  writeFileSync(
    bgSubPath,
    [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: "2026-12-30T03:45:00Z",
        content: "后台执行扫描任务",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-30T03:45:01Z",
        model: "gemini-4-neon",
        tool_calls: [{ name: "read_file", args: { Path: "README.md" } }],
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  writeFileSync(
    nativeParentPath,
    [
      JSON.stringify({
        step_index: 0,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-30T03:44:59Z",
        tool_calls: [
          {
            name: "invoke_subagent",
            args: { Role: "Background Scanner", TypeName: "research", Prompt: "后台执行扫描任务" },
          },
        ],
      }),
      JSON.stringify({
        step_index: 1,
        type: "GENERIC",
        created_at: "2026-12-30T03:45:00Z",
        content: `Created the following subagent:\n{"conversationId":"${bgSubCid}","logAbsoluteUri":"${pathToFileURL(bgSubPath).href}"}`,
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  // 2. Codex parent + child rollout via parent_thread_id
  const codexDir = join(tempRoot, "codex-sessions");
  mkdirSync(codexDir, { recursive: true });
  const codexParentPath = join(codexDir, "rollout-parent-cx01.jsonl");
  const codexChildPath = join(codexDir, "rollout-child-cx02.jsonl");

  writeFileSync(
    codexParentPath,
    [
      JSON.stringify({
        timestamp: "2026-12-30T03:45:00Z",
        type: "session_meta",
        payload: { id: "cx_parent_thread_01", session_id: "cx_parent_thread_01" },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T03:45:02Z",
        type: "response_item",
        payload: {
          type: "function_call",
          call_id: "call_sp_1",
          name: "spawn_agent",
          arguments: JSON.stringify({
            task_name: "db_migration_checker",
            agent_type: "worker",
            message: "Check schema compatibility",
          }),
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T03:45:03Z",
        type: "response_item",
        payload: {
          type: "function_call_output",
          call_id: "call_sp_1",
          output: JSON.stringify({ task_name: "/root/db_migration_checker" }),
        },
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  writeFileSync(
    codexChildPath,
    [
      JSON.stringify({
        timestamp: "2026-12-30T03:45:03Z",
        type: "session_meta",
        payload: {
          id: "cx_child_thread_02",
          session_id: "cx_parent_thread_01",
          parent_thread_id: "cx_parent_thread_01",
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T03:45:03Z",
        type: "turn_context",
        payload: { model: "gpt-5.3-codex" },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T03:45:04Z",
        type: "event_msg",
        payload: { type: "user_message", message: "Check schema compatibility" },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T03:45:08Z",
        type: "event_msg",
        payload: { type: "agent_message", message: "Schema migration verified with zero breaking changes." },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T03:45:09Z",
        type: "event_msg",
        payload: { type: "task_complete" },
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  // 3. Claude Code parent + subagents/agent-*.jsonl
  const claudeDir = join(tempRoot, "claude-proj");
  const claudeSessionId = "cl_sess_01";
  const claudeSubDir = join(claudeDir, claudeSessionId, "subagents");
  mkdirSync(claudeSubDir, { recursive: true });
  const claudeParentPath = join(claudeDir, `${claudeSessionId}.jsonl`);
  const claudeSubPath = join(claudeSubDir, "agent-a1b2.jsonl");

  writeFileSync(
    claudeParentPath,
    [
      JSON.stringify({
        sessionId: claudeSessionId,
        timestamp: "2026-12-30T03:45:00Z",
        type: "assistant",
        message: {
          model: "claude-sonnet-4-6",
          content: [
            {
              type: "tool_use",
              id: "toolu_task_01",
              name: "Task",
              input: {
                description: "Explore auth middleware",
                subagent_type: "Explore",
                prompt: "Trace JWT token verification flow",
              },
            },
          ],
        },
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  writeFileSync(
    claudeSubPath,
    [
      JSON.stringify({
        timestamp: "2026-12-30T03:45:01Z",
        type: "user",
        message: { content: "Trace JWT token verification flow" },
      }),
      JSON.stringify({
        timestamp: "2026-12-30T03:45:03Z",
        type: "assistant",
        message: {
          model: "claude-sonnet-4-6",
          content: [
            { type: "thinking", thinking: "Reading middleware files" },
            { type: "tool_use", id: "tu_r1", name: "Read", input: { file_path: "src/auth.ts" } },
          ],
        },
      }),
    ].join("\n") + "\n",
    "utf-8",
  );

  // Verify Codex & Claude discovery directly
  const codexTask: TaskWorkspace = {
    id: "task_cx_sub",
    title: "Codex Multi-Agent",
    repoPath: process.cwd(),
    activeHarnessId: "codex",
    importedFrom: {
      harnessId: "codex",
      externalId: "cx_parent_thread_01",
      sourcePath: codexParentPath,
      importedAt: "2026-12-30T03:45:10Z",
    },
    decisions: [],
    deadEnds: [],
    status: "idle",
    createdAt: "2026-12-30T03:45:00Z",
    updatedAt: "2026-12-30T03:45:10Z",
  };
  const codexSubs = discoverTaskSubagents(codexTask);
  assert.equal(codexSubs.length, 1);
  assert.equal(codexSubs[0].id, "cx_child_thread_02");
  assert.equal(codexSubs[0].role, "db_migration_checker");
  assert.equal(codexSubs[0].status, "completed");
  assert.equal(codexSubs[0].model, "gpt-5.3-codex");
  const codexTimeline = getSubagentTimeline(codexTask, "cx_child_thread_02");
  assert.ok(
    codexTimeline.events.some(
      (e) => e.type === "assistant_message" && e.content.includes("Schema migration verified"),
    ),
  );

  const claudeTask: TaskWorkspace = {
    id: "task_cl_sub",
    title: "Claude Subagent",
    repoPath: process.cwd(),
    activeHarnessId: "claude-code",
    importedFrom: {
      harnessId: "claude-code",
      externalId: claudeSessionId,
      sourcePath: claudeParentPath,
      importedAt: "2026-12-30T03:45:10Z",
    },
    decisions: [],
    deadEnds: [],
    status: "idle",
    createdAt: "2026-12-30T03:45:00Z",
    updatedAt: "2026-12-30T03:45:10Z",
  };
  const claudeSubs = discoverTaskSubagents(claudeTask);
  assert.equal(claudeSubs.length, 1);
  assert.equal(claudeSubs[0].role, "Explore auth middleware");
  assert.equal(claudeSubs[0].typeName, "Explore");
  assert.equal(claudeSubs[0].status, "running");
  assert.equal(claudeSubs[0].sourcePath, claudeSubPath);
  assert.match(claudeSubs[0].currentActivity ?? "", /Read:\s*src\/auth\.ts/);

  // Now verify native Hando task watch -> unwatch -> background keep-alive broadcast on completion!
  const store = new StateStore(process.cwd(), dataDir);
  const nativeTask: TaskWorkspace = {
    id: "task_native_agy_bg",
    title: "Native Agy With Background Subagent",
    repoPath: process.cwd(),
    activeHarnessId: "agy",
    harnessSessions: { agy: nativeParentCid },
    decisions: [],
    deadEnds: [],
    status: "completed",
    createdAt: "2026-12-30T03:44:59Z",
    updatedAt: "2026-12-30T03:45:01Z",
  };
  store.addTask(nativeTask, []);
  store.flushSync();

  const { server, shutdown } = createDaemonServer({
    workspaceRoot: process.cwd(),
    dataDir,
    cdpPort: 9812,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

  const bgUpdates: Array<Extract<WsServerMessage, { type: "task_subagents_updated" }>> = [];
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString("utf-8")) as WsServerMessage;
    if (msg.type === "task_subagents_updated" && msg.taskId === nativeTask.id) {
      bgUpdates.push(msg);
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });

  try {
    // Watch native task, then immediately unwatch (simulate user switching to another session)
    ws.send(JSON.stringify({ type: "session_watch", taskId: nativeTask.id }));
    for (let i = 0; i < 30 && bgUpdates.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(bgUpdates[0]?.subagents[0]?.status, "running");

    ws.send(JSON.stringify({ type: "session_unwatch", taskId: nativeTask.id }));
    await new Promise((r) => setTimeout(r, 100));

    // Append completion to bgSubPath while session is unwatched -> background 2s monitor MUST broadcast completion!
    appendFileSync(
      bgSubPath,
      JSON.stringify({
        step_index: 2,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-30T03:45:20Z",
        model: "gemini-4-neon",
        content: "后台扫描已完成，发现 3 处可优化项。",
      }) + "\n",
      "utf-8",
    );

    let sawBgCompleted = false;
    for (let i = 0; i < 35; i++) {
      if (bgUpdates.some((u) => u.subagents[0]?.status === "completed")) {
        sawBgCompleted = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(
      sawBgCompleted,
      true,
      "Background subagent monitor must broadcast completion even after user unwatches session",
    );
  } finally {
    if (prevAgyEnv === undefined) {
      delete process.env.HANDO_AGY_BRAIN_DIRS;
    } else {
      process.env.HANDO_AGY_BRAIN_DIRS = prevAgyEnv;
    }
    ws.close();
    await shutdown();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("discoverTaskSubagents({ currentTurnOnly: true }) drops earlier-turn finished subagents across agy, codex, and claude-code while preserving full history by default", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-subagent-current-turn-"));
  const prevAgyEnv = process.env.HANDO_AGY_BRAIN_DIRS;
  const brainDir = join(tempRoot, "brain");
  process.env.HANDO_AGY_BRAIN_DIRS = brainDir;

  try {
    // 1. Antigravity multi-turn transcript: Turn 1 spawned sub_old (completed), Turn 2 has no subagents
    const makeAgyLog = (cid: string): string => {
      const dir = join(brainDir, cid, ".system_generated", "logs");
      mkdirSync(dir, { recursive: true });
      return join(dir, "transcript.jsonl");
    };
    const agyParentLog = makeAgyLog("agy-parent-turns");
    const agySubOldLog = makeAgyLog("agy-sub-old");
    writeFileSync(
      agySubOldLog,
      [
        JSON.stringify({
          step_index: 0,
          source: "SYSTEM",
          type: "SYSTEM_MESSAGE",
          created_at: "2026-12-30T08:00:11Z",
          content: "<SYSTEM_MESSAGE>\n[Message] sender=agy-parent-turns content=请执行第一轮调研\n</SYSTEM_MESSAGE>",
        }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-30T08:01:00Z",
          content: "旧轮次子任务已完成",
        }),
      ].join("\n") + "\n",
      "utf-8",
    );
    writeFileSync(
      agyParentLog,
      [
        JSON.stringify({
          step_index: 0,
          type: "USER_INPUT",
          created_at: "2026-12-30T08:00:00Z",
          user_input: "第一轮请求",
        }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-30T08:00:10Z",
          tool_calls: [
            {
              id: "call_1",
              name: "invoke_subagent",
              args: { Role: "Old Worker", TypeName: "research", Prompt: "调研" },
            },
          ],
        }),
        JSON.stringify({
          step_index: 2,
          type: "GENERIC",
          created_at: "2026-12-30T08:00:11Z",
          content: `Created the following subagent:\n${JSON.stringify({ conversationId: "agy-sub-old", logAbsoluteUri: pathToFileURL(agySubOldLog).href })}`,
        }),
        JSON.stringify({
          step_index: 5,
          type: "USER_INPUT",
          created_at: "2026-12-30T08:20:00Z",
          user_input: "第二轮请求：精简页面",
        }),
        JSON.stringify({
          step_index: 6,
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-30T08:20:05Z",
          content: "已完成精简",
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    const agyTask: TaskWorkspace = {
      id: "task_agy_turns",
      title: "AGY Multi-Turn",
      repoPath: tempRoot,
      activeHarnessId: "agy",
      nativeSessionIds: { agy: "agy-parent-turns" },
      importedFrom: { harnessId: "agy", sessionId: "agy-parent-turns", sourcePath: agyParentLog },
      status: "idle",
      decisions: [],
      deadEnds: [],
      createdAt: "2026-12-30T08:00:00Z",
      updatedAt: "2026-12-30T08:20:05Z",
    };

    assert.equal(discoverTaskSubagents(agyTask).length, 1);
    assert.equal(discoverTaskSubagents(agyTask, { currentTurnOnly: true }).length, 0);

    // 2. Claude Code multi-turn transcript: Turn 1 had Task tool + tool_result, Turn 2 real user prompt has no subagents
    const claudeLog = join(tempRoot, "claude-turns.jsonl");
    writeFileSync(
      claudeLog,
      [
        JSON.stringify({
          type: "user",
          timestamp: "2026-12-30T08:00:00Z",
          message: { role: "user", content: "第一轮 Claude 请求" },
        }),
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-12-30T08:00:05Z",
          message: {
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "toolu_old_sub",
                name: "Task",
                input: { description: "Old Claude Subagent", subagent_type: "Explore", prompt: "Inspect" },
              },
            ],
          },
        }),
        JSON.stringify({
          type: "user",
          timestamp: "2026-12-30T08:00:20Z",
          message: {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "toolu_old_sub", content: "Done old subagent" }],
          },
        }),
        JSON.stringify({
          type: "user",
          timestamp: "2026-12-30T08:25:00Z",
          message: { role: "user", content: "第二轮 Claude 请求（无子 Agent）" },
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    const claudeTask: TaskWorkspace = {
      id: "task_claude_turns",
      title: "Claude Multi-Turn",
      repoPath: tempRoot,
      activeHarnessId: "claude-code",
      nativeSessionIds: { "claude-code": "claude-turns" },
      importedFrom: { harnessId: "claude-code", sessionId: "claude-turns", sourcePath: claudeLog },
      status: "idle",
      decisions: [],
      deadEnds: [],
      createdAt: "2026-12-30T08:00:00Z",
      updatedAt: "2026-12-30T08:25:05Z",
    };

    assert.equal(discoverTaskSubagents(claudeTask).length, 1);
    assert.equal(discoverTaskSubagents(claudeTask, { currentTurnOnly: true }).length, 0);
  } finally {
    if (prevAgyEnv === undefined) {
      delete process.env.HANDO_AGY_BRAIN_DIRS;
    } else {
      process.env.HANDO_AGY_BRAIN_DIRS = prevAgyEnv;
    }
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
