import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import { HarnessRegistry, type HarnessAdapter } from "@hando/adapters";
import type {
  HarnessDetectionResult,
  HarnessId,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  TaskWorkspace,
  UnifiedEvent,
  WsServerMessage,
} from "@hando/protocol";
import {
  exportCleanedSessionHistory,
  inspectGitWorkspace,
  parseGitPorcelainStatus,
} from "./handoff-builder.js";
import { HarnessRunner } from "./harness-runner.js";
import { decodeClaudeProjectFolder } from "./session-importer.js";
import { SessionWatcher } from "./session-watcher.js";
import { createDaemonServer, isTrustedLocalOrigin } from "./server.js";
import { StateStore } from "./store.js";
import { createTaskWorktree, removeTaskWorktree } from "./worktree-manager.js";

const execFileAsync = promisify(execFile);

function makeMockScriptAdapter(
  id: HarnessId,
  scriptForRequest: (req: HarnessLaunchRequest) => string,
  options?: { detectDelayMs?: number; onDetect?: () => void },
): HarnessAdapter {
  return {
    descriptor: {
      id,
      displayName: `Mock ${id}`,
      vendor: "Test",
      description: `Mock adapter for ${id}`,
      binaries: [process.execPath],
      defaultTransport: "stream-json",
      supportedTransports: ["stream-json", "pty"],
      capabilities: {
        structuredStream: true,
        acp: false,
        approvals: false,
        mcp: false,
        resumeSession: true,
        ptyFallback: true,
      },
      homepage: "https://example.com",
    },
    async detect(): Promise<HarnessDetectionResult> {
      options?.onDetect?.();
      if (options?.detectDelayMs) {
        await new Promise((r) => setTimeout(r, options.detectDelayMs));
      }
      return {
        id,
        descriptor: this.descriptor,
        installed: true,
        binaryName: process.execPath,
        binaryPath: process.execPath,
        detectedTransports: ["stream-json", "pty"],
        discoveredModels: [],
        checkedAt: new Date().toISOString(),
      };
    },
    async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
      return {
        command: process.execPath,
        args: ["-e", scriptForRequest(request)],
        cwd: request.cwd,
        transport: request.transport ?? "stream-json",
      };
    },
  };
}

