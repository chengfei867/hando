import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { HarnessRegistry, type HarnessAdapter } from "@hando/adapters";
import type {
  ForkCompareGroup,
  GitFileDiffResponse,
  SubagentSummary,
  TaskWorkspace,
  UnifiedEvent,
  WsServerMessage,
} from "@hando/protocol";
import { WebSocket } from "ws";
import { getWorkspaceFileDiff } from "./git-service.js";
import { inspectGitWorkspace } from "./handoff-builder.js";
import {
  PromptTemplateStore,
  RESERVED_ACTION_SLASHES,
  TemplateValidationError,
} from "./prompt-templates.js";
import { createDaemonServer } from "./server.js";
import { StateStore } from "./store.js";
import { discoverTaskSubagents, resolveTaskSessionOrigins } from "./subagent-inspector.js";
import { renderTaskExportMarkdown } from "./task-exporter.js";

const execFileAsync = promisify(execFile);

test("Wave 9.1: Subagent (mtimeMs, size) LRU cache speed & invalidation, Codex multi-date root normalization + 4s TTL bypass, deferred native SessionWatcher attach, and session_unwatch filterTaskId", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave9-cache-"));
  const dataDir = join(tempRoot, "data");
  const agyBrainDir = join(tempRoot, "agy-brain");
  const codexRoot = join(tempRoot, "codex-sessions");
  const day1Dir = join(codexRoot, "2026", "12", "28");
  const day2Dir = join(codexRoot, "2026", "12", "30");
  mkdirSync(day1Dir, { recursive: true });
  mkdirSync(day2Dir, { recursive: true });

  const prevAgyEnv = process.env.HANDO_AGY_BRAIN_DIRS;
  const prevCodexEnv = process.env.HANDO_CODEX_SESSIONS_DIR;
  process.env.HANDO_AGY_BRAIN_DIRS = agyBrainDir;
  process.env.HANDO_CODEX_SESSIONS_DIR = codexRoot;

  try {
    // 1. Seed a large >2MB Antigravity parent + child transcript to benchmark (mtimeMs, size) LRU cache hits
    const parentCid = "w9-heavy-parent";
    const childCid = "w9-heavy-child";
    const parentDir = join(agyBrainDir, parentCid, ".system_generated", "logs");
    const childDir = join(agyBrainDir, childCid, ".system_generated", "logs");
    mkdirSync(parentDir, { recursive: true });
    mkdirSync(childDir, { recursive: true });
    const parentPath = join(parentDir, "transcript.jsonl");
    const childPath = join(childDir, "transcript.jsonl");

    const filler = "x".repeat(1200);
    const parentLines: string[] = [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: new Date().toISOString(),
        content: "Run deep benchmark",
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date().toISOString(),
        tool_calls: [
          {
            name: "invoke_subagent",
            args: { Role: "Cache Benchmark Worker", TypeName: "self", Prompt: "Audit performance" },
          },
        ],
      }),
      JSON.stringify({
        step_index: 2,
        type: "GENERIC",
        created_at: new Date().toISOString(),
        content: `Created the following subagent:\n{"conversationId":"${childCid}","logAbsoluteUri":"${pathToFileURL(childPath).href}"}`,
      }),
    ];
    for (let i = 3; i < 900; i++) {
      parentLines.push(
        JSON.stringify({
          step_index: i,
          type: "GENERIC",
          created_at: new Date().toISOString(),
          content: `Log chunk ${i}: ${filler}`,
        }),
      );
    }
    writeFileSync(parentPath, `${parentLines.join("\n")}\n`, "utf-8");

    const childLines: string[] = [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: new Date().toISOString(),
        content: "Audit performance",
      }),
    ];
    for (let i = 1; i < 900; i++) {
      childLines.push(
        JSON.stringify({
          step_index: i,
          type: "GENERIC",
          created_at: new Date().toISOString(),
          content: `Child step ${i}: ${filler}`,
        }),
      );
    }
    childLines.push(
      JSON.stringify({
        step_index: 901,
        type: "PLANNER_RESPONSE",
        created_at: new Date().toISOString(),
        model: "gemini-4-neon",
        tool_calls: [{ name: "read_file", args: { Path: "packages/daemon/src/server.ts" } }],
      }),
    );
    writeFileSync(childPath, `${childLines.join("\n")}\n`, "utf-8");

    const heavyTask: TaskWorkspace = {
      id: "task_w9_heavy",
      title: "Heavy Subagent Session",
      repoPath: process.cwd(),
      activeHarnessId: "agy",
      importedFrom: {
        harnessId: "agy",
        externalId: parentCid,
        sourcePath: parentPath,
        importedAt: new Date().toISOString(),
      },
      decisions: [],
      deadEnds: [],
      status: "idle",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // Cold discovery parses full JSONLs
    const initialSubs = discoverTaskSubagents(heavyTask);
    assert.equal(initialSubs.length, 1);
    assert.equal(initialSubs[0].status, "running");
    assert.match(initialSubs[0].currentActivity ?? "", /read_file:\s*packages\/daemon\/src\/server\.ts/);

    // Warm 50x loop must hit (mtimeMs, size) LRU cache without re-reading >2MB JSONLs
    const warmStart = performance.now();
    for (let i = 0; i < 50; i++) {
      const cachedSubs = discoverTaskSubagents(heavyTask);
      assert.equal(cachedSubs.length, 1);
      assert.equal(cachedSubs[0].status, "running");
    }
    const warmElapsedMs = performance.now() - warmStart;
    assert.ok(
      warmElapsedMs < 60,
      `Expected 50 cached discoverTaskSubagents calls to finish in <60ms, got ${warmElapsedMs.toFixed(2)}ms`,
    );

    // Appending completion to child file immediately invalidates cache via (mtimeMs, size)
    appendFileSync(
      childPath,
      `${JSON.stringify({
        step_index: 902,
        type: "PLANNER_RESPONSE",
        created_at: new Date().toISOString(),
        model: "gemini-4-neon",
        content: "Cache benchmark finished with sub-millisecond hits.",
      })}\n`,
      "utf-8",
    );
    const updatedSubs = discoverTaskSubagents(heavyTask);
    assert.equal(updatedSubs[0].status, "completed");
    assert.match(updatedSubs[0].currentActivity ?? "", /Cache benchmark finished/);

    // 2. Seed Codex sessions in two different date directories to populate the 4s rollout index cache
    const oldCodexPath = join(day1Dir, "rollout-old-day1.jsonl");
    writeFileSync(
      oldCodexPath,
      `${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: "session_meta",
        payload: { id: "cx_day1_sid", session_id: "cx_day1_sid" },
      })}\n`,
      "utf-8",
    );
    const day1Task: TaskWorkspace = {
      id: "task_cx_day1",
      title: "Day 1 Codex",
      repoPath: process.cwd(),
      activeHarnessId: "codex",
      importedFrom: {
        harnessId: "codex",
        externalId: "cx_day1_sid",
        sourcePath: oldCodexPath,
        importedAt: new Date().toISOString(),
      },
      decisions: [],
      deadEnds: [],
      status: "idle",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    assert.deepEqual(discoverTaskSubagents(day1Task), []);

    // 3. Create a native Codex task whose rollout file has NOT flushed to disk yet!
    const deferredCodexSid = "019d9999-8888-7000-8000-deferred0001";
    const deferredChildSid = "019d9999-8888-7000-8000-deferredchild";
    const store = new StateStore(process.cwd(), dataDir);
    const deferredTask: TaskWorkspace = {
      id: "task_cx_deferred",
      title: "Deferred Native Codex Session",
      repoPath: process.cwd(),
      activeHarnessId: "codex",
      harnessSessions: { codex: deferredCodexSid },
      decisions: [],
      deadEnds: [],
      status: "running",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.addTask(deferredTask, []);
    store.addTask(heavyTask, []);
    store.flushSync();

    const { server, shutdown } = createDaemonServer({
      workspaceRoot: process.cwd(),
      dataDir,
      cdpPort: 9921,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

    const subagentUpdates: Array<Extract<WsServerMessage, { type: "task_subagents_updated" }>> = [];
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString("utf-8")) as WsServerMessage;
      if (msg.type === "task_subagents_updated") {
        subagentUpdates.push(msg);
      }
    });
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    try {
      // Watch deferred native Codex task BEFORE its rollout file exists on disk
      ws.send(JSON.stringify({ type: "session_watch", taskId: deferredTask.id }));
      for (let i = 0; i < 25 && subagentUpdates.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 30));
      }

      const healthBeforeFile = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
        activeSessionWatchers: number;
      };
      assert.equal(
        healthBeforeFile.activeSessionWatchers,
        1,
        "SessionWatcher must keep a lightweight poll entry while waiting for native transcript to flush",
      );

      // Sending session_unwatch for a DIFFERENT taskId must NOT unwatch deferredTask!
      ws.send(JSON.stringify({ type: "session_unwatch", taskId: "task_other_stale_id" }));
      await new Promise((r) => setTimeout(r, 60));
      const healthAfterNonMatchingUnwatch = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
        activeSessionWatchers: number;
      };
      assert.equal(
        healthAfterNonMatchingUnwatch.activeSessionWatchers,
        1,
        "session_unwatch with non-matching taskId must not tear down active watcher",
      );

      // Now flush the native Codex rollout + child rollout inside the 4s TTL window!
      const deferredParentPath = join(day2Dir, `rollout-2026-12-30-${deferredCodexSid}.jsonl`);
      const deferredChildPath = join(day2Dir, `rollout-2026-12-30-${deferredChildSid}.jsonl`);
      writeFileSync(
        deferredParentPath,
        [
          JSON.stringify({
            timestamp: new Date().toISOString(),
            type: "session_meta",
            payload: { id: deferredCodexSid, session_id: deferredCodexSid },
          }),
          JSON.stringify({
            timestamp: new Date().toISOString(),
            type: "response_item",
            payload: {
              type: "function_call",
              call_id: "call_def_1",
              name: "spawn_agent",
              arguments: JSON.stringify({
                task_name: "late_flushed_worker",
                prompt: "Inspect newly flushed Codex session",
              }),
            },
          }),
        ].join("\n") + "\n",
        "utf-8",
      );
      writeFileSync(
        deferredChildPath,
        [
          JSON.stringify({
            timestamp: new Date().toISOString(),
            type: "session_meta",
            payload: {
              id: deferredChildSid,
              session_id: deferredCodexSid,
              parent_thread_id: deferredCodexSid,
            },
          }),
          JSON.stringify({
            timestamp: new Date().toISOString(),
            type: "response_item",
            payload: {
              type: "agent_message",
              author: "/root",
              recipient: "/root/late_flushed_worker",
              content: [{ type: "input_text", text: "Message Type: NEW_TASK\nPayload:\nGo" }],
            },
          }),
          JSON.stringify({
            timestamp: new Date().toISOString(),
            type: "event_msg",
            payload: { type: "agent_message", message: "Deferred watcher attached cleanly!" },
          }),
          JSON.stringify({
            timestamp: new Date().toISOString(),
            type: "event_msg",
            payload: { type: "task_complete" },
          }),
        ].join("\n") + "\n",
        "utf-8",
      );

      // Verify resolveTaskSessionOrigins immediately bypasses 4s TTL for newly spawned codexSid
      const origins = resolveTaskSessionOrigins(deferredTask);
      assert.equal(origins.length, 1);
      assert.equal(origins[0].sourcePath, deferredParentPath);

      // Wait for SessionWatcher poll tick to attach and push task_subagents_updated
      let sawLateSubagent = false;
      for (let i = 0; i < 30; i++) {
        if (
          subagentUpdates.some(
            (u) =>
              u.taskId === deferredTask.id &&
              u.subagents.some((s) => s.id === deferredChildSid && s.status === "completed"),
          )
        ) {
          sawLateSubagent = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 80));
      }
      assert.equal(
        sawLateSubagent,
        true,
        "Deferred native SessionWatcher entry must attach once transcript appears and broadcast subagent updates",
      );

      // Warm GET /api/tasks should respond rapidly using cached subagent summaries
      await fetch(`${baseUrl}/api/tasks`);
      const apiStart = performance.now();
      const fastRes = await fetch(`${baseUrl}/api/tasks`);
      const apiElapsed = performance.now() - apiStart;
      assert.equal(fastRes.status, 200);
      assert.ok(apiElapsed < 50, `Expected cached GET /api/tasks in <50ms, got ${apiElapsed.toFixed(2)}ms`);

      // Matching session_unwatch tears down the watcher cleanly
      ws.send(JSON.stringify({ type: "session_unwatch", taskId: deferredTask.id }));
      await new Promise((r) => setTimeout(r, 60));
      const healthAfterUnwatch = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
        activeSessionWatchers: number;
      };
      assert.equal(healthAfterUnwatch.activeSessionWatchers, 0);
    } finally {
      ws.close();
      await shutdown();
    }
  } finally {
    if (prevAgyEnv === undefined) delete process.env.HANDO_AGY_BRAIN_DIRS;
    else process.env.HANDO_AGY_BRAIN_DIRS = prevAgyEnv;
    if (prevCodexEnv === undefined) delete process.env.HANDO_CODEX_SESSIONS_DIR;
    else process.env.HANDO_CODEX_SESSIONS_DIR = prevCodexEnv;
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 9.2: pending_* 2-minute staleness expiry, pending_* + kill_all -> killed, and Completed-Before-Kill preserving completed status", () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave9-agy-sem-"));
  const brainDir = join(tempRoot, "brain");

  const makeTranscript = (cid: string): string => {
    const dir = join(brainDir, cid, ".system_generated", "logs");
    mkdirSync(dir, { recursive: true });
    return join(dir, "transcript.jsonl");
  };

  try {
    // 1. Fresh pending_* (< 2 min) is "running", stale pending_* (> 2 min, e.g. 3 min ago) expires to "failed"
    const stalePendingParent = makeTranscript("parent-stale-pending");
    writeFileSync(
      stalePendingParent,
      [
        JSON.stringify({
          step_index: 0,
          type: "PLANNER_RESPONSE",
          created_at: new Date(Date.now() - 180_000).toISOString(),
          tool_calls: [
            {
              name: "invoke_subagent",
              args: { Role: "Crashed Pending Worker", TypeName: "self", Prompt: "Never created" },
            },
          ],
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    const staleTask: TaskWorkspace = {
      id: "task_w9_pending_stale",
      title: "Pending Expiry Test",
      repoPath: process.cwd(),
      activeHarnessId: "agy",
      importedFrom: {
        harnessId: "agy",
        externalId: "parent-stale-pending",
        sourcePath: stalePendingParent,
        importedAt: new Date().toISOString(),
      },
      decisions: [],
      deadEnds: [],
      status: "idle",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // Right after writeFileSync, parent mtime is fresh -> running
    const freshPending = discoverTaskSubagents(staleTask);
    assert.equal(freshPending.length, 1);
    assert.ok(freshPending[0].id.startsWith("pending_"));
    assert.equal(freshPending[0].status, "running");

    // Backdate parent mtime by 3 minutes (> 2 min pending window, < 15 min active window!) -> must expire to "failed"
    const threeMinAgo = new Date(Date.now() - 3 * 60_000);
    utimesSync(stalePendingParent, threeMinAgo, threeMinAgo);
    const expiredPending = discoverTaskSubagents(staleTask);
    assert.equal(expiredPending.length, 1);
    assert.equal(
      expiredPending[0].status,
      "failed",
      "Unpaired pending_* older than 2 minutes must expire to failed instead of spinning forever",
    );

    // 2. Unpaired pending_* followed by manage_subagents(kill_all) -> "killed"
    const killedPendingParent = makeTranscript("parent-killed-pending");
    writeFileSync(
      killedPendingParent,
      [
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: new Date().toISOString(),
          tool_calls: [
            {
              name: "invoke_subagent",
              args: { Role: "Aborted Pending Worker", TypeName: "research", Prompt: "Stop me" },
            },
          ],
        }),
        JSON.stringify({
          step_index: 2,
          type: "PLANNER_RESPONSE",
          created_at: new Date().toISOString(),
          tool_calls: [{ name: "manage_subagents", args: { Action: "kill_all" } }],
        }),
      ].join("\n") + "\n",
      "utf-8",
    );
    const killedPendingSubs = discoverTaskSubagents({
      ...staleTask,
      id: "task_w9_pending_killed",
      importedFrom: {
        harnessId: "agy",
        externalId: "parent-killed-pending",
        sourcePath: killedPendingParent,
        importedAt: new Date().toISOString(),
      },
    });
    assert.equal(killedPendingSubs.length, 1);
    assert.equal(killedPendingSubs[0].status, "killed");

    // 3. Completed-Before-Kill: child called send_message to parent (without trailing plain response),
    // then parent ran manage_subagents(Action: "kill", ConversationIds: [doneChildCid]) & kill_all!
    const cbkParent = makeTranscript("parent-cbk");
    const doneChildCid = "child-sent-report";
    const midRunChildCid = "child-mid-sleep";
    const doneChildPath = makeTranscript(doneChildCid);
    const midRunChildPath = makeTranscript(midRunChildCid);

    writeFileSync(
      doneChildPath,
      [
        JSON.stringify({
          step_index: 0,
          type: "SYSTEM_MESSAGE",
          created_at: new Date().toISOString(),
          content:
            "<SYSTEM_MESSAGE>\n[Message] sender=parent-cbk content=Run audit and send_message back\n</SYSTEM_MESSAGE>",
        }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: new Date().toISOString(),
          model: "gemini-4-neon",
          tool_calls: [
            {
              name: "send_message",
              args: {
                Recipient: "parent-cbk",
                Message: "Audit complete: all 14 checks passed!",
              },
            },
          ],
        }),
        JSON.stringify({
          step_index: 2,
          type: "GENERIC",
          created_at: new Date().toISOString(),
          content: "Messaged Parent Agent",
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    writeFileSync(
      midRunChildPath,
      [
        JSON.stringify({
          step_index: 0,
          type: "SYSTEM_MESSAGE",
          created_at: new Date().toISOString(),
          content:
            "<SYSTEM_MESSAGE>\n[Message] sender=parent-cbk content=Run long task\n</SYSTEM_MESSAGE>",
        }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: new Date().toISOString(),
          tool_calls: [{ name: "run_command", args: { CommandLine: "sleep 120" } }],
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    writeFileSync(
      cbkParent,
      [
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: new Date().toISOString(),
          tool_calls: [
            { name: "invoke_subagent", args: { Role: "Done Reporter", TypeName: "self", Prompt: "Audit" } },
            { name: "invoke_subagent", args: { Role: "Slow Worker", TypeName: "self", Prompt: "Sleep" } },
          ],
        }),
        JSON.stringify({
          step_index: 2,
          type: "GENERIC",
          created_at: new Date().toISOString(),
          content: `Created the following subagent:\n{"conversationId":"${doneChildCid}","logAbsoluteUri":"${pathToFileURL(doneChildPath).href}"}`,
        }),
        JSON.stringify({
          step_index: 3,
          type: "GENERIC",
          created_at: new Date().toISOString(),
          content: `Created the following subagent:\n{"conversationId":"${midRunChildCid}","logAbsoluteUri":"${pathToFileURL(midRunChildPath).href}"}`,
        }),
        // Parent cleans up doneChildCid via explicit kill and then kill_all
        JSON.stringify({
          step_index: 4,
          type: "PLANNER_RESPONSE",
          created_at: new Date().toISOString(),
          tool_calls: [
            {
              name: "manage_subagents",
              args: { Action: "kill", ConversationIds: [doneChildCid, midRunChildCid] },
            },
          ],
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    const cbkSubs = discoverTaskSubagents({
      ...staleTask,
      id: "task_w9_cbk",
      importedFrom: {
        harnessId: "agy",
        externalId: "parent-cbk",
        sourcePath: cbkParent,
        importedAt: new Date().toISOString(),
      },
    });
    const doneSummary = cbkSubs.find((s) => s.id === doneChildCid);
    const killedSummary = cbkSubs.find((s) => s.id === midRunChildCid);
    assert.equal(
      doneSummary?.status,
      "completed",
      "Subagent that already sent its final report via send_message must stay completed when killed afterwards",
    );
    assert.match(doneSummary?.currentActivity ?? "", /Audit complete: all 14 checks passed!/);
    assert.equal(
      killedSummary?.status,
      "killed",
      "Subagent terminated mid-command before sending a report must be marked killed",
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 9.3: inspectGitWorkspace -uall & staged HEAD diff, plus getWorkspaceFileDiff unborn-HEAD deduplication, submodule directory handling, and >3MB huge untracked file fast synthesis", async () => {
  const tempRepo = mkdtempSync(join(tmpdir(), "hando-wave9-git-"));
  const submodOrigin = mkdtempSync(join(tmpdir(), "hando-wave9-submod-"));

  try {
    await execFileAsync("git", ["init", "-b", "main"], { cwd: tempRepo });
    await execFileAsync("git", ["config", "user.email", "wave9@hando.local"], { cwd: tempRepo });
    await execFileAsync("git", ["config", "user.name", "Wave 9"], { cwd: tempRepo });

    // 1. Unborn HEAD with BOTH staged (git add) AND subsequent unstaged edits on the same file -> zero duplicate hunks!
    writeFileSync(join(tempRepo, "init.ts"), "export const a = 1;\nexport const b = 2;\n", "utf-8");
    await execFileAsync("git", ["add", "init.ts"], { cwd: tempRepo });
    writeFileSync(
      join(tempRepo, "init.ts"),
      "export const a = 100;\nexport const b = 2;\nexport const c = 3;\n",
      "utf-8",
    );

    const unbornDiff = await getWorkspaceFileDiff({ cwd: tempRepo, file: "init.ts" });
    assert.equal(unbornDiff.status, "A");
    assert.equal(unbornDiff.additions, 3);
    assert.equal(unbornDiff.deletions, 0);
    const diffHeaderMatches = unbornDiff.diff.match(/^diff --git /gm) ?? [];
    assert.equal(
      diffHeaderMatches.length,
      1,
      "Unborn-HEAD file with staged + unstaged edits must not duplicate diff headers/hunks",
    );

    // Commit baseline
    await execFileAsync("git", ["add", "."], { cwd: tempRepo });
    await execFileAsync("git", ["commit", "-m", "initial"], { cwd: tempRepo });

    // 2. Staged-only modification + nested untracked folder
    writeFileSync(
      join(tempRepo, "init.ts"),
      "export const a = 100;\nexport const b = 999;\nexport const c = 3;\n",
      "utf-8",
    );
    await execFileAsync("git", ["add", "init.ts"], { cwd: tempRepo });

    mkdirSync(join(tempRepo, "packages", "new-pkg", "src"), { recursive: true });
    writeFileSync(
      join(tempRepo, "packages", "new-pkg", "src", "index.ts"),
      "export const feature = true;\n",
      "utf-8",
    );

    const snap = await inspectGitWorkspace(tempRepo);
    assert.ok(
      snap.changedFiles.includes("packages/new-pkg/src/index.ts"),
      "status --porcelain=v1 -uall must expand untracked folders to individual file paths",
    );
    assert.ok(
      !snap.changedFiles.some((p) => p.endsWith("/")),
      "changedFiles must not contain collapsed trailing-slash directory placeholders",
    );
    assert.match(
      snap.diffStat ?? "",
      /init\.ts/,
      "diffStat must compare against HEAD so staged (git add) changes are included",
    );
    assert.match(
      snap.diffPreview ?? "",
      /\+export const b = 999;/,
      "diffPreview must include staged (git add) changes against HEAD",
    );

    // 3. Tracked git submodule / gitlink directory must NOT throw 400 in getWorkspaceFileDiff
    await execFileAsync("git", ["init", "-b", "main"], { cwd: submodOrigin });
    await execFileAsync("git", ["config", "user.email", "wave9@hando.local"], { cwd: submodOrigin });
    await execFileAsync("git", ["config", "user.name", "Wave 9"], { cwd: submodOrigin });
    writeFileSync(join(submodOrigin, "lib.ts"), "export const sub = 1;\n", "utf-8");
    await execFileAsync("git", ["add", "."], { cwd: submodOrigin });
    await execFileAsync("git", ["commit", "-m", "sub-v1"], { cwd: submodOrigin });
    const { stdout: subSha1Raw } = await execFileAsync("git", ["rev-parse", "HEAD"], {
      cwd: submodOrigin,
    });
    const subSha1 = subSha1Raw.trim();

    writeFileSync(join(submodOrigin, "lib.ts"), "export const sub = 2;\n", "utf-8");
    await execFileAsync("git", ["add", "."], { cwd: submodOrigin });
    await execFileAsync("git", ["commit", "-m", "sub-v2"], { cwd: submodOrigin });

    // Register vendor/submod as a 160000 gitlink committed at subSha1, while working directory checks out sub-v2
    await execFileAsync(
      "git",
      ["update-index", "--add", "--cacheinfo", `160000,${subSha1},vendor/submod`],
      { cwd: tempRepo },
    );
    await execFileAsync("git", ["commit", "-m", "add gitlink"], { cwd: tempRepo });
    mkdirSync(join(tempRepo, "vendor"), { recursive: true });
    await execFileAsync("git", ["clone", submodOrigin, join(tempRepo, "vendor", "submod")], {
      cwd: tempRepo,
    });

    const submodDiff = await getWorkspaceFileDiff({ cwd: tempRepo, file: "vendor/submod" });
    assert.equal(submodDiff.path, "vendor/submod");
    assert.equal(submodDiff.isBinary, false);
    assert.match(submodDiff.diff, /Subproject commit/);

    // Plain untracked directory still throws 400
    mkdirSync(join(tempRepo, "empty-untracked-dir"), { recursive: true });
    await assert.rejects(
      () => getWorkspaceFileDiff({ cwd: tempRepo, file: "empty-untracked-dir" }),
      (err: unknown) => (err as { statusCode?: number }).statusCode === 400,
    );

    // 4. Huge >3MB untracked text file synthesizes truncated 128KB addition diff via openSync/readSync/closeSync
    const threeMbLine = `export const payload = "${"ABCD_中文_1234_".repeat(8)}";\n`;
    const repeatCount = Math.ceil((3.2 * 1024 * 1024) / Buffer.byteLength(threeMbLine, "utf-8"));
    writeFileSync(join(tempRepo, "giant-untracked.ts"), threeMbLine.repeat(repeatCount), "utf-8");

    const giantStart = performance.now();
    const giantDiff: GitFileDiffResponse = await getWorkspaceFileDiff({
      cwd: tempRepo,
      file: "giant-untracked.ts",
    });
    const giantElapsed = performance.now() - giantStart;
    assert.equal(giantDiff.status, "?");
    assert.equal(giantDiff.truncated, true);
    assert.equal(giantDiff.isBinary, false);
    assert.ok(giantDiff.additions > 500);
    assert.ok(Buffer.byteLength(giantDiff.diff, "utf-8") <= 128 * 1024);
    assert.match(giantDiff.diff, /^\+export const payload =/m);
    assert.ok(
      giantElapsed < 150,
      `Expected >3MB untracked diff synthesis in <150ms, got ${giantElapsed.toFixed(2)}ms`,
    );
  } finally {
    rmSync(tempRepo, { recursive: true, force: true });
    rmSync(submodOrigin, { recursive: true, force: true });
  }
});

test("Wave 9.4: PromptTemplateStore rejects reserved built-in workbench action slash names on create and update", () => {
  const tempDir = mkdtempSync(join(tmpdir(), "hando-wave9-tpl-"));
  try {
    const tplStore = new PromptTemplateStore(join(tempDir, "prompt-templates.json"));
    const expectedReserved = ["decision", "deadend", "handoff", "fork", "terminal"];
    for (const cmd of expectedReserved) {
      assert.ok(RESERVED_ACTION_SLASHES.has(cmd));
      assert.throws(
        () =>
          tplStore.create({
            slash: `/${cmd.toUpperCase()}`,
            title: `Override ${cmd}`,
            content: "Should fail with 400",
          }),
        (err: unknown) =>
          err instanceof TemplateValidationError &&
          err.statusCode === 400 &&
          err.message.includes("reserved"),
      );
    }

    const valid = tplStore.create({
      slash: "/custom-audit",
      title: "Custom Audit",
      content: "Run custom audit",
    });
    for (const cmd of expectedReserved) {
      assert.throws(
        () => tplStore.update(valid.template.id, { slash: cmd }),
        (err: unknown) =>
          err instanceof TemplateValidationError &&
          err.statusCode === 400 &&
          err.message.includes("reserved"),
      );
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test("Wave 9.5: shutdown() guards onRunFinished timers, fork-compare catches runPrompt rejections, pick-winner refreshes loser branch & stops watcher, POST /api/tasks supports locale=en, and task-exporter merges tools across empty assistant placeholders & escapes </details>", async () => {
  // 1. Verify renderTaskExportMarkdown empty assistant placeholder & </details> escaping
  const mockTask: TaskWorkspace = {
    id: "task_w9_exp",
    title: "Markdown Escaping & Tool Grouping",
    repoPath: "/tmp/repo",
    branch: "main",
    activeHarnessId: "claude-code",
    decisions: [],
    deadEnds: [],
    status: "completed",
    createdAt: "2026-12-30T05:00:00.000Z",
    updatedAt: "2026-12-30T05:01:00.000Z",
  };
  const exportEvents: UnifiedEvent[] = [
    {
      id: "e1",
      taskId: mockTask.id,
      harnessId: "claude-code",
      timestamp: "2026-12-30T05:00:01.000Z",
      type: "user_message",
      content: "Inspect HTML collapsible output",
    },
    {
      id: "e2",
      taskId: mockTask.id,
      harnessId: "claude-code",
      timestamp: "2026-12-30T05:00:02.000Z",
      type: "tool_call",
      toolName: "Read",
      inputSummary: "file: exporter.ts",
    },
    {
      id: "e3",
      taskId: mockTask.id,
      harnessId: "claude-code",
      timestamp: "2026-12-30T05:00:03.000Z",
      type: "tool_result",
      toolName: "Read",
      ok: true,
      outputSummary: "Found snippet: <details><summary>nested</summary>secret</details> end",
    },
    // Empty streaming placeholder assistant_message MUST NOT flush/split pendingTools!
    {
      id: "e4_empty",
      taskId: mockTask.id,
      harnessId: "claude-code",
      timestamp: "2026-12-30T05:00:04.000Z",
      type: "assistant_message",
      content: "   ",
      thinking: "",
      streaming: true,
    },
    {
      id: "e5",
      taskId: mockTask.id,
      harnessId: "claude-code",
      timestamp: "2026-12-30T05:00:05.000Z",
      type: "tool_call",
      toolName: "Edit",
      inputSummary: "file: exporter.ts",
    },
    {
      id: "e6",
      taskId: mockTask.id,
      harnessId: "claude-code",
      timestamp: "2026-12-30T05:00:06.000Z",
      type: "tool_result",
      toolName: "Edit",
      ok: true,
      outputSummary: "Applied edit cleanly",
    },
    {
      id: "e7",
      taskId: mockTask.id,
      harnessId: "claude-code",
      timestamp: "2026-12-30T05:00:07.000Z",
      type: "assistant_message",
      thinking: "Checked raw </details> closing tag safety.",
      content: "All exports verified.",
    },
  ];

  const md = renderTaskExportMarkdown(
    {
      exportedAt: "2026-12-30T05:02:00.000Z",
      task: mockTask,
      events: exportEvents,
      forkGroup: null,
    },
    "en",
  );
  assert.match(
    md,
    /Tool Calls \(2: Read, Edit\)/,
    "Empty assistant_message must not split consecutive tool calls into separate <details> blocks",
  );
  assert.match(md, /&lt;\/details&gt;/);
  const openDetailsCount = (md.match(/<details>/g) ?? []).length;
  const closeDetailsCount = (md.match(/<\/details>/g) ?? []).length;
  assert.equal(openDetailsCount, 2, "Expected exactly 1 tool <details> + 1 thinking <details>");
  assert.equal(closeDetailsCount, 2, "Literal </details> inside bodies must be escaped");

  // 2. Integration checks on server.ts: locale="en" task creation, fork-compare rejection catch,
  // pick-winner loser branch refresh + watcher stop, and shutdown() guarding onRunFinished timers
  const tempRepo = mkdtempSync(join(tmpdir(), "hando-wave9-srv-repo-"));
  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-wave9-srv-data-"));
  await execFileAsync("git", ["init", "-b", "main"], { cwd: tempRepo });
  await execFileAsync("git", ["config", "user.email", "wave9@hando.local"], { cwd: tempRepo });
  await execFileAsync("git", ["config", "user.name", "Wave 9"], { cwd: tempRepo });
  writeFileSync(join(tempRepo, "index.ts"), "export const ok = true;\n", "utf-8");
  await execFileAsync("git", ["add", "."], { cwd: tempRepo });
  await execFileAsync("git", ["commit", "-m", "init"], { cwd: tempRepo });

  let quotaFetchCallsAfterShutdown = 0;
  let isAfterShutdown = false;

  const fastOkAdapter: HarnessAdapter = {
    descriptor: {
      id: "claude-code",
      displayName: "Mock Claude",
      vendor: "Anthropic",
      binaryName: "node",
      capabilities: {
        transports: ["stream-json"],
        supportsModelSelection: true,
        supportsSessionResume: true,
        supportsBrowserMcp: false,
        supportsReadonlyMode: true,
      },
    },
    async detect() {
      return {
        id: "claude-code",
        displayName: "Mock Claude",
        binaryName: "node",
        installed: true,
        binaryPath: process.execPath,
      };
    },
    async buildLaunchPlan(opts) {
      return {
        harnessId: "claude-code",
        command: process.execPath,
        args: [
          "-e",
          'console.log(JSON.stringify({type:"result",result:"Done quickly"}));',
        ],
        cwd: opts.cwd,
        transport: "stream-json",
      };
    },
    async fetchQuota() {
      if (isAfterShutdown) {
        quotaFetchCallsAfterShutdown++;
      }
      return {
        harnessId: "claude-code",
        available: true,
        planLabel: "Test",
        updatedAt: new Date().toISOString(),
        buckets: [],
      };
    },
  };

  const throwingAdapter: HarnessAdapter = {
    descriptor: {
      id: "codex",
      displayName: "Throwing Codex",
      vendor: "OpenAI",
      binaryName: "node",
      capabilities: {
        transports: ["stream-json"],
        supportsModelSelection: true,
        supportsSessionResume: true,
        supportsBrowserMcp: false,
        supportsReadonlyMode: true,
      },
    },
    async detect() {
      return {
        id: "codex",
        displayName: "Throwing Codex",
        binaryName: "node",
        installed: true,
        binaryPath: process.execPath,
      };
    },
    async buildLaunchPlan(opts) {
      // Invalid NUL byte in spawn args causes child_process.spawn() to throw synchronously,
      // genuinely rejecting the async runner.runPrompt() Promise!
      return {
        harnessId: "codex",
        command: process.execPath,
        args: ["\u0000invalid_spawn_arg"],
        cwd: opts.cwd,
        transport: "stream-json",
      };
    },
  };

  const customRegistry = new HarnessRegistry()
    .register(fastOkAdapter)
    .register(throwingAdapter);

  const { server, shutdown } = createDaemonServer({
    workspaceRoot: tempRepo,
    dataDir: tempDataDir,
    cdpPort: 9925,
    registry: customRegistry,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });

  let unhandledRejectionError: unknown;
  const onUnhandled = (reason: unknown) => {
    unhandledRejectionError = reason;
  };
  process.on("unhandledRejection", onUnhandled);

  let alreadyShutDown = false;
  try {
    // 2a. POST /api/tasks with locale: "en" and useWorktree: true
    const enTaskRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        repoPath: tempRepo,
        activeHarnessId: "claude-code",
        useWorktree: true,
        locale: "en",
      }),
    });
    assert.equal(enTaskRes.status, 201);
    const enTaskData = (await enTaskRes.json()) as {
      task: TaskWorkspace;
      events: UnifiedEvent[];
    };
    assert.equal(enTaskData.task.title, "New Chat");
    assert.equal(enTaskData.task.autoTitle, true);
    assert.equal(enTaskData.events.length, 1);
    assert.equal(enTaskData.events[0].type, "system_notice");
    assert.match(
      enTaskData.events[0].message,
      /^Created isolated Git Worktree workspace:/,
    );

    // 2b. POST /api/fork-compare with autoRun: true where harnessB throws -> caught cleanly, status="failed", 0 unhandledRejection
    const forkRes = await fetch(`${baseUrl}/api/fork-compare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        repoPath: tempRepo,
        prompt: "Test error catching and winner branch cleanup",
        harnessA: "claude-code",
        harnessB: "codex",
        useWorktrees: true,
        autoRun: true,
        locale: "en",
      }),
    });
    assert.equal(forkRes.status, 201);
    const forkData = (await forkRes.json()) as {
      group: ForkCompareGroup;
      leftTask: TaskWorkspace;
      rightTask: TaskWorkspace;
    };

    await new Promise((r) => setTimeout(r, 220));
    assert.equal(unhandledRejectionError, undefined, "fork-compare must not leak UnhandledPromiseRejection");

    const tasksAfterFork = (await (await fetch(`${baseUrl}/api/tasks`)).json()) as {
      tasks: TaskWorkspace[];
    };
    const failedRight = tasksAfterFork.tasks.find((t) => t.id === forkData.rightTask.id);
    assert.equal(failedRight?.status, "failed");

    // 2c. Pick leftTask as winner with cleanupLoserWorktree: true -> loserTask.branch refreshes back to "main"
    assert.notEqual(forkData.rightTask.branch, "main");
    const pickRes = await fetch(`${baseUrl}/api/fork-compare/${forkData.group.id}/pick-winner`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        winnerTaskId: forkData.leftTask.id,
        cleanupLoserWorktree: true,
      }),
    });
    assert.equal(pickRes.status, 200);

    const tasksAfterPick = (await (await fetch(`${baseUrl}/api/tasks`)).json()) as {
      tasks: TaskWorkspace[];
    };
    const cleanedLoser = tasksAfterPick.tasks.find((t) => t.id === forkData.rightTask.id);
    assert.equal(cleanedLoser?.worktreePath, undefined);
    assert.equal(
      cleanedLoser?.branch,
      "main",
      "Cleaning loser worktree must refresh loserTask.branch to repoPath's active branch",
    );

    // 2d. Trigger a fast run on enTask so onRunFinished schedules its 350ms & 600ms timers, then immediately shutdown()!
    const runRes = await fetch(`${baseUrl}/api/tasks/${enTaskData.task.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "Trigger onRunFinished right before shutdown" }),
    });
    assert.equal(runRes.status, 202);
    // Wait ~120ms so child exits and onRunFinished arms the 350ms & 600ms timers, then immediately shutdown
    await new Promise((r) => setTimeout(r, 120));

    ws.close();
    isAfterShutdown = true;
    alreadyShutDown = true;
    await shutdown();

    // Wait past 600ms timer window and verify fetchQuota was NEVER invoked after shutdown()
    await new Promise((r) => setTimeout(r, 720));
    assert.equal(
      quotaFetchCallsAfterShutdown,
      0,
      "onRunFinished timers must respect isShuttingDown and never spawn quota fetches after shutdown()",
    );
  } finally {
    process.off("unhandledRejection", onUnhandled);
    ws.close();
    if (!alreadyShutDown) {
      await shutdown();
    }
    rmSync(tempRepo, { recursive: true, force: true });
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});
