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
  ChatAttachment,
  ForkCompareGroup,
  GitChangedFile,
  GitFileDiffResponse,
  HandoffPacket,
  HarnessDetectionResult,
  HarnessId,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  PromptTemplate,
  QueuedPromptItem,
  TaskWorkspace,
  UnifiedEvent,
  WsServerMessage,
} from "@hando/protocol";
import { createDaemonServer } from "./server.js";
import { StateStore } from "./store.js";

const execFileAsync = promisify(execFile);

function createWave5MockAdapter(id: HarnessId, displayName: string): HarnessAdapter {
  return {
    descriptor: {
      id,
      displayName,
      vendor: "Wave5Test",
      description: `Wave 5 high-fidelity mock adapter for ${id}`,
      binaries: [process.execPath],
      defaultTransport: "stream-json",
      supportedTransports: ["stream-json", "pty"],
      capabilities: {
        structuredStream: true,
        acp: false,
        approvals: false,
        mcp: true,
        resumeSession: true,
        ptyFallback: true,
      },
      homepage: "https://example.com",
    },
    async detect(): Promise<HarnessDetectionResult> {
      return {
        id,
        descriptor: this.descriptor,
        installed: true,
        binaryName: process.execPath,
        binaryPath: process.execPath,
        detectedTransports: ["stream-json", "pty"],
        discoveredModels:
          id === "claude-code"
            ? ["claude-sonnet-4-6"]
            : id === "codex"
              ? ["gpt-5.3-codex"]
              : ["gemini-4-neon"],
        defaultModel:
          id === "claude-code"
            ? "claude-sonnet-4-6"
            : id === "codex"
              ? "gpt-5.3-codex"
              : "gemini-4-neon",
        checkedAt: new Date().toISOString(),
      };
    },
    async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
      const prompt = request.prompt ?? "";
      let script = "";

      if (id === "claude-code") {
        const isSummaryRequest =
          prompt.startsWith("你即将把当前任务") || prompt.startsWith("You are handing off task");
        const isSlowRun = prompt.startsWith("SLOW_INITIAL_RUN:");

        if (isSummaryRequest) {
          script = `
            console.log(JSON.stringify({ type: "system", session_id: "cl_sum_w5", model: "claude-sonnet-4-6" }));
            console.log(JSON.stringify({
              type: "result",
              is_error: false,
              result: [
                "1. **当前阶段与已完成进展**：并发队列、send-now 即时打断与单文件 Diff 已验证",
                "2. **关键代码位置与改动要点**：\`src/gateway.ts\`、\`src/token-auth.ts\`、\`src/new-metrics.ts\`",
                "3. **已确认的技术决策与约束**：统一采用双行号单文件 Git Diff 审阅",
                "4. **已排查的坑 / 排除的错误路线**：禁止信任未经沙箱边界校验的附件 filePath",
                "5. **剩余待办与建议第一步**：在新 Worktree 中完成跨 Agent 接力与归档验收"
              ].join("\\n")
            }));
          `;
        } else if (isSlowRun) {
          script = `
            console.log(JSON.stringify({ type: "system", session_id: "cl_slow_w5", model: "claude-sonnet-4-6" }));
            setTimeout(() => {
              console.log(JSON.stringify({ type: "result", is_error: false, result: "CLAUDE_DONE:SLOW_INITIAL_RUN" }));
            }, 3000);
          `;
        } else {
          const tag = prompt.startsWith("QUEUE_URGENT_STEER:")
            ? "QUEUE_URGENT_STEER"
            : prompt.startsWith("QUEUE_FOLLOWUP_LATER:")
              ? "QUEUE_FOLLOWUP_LATER"
              : prompt.includes("对比滑动窗口与令牌桶限流方案")
                ? "FORK_COMPARE_LEFT"
                : "CLAUDE_GENERIC";
          script = `
            setTimeout(() => {
              const lines = [
                { type: "system", session_id: "cl_run_w5", model: "claude-sonnet-4-6" },
                {
                  type: "assistant",
                  message: {
                    model: "claude-sonnet-4-6",
                    content: [
                      { type: "thinking", thinking: "核对架构决策、工作区脏改动与当前轮指令：" + ${JSON.stringify(tag)} },
                      {
                        type: "tool_use",
                        id: "toolu_todo_w5",
                        name: "TodoWrite",
                        input: {
                          todos: [
                            { content: "核验上下文与变更文件", status: "completed" },
                            { content: "输出本轮执行结论", status: "in_progress" }
                          ]
                        }
                      },
                      {
                        type: "tool_use",
                        id: "toolu_read_w5",
                        name: "Read",
                        input: { file_path: "src/gateway.ts" }
                      }
                    ]
                  }
                },
                {
                  type: "user",
                  message: {
                    content: [
                      { type: "tool_result", tool_use_id: "toolu_todo_w5", content: "ok" },
                      { type: "tool_result", tool_use_id: "toolu_read_w5", content: "export const timeoutMs = 5000;" }
                    ]
                  }
                },
                {
                  type: "result",
                  is_error: false,
                  result: "CLAUDE_DONE:" + ${JSON.stringify(tag)} + "|CWD:" + process.cwd()
                }
              ];
              for (const l of lines) console.log(JSON.stringify(l));
            }, 45);
          `;
        }
      } else if (id === "codex") {
        const tag = prompt.includes("对比滑动窗口与令牌桶限流方案")
          ? "FORK_COMPARE_RIGHT"
          : "CODEX_GENERIC";
        script = `
          setTimeout(() => {
            const lines = [
              { type: "thread.started", thread_id: "th_codex_w5" },
              {
                type: "item.started",
                item: {
                  id: "todo_cx_w5",
                  type: "todo_list",
                  items: [{ text: "评估令牌桶并发开销", completed: true }]
                }
              },
              {
                type: "item.completed",
                item: {
                  id: "msg_cx_w5",
                  type: "agent_message",
                  text: "CODEX_DONE:" + ${JSON.stringify(tag)} + "|CWD:" + process.cwd()
                }
              }
            ];
            for (const l of lines) console.log(JSON.stringify(l));
          }, 45);
        `;
      } else {
        script = `
          setTimeout(() => {
            console.log(JSON.stringify({ event: "init", conversation_id: "conv_agy_w5", init: { model: "gemini-4-neon" } }));
            console.log(JSON.stringify({
              event: "step_update",
              step_update: {
                conversation_id: "conv_agy_w5",
                thinking_delta: "正在新 Fork Worktree 中验证脏文件继承状态",
                text_delta: "AGY_DONE:FORK_WORKTREE|CWD:" + process.cwd()
              }
            }));
            console.log(JSON.stringify({ event: "step_update", step_update: { step_type: "agent_response", state: "DONE" } }));
          }, 45);
        `;
      }

      return {
        command: process.execPath,
        args: ["-e", script],
        cwd: request.cwd,
        transport: "stream-json",
      };
    },
  };
}

