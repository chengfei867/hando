import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HarnessRegistry, type HarnessAdapter } from "@hando/adapters";
import type {
  HarnessDescriptor,
  HarnessDetectionResult,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  HarnessUpgradePlan,
  HarnessUpgradeResult,
  TaskWorkspace,
  UnifiedEvent,
  WsServerMessage,
} from "@hando/protocol";
import { WebSocket } from "ws";
import { findAvailableLocalPort } from "./browser-manager.js";
import { deriveSmartSessionTitle, sanitizeAiSessionTitle } from "./harness-runner.js";
import { createDaemonServer } from "./server.js";

test("POST /api/harnesses/:id/upgrade, POST /api/tasks/:id/rewind (clean context seed without resuming polluted session), and Claude/Ducc api_retry + auto-upgrade notice handling", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-upgrade-rewind-"));
  const dataDir = join(tempRoot, "data");
  const argsCaptureFile = join(tempRoot, "captured-args.json");

  let mockVersion = "2.1.345.3";
  const upgradeScript = join(tempRoot, "mock-upgrade.mjs");
  writeFileSync(
    upgradeScript,
    [
      'process.stdout.write("Try to update baidu-cc client, current version is [2.1.345.3] ...\\n");',
      'setTimeout(() => {',
      '  process.stdout.write("baidu-cc client updates from [2.1.345.3] to [2.1.345.4] successfully!\\n");',
      "  process.exit(0);",
      "}, 40);",
    ].join("\n"),
    "utf-8",
  );

  const mockCliScript = join(tempRoot, "mock-ducc.mjs");
  writeFileSync(
    mockCliScript,
    [
      'import { writeFileSync } from "node:fs";',
      `const capturePath = ${JSON.stringify(argsCaptureFile)};`,
      "const args = process.argv.slice(2);",
      "writeFileSync(capturePath, JSON.stringify(args), 'utf-8');",
      "const pIdx = args.indexOf('-p');",
      "const prompt = pIdx >= 0 ? (args[pIdx + 1] || '') : '';",
      "if (prompt.includes('SLOW_HANG')) {",
      '  process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "polluted-sid-999", model: "Opus 4.8" }) + "\\n");',
      "  setTimeout(() => {}, 30000);",
      "} else if (prompt.includes('TRIGGER_RETRY')) {",
      '  process.stdout.write("Try to update baidu-cc client, current version is [2.1.345.3] ...\\n");',
      '  process.stdout.write(JSON.stringify({ type: "system", subtype: "api_retry", attempt: 1, max_retries: 5, error_status: 503, retry_delay_ms: 2000, error: "当前分组暂无可用渠道" }) + "\\n");',
      '  process.stdout.write(JSON.stringify({ type: "result", session_id: "sid-clean-2", is_error: false, result: "重试后已成功响应" }) + "\\n");',
      "  process.exit(0);",
      "} else {",
      '  process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "sid-after-rewind", model: "Opus 5.5" }) + "\\n");',
      '  process.stdout.write(JSON.stringify({ type: "result", session_id: "sid-after-rewind", is_error: false, result: "干净上下文回复完成" }) + "\\n");',
      "  process.exit(0);",
      "}",
    ].join("\n"),
    "utf-8",
  );
  chmodSync(mockCliScript, 0o755);

  const duccDescriptor: HarnessDescriptor = {
    id: "ducc",
    displayName: "Ducc",
    vendor: "Baidu",
    description: "Mock Ducc adapter",
    binaries: ["ducc"],
    defaultTransport: "stream-json",
    supportedTransports: ["stream-json", "pty"],
    capabilities: {
      structuredStream: true,
      acp: false,
      approvals: true,
      mcp: true,
      resumeSession: true,
      ptyFallback: true,
    },
    homepage: "https://comate.baidu.com",
  };

  const mockDuccAdapter: HarnessAdapter = {
    descriptor: duccDescriptor,
    async detect(): Promise<HarnessDetectionResult> {
      return {
        id: "ducc",
        descriptor: duccDescriptor,
        installed: true,
        binaryName: process.execPath,
        binaryPath: process.execPath,
        version: mockVersion,
        detectedTransports: ["stream-json", "pty"],
        discoveredModels: ["Opus 5.5", "gpt-6.3-astra"],
        defaultModel: "Opus 5.5",
        modelListAuthoritative: true,
        checkedAt: new Date().toISOString(),
      };
    },
    async buildUpgradePlan(): Promise<HarnessUpgradePlan | null> {
      mockVersion = "2.1.345.4";
      return {
        command: process.execPath,
        args: [upgradeScript],
        displayCommand: "ducc --auto-update=true --version",
        unsetEnv: ["DISABLE_BAIDU_CLAUDE_UPDATE"],
      };
    },
    async buildLaunchPlan(req: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
      const args = [mockCliScript, "-p", req.prompt ?? ""];
      if (req.sessionId) {
        args.push("--resume", req.sessionId);
      }
      return {
        command: process.execPath,
        args,
        cwd: req.cwd,
        transport: "stream-json",
      };
    },
  };

  const registry = new HarnessRegistry().register(mockDuccAdapter);
  const { server, shutdown } = createDaemonServer({
    workspaceRoot: tempRoot,
    dataDir,
    registry,
    cdpPort: 9845,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

  const wsMessages: WsServerMessage[] = [];
  ws.on("message", (raw) => {
    wsMessages.push(JSON.parse(raw.toString("utf-8")) as WsServerMessage);
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });

  try {
    // 1. Test POST /api/harnesses/ducc/upgrade
    const upgRes = await fetch(`${baseUrl}/api/harnesses/ducc/upgrade`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(upgRes.status, 200);
    const upgData = (await upgRes.json()) as {
      result: HarnessUpgradeResult;
      harnesses: HarnessDetectionResult[];
    };
    assert.equal(upgData.result.ok, true);
    assert.equal(upgData.result.upgraded, true);
    assert.equal(upgData.result.previousVersion, "2.1.345.3");
    assert.equal(upgData.result.currentVersion, "2.1.345.4");
    assert.ok(wsMessages.some((m) => m.type === "harness_upgrade_progress"));
    assert.ok(wsMessages.some((m) => m.type === "harnesses_updated"));

    // 2. Create a Ducc session, run Turn 1 (TRIGGER_RETRY -> verifies upgrade line & api_retry banner!)
    const createRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Ducc Rewind & Retry Test",
        repoPath: tempRoot,
        activeHarnessId: "ducc",
      }),
    });
    const { task: createdTask } = (await createRes.json()) as { task: TaskWorkspace };

    const run1Res = await fetch(`${baseUrl}/api/tasks/${createdTask.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "第一轮正常需求 TRIGGER_RETRY" }),
    });
    assert.equal(run1Res.status, 202);

    // Wait for Turn 1 completion
    for (let i = 0; i < 40; i++) {
      const stateRes = await fetch(`${baseUrl}/api/tasks`);
      const stateData = (await stateRes.json()) as {
        tasks: TaskWorkspace[];
        eventsByTask: Record<string, UnifiedEvent[]>;
      };
      const t = stateData.tasks.find((x) => x.id === createdTask.id);
      if (t?.status === "completed") {
        const evts = stateData.eventsByTask[createdTask.id] ?? [];
        // Verify auto-upgrade stdout line became an info system_notice instead of polluting assistant_message!
        assert.ok(
          evts.some(
            (e) =>
              e.type === "system_notice" &&
              e.message.includes("客户端自动更新提示"),
          ),
        );
        // Verify api_retry emitted live HTTP 503 retry notice!
        assert.ok(
          evts.some(
            (e) =>
              e.type === "system_notice" &&
              e.level === "warn" &&
              e.message.includes("HTTP 503") &&
              e.message.includes("第 1/5 次重试"),
          ),
        );
        const assistantEvt = evts.find((e) => e.type === "assistant_message");
        assert.equal(assistantEvt?.type === "assistant_message" ? assistantEvt.content : "", "重试后已成功响应");
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }

    // 3. Start Turn 2 (SLOW_HANG) + enqueue a queued Turn 3, then immediately REWIND Turn 2 while running!
    await fetch(`${baseUrl}/api/tasks/${createdTask.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "发错的第二轮消息 SLOW_HANG" }),
    });
    await new Promise((r) => setTimeout(r, 80));
    // Queue Turn 3 while Turn 2 is running
    const qRes = await fetch(`${baseUrl}/api/tasks/${createdTask.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "排队中的第三轮", deliveryMode: "queue" }),
    });
    const qData = (await qRes.json()) as { queued?: boolean };
    assert.equal(qData.queued, true);

    const beforeRewindRes = await fetch(`${baseUrl}/api/tasks`);
    const beforeRewindData = (await beforeRewindRes.json()) as {
      eventsByTask: Record<string, UnifiedEvent[]>;
    };
    const turn2UserEvt = (beforeRewindData.eventsByTask[createdTask.id] ?? []).find(
      (e) => e.type === "user_message" && e.content.includes("发错的第二轮消息"),
    );
    assert.ok(turn2UserEvt, "Expected Turn 2 user_message event");

    const rewindRes = await fetch(`${baseUrl}/api/tasks/${createdTask.id}/rewind`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ eventId: turn2UserEvt.id }),
    });
    assert.equal(rewindRes.status, 200);
    const rewindData = (await rewindRes.json()) as {
      ok: boolean;
      task: TaskWorkspace;
      events: UnifiedEvent[];
      rewoundPrompt: string;
    };
    assert.equal(rewindData.ok, true);
    assert.equal(rewindData.rewoundPrompt, "发错的第二轮消息 SLOW_HANG");
    assert.equal(rewindData.task.status, "idle");
    // Polluted native session ID MUST be cleared!
    assert.equal(rewindData.task.harnessSessions, undefined);
    // Clean context seed from Turn 1 MUST be recorded without Turn 2!
    assert.ok(rewindData.task.pendingContextSeed);
    assert.equal(rewindData.task.pendingContextSeed.keptTurns, 1);
    assert.ok(rewindData.task.pendingContextSeed.inlineContext?.includes("第一轮正常需求"));
    assert.ok(!rewindData.task.pendingContextSeed.inlineContext?.includes("发错的第二轮消息"));
    assert.ok(
      rewindData.task.pendingContextSeed.filePath &&
        existsSync(rewindData.task.pendingContextSeed.filePath),
    );
    assert.ok(
      !rewindData.events.some(
        (e) => e.type === "user_message" && e.content.includes("发错的第二轮消息"),
      ),
    );

    // 4. Send corrected Turn 2 -> verify CLI did NOT receive `--resume polluted-sid-999` and DID receive clean context seed!
    await fetch(`${baseUrl}/api/tasks/${createdTask.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "修正后的第二轮指令" }),
    });
    for (let i = 0; i < 40; i++) {
      const stateRes = await fetch(`${baseUrl}/api/tasks`);
      const stateData = (await stateRes.json()) as { tasks: TaskWorkspace[] };
      const t = stateData.tasks.find((x) => x.id === createdTask.id);
      if (t?.status === "completed") break;
      await new Promise((r) => setTimeout(r, 40));
    }
    const capturedArgs = JSON.parse(readFileSync(argsCaptureFile, "utf-8")) as string[];
    assert.ok(!capturedArgs.includes("--resume"), "Must NOT resume polluted session after rewind");
    const sentPrompt = capturedArgs[capturedArgs.indexOf("-p") + 1] ?? "";
    assert.ok(sentPrompt.includes("第一轮正常需求"));
    assert.ok(!sentPrompt.includes("发错的第二轮消息"));
    assert.ok(sentPrompt.includes("修正后的第二轮指令"));

    // 5. Rewind all the way back to Turn 1 -> completely clean slate (no pendingContextSeed)
    const turn1UserEvt = rewindData.events.find((e) => e.type === "user_message");
    assert.ok(turn1UserEvt);
    const fullResetRes = await fetch(`${baseUrl}/api/tasks/${createdTask.id}/rewind`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ eventId: turn1UserEvt.id }),
    });
    assert.equal(fullResetRes.status, 200);
    const fullResetData = (await fullResetRes.json()) as {
      task: TaskWorkspace;
      events: UnifiedEvent[];
    };
    assert.equal(fullResetData.events.length, 0);
    assert.equal(fullResetData.task.pendingContextSeed, undefined);
  } finally {
    ws.close();
    await shutdown();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("findAvailableLocalPort skips occupied CDP port and AI auto-title names untitled sessions automatically", async () => {
  // 1. Simulate user's desktop Chrome occupying preferred CDP port
  const blocker = createNetServer();
  await new Promise<void>((resolve) => blocker.listen(0, "127.0.0.1", resolve));
  const occupiedPort = (blocker.address() as AddressInfo).port;
  try {
    const resolvedPort = await findAvailableLocalPort(occupiedPort, 10, "127.0.0.1");
    assert.notEqual(resolvedPort, occupiedPort);
    assert.ok(resolvedPort > occupiedPort);
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }

  // 2. Unit checks on deriveSmartSessionTitle & sanitizeAiSessionTitle
  assert.equal(
    deriveSmartSessionTitle("请帮我排查一下为什么 Codex 连不上右侧共享浏览器，并修复它"),
    "排查一下为什么 Codex 连不上右侧共享浏览器",
  );
  assert.equal(
    deriveSmartSessionTitle("看下这张图", "## 目录选择弹窗离线报错修复\n守护进程退出导致连接断开"),
    "目录选择弹窗离线报错修复",
  );
  assert.equal(sanitizeAiSessionTitle("「Codex 共享浏览器连接修复」"), "Codex 共享浏览器连接修复");
  assert.equal(sanitizeAiSessionTitle("HTTP 503 Service Unavailable"), null);

  // 3. E2E daemon auto-title lifecycle (provisional title -> ephemeral AI title -> manual rename lock)
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-autotitle-"));
  const dataDir = join(tempRoot, "data");
  const mockCodexScript = join(tempRoot, "mock-codex.mjs");
  writeFileSync(
    mockCodexScript,
    [
      "const args = process.argv.slice(2);",
      "const isEphemeral = args.includes('--ephemeral');",
      "if (isEphemeral) {",
      '  process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "msg_t", type: "agent_message", text: "「共享浏览器端口冲突修复」" } }) + "\\n");',
      "  process.exit(0);",
      "}",
      'process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "th_auto_1" }) + "\\n");',
      'process.stdout.write(JSON.stringify({ type: "item.completed", item: { id: "msg_1", type: "agent_message", text: "已定位 9222 端口冲突并自动切换到空闲端口。" } }) + "\\n");',
      "process.exit(0);",
    ].join("\n"),
    "utf-8",
  );
  chmodSync(mockCodexScript, 0o755);

  const codexDescriptor: HarnessDescriptor = {
    id: "codex",
    displayName: "Codex CLI",
    vendor: "OpenAI",
    description: "Mock Codex",
    binaries: ["codex"],
    defaultTransport: "stream-json",
    supportedTransports: ["stream-json", "pty"],
    capabilities: {
      structuredStream: true,
      acp: false,
      approvals: true,
      mcp: true,
      resumeSession: true,
      ptyFallback: true,
    },
    homepage: "https://github.com/openai/codex",
  };

  const mockCodexAdapter: HarnessAdapter = {
    descriptor: codexDescriptor,
    async detect(): Promise<HarnessDetectionResult> {
      return {
        id: "codex",
        descriptor: codexDescriptor,
        installed: true,
        binaryName: process.execPath,
        binaryPath: process.execPath,
        version: "0.180.0",
        detectedTransports: ["stream-json", "pty"],
        discoveredModels: ["gpt-6.3-astra"],
        defaultModel: "gpt-6.3-astra",
        checkedAt: new Date().toISOString(),
      };
    },
    async buildLaunchPlan(req: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
      const args = [mockCodexScript];
      if (req.ephemeral) args.push("--ephemeral");
      if (req.readonly) args.push("--readonly");
      args.push(req.prompt ?? "");
      return {
        command: process.execPath,
        args,
        cwd: req.cwd,
        transport: "stream-json",
      };
    },
  };

  const registry = new HarnessRegistry().register(mockCodexAdapter);
  const { server, shutdown } = createDaemonServer({
    workspaceRoot: tempRoot,
    dataDir,
    registry,
    cdpPort: 9855,
    runnerOptions: { enableAiTitleGeneration: true },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Create session without title -> defaults to "新对话" with autoTitle: true
    const createRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "",
        repoPath: tempRoot,
        activeHarnessId: "codex",
      }),
    });
    assert.equal(createRes.status, 201);
    const { task: untitledTask } = (await createRes.json()) as { task: TaskWorkspace };
    assert.equal(untitledTask.title, "新对话");
    assert.equal(untitledTask.autoTitle, true);

    // Run Turn 1 -> AI auto-titles session to "共享浏览器端口冲突修复" and clears autoTitle
    await fetch(`${baseUrl}/api/tasks/${untitledTask.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "请帮我检查为什么 Codex 连不上 9222 浏览器端口" }),
    });

    let finalTitle = "";
    for (let i = 0; i < 50; i += 1) {
      const stateRes = await fetch(`${baseUrl}/api/tasks`);
      const stateData = (await stateRes.json()) as { tasks: TaskWorkspace[] };
      const t = stateData.tasks.find((x) => x.id === untitledTask.id);
      if (t?.title === "共享浏览器端口冲突修复" && !t.autoTitle) {
        finalTitle = t.title;
        break;
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(finalTitle, "共享浏览器端口冲突修复");

    // Manual rename locks title permanently
    const renameRes = await fetch(`${baseUrl}/api/tasks/${untitledTask.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "我手动指定的标题" }),
    });
    assert.equal(renameRes.status, 200);
    const { task: renamedTask } = (await renameRes.json()) as { task: TaskWorkspace };
    assert.equal(renamedTask.title, "我手动指定的标题");
    assert.equal(renamedTask.autoTitle, undefined);
  } finally {
    await shutdown();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
