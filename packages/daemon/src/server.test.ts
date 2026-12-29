import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { HarnessRegistry, type HarnessAdapter } from "@hando/adapters";
import type {
  HarnessDetectionResult,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  QueuedPromptItem,
  UnifiedEvent,
  WsServerMessage,
} from "@hando/protocol";
import { createDaemonServer } from "./server.js";

test("daemon supports health, persistence, handoff, fork-compare, and browser MCP metadata", async () => {
  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-test-"));
  const { server, shutdown } = createDaemonServer({
    workspaceRoot: process.cwd(),
    dataDir: tempDataDir,
    cdpPort: 9333,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean; service: string; mcpConfigPath: string };
    assert.equal(health.ok, true);
    assert.equal(health.service, "hando-daemon");
    assert.ok(health.mcpConfigPath.endsWith("browser-mcp.json"));

    const mcpToolsRes = await fetch(`${baseUrl}/api/browser-mcp/tools`);
    assert.equal(mcpToolsRes.status, 200);
    const mcpTools = (await mcpToolsRes.json()) as { tools: Array<{ name: string }> };
    assert.ok(mcpTools.tools.some((t) => t.name === "browser_navigate"));

    const quotasRes = await fetch(`${baseUrl}/api/quotas?harnessId=codex`);
    assert.equal(quotasRes.status, 200);
    const quotasData = (await quotasRes.json()) as {
      quotas: Record<string, { harnessId: string; status: string }>;
    };
    assert.equal(quotasData.quotas.codex?.harnessId, "codex");

    const modelRes = await fetch(`${baseUrl}/api/models`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ harnessModels: { codex: "gpt-5.3-codex", "claude-code": "sonnet" } }),
    });
    assert.equal(modelRes.status, 200);
    const modelData = (await modelRes.json()) as { harnessModels: Record<string, string> };
    assert.equal(modelData.harnessModels.codex, "gpt-5.3-codex");
    assert.equal(modelData.harnessModels["claude-code"], "sonnet");

    const tasksInitRes = await fetch(`${baseUrl}/api/tasks`);
    assert.equal(tasksInitRes.status, 200);
    const tasksInitData = (await tasksInitRes.json()) as { tasks: Array<{ id: string }> };
    const defaultTaskId = tasksInitData.tasks[0]?.id;
    assert.ok(defaultTaskId);

    // Seed a conversation turn on defaultTaskId so cleaned history has turnCount === 1
    const seedEvtRes = await fetch(`${baseUrl}/api/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        taskId: defaultTaskId,
        content: "请先梳理网关鉴权模块并给出重构方案",
      }),
    });
    assert.equal(seedEvtRes.status, 201);

    const handoffRes = await fetch(`${baseUrl}/api/handoff/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        taskId: defaultTaskId,
        fromHarnessId: "claude-code",
        toHarnessId: "codex",
        goal: "验证完整 MVP 交接闭环",
        handoffNote: "架构已确认，请接手补充测试。",
      }),
    });
    assert.equal(handoffRes.status, 200);
    const handoff = (await handoffRes.json()) as {
      packet: { target?: { harnessId: string } };
      markdown: string;
      filePath?: string;
    };
    assert.equal(handoff.packet.target?.harnessId, "codex");
    assert.ok(handoff.filePath?.endsWith(".md"));
    assert.match(handoff.markdown, /# 跨 Agent 交接包/);

    const forkHandoffRes = await fetch(`${baseUrl}/api/handoff/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        taskId: defaultTaskId,
        fromHarnessId: "codex",
        toHarnessId: "claude-code",
        handoffMode: "fork",
        strategy: "target_digest",
        goal: "验证 Fork 复制交接保留原会话并导出清洗历史",
      }),
    });
    assert.equal(forkHandoffRes.status, 200);
    const forkHandoff = (await forkHandoffRes.json()) as {
      mode: string;
      strategy: string;
      historyFilePath?: string;
      markdown: string;
      targetTask: { id: string; activeHarnessId: string };
    };
    assert.equal(forkHandoff.mode, "fork");
    assert.equal(forkHandoff.strategy, "target_digest");
    assert.ok(forkHandoff.historyFilePath?.endsWith(".md"));
    assert.match(forkHandoff.markdown, /## 0\. 接棒前置必读/);
    assert.equal(forkHandoff.targetTask.activeHarnessId, "claude-code");

    // Verify source-summary strategy with pre-generated summary markdown
    const summaryHandoffRes = await fetch(`${baseUrl}/api/handoff/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fromHarnessId: "codex",
        toHarnessId: "agy",
        strategy: "source_summary",
        sourceSummaryMarkdown: "1. **已完成**：核心模块验证通过\n2. **待办**：补充边界测试",
        commit: false,
      }),
    });
    assert.equal(summaryHandoffRes.status, 200);
    const summaryHandoff = (await summaryHandoffRes.json()) as {
      strategy: string;
      markdown: string;
    };
    assert.equal(summaryHandoff.strategy, "source_summary");
    assert.match(summaryHandoff.markdown, /### 原 Agent 深度交接总结/);
    assert.match(summaryHandoff.markdown, /核心模块验证通过/);

    const scanRes = await fetch(`${baseUrl}/api/import/scan?limit=5`);
    assert.equal(scanRes.status, 200);
    const scanData = (await scanRes.json()) as { sessions: unknown[] };
    assert.ok(Array.isArray(scanData.sessions));

    const forkRes = await fetch(`${baseUrl}/api/fork-compare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "对比两套实现方案",
        harnessA: "claude-code",
        harnessB: "codex",
        useWorktrees: false,
        autoRun: false,
      }),
    });
    assert.equal(forkRes.status, 201);
    const forkData = (await forkRes.json()) as {
      group: { id: string; leftTaskId: string; rightTaskId: string };
    };
    assert.ok(forkData.group.leftTaskId);
    assert.ok(forkData.group.rightTaskId);
  } finally {
    await shutdown();
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test("imported session supports lazy on-demand live sync via WebSocket and stops watching on unwatch", async () => {
  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-live-sync-"));
  const transcriptPath = join(tempDataDir, "transcript.jsonl");

  const initialLines = [
    JSON.stringify({
      step_index: 0,
      type: "USER_INPUT",
      created_at: "2026-12-29T10:00:00Z",
      content: "<USER_REQUEST>初始 CLI 问题</USER_REQUEST>",
    }),
    JSON.stringify({
      step_index: 1,
      type: "PLANNER_RESPONSE",
      created_at: "2026-12-29T10:00:02Z",
      model: "gemini-4-neon-xhigh",
      thinking: "先读取代码结构",
      content: "这是初始回复内容",
    }),
  ];
  writeFileSync(transcriptPath, `${initialLines.join("\n")}\n`, "utf-8");

  const taskId = "task_imp_live_01";
  const seededState = {
    version: 1,
    tasks: [
      {
        id: taskId,
        title: "初始 CLI 问题",
        repoPath: process.cwd(),
        branch: "main",
        activeHarnessId: "agy",
        decisions: [],
        deadEnds: [],
        importedFrom: {
          harnessId: "agy",
          externalId: "conv-live-01",
          sourcePath: transcriptPath,
          importedAt: "2026-12-29T10:00:05Z",
        },
        status: "idle",
        createdAt: "2026-12-29T10:00:00Z",
        updatedAt: "2026-12-29T10:00:02Z",
      },
    ],
    eventsByTask: {
      [taskId]: [
        {
          id: "evt_imp_legacy_1",
          taskId,
          harnessId: "agy",
          timestamp: "2026-12-29T10:00:00Z",
          type: "user_message",
          content: "初始 CLI 问题",
        },
        {
          id: "evt_native_handoff_1",
          taskId,
          harnessId: "agy",
          timestamp: "2026-12-29T10:00:04Z",
          type: "handoff_created",
          packetId: "ho_keep_me",
          mode: "fork",
          fromHarnessId: "agy",
          toHarnessId: "codex",
        },
      ],
    },
    forkGroups: [],
    harnessModels: {},
  };
  writeFileSync(join(tempDataDir, "state.json"), JSON.stringify(seededState), "utf-8");

  const { server, shutdown } = createDaemonServer({
    workspaceRoot: process.cwd(),
    dataDir: tempDataDir,
    cdpPort: 9334,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  let ws: WebSocket | undefined;
  try {
    // 1. Before any client opens/watches the session, watcher count MUST be 0
    const healthBefore = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
      activeSessionWatchers: number;
    };
    assert.equal(healthBefore.activeSessionWatchers, 0);

    // 2. Connect WS and subscribe to the imported session
    ws = new WebSocket(wsUrl);
    const syncQueue: Array<Extract<WsServerMessage, { type: "task_events_synced" }>> = [];
    const waitForNextSync = (
      predicate: (m: Extract<WsServerMessage, { type: "task_events_synced" }>) => boolean,
      timeoutMs = 5000,
    ) =>
      new Promise<Extract<WsServerMessage, { type: "task_events_synced" }>>((resolve, reject) => {
        const idx = syncQueue.findIndex(predicate);
        if (idx >= 0) {
          resolve(syncQueue.splice(idx, 1)[0]);
          return;
        }
        const timer = setTimeout(() => reject(new Error("Timed out waiting for task_events_synced")), timeoutMs);
        const onMessage = (raw: Buffer) => {
          const parsed = JSON.parse(raw.toString("utf-8")) as WsServerMessage;
          if (parsed.type === "task_events_synced" && predicate(parsed)) {
            clearTimeout(timer);
            ws?.off("message", onMessage);
            resolve(parsed);
          }
        };
        ws?.on("message", onMessage);
      });

    ws.on("message", (raw) => {
      const parsed = JSON.parse(raw.toString("utf-8")) as WsServerMessage;
      if (parsed.type === "task_events_synced") {
        syncQueue.push(parsed);
      }
    });

    await new Promise<void>((resolve, reject) => {
      ws!.once("open", () => resolve());
      ws!.once("error", reject);
    });

    ws.send(JSON.stringify({ type: "session_watch", taskId }));
    const initialSync = await waitForNextSync((m) => m.taskId === taskId && m.watching === true);

    // Legacy evt_imp_legacy_1 was replaced cleanly; Hando-native handoff_created is preserved!
    assert.ok(initialSync.events.some((e) => e.id === "evt_native_handoff_1"));
    assert.ok(!initialSync.events.some((e) => e.id === "evt_imp_legacy_1"));
    assert.ok(
      initialSync.events.some(
        (e) => e.type === "assistant_message" && e.content === "这是初始回复内容",
      ),
    );

    const healthWatching = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
      activeSessionWatchers: number;
    };
    assert.equal(healthWatching.activeSessionWatchers, 1);

    // 3. Simulate live CLI progress: append new user prompt, tool call, and final assistant reply
    const liveAppendPromise = waitForNextSync(
      (m) =>
        m.taskId === taskId &&
        m.events.some(
          (e) => e.type === "assistant_message" && e.content.includes("实时同步的新回复"),
        ),
    );

    const appendedLines = [
      JSON.stringify({
        step_index: 2,
        type: "USER_INPUT",
        created_at: "2026-12-29T10:01:00Z",
        content: "<USER_REQUEST>我在 CLI 里发了一条新消息</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 3,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-29T10:01:01Z",
        model: "gemini-4-neon-xhigh",
        thinking: "调用工具检查本地文件",
        tool_calls: [
          {
            name: "update_steps",
            args: {
              steps: JSON.stringify([
                { title: "检查本地文件", status: "in_progress" },
                { title: "回复用户", status: "pending" },
              ]),
            },
          },
          { name: "read_file", args: { Path: '"/tmp/demo.ts"' } },
        ],
      }),
      JSON.stringify({
        step_index: 4,
        type: "PLANNER_RESPONSE",
        created_at: "2026-12-29T10:01:03Z",
        model: "gemini-4-neon-xhigh",
        thinking: "整理结论回复用户",
        content: "这是实时同步的新回复！",
      }),
    ];
    appendFileSync(transcriptPath, `${appendedLines.join("\n")}\n`, "utf-8");

    const liveSynced = await liveAppendPromise;
    assert.ok(
      liveSynced.events.some(
        (e) => e.type === "user_message" && e.content === "我在 CLI 里发了一条新消息",
      ),
    );
    assert.ok(liveSynced.events.some((e) => e.type === "tool_call" && e.toolName === "read_file"));
    assert.ok(
      liveSynced.events.some(
        (e) =>
          e.type === "plan_steps" &&
          e.steps.length === 2 &&
          e.steps[0].title === "检查本地文件" &&
          e.steps[0].status === "in_progress",
      ),
    );
    const allThinking = liveSynced.events
      .filter((e): e is Extract<UnifiedEvent, { type: "assistant_message" }> => e.type === "assistant_message")
      .map((e) => e.thinking ?? "")
      .join("\n");
    assert.match(allThinking, /调用工具检查本地文件/);
    assert.match(allThinking, /整理结论回复用户/);

    // 4. Unwatch immediately releases the file watcher
    ws.send(JSON.stringify({ type: "session_unwatch", taskId }));
    await new Promise((r) => setTimeout(r, 120));

    const healthAfterUnwatch = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
      activeSessionWatchers: number;
    };
    assert.equal(healthAfterUnwatch.activeSessionWatchers, 0);

    // 5. Image attachment upload + serve + safe path validation
    const tinyPngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    const uploadRes = await fetch(`${baseUrl}/api/attachments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "paste.png",
        mimeType: "image/png",
        dataBase64: `data:image/png;base64,${tinyPngBase64}`,
      }),
    });
    assert.equal(uploadRes.status, 201);
    const uploaded = (await uploadRes.json()) as {
      attachment: { id: string; url: string; filePath: string; mimeType: string };
    };
    assert.equal(uploaded.attachment.mimeType, "image/png");
    const fetchImgRes = await fetch(`${baseUrl}${uploaded.attachment.url}`);
    assert.equal(fetchImgRes.status, 200);
    assert.equal(fetchImgRes.headers.get("content-type"), "image/png");
    const traversalRes = await fetch(`${baseUrl}/api/attachments/..%2Fstate.json`);
    assert.equal(traversalRes.status, 404);

    // 6. Manual one-shot POST /api/tasks/:id/sync deduplicates injected image-note prompts
    appendFileSync(
      transcriptPath,
      `${JSON.stringify({
        step_index: 5,
        type: "USER_INPUT",
        created_at: "2026-12-29T10:02:00Z",
        content: `手动同步验证消息\n\n[用户附带了本地图片，请使用 read_file 读取以下图片文件查看内容：\n- ${uploaded.attachment.filePath}\n]`,
      })}\n`,
      "utf-8",
    );
    const manualRes = await fetch(`${baseUrl}/api/tasks/${taskId}/sync`, { method: "POST" });
    assert.equal(manualRes.status, 200);
    const manualData = (await manualRes.json()) as {
      changed: boolean;
      watching: boolean;
      events: UnifiedEvent[];
    };
    assert.equal(manualData.changed, true);
    assert.equal(manualData.watching, false);
    const syncedUserMsgs = manualData.events.filter(
      (e) => e.type === "user_message" && e.content === "手动同步验证消息",
    );
    assert.equal(syncedUserMsgs.length, 1);
    assert.ok(!syncedUserMsgs[0].content.includes("[用户附带了本地图片"));
  } finally {
    ws?.close();
    await shutdown();
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test("supports mid-run follow-up queue, delete, immediate interrupt, and auto-drain", async () => {
  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-queue-test-"));

  const mockAdapter: HarnessAdapter = {
    descriptor: {
      id: "custom",
      displayName: "Mock Agent",
      vendor: "Test",
      description: "Slow mock harness for queue & interrupt testing",
      binaries: [process.execPath],
      defaultTransport: "pty",
      supportedTransports: ["pty"],
      capabilities: {
        structuredStream: false,
        acp: false,
        approvals: false,
        mcp: false,
        resumeSession: false,
        ptyFallback: true,
      },
      homepage: "https://example.com",
    },
    async detect(): Promise<HarnessDetectionResult> {
      return {
        id: "custom",
        descriptor: this.descriptor,
        installed: true,
        binaryName: process.execPath,
        binaryPath: process.execPath,
        detectedTransports: ["pty"],
        discoveredModels: [],
        checkedAt: new Date().toISOString(),
      };
    },
    async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
      const prompt = request.prompt ?? "";
      const delayMs = prompt.includes("SLOW") ? 3000 : 120;
      return {
        command: process.execPath,
        args: [
          "-e",
          `setTimeout(() => { console.log("DONE:" + process.argv[1]); }, ${delayMs});`,
          prompt,
        ],
        cwd: request.cwd,
        transport: "pty",
      };
    },
  };

  const registry = new HarnessRegistry().register(mockAdapter);
  const { server, shutdown } = createDaemonServer({
    workspaceRoot: process.cwd(),
    dataDir: tempDataDir,
    cdpPort: 9335,
    registry,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const createRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Queue Test", activeHarnessId: "custom" }),
    });
    assert.equal(createRes.status, 201);
    const { task } = (await createRes.json()) as { task: { id: string } };

    // 1. Start slow run
    const run1 = await fetch(`${baseUrl}/api/tasks/${task.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "SLOW_TASK_1", harnessId: "custom" }),
    });
    assert.equal(run1.status, 202);

    // 2. Enqueue two follow-ups while running
    const q1Res = await fetch(`${baseUrl}/api/tasks/${task.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "QUEUED_DROP_ME", harnessId: "custom", deliveryMode: "queue" }),
    });
    assert.equal(q1Res.status, 202);
    const q1Data = (await q1Res.json()) as {
      queued: boolean;
      queuedItem: QueuedPromptItem;
      queue: QueuedPromptItem[];
    };
    assert.equal(q1Data.queued, true);
    assert.equal(q1Data.queue.length, 1);

    const q2Res = await fetch(`${baseUrl}/api/tasks/${task.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "QUEUED_AUTO_DRAIN", harnessId: "custom", deliveryMode: "queue" }),
    });
    assert.equal(q2Res.status, 202);
    const q2Data = (await q2Res.json()) as { queue: QueuedPromptItem[] };
    assert.equal(q2Data.queue.length, 2);

    // 3. Remove first queued item
    const delRes = await fetch(`${baseUrl}/api/tasks/${task.id}/queue/${q1Data.queuedItem.id}`, {
      method: "DELETE",
    });
    assert.equal(delRes.status, 200);
    const delData = (await delRes.json()) as { queue: QueuedPromptItem[] };
    assert.equal(delData.queue.length, 1);
    assert.equal(delData.queue[0].prompt, "QUEUED_AUTO_DRAIN");

    // 4. Interrupt active slow run with immediate steering prompt
    const steerRes = await fetch(`${baseUrl}/api/tasks/${task.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "STEER_NOW",
        harnessId: "custom",
        deliveryMode: "interrupt",
      }),
    });
    assert.equal(steerRes.status, 202);
    const steerData = (await steerRes.json()) as { interrupted: boolean };
    assert.equal(steerData.interrupted, true);

    // 5. Wait for STEER_NOW and then QUEUED_AUTO_DRAIN to finish automatically
    let finalEvents: UnifiedEvent[] = [];
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const stateRes = await fetch(`${baseUrl}/api/tasks`);
      const stateData = (await stateRes.json()) as {
        eventsByTask: Record<string, UnifiedEvent[]>;
        queuedByTask: Record<string, QueuedPromptItem[]>;
      };
      finalEvents = stateData.eventsByTask[task.id] ?? [];
      const hasAutoDrainDone = finalEvents.some(
        (e) => e.type === "assistant_message" && e.content.includes("DONE:QUEUED_AUTO_DRAIN"),
      );
      if (hasAutoDrainDone) {
        assert.equal(stateData.queuedByTask[task.id]?.length ?? 0, 0);
        break;
      }
    }

    assert.ok(
      finalEvents.some((e) => e.type === "assistant_message" && e.content.includes("DONE:STEER_NOW")),
      "Steering prompt should execute immediately after interrupt",
    );
    assert.ok(
      finalEvents.some(
        (e) => e.type === "assistant_message" && e.content.includes("DONE:QUEUED_AUTO_DRAIN"),
      ),
      "Remaining queued prompt should auto-drain after steering finishes",
    );
    assert.ok(
      !finalEvents.some((e) => e.type === "user_message" && e.content === "QUEUED_DROP_ME"),
      "Removed queued item should never execute",
    );
  } finally {
    await shutdown();
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});