async function waitForCondition<T>(
  checkFn: () => Promise<T | undefined>,
  label: string,
  timeoutMs = 8000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await checkFn();
    if (val !== undefined) return val;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Timed out waiting for condition: ${label}`);
}

test("Wave 5 E2E full-chain integration: task+decisions/deadEnds+attachments+queue/send-now -> dirty git diff -> 3 handoff strategies+dirty fork worktree -> fork-compare+pick-winner cleanup -> custom /template WS + md/json archive export", async () => {
  const tempRepo = mkdtempSync(join(tmpdir(), "hando-w5-repo-"));
  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-w5-data-"));

  // Initialize isolated temporary Git repository with baseline tracked files
  await execFileAsync("git", ["init", "-b", "main"], { cwd: tempRepo });
  await execFileAsync("git", ["config", "user.email", "wave5@hando.local"], { cwd: tempRepo });
  await execFileAsync("git", ["config", "user.name", "Hando Wave5 E2E"], { cwd: tempRepo });

  mkdirSync(join(tempRepo, "src"), { recursive: true });
  writeFileSync(
    join(tempRepo, "src", "gateway.ts"),
    "export const timeoutMs = 3000;\nexport const retries = 1;\n",
    "utf-8",
  );
  writeFileSync(
    join(tempRepo, "src", "legacy-auth.ts"),
    "export function verifyToken(): boolean {\n  return false;\n}\n",
    "utf-8",
  );
  writeFileSync(join(tempRepo, "README.md"), "# Temp Service\n", "utf-8");
  await execFileAsync("git", ["add", "."], { cwd: tempRepo });
  await execFileAsync("git", ["commit", "-m", "chore: baseline commit"], { cwd: tempRepo });

  const registry = new HarnessRegistry()
    .register(createWave5MockAdapter("claude-code", "Claude Code"))
    .register(createWave5MockAdapter("codex", "Codex CLI"))
    .register(createWave5MockAdapter("agy", "Antigravity"));

  const { server, shutdown } = createDaemonServer({
    workspaceRoot: tempRepo,
    dataDir: tempDataDir,
    cdpPort: 9741,
    registry,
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

  let daemonClosed = false;
  try {
    // =========================================================================
    // Stage 1: Create Task -> Decisions & Dead-Ends -> Image Upload & Path Guard
    //          -> Concurrent Prompts Queue + send-now Immediate Interrupt
    // =========================================================================
    const createTaskRes = await fetch(`${baseUrl}/api/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "网关高并发流式调度与限流改造",
        repoPath: tempRepo,
        activeHarnessId: "claude-code",
      }),
    });
    assert.equal(createTaskRes.status, 201);
    const { task: createdTask } = (await createTaskRes.json()) as { task: TaskWorkspace };
    assert.equal(createdTask.repoPath, tempRepo);
    assert.equal(createdTask.activeHarnessId, "claude-code");

    const decisions = [
      "统一采用双行号单文件 Git Diff 审阅",
      "Fork Worktree 自动同步未提交脏改动",
    ];
    const deadEnds = ["禁止信任未经沙箱边界校验的附件 filePath"];

    const patchMetaRes = await fetch(`${baseUrl}/api/tasks/${createdTask.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decisions, deadEnds }),
    });
    assert.equal(patchMetaRes.status, 200);
    const { task: patchedTask } = (await patchMetaRes.json()) as { task: TaskWorkspace };
    assert.deepEqual(patchedTask.decisions, decisions);
    assert.deepEqual(patchedTask.deadEnds, deadEnds);

    // Upload image attachment & validate serving + path traversal containment
    const tinyPngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    const uploadRes = await fetch(`${baseUrl}/api/attachments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "arch-diagram.png",
        mimeType: "image/png",
        dataBase64: `data:image/png;base64,${tinyPngBase64}`,
      }),
    });
    assert.equal(uploadRes.status, 201);
    const { attachment } = (await uploadRes.json()) as { attachment: ChatAttachment };
    assert.equal(attachment.mimeType, "image/png");
    assert.ok(attachment.filePath.startsWith(join(tempDataDir, "attachments")));

    const serveAttachmentRes = await fetch(`${baseUrl}${attachment.url}`);
    assert.equal(serveAttachmentRes.status, 200);
    assert.equal(serveAttachmentRes.headers.get("content-type"), "image/png");
    assert.equal(serveAttachmentRes.headers.get("x-content-type-options"), "nosniff");

    const traversalGet1 = await fetch(`${baseUrl}/api/attachments/..%2Fstate.json`);
    assert.equal(traversalGet1.status, 404);
    const traversalGet2 = await fetch(`${baseUrl}/api/attachments/..`);
    assert.equal(traversalGet2.status, 404);

    // Forged attachment filePath pointing outside attachmentsDir MUST be rejected with 400
    const forgedAttachmentRun = await fetch(`${baseUrl}/api/tasks/${createdTask.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "尝试越权读取 state.json",
        attachments: [
          {
            ...attachment,
            filePath: join(tempDataDir, "state.json"),
          },
        ],
      }),
    });
    assert.equal(forgedAttachmentRun.status, 400);

    // Start slow initial run (with valid image attachment), then concurrently enqueue two follow-ups
    const slowRunRes = await fetch(`${baseUrl}/api/tasks/${createdTask.id}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt: "SLOW_INITIAL_RUN: 慢速扫描全量路由",
        attachments: [attachment],
      }),
    });
    assert.equal(slowRunRes.status, 202);
    const slowRunData = (await slowRunRes.json()) as { started: boolean };
    assert.equal(slowRunData.started, true);

    const [qLaterRes, qUrgentRes] = await Promise.all([
      fetch(`${baseUrl}/api/tasks/${createdTask.id}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prompt: "QUEUE_FOLLOWUP_LATER: 顺延补充边界检查",
        }),
      }),
      fetch(`${baseUrl}/api/tasks/${createdTask.id}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          prompt: "QUEUE_URGENT_STEER: 立即插队打断并优先收敛鉴权结构",
          attachments: [attachment],
        }),
      }),
    ]);
    assert.equal(qLaterRes.status, 202);
    assert.equal(qUrgentRes.status, 202);

    const qLaterData = (await qLaterRes.json()) as {
      queued: boolean;
      queuedItem: QueuedPromptItem;
    };
    const qUrgentData = (await qUrgentRes.json()) as {
      queued: boolean;
      queuedItem: QueuedPromptItem;
    };
    assert.equal(qLaterData.queued, true);
    assert.equal(qUrgentData.queued, true);

    // Promote QUEUE_URGENT_STEER via send-now to immediately interrupt SLOW_INITIAL_RUN
    const sendNowRes = await fetch(
      `${baseUrl}/api/tasks/${createdTask.id}/queue/${qUrgentData.queuedItem.id}/send-now`,
      { method: "POST" },
    );
    assert.equal(sendNowRes.status, 202);
    const sendNowData = (await sendNowRes.json()) as {
      interrupted: boolean;
      queue: QueuedPromptItem[];
    };
    assert.equal(sendNowData.interrupted, true);
    assert.equal(sendNowData.queue.length, 1);
    assert.equal(sendNowData.queue[0].id, qLaterData.queuedItem.id);

    // Wait for QUEUE_URGENT_STEER to finish and QUEUE_FOLLOWUP_LATER to auto-drain
    const primaryEventsAfterDrain = await waitForCondition(async () => {
      const stateRes = await fetch(`${baseUrl}/api/tasks`);
      const state = (await stateRes.json()) as {
        tasks: TaskWorkspace[];
        eventsByTask: Record<string, UnifiedEvent[]>;
        queuedByTask: Record<string, QueuedPromptItem[]>;
      };
      const evts = state.eventsByTask[createdTask.id] ?? [];
      const queueLen = state.queuedByTask[createdTask.id]?.length ?? 0;
      const t = state.tasks.find((item) => item.id === createdTask.id);
      const hasUrgent = evts.some(
        (e) => e.type === "assistant_message" && e.content.includes("CLAUDE_DONE:QUEUE_URGENT_STEER"),
      );
      const hasLater = evts.some(
        (e) => e.type === "assistant_message" && e.content.includes("CLAUDE_DONE:QUEUE_FOLLOWUP_LATER"),
      );
      return hasUrgent && hasLater && queueLen === 0 && t?.status === "completed" ? evts : undefined;
    }, "send-now interrupt + remaining queue auto-drain");

    const urgentReplyIdx = primaryEventsAfterDrain.findIndex(
      (e) => e.type === "assistant_message" && e.content.includes("CLAUDE_DONE:QUEUE_URGENT_STEER"),
    );
    const laterReplyIdx = primaryEventsAfterDrain.findIndex(
      (e) => e.type === "assistant_message" && e.content.includes("CLAUDE_DONE:QUEUE_FOLLOWUP_LATER"),
    );
    assert.ok(urgentReplyIdx >= 0 && laterReplyIdx > urgentReplyIdx);
    assert.ok(
      !primaryEventsAfterDrain.some(
        (e) => e.type === "assistant_message" && e.content.includes("CLAUDE_DONE:SLOW_INITIAL_RUN"),
      ),
      "Interrupted SLOW_INITIAL_RUN must not emit final completion output",
    );
    assert.ok(
      wsMessages.some((m) => m.type === "task_queue_updated" && m.taskId === createdTask.id),
      "WebSocket must receive real-time task_queue_updated broadcasts",
    );

    // =========================================================================
    // Stage 2: Mutate Temp Git Repo (Modified, Renamed, Untracked) -> Verify
    //          /api/workspace/git and /api/workspace/git/diff Line Stats & Diffs
    // =========================================================================
    // 1. Modified file: 1 deletion, 2 additions
    const updatedGatewaySource =
      "export const timeoutMs = 5000;\nexport const retries = 1;\nexport const enableSteer = true;\n";
    writeFileSync(join(tempRepo, "src", "gateway.ts"), updatedGatewaySource, "utf-8");

    // 2. Renamed file (+1/-1 content edit)
    await execFileAsync("git", ["mv", "src/legacy-auth.ts", "src/token-auth.ts"], {
      cwd: tempRepo,
    });
    const renamedAuthSource = "export function verifyToken(): boolean {\n  return true;\n}\n";
    writeFileSync(join(tempRepo, "src", "token-auth.ts"), renamedAuthSource, "utf-8");

    // 3. Untracked new file: 3 additions, 0 deletions
    const untrackedMetricsSource =
      "export const metricsVersion = 2;\nexport const bucketCount = 16;\nexport const enabled = true;\n";
    writeFileSync(join(tempRepo, "src", "new-metrics.ts"), untrackedMetricsSource, "utf-8");

    const gitOverviewRes = await fetch(
      `${baseUrl}/api/workspace/git?path=${encodeURIComponent(tempRepo)}`,
    );
    assert.equal(gitOverviewRes.status, 200);
    const { git: gitOverview } = (await gitOverviewRes.json()) as {
      git: {
        branch?: string;
        changedFiles: string[];
        changedFileDetails: GitChangedFile[];
      };
    };
    assert.equal(gitOverview.branch, "main");
    assert.ok(gitOverview.changedFiles.includes("src/gateway.ts"));
    assert.ok(gitOverview.changedFiles.includes("src/token-auth.ts"));
    assert.ok(gitOverview.changedFiles.includes("src/new-metrics.ts"));
    assert.ok(
      gitOverview.changedFileDetails.some(
        (f) => f.path === "src/gateway.ts" && f.status === "M",
      ),
    );
    assert.ok(
      gitOverview.changedFileDetails.some(
        (f) =>
          f.path === "src/token-auth.ts" &&
          f.oldPath === "src/legacy-auth.ts" &&
          f.status === "R",
      ),
    );
    assert.ok(
      gitOverview.changedFileDetails.some(
        (f) => f.path === "src/new-metrics.ts" && f.status === "?",
      ),
    );

    // Verify per-file line counts & unified diff content
    const fetchSingleDiff = async (relFile: string): Promise<GitFileDiffResponse> => {
      const res = await fetch(
        `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent(tempRepo)}&file=${encodeURIComponent(relFile)}`,
      );
      assert.equal(res.status, 200);
      return ((await res.json()) as { fileDiff: GitFileDiffResponse }).fileDiff;
    };

    const modifiedDiff = await fetchSingleDiff("src/gateway.ts");
    assert.equal(modifiedDiff.status, "M");
    assert.equal(modifiedDiff.isBinary, false);
    assert.equal(modifiedDiff.additions, 2);
    assert.equal(modifiedDiff.deletions, 1);
    assert.match(modifiedDiff.diff, /-export const timeoutMs = 3000;/);
    assert.match(modifiedDiff.diff, /\+export const timeoutMs = 5000;/);
    assert.match(modifiedDiff.diff, /\+export const enableSteer = true;/);

    const renamedDiff = await fetchSingleDiff("src/token-auth.ts");
    assert.equal(renamedDiff.status, "R");
    assert.equal(renamedDiff.oldPath, "src/legacy-auth.ts");
    assert.equal(renamedDiff.additions, 1);
    assert.equal(renamedDiff.deletions, 1);
    assert.match(renamedDiff.diff, /-  return false;/);
    assert.match(renamedDiff.diff, /\+  return true;/);

    const untrackedDiff = await fetchSingleDiff("src/new-metrics.ts");
    assert.equal(untrackedDiff.status, "?");
    assert.equal(untrackedDiff.additions, 3);
    assert.equal(untrackedDiff.deletions, 0);
    assert.match(untrackedDiff.diff, /\+export const metricsVersion = 2;/);
    assert.match(untrackedDiff.diff, /\+export const bucketCount = 16;/);

    // =========================================================================
    // Stage 3: Verify All 3 Cross-Agent Handoff Strategies & Fork Dirty Worktree
    // =========================================================================
    // 3.1 quick_snapshot preview (0-token instant snapshot)
    const quickSnapRes = await fetch(`${baseUrl}/api/handoff/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        taskId: createdTask.id,
        fromHarnessId: "claude-code",
        toHarnessId: "codex",
        strategy: "quick_snapshot",
        commit: false,
      }),
    });
    assert.equal(quickSnapRes.status, 200);
    const quickSnap = (await quickSnapRes.json()) as {
      strategy: string;
      packet: HandoffPacket;
      markdown: string;
      filePath?: string;
    };
    assert.equal(quickSnap.strategy, "quick_snapshot");
    assert.equal(quickSnap.filePath, undefined);
    assert.match(quickSnap.markdown, /统一采用双行号单文件 Git Diff 审阅/);
    assert.match(quickSnap.markdown, /禁止信任未经沙箱边界校验的附件 filePath/);
    assert.deepEqual(
      [...quickSnap.packet.workspaceSnapshot.changedFiles].sort(),
      ["src/gateway.ts", "src/new-metrics.ts", "src/token-auth.ts"],
    );

    // 3.2 target_digest committed transfer (100% cleaned turn history export on disk)
    const digestTransferRes = await fetch(`${baseUrl}/api/handoff/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        taskId: createdTask.id,
        fromHarnessId: "claude-code",
        toHarnessId: "codex",
        handoffMode: "transfer",
        strategy: "target_digest",
        handoffNote: "请先精读完整清洗历史再推进限流器重构",
        commit: true,
      }),
    });
    assert.equal(digestTransferRes.status, 200);
    const digestTransfer = (await digestTransferRes.json()) as {
      mode: string;
      strategy: string;
      historyFilePath?: string;
      historyTurnCount?: number;
      filePath?: string;
      markdown: string;
      targetTask: TaskWorkspace;
    };
    assert.equal(digestTransfer.mode, "transfer");
    assert.equal(digestTransfer.strategy, "target_digest");
    assert.equal(digestTransfer.targetTask.activeHarnessId, "codex");
    assert.ok(digestTransfer.filePath && existsSync(digestTransfer.filePath));
    assert.ok(digestTransfer.historyFilePath && existsSync(digestTransfer.historyFilePath));
    assert.ok((digestTransfer.historyTurnCount ?? 0) >= 2);
    assert.match(digestTransfer.markdown, /## 0\. 接棒前置必读/);

    const exportedHistoryMd = readFileSync(digestTransfer.historyFilePath!, "utf-8");
    assert.match(exportedHistoryMd, /## 轮次摘要索引/);
    assert.match(exportedHistoryMd, /QUEUE_URGENT_STEER/);
    assert.match(exportedHistoryMd, /QUEUE_FOLLOWUP_LATER/);
    assert.match(exportedHistoryMd, /CLAUDE_DONE:QUEUE_URGENT_STEER/);
    assert.match(exportedHistoryMd, /CLAUDE_DONE:QUEUE_FOLLOWUP_LATER/);

    // 3.3 source_summary + Fork with useWorktree: true (verifying dirty sync & worktree packet binding)
    const summarizeRes = await fetch(`${baseUrl}/api/handoff/summarize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        taskId: createdTask.id,
        fromHarnessId: "claude-code",
        toHarnessId: "agy",
        handoffNote: "提炼完整技术进展供新隔离分支接棒",
      }),
    });
    assert.equal(summarizeRes.status, 200);
    const summarizeData = (await summarizeRes.json()) as {
      ok: boolean;
      summaryMarkdown?: string;
    };
    assert.equal(summarizeData.ok, true);
    assert.match(summarizeData.summaryMarkdown ?? "", /当前阶段与已完成进展/);

    const forkWorktreeRes = await fetch(`${baseUrl}/api/handoff/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        taskId: createdTask.id,
        fromHarnessId: "codex",
        toHarnessId: "agy",
        handoffMode: "fork",
        strategy: "source_summary",
        sourceSummaryMarkdown: summarizeData.summaryMarkdown,
        useWorktree: true,
        commit: true,
        autoRun: true,
      }),
    });
    assert.equal(forkWorktreeRes.status, 200);
    const forkWorktree = (await forkWorktreeRes.json()) as {
      mode: string;
      strategy: string;
      packet: HandoffPacket;
      markdown: string;
      targetTask: TaskWorkspace;
    };
    assert.equal(forkWorktree.mode, "fork");
    assert.equal(forkWorktree.strategy, "source_summary");
    assert.notEqual(forkWorktree.targetTask.id, createdTask.id);
    assert.equal(forkWorktree.targetTask.activeHarnessId, "agy");
    assert.ok(forkWorktree.targetTask.worktreePath && existsSync(forkWorktree.targetTask.worktreePath));
    assert.ok(forkWorktree.targetTask.branch?.startsWith("hando/"));

    // Packet MUST point directly to the newly created Fork Worktree & branch
    const forkedWtDir = forkWorktree.targetTask.worktreePath!;
    assert.equal(forkWorktree.packet.workspaceSnapshot.worktreePath, forkedWtDir);
    assert.equal(forkWorktree.packet.workspaceSnapshot.branch, forkWorktree.targetTask.branch);
    assert.ok(forkWorktree.markdown.includes(forkedWtDir));
    assert.match(forkWorktree.markdown, /### 原 Agent 深度交接总结/);

    // New Fork Worktree MUST inherit uncommitted modified, renamed, and untracked files!
    assert.equal(readFileSync(join(forkedWtDir, "src", "gateway.ts"), "utf-8"), updatedGatewaySource);
    assert.equal(readFileSync(join(forkedWtDir, "src", "token-auth.ts"), "utf-8"), renamedAuthSource);
    assert.equal(existsSync(join(forkedWtDir, "src", "legacy-auth.ts")), false);
    assert.equal(
      readFileSync(join(forkedWtDir, "src", "new-metrics.ts"), "utf-8"),
      untrackedMetricsSource,
    );

    // Wait for auto-run on forked Agy task to complete inside the new worktree
    await waitForCondition(async () => {
      const state = (await (await fetch(`${baseUrl}/api/tasks`)).json()) as {
        eventsByTask: Record<string, UnifiedEvent[]>;
      };
      const evts = state.eventsByTask[forkWorktree.targetTask.id] ?? [];
      return evts.some(
        (e) => e.type === "assistant_message" && e.content.includes("AGY_DONE:FORK_WORKTREE"),
      )
        ? true
        : undefined;
    }, "forked Agy auto-run completion");

    // =========================================================================
    // Stage 4: Create fork-compare Arena -> Verify Matched Target Harness Packets
    //          -> pick-winner (cleanupLoserWorktree: true) Persistence & Cleanup
    // =========================================================================
    const forkCompareRes = await fetch(`${baseUrl}/api/fork-compare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sourceTaskId: createdTask.id,
        repoPath: tempRepo,
        prompt: "对比滑动窗口与令牌桶限流方案",
        harnessA: "claude-code",
        harnessB: "codex",
        useWorktrees: true,
        autoRun: true,
      }),
    });
    assert.equal(forkCompareRes.status, 201);
    const { group, leftTask, rightTask } = (await forkCompareRes.json()) as {
      group: ForkCompareGroup;
      leftTask: TaskWorkspace;
      rightTask: TaskWorkspace;
    };
    assert.equal(leftTask.activeHarnessId, "claude-code");
    assert.equal(rightTask.activeHarnessId, "codex");
    assert.ok(leftTask.worktreePath && existsSync(leftTask.worktreePath));
    assert.ok(rightTask.worktreePath && existsSync(rightTask.worktreePath));
    assert.notEqual(leftTask.worktreePath, rightTask.worktreePath);

    const loserWorktreeDir = rightTask.worktreePath!;
    const loserBranchName = rightTask.branch!;

    // Wait for both arena branches to finish running
    const arenaEvents = await waitForCondition(async () => {
      const state = (await (await fetch(`${baseUrl}/api/tasks`)).json()) as {
        eventsByTask: Record<string, UnifiedEvent[]>;
      };
      const lEvts = state.eventsByTask[leftTask.id] ?? [];
      const rEvts = state.eventsByTask[rightTask.id] ?? [];
      const leftDone = lEvts.some(
        (e) => e.type === "assistant_message" && e.content.includes("CLAUDE_DONE:FORK_COMPARE_LEFT"),
      );
      const rightDone = rEvts.some(
        (e) => e.type === "assistant_message" && e.content.includes("CODEX_DONE:FORK_COMPARE_RIGHT"),
      );
      return leftDone && rightDone ? { lEvts, rEvts } : undefined;
    }, "fork-compare left & right branch completion");

    const leftHandoffMsg = arenaEvents.lEvts.find(
      (e): e is Extract<UnifiedEvent, { type: "user_message" }> =>
        e.type === "user_message" && e.isHandoffPayload === true,
    );
    const rightHandoffMsg = arenaEvents.rEvts.find(
      (e): e is Extract<UnifiedEvent, { type: "user_message" }> =>
        e.type === "user_message" && e.isHandoffPayload === true,
    );
    assert.ok(leftHandoffMsg, "Left branch must receive a handoff payload prompt");
    assert.ok(rightHandoffMsg, "Right branch must receive a handoff payload prompt");
    assert.match(leftHandoffMsg.content, /- \*\*接收 Harness\*\*: `claude-code`/);
    assert.ok(leftHandoffMsg.content.includes(leftTask.worktreePath!));
    assert.match(rightHandoffMsg.content, /- \*\*接收 Harness\*\*: `codex`/);
    assert.ok(rightHandoffMsg.content.includes(loserWorktreeDir));

    // Pick leftTask as winner and clean up loser's temporary worktree
    const pickWinnerRes = await fetch(`${baseUrl}/api/fork-compare/${group.id}/pick-winner`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        winnerTaskId: leftTask.id,
        cleanupLoserWorktree: true,
      }),
    });
    assert.equal(pickWinnerRes.status, 200);
    const pickWinnerData = (await pickWinnerRes.json()) as {
      group: ForkCompareGroup;
      winnerTask: TaskWorkspace;
    };
    assert.equal(pickWinnerData.group.winnerTaskId, leftTask.id);
    assert.equal(pickWinnerData.winnerTask.id, leftTask.id);

    // Winner worktree stays intact; loser physical worktree & temporary Git branch are removed
    assert.equal(existsSync(leftTask.worktreePath!), true);
    assert.equal(existsSync(loserWorktreeDir), false);
    const { stdout: loserBranchOut } = await execFileAsync(
      "git",
      ["branch", "--list", loserBranchName],
      { cwd: tempRepo },
    );
    assert.equal(loserBranchOut.trim(), "");

    // =========================================================================
    // Stage 5: Create Custom /slash Template -> WS prompt_templates_updated
    //          -> Export Session Archive (Markdown & JSON) Completeness Check
    // =========================================================================
    const templateWsPromise = new Promise<PromptTemplate[]>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for WS prompt_templates_updated")),
        5000,
      );
      const onMsg = (raw: Buffer) => {
        const parsed = JSON.parse(raw.toString("utf-8")) as WsServerMessage;
        if (
          parsed.type === "prompt_templates_updated" &&
          parsed.templates.some((t) => t.slash === "gate-audit")
        ) {
          clearTimeout(timer);
          ws.off("message", onMsg);
          resolve(parsed.templates);
        }
      };
      ws.on("message", onMsg);
    });

    const createTplRes = await fetch(`${baseUrl}/api/prompt-templates`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slash: "/gate-audit",
        title: "网关压测上线门禁核查",
        titleEn: "Gateway Release Audit",
        description: "检查限流边界、路径安全与回归测试覆盖",
        content: "请逐项核查限流器实现、附件沙箱边界与全链路回归测试。",
        contentEn: "Audit rate-limiter edge cases, attachment sandbox bounds, and E2E tests.",
        category: "review",
      }),
    });
    assert.equal(createTplRes.status, 201);
    const createdTpl = (await createTplRes.json()) as {
      template: PromptTemplate;
      templates: PromptTemplate[];
    };
    assert.equal(createdTpl.template.slash, "gate-audit");
    assert.equal(createdTpl.template.isBuiltin, false);

    const broadcastedTemplates = await templateWsPromise;
    assert.ok(broadcastedTemplates.some((t) => t.slash === "gate-audit" && !t.isBuiltin));
    assert.equal(existsSync(join(tempDataDir, "prompt-templates.json")), true);

    // Export winner task (leftTask) in Markdown & JSON formats and verify archive completeness
    const mdExportRes = await fetch(`${baseUrl}/api/tasks/${leftTask.id}/export?format=markdown`);
    assert.equal(mdExportRes.status, 200);
    assert.match(mdExportRes.headers.get("content-type") ?? "", /text\/markdown/);
    assert.equal(
      mdExportRes.headers.get("content-disposition"),
      `attachment; filename="hando-${leftTask.id}.md"`,
    );
    const mdArchive = await mdExportRes.text();
    assert.match(mdArchive, /对比滑动窗口与令牌桶限流方案/);
    assert.match(mdArchive, /已采纳胜出方案/);
    assert.match(mdArchive, /## 已确认决策/);
    assert.match(mdArchive, /统一采用双行号单文件 Git Diff 审阅/);
    assert.match(mdArchive, /## 已排除路线 \/ 避坑记录/);
    assert.match(mdArchive, /禁止信任未经沙箱边界校验的附件 filePath/);
    assert.match(mdArchive, /## 最新步骤清单/);
    assert.match(mdArchive, /工具调用（共 1 次：Read）/);
    assert.match(mdArchive, /<summary>思考过程<\/summary>/);
    assert.match(mdArchive, /CLAUDE_DONE:FORK_COMPARE_LEFT/);

    const jsonExportRes = await fetch(`${baseUrl}/api/tasks/${leftTask.id}/export?format=json`);
    assert.equal(jsonExportRes.status, 200);
    assert.match(jsonExportRes.headers.get("content-type") ?? "", /application\/json/);
    assert.equal(
      jsonExportRes.headers.get("content-disposition"),
      `attachment; filename="hando-${leftTask.id}.json"`,
    );
    const jsonArchive = (await jsonExportRes.json()) as {
      exportedAt: string;
      task: TaskWorkspace;
      events: UnifiedEvent[];
      forkGroup: ForkCompareGroup | null;
    };
    assert.ok(Date.parse(jsonArchive.exportedAt) > 0);
    assert.equal(jsonArchive.task.id, leftTask.id);
    assert.deepEqual(jsonArchive.task.decisions, decisions);
    assert.deepEqual(jsonArchive.task.deadEnds, deadEnds);
    assert.equal(jsonArchive.forkGroup?.id, group.id);
    assert.equal(jsonArchive.forkGroup?.winnerTaskId, leftTask.id);
    assert.ok(
      jsonArchive.events.some(
        (e) => e.type === "assistant_message" && e.content.includes("CLAUDE_DONE:FORK_COMPARE_LEFT"),
      ),
    );

    // Gracefully shut down daemon and verify disk state persistence in isolated tempDataDir
    ws.close();
    await shutdown();
    daemonClosed = true;

    const reloadedStore = new StateStore(tempRepo, tempDataDir);
    const persistedGroup = reloadedStore.getForkGroup(group.id);
    assert.equal(persistedGroup?.winnerTaskId, leftTask.id);
    assert.equal(reloadedStore.getTask(rightTask.id)?.worktreePath, undefined);
    assert.ok(
      reloadedStore.getPromptTemplates().some((t) => t.slash === "gate-audit" && !t.isBuiltin),
    );
  } finally {
    ws.close();
    if (!daemonClosed) {
      await shutdown();
    }
    rmSync(tempRepo, { recursive: true, force: true });
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});