test("security hardening: Origin validation, CSRF Content-Type, 413 payload limit, 400 invalid JSON, path checks, and nosniff", async () => {
  assert.equal(isTrustedLocalOrigin("http://127.0.0.1:4311"), true);
  assert.equal(isTrustedLocalOrigin("http://localhost:5173"), true);
  assert.equal(isTrustedLocalOrigin("http://[::1]:4311"), true);
  assert.equal(isTrustedLocalOrigin("https://evil.example.com"), false);
  assert.equal(isTrustedLocalOrigin("http://127.0.0.1.evil.com:4311"), false);
  assert.equal(isTrustedLocalOrigin("http://localhost.evil.com"), false);
  assert.equal(isTrustedLocalOrigin("null"), false);
  assert.equal(isTrustedLocalOrigin("ws://127.0.0.1:4310"), false);

  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-sec-test-"));
  const { server, shutdown } = createDaemonServer({
    workspaceRoot: process.cwd(),
    dataDir: tempDataDir,
    cdpPort: 9431,
    maxJsonBodyBytes: 2048,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  try {
    // 1. Untrusted Origin on mutating API -> 403
    const evilPost = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: {
        origin: "https://attacker.example.com",
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "CSRF attempt" }),
    });
    assert.equal(evilPost.status, 403);

    // 2. Simple request CSRF with text/plain Content-Type -> 415
    const plainPost = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ title: "text/plain CSRF" }),
    });
    assert.equal(plainPost.status, 415);

    // 3. Invalid JSON syntax -> 400
    const badJson = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{invalid-json",
    });
    assert.equal(badJson.status, 400);

    // 4. Oversized body (> 2048 bytes) -> 413
    const hugeBody = JSON.stringify({ title: "x".repeat(5000) });
    const tooLargeRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: hugeBody,
    });
    assert.equal(tooLargeRes.status, 413);

    // 5. Missing explicit taskId on /api/events, /api/handoff/summarize, and committing /api/handoff/preview -> 400
    const noTaskEvt = await fetch(`${baseUrl}/api/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content: "orphan message" }),
    });
    assert.equal(noTaskEvt.status, 400);

    const noTaskSum = await fetch(`${baseUrl}/api/handoff/summarize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ toHarnessId: "codex" }),
    });
    assert.equal(noTaskSum.status, 400);

    const noTaskCommitHandoff = await fetch(`${baseUrl}/api/handoff/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ toHarnessId: "codex", commit: true }),
    });
    assert.equal(noTaskCommitHandoff.status, 400);

    // 6. WebSocket upgrade rejects untrusted Origin with 403, accepts [::1]
    const wsRejectedStatus = await new Promise<number>((resolveStatus, reject) => {
      const evilWs = new WebSocket(wsUrl, {
        headers: { Origin: "https://evil.example.com" },
      });
      evilWs.once("unexpected-response", (_req, res) => {
        resolveStatus(res.statusCode ?? 0);
      });
      evilWs.once("open", () => {
        evilWs.close();
        reject(new Error("Expected evil Origin WebSocket to be rejected"));
      });
      evilWs.once("error", () => {});
    });
    assert.equal(wsRejectedStatus, 403);

    const ipv6Ws = new WebSocket(wsUrl, {
      headers: { Origin: "http://[::1]:4311" },
    });
    await new Promise<void>((resolveOpen, rejectOpen) => {
      ipv6Ws.once("open", () => resolveOpen());
      ipv6Ws.once("error", rejectOpen);
    });
    ipv6Ws.close();

    // 7. Attachment "." / ".." blocked + nosniff header + run attachment path containment + /api/fs/list file check
    const dotRes = await fetch(`${baseUrl}/api/attachments/.`);
    assert.equal(dotRes.status, 404);
    const dotDotRes = await fetch(`${baseUrl}/api/attachments/..`);
    assert.equal(dotDotRes.status, 404);

    const tinyPngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    const uploadRes = await fetch(`${baseUrl}/api/attachments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "safe.png",
        mimeType: "image/png",
        dataBase64: tinyPngBase64,
      }),
    });
    assert.equal(uploadRes.status, 201);
    const { attachment } = (await uploadRes.json()) as {
      attachment: { url: string; filePath: string };
    };
    const imgGet = await fetch(`${baseUrl}${attachment.url}`);
    assert.equal(imgGet.status, 200);
    assert.equal(imgGet.headers.get("x-content-type-options"), "nosniff");

    const tasksRes = await fetch(`${baseUrl}/api/tasks`);
    const { tasks } = (await tasksRes.json()) as { tasks: Array<{ id: string }> };
    const outsideRunRes = await fetch(`${baseUrl}/api/tasks/${tasks[0].id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "Read secret file",
        attachments: [
          {
            id: "img_evil",
            kind: "image",
            name: "evil.png",
            mimeType: "image/png",
            filePath: join(tempDataDir, "state.json"),
            url: "/api/attachments/evil.png",
            size: 12,
          },
        ],
      }),
    });
    assert.equal(outsideRunRes.status, 400);

    const fileInsteadOfDir = join(tempDataDir, "plain-file.txt");
    writeFileSync(fileInsteadOfDir, "hello", "utf-8");
    const fsListFileRes = await fetch(
      `${baseUrl}/api/fs/list?path=${encodeURIComponent(fileInsteadOfDir)}`,
    );
    assert.equal(fsListFileRes.status, 400);
  } finally {
    await shutdown();
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test("HarnessRunner escalates stubborn SIGTERM-ignoring process to SIGKILL, prevents TOCTOU double-run, and caches detect()", async () => {
  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-runner-test-"));
  const store = new StateStore(process.cwd(), tempDataDir);
  let detectCalls = 0;
  let spawnedCount = 0;

  const adapter = makeMockScriptAdapter(
    "codex",
    (req) => {
      spawnedCount++;
      if ((req.prompt ?? "").includes("IGNORE_SIGTERM")) {
        return `
          process.on("SIGTERM", () => {});
          console.log(JSON.stringify({ type: "thread.started", thread_id: "th_stubborn" }));
          setInterval(() => {}, 1000);
        `;
      }
      return `
        const p = ${JSON.stringify(req.prompt ?? "")};
        const dirs = ${JSON.stringify(req.additionalDirs ?? [])};
        console.log(JSON.stringify({
          type: "item.completed",
          item: { id: "m1", type: "agent_message", text: "RAN:" + p + "|DIRS:" + dirs.join(",") }
        }));
      `;
    },
    {
      detectDelayMs: 90,
      onDetect: () => {
        detectCalls++;
      },
    },
  );

  const registry = new HarnessRegistry().register(adapter);
  const finishedPromises: Array<() => void> = [];
  const runner = new HarnessRunner(
    registry,
    store,
    {
      onTaskUpdated: () => {},
      onEvent: () => {},
      onEventPatch: () => {},
      onRunFinished: () => {
        for (const fn of finishedPromises.splice(0)) fn();
      },
    },
    { sigkillGraceMs: 180, detectCacheTtlMs: 20_000 },
  );

  try {
    const task = store.getTasks()[0];
    assert.ok(task);

    // 1. Test SIGKILL escalation on stubborn SIGTERM-ignoring child process
    const done1 = new Promise<void>((resolve) => finishedPromises.push(resolve));
    const startStubborn = await runner.runPrompt({
      task,
      harnessId: "codex",
      prompt: "IGNORE_SIGTERM",
    });
    assert.equal(startStubborn.started, true);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(runner.stop(task.id), true);
    await done1;
    assert.equal(runner.isRunning(task.id), false);

    // 2. Test concurrent runPrompt calls during async detect() / launch setup (zero TOCTOU double-spawn)
    // Reset a fresh runner to ensure detectDelayMs window is exercised on the first call
    let concurrentDetectCalls = 0;
    let maxConcurrentProcs = 0;
    let currentProcs = 0;
    const slowDetectAdapter: HarnessAdapter = {
      ...adapter,
      async detect() {
        concurrentDetectCalls++;
        await new Promise((r) => setTimeout(r, 120));
        return adapter.detect();
      },
      async buildLaunchPlan(request) {
        return {
          command: process.execPath,
          args: [
            "-e",
            `setTimeout(() => {
              console.log(JSON.stringify({
                type: "item.completed",
                item: {
                  id: "m1",
                  type: "agent_message",
                  text: ${JSON.stringify(`OK:${request.prompt}:${(request.additionalDirs ?? []).join(",")}`)}
                }
              }));
            }, 60);`,
          ],
          cwd: request.cwd,
          transport: "stream-json",
        };
      },
    };

    const reg2 = new HarnessRegistry().register(slowDetectAdapter);
    let allDoneResolve: (() => void) | undefined;
    const allDone = new Promise<void>((resolve) => {
      allDoneResolve = resolve;
    });
    const runner2 = new HarnessRunner(reg2, store, {
      onTaskUpdated: (t) => {
        if (t.status === "running") {
          currentProcs++;
          maxConcurrentProcs = Math.max(maxConcurrentProcs, currentProcs);
        } else if (t.status === "completed" || t.status === "failed" || t.status === "idle") {
          currentProcs = Math.max(0, currentProcs - 1);
        }
      },
      onEvent: () => {},
      onEventPatch: () => {},
      onRunFinished: () => allDoneResolve?.(),
    });

    const [rA, rB] = await Promise.all([
      runner2.runPrompt({ task, harnessId: "codex", prompt: "FIRST_CONCURRENT" }),
      runner2.runPrompt({
        task,
        harnessId: "codex",
        prompt: "SECOND_CONCURRENT",
        additionalDirs: ["/tmp/extra-handoff-dir"],
        isHandoffPayload: true,
        handoffPacketId: "ho_test123",
      }),
    ]);

    assert.equal(rA.started, true);
    assert.equal(rB.started, false);
    assert.equal(rB.queued, true);
    assert.deepEqual(rB.queuedItem?.additionalDirs, ["/tmp/extra-handoff-dir"]);
    assert.equal(rB.queuedItem?.isHandoffPayload, true);
    assert.equal(rB.queuedItem?.handoffPacketId, "ho_test123");

    await allDone;
    assert.equal(maxConcurrentProcs, 1, "Must never run two processes concurrently for one task");
    // detect() must be cached for 20s so draining SECOND_CONCURRENT reuses the cached detection
    assert.equal(concurrentDetectCalls, 1);

    const events = store.getEvents(task.id);
    assert.ok(
      events.some(
        (e) =>
          e.type === "assistant_message" &&
          e.content.includes("OK:SECOND_CONCURRENT:/tmp/extra-handoff-dir"),
      ),
    );
    assert.ok(
      events.some(
        (e) =>
          e.type === "user_message" &&
          e.content === "SECOND_CONCURRENT" &&
          e.isHandoffPayload === true &&
          e.handoffPacketId === "ho_test123",
      ),
    );
  } finally {
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test("HarnessRunner stream parsers: Codex multi-item messages/todos/MCP/errors, Claude tool names & error results, Agy incremental >40-line thinking merge, OpenCode ANSI", async () => {
  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-streams-test-"));
  const agyBrainRoot = join(tempDataDir, "agy-brain");
  const convId = "conv-agy-inc-01";
  const agyLogsDir = join(agyBrainRoot, convId, ".system_generated", "logs");
  mkdirSync(agyLogsDir, { recursive: true });
  const agyTranscriptPath = join(agyLogsDir, "transcript.jsonl");

  const store = new StateStore(process.cwd(), tempDataDir);

  const codexAdapter = makeMockScriptAdapter("codex", () =>
    `
      const lines = [
        { type: "thread.started", thread_id: "th_01" },
        { type: "item.completed", item: { id: "msg_1", type: "agent_message", text: "第一段分析结论" } },
        { type: "item.started", item: { id: "todo_1", type: "todo_list", items: [{ text: "检查适配器", completed: true }, { text: "补充测试", completed: false }] } },
        { type: "item.started", item: { id: "mcp_1", type: "mcp_tool_call", server: "hando-browser", tool: "browser_navigate", arguments: { url: "http://127.0.0.1:4311" } } },
        { type: "item.completed", item: { id: "mcp_1", type: "mcp_tool_call", server: "hando-browser", tool: "browser_navigate", status: "completed", result: { ok: true } } },
        { type: "item.completed", item: { id: "msg_2", type: "agent_message", text: "第二段执行结论" } },
        { type: "item.completed", item: { id: "msg_3", type: "agent_message", text: "第三段连续段落不覆盖第二段" } },
        { type: "turn.failed", error: { message: "Rate limit exceeded" } }
      ];
      for (const l of lines) console.log(JSON.stringify(l));
    `,
  );

  const claudeAdapter = makeMockScriptAdapter("claude-code", () =>
    `
      const lines = [
        { type: "system", session_id: "cl_01", model: "claude-sonnet-4-6" },
        {
          type: "assistant",
          message: {
            model: "claude-sonnet-4-6",
            content: [
              { type: "tool_use", id: "toolu_plan_1", name: "TodoWrite", input: { todos: [{ content: "Step A", status: "in_progress" }] } },
              { type: "tool_use", id: "toolu_read_1", name: "Read", input: { file_path: "/tmp/a.ts" } }
            ]
          }
        },
        {
          type: "user",
          message: {
            content: [
              { type: "tool_result", tool_use_id: "toolu_plan_1", content: "ok" },
              { type: "tool_result", tool_use_id: "toolu_read_1", content: "file contents" }
            ]
          }
        },
        { type: "result", is_error: true, result: "Anthropic upstream 529 overloaded" }
      ];
      for (const l of lines) console.log(JSON.stringify(l));
    `,
  );

  const agyAdapter = makeMockScriptAdapter("agy", () =>
    `
      const fs = require("node:fs");
      const lines = [];
      lines.push(JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", thinking: "第1步早期思考不被40行截断丢失" }));
      for (let i = 2; i <= 48; i++) {
        lines.push(JSON.stringify({ step_index: i, type: "TOOL_CALL_LOG", note: "noise " + i }));
      }
      lines.push(JSON.stringify({ step_index: 49, type: "PLANNER_RESPONSE", thinking: "第49步最终思考合并进同一气泡" }));
      fs.writeFileSync(${JSON.stringify(agyTranscriptPath)}, lines.join("\\n") + "\\n", "utf-8");
      console.log(JSON.stringify({ event: "init", conversation_id: ${JSON.stringify(convId)}, init: { model: "gemini-4-neon" } }));
      console.log(JSON.stringify({ event: "step_update", step_update: { conversation_id: ${JSON.stringify(convId)}, text_delta: "Antigravity 最终正文回复" } }));
      console.log(JSON.stringify({ event: "step_update", step_update: { step_type: "agent_response", state: "DONE" } }));
    `,
  );

  const opencodeAdapter = makeMockScriptAdapter("opencode", () =>
    `
      console.log("\\x1b[32m" + JSON.stringify({ type: "reasoning", sessionID: "oc_99", part: { text: "思考路径" } }) + "\\x1b[0m");
      console.log(JSON.stringify({ type: "text", sessionID: "oc_99", part: { text: "OpenCode 回复完成" } }));
      console.log("\\x1b[33mPlain ANSI note\\x1b[0m");
    `,
  );

  const registry = new HarnessRegistry()
    .register(codexAdapter)
    .register(claudeAdapter)
    .register(agyAdapter)
    .register(opencodeAdapter);

  const runAndWait = async (runner: HarnessRunner, task: TaskWorkspace, harnessId: HarnessId) => {
    await new Promise<void>((resolve, reject) => {
      const check = setInterval(() => {
        if (!runner.isRunning(task.id)) {
          clearInterval(check);
          resolve();
        }
      }, 20);
      runner
        .runPrompt({ task, harnessId, prompt: `Test ${harnessId}` })
        .then((r) => {
          if (!r.started) {
            clearInterval(check);
            reject(new Error(`Failed to start ${harnessId}`));
          }
        })
        .catch(reject);
    });
  };

  const runner = new HarnessRunner(
    registry,
    store,
    {
      onTaskUpdated: () => {},
      onEvent: () => {},
      onEventPatch: () => {},
    },
    { agyBrainRoots: [agyBrainRoot], agyPollIntervalMs: 50 },
  );

  try {
    // 1. Codex checks
    const codexTask: TaskWorkspace = {
      ...store.getTasks()[0],
      id: "task_codex_stream",
      activeHarnessId: "codex",
    };
    store.addTask(codexTask, []);
    await runAndWait(runner, codexTask, "codex");
    const codexEvents = store.getEvents(codexTask.id);
    const codexAssistantTexts = codexEvents
      .filter((e): e is Extract<UnifiedEvent, { type: "assistant_message" }> => e.type === "assistant_message")
      .map((e) => e.content);
    assert.ok(codexAssistantTexts.includes("第一段分析结论"));
    assert.ok(codexAssistantTexts.includes("第二段执行结论"));
    assert.ok(codexAssistantTexts.includes("第三段连续段落不覆盖第二段"));
    assert.ok(codexEvents.some((e) => e.type === "plan_steps" && e.steps.length === 2));
    assert.ok(
      codexEvents.some((e) => e.type === "tool_call" && e.toolName === "hando-browser/browser_navigate"),
    );
    assert.ok(
      codexEvents.some((e) => e.type === "tool_result" && e.toolName === "hando-browser/browser_navigate"),
    );
    assert.ok(
      codexEvents.some(
        (e) => e.type === "system_notice" && e.level === "error" && e.message.includes("Rate limit exceeded"),
      ),
    );

    // 2. Claude Code checks
    const claudeTask: TaskWorkspace = {
      ...store.getTasks()[0],
      id: "task_claude_stream",
      activeHarnessId: "claude-code",
    };
    store.addTask(claudeTask, []);
    await runAndWait(runner, claudeTask, "claude-code");
    const claudeEvents = store.getEvents(claudeTask.id);
    const claudeToolResults = claudeEvents.filter(
      (e): e is Extract<UnifiedEvent, { type: "tool_result" }> => e.type === "tool_result",
    );
    assert.equal(claudeToolResults.length, 1, "Redundant TodoWrite tool_result must be skipped");
    assert.equal(claudeToolResults[0].toolName, "Read", "tool_result must restore real tool name");
    assert.ok(
      claudeEvents.some(
        (e) => e.type === "system_notice" && e.level === "error" && e.message.includes("529 overloaded"),
      ),
    );

    // 3. Antigravity incremental >40-line thinking merged into single active bubble
    const agyTask: TaskWorkspace = {
      ...store.getTasks()[0],
      id: "task_agy_stream",
      activeHarnessId: "agy",
    };
    store.addTask(agyTask, []);
    await runAndWait(runner, agyTask, "agy");
    const agyAssistantMsgs = store
      .getEvents(agyTask.id)
      .filter((e): e is Extract<UnifiedEvent, { type: "assistant_message" }> => e.type === "assistant_message");
    assert.equal(agyAssistantMsgs.length, 1, "Thinking must merge into active bubble, not append new bubbles");
    assert.equal(agyAssistantMsgs[0].content, "Antigravity 最终正文回复");
    assert.match(agyAssistantMsgs[0].thinking ?? "", /第1步早期思考不被40行截断丢失/);
    assert.match(agyAssistantMsgs[0].thinking ?? "", /第49步最终思考合并进同一气泡/);

    // 4. OpenCode JSON + ANSI stripping
    const ocTask: TaskWorkspace = {
      ...store.getTasks()[0],
      id: "task_oc_stream",
      activeHarnessId: "opencode",
    };
    store.addTask(ocTask, []);
    await runAndWait(runner, ocTask, "opencode");
    assert.equal(ocTask.harnessSessions?.opencode, "oc_99");
    const ocAssistant = store
      .getEvents(ocTask.id)
      .find((e): e is Extract<UnifiedEvent, { type: "assistant_message" }> => e.type === "assistant_message");
    assert.ok(ocAssistant);
    assert.equal(ocAssistant.thinking, "思考路径");
    assert.match(ocAssistant.content, /OpenCode 回复完成/);
    assert.match(ocAssistant.content, /Plain ANSI note/);
    assert.doesNotMatch(ocAssistant.content, /\x1b\[/);
  } finally {
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test("exportCleanedSessionHistory keeps 100% of early turns, writes top index, skips disk in preview, and returns undefined filePath on 0 turns", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "hando-history-test-"));
  try {
    const task: TaskWorkspace = {
      id: "task_long_hist",
      title: "长对话全量历史导出验证",
      repoPath: "/tmp/repo",
      branch: "main",
      activeHarnessId: "claude-code",
      decisions: ["保持向后兼容"],
      deadEnds: ["不要截断早期轮次"],
      status: "idle",
      createdAt: "2026-12-29T00:00:00Z",
      updatedAt: "2026-12-29T01:00:00Z",
    };

    // 1. 0 turns -> filePath is undefined and nothing is written to disk
    const emptyRes = exportCleanedSessionHistory({
      task,
      events: [],
      handoffsDir: tempDir,
      writeToDisk: true,
    });
    assert.equal(emptyRes.turnCount, 0);
    assert.equal(emptyRes.filePath, undefined);

    // 2. 55 turns totaling >90KB (exceeding old 72KB cap) + 12,000-char segment (exceeding old 4,000 cap)
    const events: UnifiedEvent[] = [];
    for (let i = 1; i <= 55; i++) {
      events.push({
        id: `evt_u_${i}`,
        taskId: task.id,
        harnessId: "claude-code",
        timestamp: new Date(Date.UTC(2026, 11, 29, 0, i, 0)).toISOString(),
        type: "user_message",
        content: `TURN_USER_MARKER_${i}: 请推进第 ${i} 阶段改造`,
      });
      events.push({
        id: `evt_a_${i}`,
        taskId: task.id,
        harnessId: "claude-code",
        timestamp: new Date(Date.UTC(2026, 11, 29, 0, i, 30)).toISOString(),
        type: "assistant_message",
        content:
          i === 1
            ? `TURN_ASST_EARLY_1_START ${"A".repeat(12_000)} TURN_ASST_EARLY_1_END`
            : `TURN_ASST_MARKER_${i}: ${"详尽分析结论内容 ".repeat(140)}`,
      });
    }

    // Preview (writeToDisk: false) must NOT write file to disk
    const previewExport = exportCleanedSessionHistory({
      task,
      events,
      handoffsDir: tempDir,
      writeToDisk: false,
    });
    assert.equal(previewExport.turnCount, 55);
    assert.ok(previewExport.filePath);
    assert.equal(existsSync(previewExport.filePath), false);

    // Commit (writeToDisk: true, packetId: "ho_commit01") writes full history with turn index
    const committedExport = exportCleanedSessionHistory({
      task,
      events,
      handoffsDir: tempDir,
      writeToDisk: true,
      packetId: "ho_commit01",
    });
    assert.equal(committedExport.turnCount, 55);
    assert.ok(committedExport.filePath?.endsWith("history_ho_commit01.md"));
    assert.ok(committedExport.charCount > 80_000);
    const md = readFileSync(committedExport.filePath!, "utf-8");
    assert.match(md, /## 轮次摘要索引（共 55 轮）/);
    assert.match(md, /\*\*第 1 轮\*\*/);
    assert.match(md, /\*\*第 55 轮\*\*/);
    // Turn 1 and its 12,000-char body must NOT be omitted or truncated (cap is 20,000 chars)
    assert.match(md, /TURN_USER_MARKER_1:/);
    assert.match(md, /TURN_ASST_EARLY_1_START/);
    assert.match(md, /TURN_ASST_EARLY_1_END/);
    assert.match(md, /TURN_USER_MARKER_55:/);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("Git porcelain status, dirty Worktree sync, Fork handoff worktree-first ordering, and branch cleanup", async () => {
  // 1. Direct porcelain parser check: leading unstaged space on line 1, rename, and Chinese filename
  const porcelainSample = [
    " M packages/adapters/src/harnesses/codex.ts",
    "R  docs/旧方案.md -> docs/新方案.md",
    "?? packages/daemon/src/中文测试.ts",
  ].join("\n");
  const parsed = parseGitPorcelainStatus(porcelainSample);
  assert.deepEqual(parsed.changedFiles, [
    "packages/adapters/src/harnesses/codex.ts",
    "docs/新方案.md",
    "packages/daemon/src/中文测试.ts",
  ]);
  assert.deepEqual(parsed.changedFileDetails, [
    {
      path: "packages/adapters/src/harnesses/codex.ts",
      status: "M",
      staged: false,
    },
    {
      path: "docs/新方案.md",
      oldPath: "docs/旧方案.md",
      status: "R",
      staged: true,
    },
    {
      path: "packages/daemon/src/中文测试.ts",
      status: "?",
      staged: false,
    },
  ]);

  // 2. Real temporary git repository integration test
  const tempRepo = mkdtempSync(join(tmpdir(), "hando-git-wt-test-"));
  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-git-data-"));
  await execFileAsync("git", ["init", "-b", "main"], { cwd: tempRepo });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: tempRepo });
  await execFileAsync("git", ["config", "user.name", "Hando Test"], { cwd: tempRepo });
  writeFileSync(join(tempRepo, "tracked.ts"), "export const v = 1;\n", "utf-8");
  writeFileSync(join(tempRepo, "old-name.ts"), "export const name = 'old';\n", "utf-8");
  await execFileAsync("git", ["add", "."], { cwd: tempRepo });
  await execFileAsync("git", ["commit", "-m", "init"], { cwd: tempRepo });

  // Create unstaged edit on tracked.ts (so first line of porcelain starts with " M "), rename old-name.ts, and add untracked Chinese file
  writeFileSync(join(tempRepo, "tracked.ts"), "export const v = 2;\n", "utf-8");
  await execFileAsync("git", ["mv", "old-name.ts", "new-name.ts"], { cwd: tempRepo });
  writeFileSync(join(tempRepo, "说明文档.md"), "# 未提交新文件\n", "utf-8");

  const liveSnap = await inspectGitWorkspace(tempRepo);
  assert.ok(liveSnap.changedFiles.includes("tracked.ts"));
  assert.ok(liveSnap.changedFiles.includes("new-name.ts"));
  assert.ok(liveSnap.changedFiles.includes("说明文档.md"));
  assert.ok(
    liveSnap.changedFileDetails.some(
      (d) => d.path === "new-name.ts" && d.oldPath === "old-name.ts" && d.status === "R",
    ),
  );

  const { server, shutdown } = createDaemonServer({
    workspaceRoot: tempRepo,
    dataDir: tempDataDir,
    cdpPort: 9432,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const createRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Dirty Repo Task", repoPath: tempRepo, activeHarnessId: "claude-code" }),
    });
    assert.equal(createRes.status, 201);
    const { task: sourceTask } = (await createRes.json()) as { task: TaskWorkspace };

    // Fork handoff with useWorktree: true MUST create worktree first, sync dirty changes, and reflect new worktreePath & branch in packet!
    const forkRes = await fetch(`${baseUrl}/api/handoff/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        taskId: sourceTask.id,
        fromHarnessId: "claude-code",
        toHarnessId: "codex",
        handoffMode: "fork",
        useWorktree: true,
        commit: true,
      }),
    });
    assert.equal(forkRes.status, 200);
    const forkData = (await forkRes.json()) as {
      packet: {
        workspaceSnapshot: { worktreePath?: string; branch?: string; changedFiles: string[] };
      };
      targetTask: TaskWorkspace;
    };

    assert.ok(forkData.targetTask.worktreePath);
    assert.equal(
      forkData.packet.workspaceSnapshot.worktreePath,
      forkData.targetTask.worktreePath,
      "Packet worktreePath must match targetTask.worktreePath",
    );
    assert.equal(
      forkData.packet.workspaceSnapshot.branch,
      forkData.targetTask.branch,
      "Packet branch must match targetTask.branch",
    );
    assert.equal(
      readFileSync(join(forkData.targetTask.worktreePath!, "tracked.ts"), "utf-8"),
      "export const v = 2;\n",
    );
    assert.equal(
      readFileSync(join(forkData.targetTask.worktreePath!, "说明文档.md"), "utf-8"),
      "# 未提交新文件\n",
    );

    // Deleting targetTask must remove worktree AND delete temporary hando/* branch
    const forkBranch = forkData.targetTask.branch!;
    assert.ok(forkBranch.startsWith("hando/"));
    const delRes = await fetch(`${baseUrl}/api/tasks/${forkData.targetTask.id}`, {
      method: "DELETE",
    });
    assert.equal(delRes.status, 200);

    const { stdout: branchesOut } = await execFileAsync("git", ["branch", "--list", forkBranch], {
      cwd: tempRepo,
    });
    assert.equal(branchesOut.trim(), "", "Temporary hando/* branch must be deleted on cleanup");

    // Also verify chaining worktree from an existing worktree (baseCwd = task.worktreePath || task.repoPath)
    const wt1 = await createTaskWorktree(tempRepo, join(tempDataDir, "wts"), "task_wt1", "first");
    assert.ok(wt1);
    writeFileSync(join(wt1.worktreePath, "wt1-only.txt"), "from wt1\n", "utf-8");
    const wt2 = await createTaskWorktree(
      wt1.worktreePath,
      join(tempDataDir, "wts"),
      "task_wt2",
      "second",
    );
    assert.ok(wt2);
    assert.equal(readFileSync(join(wt2.worktreePath, "wt1-only.txt"), "utf-8"), "from wt1\n");
    await removeTaskWorktree(tempRepo, wt2.worktreePath, wt2.branch);
    await removeTaskWorktree(tempRepo, wt1.worktreePath, wt1.branch);
  } finally {
    await shutdown();
    rmSync(tempRepo, { recursive: true, force: true });
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test("StateStore, SessionWatcher, and decodeClaudeProjectFolder edge cases", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "hando-store-edge-"));
  try {
    // 1. Greedy decodeClaudeProjectFolder with nested hyphenated directories
    const nestedHyphenDir = join(tempDir, "my-cool-workspace", "service-api-v2");
    mkdirSync(nestedHyphenDir, { recursive: true });
    const encodedFolder = nestedHyphenDir.replace(/\//g, "-");
    assert.equal(decodeClaudeProjectFolder(encodedFolder), nestedHyphenDir);

    // 2. StateStore reload preserves empty tasks[], harnessModels, forkGroups, and resets streaming flags
    const store1 = new StateStore(process.cwd(), tempDir);
    store1.setHarnessModels({ codex: "gpt-5.3-codex" });
    const tLeft: TaskWorkspace = {
      id: "task_left",
      title: "Left",
      repoPath: "/tmp",
      activeHarnessId: "claude-code",
      forkGroupId: "fg_1",
      decisions: [],
      deadEnds: [],
      status: "running",
      createdAt: "2026-12-29T00:00:00Z",
      updatedAt: "2026-12-29T00:00:00Z",
    };
    const tRight: TaskWorkspace = { ...tLeft, id: "task_right", activeHarnessId: "codex" };
    store1.addTask(tLeft, [
      {
        id: "evt_stream_stuck",
        taskId: "task_left",
        harnessId: "claude-code",
        timestamp: "2026-12-29T00:00:01Z",
        type: "assistant_message",
        content: "partial",
        streaming: true,
        thinkingStreaming: true,
      },
    ]);
    store1.addTask(tRight, []);
    store1.addForkGroup({
      id: "fg_1",
      prompt: "Compare",
      leftTaskId: "task_left",
      rightTaskId: "task_right",
      createdAt: "2026-12-29T00:00:00Z",
    });
    store1.flushSync();

    const store2 = new StateStore(process.cwd(), tempDir);
    const loadedEvt = store2.getEvents("task_left")[0] as Extract<
      UnifiedEvent,
      { type: "assistant_message" }
    >;
    assert.equal(loadedEvt.streaming, false);
    assert.equal(loadedEvt.thinkingStreaming, false);
    assert.equal(store2.getTask("task_left")?.status, "idle");

    // Deleting task_left must clean up fg_1; deleting all tasks must persist empty tasks[] while retaining harnessModels
    store2.deleteTask("task_left");
    assert.equal(store2.getForkGroups().length, 0);
    for (const t of [...store2.getTasks()]) {
      store2.deleteTask(t.id);
    }
    store2.flushSync();

    const store3 = new StateStore(process.cwd(), tempDir);
    assert.equal(store3.getTasks().length, 0);
    assert.equal(store3.getHarnessModel("codex"), "gpt-5.3-codex");

    // 3. syncTaskEvents preserves other-harness tool traces & repeated short user prompts ("继续")
    const transcriptFile = join(tempDir, "claude-imp.jsonl");
    writeFileSync(
      transcriptFile,
      [
        JSON.stringify({
          type: "user",
          timestamp: "2026-12-29T10:00:00Z",
          message: { content: "继续" },
        }),
        JSON.stringify({
          type: "assistant",
          timestamp: "2026-12-29T10:00:05Z",
          message: { model: "claude-sonnet-4-6", content: [{ type: "text", text: "第一轮回复" }] },
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    const impTask: TaskWorkspace = {
      id: "task_imp_dedup",
      title: "Imported",
      repoPath: "/tmp",
      activeHarnessId: "codex",
      importedFrom: {
        harnessId: "claude-code",
        externalId: "cl_imp_1",
        sourcePath: transcriptFile,
        importedAt: "2026-12-29T10:00:06Z",
      },
      decisions: [],
      deadEnds: [],
      status: "idle",
      createdAt: "2026-12-29T10:00:00Z",
      updatedAt: "2026-12-29T10:00:05Z",
    };
    store3.addTask(impTask, [
      // Later turn on same harness sending short prompt "继续" AFTER Turn 1 assistant reply (not on disk yet)
      {
        id: "evt_hando_user_2",
        taskId: impTask.id,
        harnessId: "claude-code",
        timestamp: "2026-12-29T10:00:20Z",
        type: "user_message",
        content: "继续",
      },
      // Transferred codex tool trace (must NEVER be folded by claude-code transcript sync!)
      {
        id: "evt_codex_tool_1",
        taskId: impTask.id,
        harnessId: "codex",
        timestamp: "2026-12-29T10:01:00Z",
        type: "tool_call",
        toolName: "shell",
        inputSummary: "pnpm test",
      },
    ]);

    let runningFlag = true;
    const watcher = new SessionWatcher(store3, {
      onTaskUpdated: () => {},
      isTaskRunning: () => runningFlag,
    });
    // While runningFlag is true, syncOnce MUST skip syncFromDisk and keep live memory events intact
    const whileRunning = watcher.syncOnce(impTask.id);
    assert.equal(whileRunning.changed, false);
    assert.equal(whileRunning.events.length, 2);

    runningFlag = false;
    const afterRunning = watcher.syncOnce(impTask.id);
    assert.equal(afterRunning.changed, true);
    const continueMsgs = afterRunning.events.filter(
      (e) => e.type === "user_message" && e.content === "继续",
    );
    assert.equal(continueMsgs.length, 2, "Repeated short prompt '继续' across turns must not be deleted");
    assert.ok(
      afterRunning.events.some((e) => e.id === "evt_codex_tool_1"),
      "Tool calls from transferred harness must be preserved",
    );
    watcher.closeAll();
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("summarize mutex & abort on disconnect, WS PTY ownership isolation & auto-close, and English fork-compare", async () => {
  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-lifecycle-test-"));
  const pidMarkerFile = join(tempDataDir, "summary-child.pid");

  const slowSummaryAdapter = makeMockScriptAdapter("claude-code", () =>
    `
      const fs = require("node:fs");
      fs.writeFileSync(${JSON.stringify(pidMarkerFile)}, String(process.pid), "utf-8");
      setInterval(() => {}, 1000);
    `,
  );
  const codexAdapter = makeMockScriptAdapter("codex", () => "");

  const registry = new HarnessRegistry().register(slowSummaryAdapter).register(codexAdapter);
  const { server, shutdown } = createDaemonServer({
    workspaceRoot: process.cwd(),
    dataDir: tempDataDir,
    cdpPort: 9433,
    registry,
    ptyKillGraceMs: 200,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  let wsA: WebSocket | undefined;
  let wsB: WebSocket | undefined;
  try {
    const tasksRes = await fetch(`${baseUrl}/api/tasks`);
    const { tasks } = (await tasksRes.json()) as { tasks: TaskWorkspace[] };
    const sourceTask = tasks[0];

    // 1. Start summarize, verify concurrent summarize returns 409, then abort HTTP request and verify child exits!
    const ac = new AbortController();
    const sumPromise = fetch(`${baseUrl}/api/handoff/summarize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ taskId: sourceTask.id, fromHarnessId: "claude-code", toHarnessId: "codex" }),
      signal: ac.signal,
    }).catch(() => null);

    // Wait for child PID file to appear
    let childPid = 0;
    for (let i = 0; i < 40; i++) {
      if (existsSync(pidMarkerFile)) {
        childPid = Number(readFileSync(pidMarkerFile, "utf-8").trim());
        if (childPid > 0) break;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.ok(childPid > 0, "Summary child process should have started");

    const concurrentSum = await fetch(`${baseUrl}/api/handoff/summarize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ taskId: sourceTask.id, fromHarnessId: "claude-code", toHarnessId: "codex" }),
    });
    assert.equal(concurrentSum.status, 409);

    // Abort client connection -> server res.on("close") aborts summary child immediately
    ac.abort();
    await sumPromise;

    let childExited = false;
    for (let i = 0; i < 40; i++) {
      try {
        process.kill(childPid, 0);
        await new Promise((r) => setTimeout(r, 40));
      } catch {
        childExited = true;
        break;
      }
    }
    assert.equal(childExited, true, "Summary child process must be terminated on client disconnect");

    // 2. English fork-compare with per-target-harness handoff packets
    const forkEnRes = await fetch(`${baseUrl}/api/fork-compare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sourceTaskId: sourceTask.id,
        prompt: "Refactor auth middleware",
        harnessA: "claude-code",
        harnessB: "codex",
        useWorktrees: false,
        autoRun: true,
        locale: "en",
      }),
    });
    assert.equal(forkEnRes.status, 201);
    const forkEnData = (await forkEnRes.json()) as {
      leftTask: TaskWorkspace;
      rightTask: TaskWorkspace;
    };
    assert.match(forkEnData.leftTask.title, /^\[Compare A\]/);
    assert.match(forkEnData.rightTask.title, /^\[Compare B\]/);

    await new Promise((r) => setTimeout(r, 150));
    const stateAfterFork = (await (await fetch(`${baseUrl}/api/tasks`)).json()) as {
      eventsByTask: Record<string, UnifiedEvent[]>;
    };
    const leftEvents = stateAfterFork.eventsByTask[forkEnData.leftTask.id] ?? [];
    const rightEvents = stateAfterFork.eventsByTask[forkEnData.rightTask.id] ?? [];
    assert.ok(
      leftEvents.some(
        (e) => e.type === "system_notice" && e.message.includes("Created fork compare A"),
      ),
    );
    const leftUserPrompt = leftEvents.find((e) => e.type === "user_message");
    const rightUserPrompt = rightEvents.find((e) => e.type === "user_message");
    assert.ok(leftUserPrompt && leftUserPrompt.type === "user_message");
    assert.ok(rightUserPrompt && rightUserPrompt.type === "user_message");
    assert.match(leftUserPrompt.content, /Target Harness\*\*: `claude-code`/);
    assert.match(rightUserPrompt.content, /Target Harness\*\*: `codex`/);

    // 3. WebSocket PTY ownership isolation + auto-close on ws disconnect
    wsA = new WebSocket(wsUrl);
    wsB = new WebSocket(wsUrl);
    await Promise.all([
      new Promise<void>((resolve, reject) => {
        wsA!.once("open", () => resolve());
        wsA!.once("error", reject);
      }),
      new Promise<void>((resolve, reject) => {
        wsB!.once("open", () => resolve());
        wsB!.once("error", reject);
      }),
    ]);

    const wsAPtyData: string[] = [];
    const wsBPtyData: string[] = [];
    wsA.on("message", (raw) => {
      const m = JSON.parse(raw.toString("utf-8")) as WsServerMessage;
      if (m.type === "pty_data" && m.sessionId === "pty_owned_a") {
        wsAPtyData.push(m.data);
      }
    });
    wsB.on("message", (raw) => {
      const m = JSON.parse(raw.toString("utf-8")) as WsServerMessage;
      if (m.type === "pty_data" && m.sessionId === "pty_owned_a") {
        wsBPtyData.push(m.data);
      }
    });

    const ptyPidFile = join(tempDataDir, "pty-shell.pid");
    wsA.send(
      JSON.stringify({
        type: "pty_open",
        sessionId: "pty_owned_a",
        harnessId: "shell",
        cols: 80,
        rows: 24,
      }),
    );
    await new Promise((r) => setTimeout(r, 250));
    wsA.send(
      JSON.stringify({
        type: "pty_input",
        sessionId: "pty_owned_a",
        data: `echo $$ > ${JSON.stringify(ptyPidFile)} && echo PTY_HELLO_OWNER\r`,
      }),
    );

    let ptyShellPid = 0;
    for (let i = 0; i < 40; i++) {
      if (wsAPtyData.join("").includes("PTY_HELLO_OWNER") && existsSync(ptyPidFile)) {
        ptyShellPid = Number(readFileSync(ptyPidFile, "utf-8").trim());
        if (ptyShellPid > 0) break;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(wsAPtyData.join("").includes("PTY_HELLO_OWNER"));
    assert.equal(wsBPtyData.length, 0, "Non-owning WebSocket must NOT receive pty_data");
    assert.ok(ptyShellPid > 0);

    // Disconnect wsA -> PTY session must be closed and shell process terminated
    wsA.close();
    let ptyExited = false;
    for (let i = 0; i < 40; i++) {
      try {
        process.kill(ptyShellPid, 0);
        await new Promise((r) => setTimeout(r, 50));
      } catch {
        ptyExited = true;
        break;
      }
    }
    assert.equal(ptyExited, true, "PTY child shell must be terminated when owning WebSocket closes");
  } finally {
    wsA?.close();
    wsB?.close();
    await shutdown();
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});
