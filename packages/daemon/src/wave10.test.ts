import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import type { TaskWorkspace, UnifiedEvent } from "@hando/protocol";
import { createDaemonServer } from "./server.js";
import { StateStore } from "./store.js";
import {
  cleanSnippetText,
  clearTaskSearchCaches,
  getExternalSessionSearchCacheSize,
  searchTasks,
  type TaskSearchResponse,
  type TaskSearchResultItem,
} from "./task-search.js";

function assertValidHighlight(item: TaskSearchResultItem, expectedTokensLower: string[]): void {
  assert.ok(!item.snippet.includes("\n"), `Snippet must be single-line: ${JSON.stringify(item.snippet)}`);
  assert.ok(!item.snippet.includes("\r"), `Snippet must not contain CR: ${JSON.stringify(item.snippet)}`);
  assert.ok(
    item.snippet.length <= 130,
    `Expected centered ~120-char snippet (<=130 with ellipsis), got ${item.snippet.length}: ${item.snippet}`,
  );
  assert.ok(
    Number.isInteger(item.matchIndex) && item.matchIndex >= 0,
    `Invalid matchIndex ${item.matchIndex} on ${JSON.stringify(item)}`,
  );
  assert.ok(
    Number.isInteger(item.matchLength) && item.matchLength > 0,
    `Invalid matchLength ${item.matchLength} on ${JSON.stringify(item)}`,
  );
  assert.ok(
    item.matchIndex + item.matchLength <= item.snippet.length,
    `Highlight out of bounds (${item.matchIndex} + ${item.matchLength} > ${item.snippet.length}) on ${JSON.stringify(item)}`,
  );

  const highlighted = item.snippet
    .slice(item.matchIndex, item.matchIndex + item.matchLength)
    .toLowerCase();
  const fullPhrase = expectedTokensLower.join(" ");
  assert.ok(
    highlighted === fullPhrase || expectedTokensLower.includes(highlighted),
    `Expected highlighted slice "${highlighted}" to match phrase "${fullPhrase}" or one of ${JSON.stringify(expectedTokensLower)} in snippet "${item.snippet}"`,
  );
}

test("Wave 10.1: GET /api/tasks/search empty/1-char query contract, limit clamping, multi-token case-insensitive search across all matchKinds, subagents, and unhydrated external sessions", async () => {
  clearTaskSearchCaches();
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave10-search-"));
  const dataDir = join(tempRoot, "data");
  const agyBrainDir = join(tempRoot, "agy-brain");
  const codexRoot = join(tempRoot, "codex-sessions", "2026", "12", "30");
  mkdirSync(agyBrainDir, { recursive: true });
  mkdirSync(codexRoot, { recursive: true });

  const prevAgyEnv = process.env.HANDO_AGY_BRAIN_DIRS;
  const prevCodexEnv = process.env.HANDO_CODEX_SESSIONS_DIR;
  process.env.HANDO_AGY_BRAIN_DIRS = agyBrainDir;
  process.env.HANDO_CODEX_SESSIONS_DIR = join(tempRoot, "codex-sessions");

  try {
    // 1. Seed an Antigravity parent + child subagent transcript on disk
    const parentCid = "w10-agy-parent";
    const childCid = "w10-agy-subagent-db";
    const parentLogsDir = join(agyBrainDir, parentCid, ".system_generated", "logs");
    const childLogsDir = join(agyBrainDir, childCid, ".system_generated", "logs");
    mkdirSync(parentLogsDir, { recursive: true });
    mkdirSync(childLogsDir, { recursive: true });
    const parentTranscriptPath = join(parentLogsDir, "transcript.jsonl");
    const childTranscriptPath = join(childLogsDir, "transcript.jsonl");

    writeFileSync(
      parentTranscriptPath,
      [
        JSON.stringify({
          step_index: 0,
          type: "USER_INPUT",
          created_at: "2026-12-30T04:00:00.000Z",
          content: "Audit Postgres partitioning schema",
        }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-30T04:00:02.000Z",
          tool_calls: [
            {
              name: "invoke_subagent",
              args: {
                Role: "Partition Index Specialist",
                TypeName: "research",
                Prompt: "Verify BRIN index selectivity on telemetry_events table",
              },
            },
          ],
        }),
        JSON.stringify({
          step_index: 2,
          type: "GENERIC",
          created_at: "2026-12-30T04:00:03.000Z",
          content: `Created the following subagent:\n{"conversationId":"${childCid}","logAbsoluteUri":"${pathToFileURL(childTranscriptPath).href}"}`,
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    writeFileSync(
      childTranscriptPath,
      [
        JSON.stringify({
          step_index: 0,
          type: "USER_INPUT",
          created_at: "2026-12-30T04:00:03.000Z",
          content: "Verify BRIN index selectivity on telemetry_events table",
        }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: "2026-12-30T04:00:10.000Z",
          model: "gemini-4-neon",
          content: "BRIN index cuts partition storage by 94% with zero lock contention.",
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    // 2. Seed an UNHYDRATED external Codex session on disk (0 persisted events in StateStore!)
    const unhydratedCodexPath = join(codexRoot, "rollout-unhydrated-w10.jsonl");
    writeFileSync(
      unhydratedCodexPath,
      [
        JSON.stringify({
          timestamp: "2026-12-30T04:15:00.000Z",
          type: "session_meta",
          payload: {
            id: "cx_unhydrated_w10",
            session_id: "cx_unhydrated_w10",
            cwd: "/workspace/payments-gateway",
          },
        }),
        JSON.stringify({
          timestamp: "2026-12-30T04:15:01.000Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [
              {
                type: "input_text",
                text: "Investigate Stripe webhook idempotency replay failure",
              },
            ],
          },
        }),
        JSON.stringify({
          timestamp: "2026-12-30T04:15:05.000Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: "Idempotency key collision occurred when Redis TTL expired mid-retry.",
              },
            ],
          },
        }),
      ].join("\n") + "\n",
      "utf-8",
    );

    const store = new StateStore(tempRoot, dataDir);

    // Task A: Rich persisted session covering user_message, assistant_message, thinking, tool_call, handoff, decision, dead_end, error, and subagent
    const taskAlpha: TaskWorkspace = {
      id: "task_w10_alpha",
      title: "OAuth2 Token Rotation & Partition Audit",
      repoPath: "/workspace/auth-core",
      branch: "feat/oauth-rotation",
      activeHarnessId: "agy",
      pinned: true,
      importedFrom: {
        harnessId: "agy",
        externalId: parentCid,
        sourcePath: parentTranscriptPath,
        importedAt: "2026-12-30T04:00:00.000Z",
      },
      decisions: [
        "Use asymmetric Ed25519 JWK rotation with 15-minute overlap window",
      ],
      deadEnds: [
        "Avoid symmetric HS256 shared secret across edge workers due to revocation lag",
      ],
      status: "idle",
      createdAt: "2026-12-30T04:00:00.000Z",
      updatedAt: "2026-12-30T05:00:00.000Z",
    };

    const longMarkdownAnswer = [
      "### Rotation Summary",
      "",
      `${"Background context on token lifecycle management and zero-downtime key rollout. ".repeat(3)}`,
      "We implemented **`RefreshTokenRotator`** inside `packages/auth/rotator.ts` using atomic CAS semantics.",
      `${"Subsequent verification confirmed sub-millisecond cache lookups under peak load. ".repeat(3)}`,
    ].join("\n");

    const alphaEvents: UnifiedEvent[] = [
      {
        id: "evt_alpha_user_1",
        taskId: taskAlpha.id,
        harnessId: "agy",
        timestamp: "2026-12-30T04:01:00.000Z",
        type: "user_message",
        content: "Design zero-downtime OAuth2 refresh token family grace period",
      },
      {
        id: "evt_alpha_tool_1",
        taskId: taskAlpha.id,
        harnessId: "agy",
        timestamp: "2026-12-30T04:02:00.000Z",
        type: "tool_call",
        toolName: "run_command",
        inputSummary: "CommandLine: pnpm --filter @auth/core test --grep kaleidoscope_vector",
      },
      {
        id: "evt_alpha_asst_1",
        taskId: taskAlpha.id,
        harnessId: "agy",
        timestamp: "2026-12-30T04:03:00.000Z",
        type: "assistant_message",
        content: longMarkdownAnswer,
        thinking:
          "Evaluating clock-skew tolerance across multi-region quorum replicas with monotonic hybrid logical clocks.",
        model: "gemini-4-neon",
      },
      {
        id: "evt_alpha_handoff_1",
        taskId: taskAlpha.id,
        harnessId: "codex",
        timestamp: "2026-12-30T04:04:00.000Z",
        type: "handoff_created",
        packetId: "ho_w10_pkt1",
        mode: "transfer",
        fromHarnessId: "agy",
        toHarnessId: "codex",
        markdown:
          "# Cross-Agent Handoff Packet\n\n**Progress Summary**: Completed JWKS endpoint caching.\n\n### Open Items & Next Steps\n- Wire Envoy ext_authz gRPC circuit breaker thresholds",
      },
      {
        id: "evt_alpha_err_1",
        taskId: taskAlpha.id,
        harnessId: "codex",
        timestamp: "2026-12-30T04:05:00.000Z",
        type: "system_notice",
        level: "error",
        message: "Upstream Envoy control-plane returned ECONNRESET on xDS stream",
      },
    ];
    store.addTask(taskAlpha, alphaEvents);

    // Task B: Unhydrated imported Codex session with ZERO persisted events in store!
    const taskUnhydrated: TaskWorkspace = {
      id: "task_w10_unhydrated",
      title: "Payments Webhook Investigation",
      repoPath: "/workspace/payments-gateway",
      branch: "fix/stripe-replay",
      activeHarnessId: "codex",
      importedFrom: {
        harnessId: "codex",
        externalId: "cx_unhydrated_w10",
        sourcePath: unhydratedCodexPath,
        importedAt: "2026-12-30T04:16:00.000Z",
      },
      decisions: [],
      deadEnds: [],
      status: "idle",
      createdAt: "2026-12-30T04:15:00.000Z",
      updatedAt: "2026-12-30T04:16:00.000Z",
    };
    store.addTask(taskUnhydrated, []);
    assert.equal(store.getEvents(taskUnhydrated.id).length, 0);

    // Task C: Empty brand-new workspace task (0 events) to test title/repoPath/branch search
    const taskMetaOnly: TaskWorkspace = {
      id: "task_w10_meta",
      title: "GraphQL Federation Gateway Migration",
      repoPath: "/workspace/apollo-supergraph",
      branch: "feat/subgraph-subscriptions",
      activeHarnessId: "claude-code",
      decisions: [],
      deadEnds: [],
      status: "idle",
      createdAt: "2026-12-30T04:20:00.000Z",
      updatedAt: "2026-12-30T04:20:00.000Z",
    };
    store.addTask(taskMetaOnly, []);
    store.flushSync();

    const { server, shutdown } = createDaemonServer({
      workspaceRoot: tempRoot,
      dataDir,
      cdpPort: 9935,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    const querySearch = async (params: string): Promise<TaskSearchResponse> => {
      const res = await fetch(`${baseUrl}/api/tasks/search${params}`);
      assert.equal(res.status, 200);
      return (await res.json()) as TaskSearchResponse;
    };

    try {
      // 1. Empty and 1-char queries return { query, results: [] } with 200 OK
      const emptyRes = await querySearch("");
      assert.deepEqual(emptyRes, { query: "", results: [] });

      const spacesRes = await querySearch("?q=%20%20%20");
      assert.deepEqual(spacesRes, { query: "", results: [] });

      const oneCharRes = await querySearch("?q=%20x%20");
      assert.deepEqual(oneCharRes, { query: "x", results: [] });

      // 2. user_message match (multi-token case-insensitive)
      const userRes = await querySearch("?q=GRACE%20family%20oauth2");
      assert.ok(userRes.results.length >= 1);
      assert.equal(userRes.results[0].taskId, taskAlpha.id);
      assert.equal(userRes.results[0].matchKind, "user_message");
      assert.equal(userRes.results[0].eventId, "evt_alpha_user_1");
      assert.equal(userRes.results[0].pinned, true);
      assertValidHighlight(userRes.results[0], ["grace", "family", "oauth2"]);

      // 3. assistant_message match with long markdown cleanup & centered ~120-char snippet
      const asstRes = await querySearch("?q=RefreshTokenRotator%20atomic");
      assert.ok(asstRes.results.length >= 1);
      const asstHit = asstRes.results.find((r) => r.matchKind === "assistant_message");
      assert.ok(asstHit);
      assert.equal(asstHit.eventId, "evt_alpha_asst_1");
      assert.ok(!asstHit.snippet.includes("**"), `Markdown bold should be stripped: ${asstHit.snippet}`);
      assert.ok(!asstHit.snippet.includes("`"), `Inline code backticks should be stripped: ${asstHit.snippet}`);
      assert.ok(asstHit.snippet.startsWith("…") && asstHit.snippet.endsWith("…"));
      assertValidHighlight(asstHit, ["refreshtokenrotator", "atomic"]);

      // 4. thinking match
      const thinkingRes = await querySearch("?q=hybrid%20logical%20clocks");
      const thinkingHit = thinkingRes.results.find((r) => r.matchKind === "thinking");
      assert.ok(thinkingHit);
      assert.equal(thinkingHit.eventId, "evt_alpha_asst_1");
      assertValidHighlight(thinkingHit, ["hybrid", "logical", "clocks"]);

      // 5. tool_call match
      const toolRes = await querySearch("?q=kaleidoscope_vector%20pnpm");
      const toolHit = toolRes.results.find((r) => r.matchKind === "tool_call");
      assert.ok(toolHit);
      assert.equal(toolHit.eventId, "evt_alpha_tool_1");
      assertValidHighlight(toolHit, ["kaleidoscope_vector", "pnpm"]);

      // 6. decision match
      const decisionRes = await querySearch("?q=ed25519%20overlap");
      const decisionHit = decisionRes.results.find((r) => r.matchKind === "decision");
      assert.ok(decisionHit);
      assert.equal(decisionHit.taskId, taskAlpha.id);
      assert.equal(decisionHit.eventId, undefined);
      assertValidHighlight(decisionHit, ["ed25519", "overlap"]);

      // 7. dead_end match
      const deadEndRes = await querySearch("?q=hs256%20revocation%20lag");
      const deadEndHit = deadEndRes.results.find((r) => r.matchKind === "dead_end");
      assert.ok(deadEndHit);
      assert.equal(deadEndHit.taskId, taskAlpha.id);
      assertValidHighlight(deadEndHit, ["hs256", "revocation", "lag"]);

      // 8. handoff match
      const handoffRes = await querySearch("?q=ext_authz%20circuit%20breaker");
      const handoffHit = handoffRes.results.find((r) => r.matchKind === "handoff");
      assert.ok(handoffHit);
      assert.equal(handoffHit.eventId, "evt_alpha_handoff_1");
      assertValidHighlight(handoffHit, ["ext_authz", "circuit", "breaker"]);

      // 9. error match
      const errorRes = await querySearch("?q=econnreset%20xds");
      const errorHit = errorRes.results.find((r) => r.matchKind === "error");
      assert.ok(errorHit);
      assert.equal(errorHit.eventId, "evt_alpha_err_1");
      assertValidHighlight(errorHit, ["econnreset", "xds"]);

      // 10. subagent match (searching role, subagentType/typeName, prompt, result/currentActivity)
      const subRes = await querySearch("?q=Partition%20Specialist%20BRIN%20contention");
      const subHit = subRes.results.find((r) => r.matchKind === "subagent");
      assert.ok(subHit, `Expected subagent match, got ${JSON.stringify(subRes.results)}`);
      assert.equal(subHit.taskId, taskAlpha.id);
      assert.equal(subHit.subagentId, childCid);
      assertValidHighlight(subHit, ["partition", "specialist", "brin", "contention"]);

      // 11. Unhydrated imported external session match (0 persisted events in store!)
      const unhydratedRes = await querySearch("?q=Stripe%20idempotency%20Redis%20TTL");
      // Wait: "Stripe" is in user_message (and branch "fix/stripe-replay"!), "idempotency" in both, "Redis TTL" in assistant_message!
      // Cross-context multi-token matching (branch "fix/stripe-replay" + assistant_message) matches assistant_message!
      assert.ok(unhydratedRes.results.length >= 1);
      const unhydratedHit = unhydratedRes.results.find((r) => r.taskId === taskUnhydrated.id);
      assert.ok(unhydratedHit);
      assert.equal(unhydratedHit.harnessId, "codex");
      assert.equal(unhydratedHit.matchKind, "assistant_message");
      assertValidHighlight(unhydratedHit, ["stripe", "idempotency", "redis", "ttl"]);

      // Appending a new turn to the unhydrated external transcript invalidates (sourcePath, mtimeMs, size) cache immediately
      appendFileSync(
        unhydratedCodexPath,
        `${JSON.stringify({
          timestamp: "2026-12-30T04:18:00.000Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "assistant",
            content: [
              {
                type: "output_text",
                text: "Deployed Lua script lock_guard_v2 to eliminate webhook replay window.",
              },
            ],
          },
        })}\n`,
        "utf-8",
      );
      const refreshedUnhydrated = await querySearch("?q=lock_guard_v2");
      assert.equal(refreshedUnhydrated.results.length, 1);
      assert.equal(refreshedUnhydrated.results[0].taskId, taskUnhydrated.id);
      assertValidHighlight(refreshedUnhydrated.results[0], ["lock_guard_v2"]);

      // 12. Task metadata search (title / branch / repoPath) on 0-event task
      const metaRes = await querySearch("?q=apollo-supergraph%20subgraph-subscriptions");
      assert.equal(metaRes.results.length, 1);
      assert.equal(metaRes.results[0].taskId, taskMetaOnly.id);
      assert.equal(metaRes.results[0].branch, "feat/subgraph-subscriptions");
      assertValidHighlight(metaRes.results[0], ["apollo-supergraph", "subgraph-subscriptions"]);
    } finally {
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

test("Wave 10.2: Per-task cap (max 2 results per taskId preferring distinct eventId/matchKind), ranking order, limit clamping, 64-entry LRU cap, and <50ms warm search speed", async () => {
  clearTaskSearchCaches();
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave10-perf-"));
  const dataDir = join(tempRoot, "data");
  const externalDir = join(tempRoot, "external-codex");
  mkdirSync(externalDir, { recursive: true });

  try {
    const store = new StateStore(tempRoot, dataDir);

    // 1. Verbose task with 12 matching events across different matchKinds for keyword "quasar_nexus"
    const verboseTask: TaskWorkspace = {
      id: "task_w10_verbose",
      title: "Verbose Session",
      repoPath: "/workspace/verbose",
      branch: "main",
      activeHarnessId: "claude-code",
      decisions: ["Confirmed quasar_nexus protocol framing v2"],
      deadEnds: ["Dropped quasar_nexus polling fallback"],
      status: "idle",
      createdAt: "2026-12-30T03:00:00.000Z",
      updatedAt: "2026-12-30T03:10:00.000Z",
    };

    const verboseEvents: UnifiedEvent[] = [];
    for (let i = 0; i < 10; i++) {
      verboseEvents.push({
        id: `evt_verbose_${i}`,
        taskId: verboseTask.id,
        harnessId: "claude-code",
        timestamp: `2026-12-30T03:0${i}:00.000Z`,
        type: i % 2 === 0 ? "user_message" : "assistant_message",
        content: `Turn ${i} discussing quasar_nexus streaming backpressure metrics`,
      });
    }
    store.addTask(verboseTask, verboseEvents);

    // 2. Diverse sibling sessions that ALSO match "quasar_nexus" and must NOT be crowded out!
    for (let s = 1; s <= 5; s++) {
      const sibling: TaskWorkspace = {
        id: `task_w10_sibling_${s}`,
        title: `Sibling Service ${s}`,
        repoPath: `/workspace/service-${s}`,
        branch: "main",
        activeHarnessId: "codex",
        pinned: s === 3,
        decisions: [],
        deadEnds: [],
        status: "idle",
        createdAt: `2026-12-30T04:0${s}:00.000Z`,
        updatedAt: `2026-12-30T04:0${s}:00.000Z`,
      };
      store.addTask(sibling, [
        {
          id: `evt_sib_${s}`,
          taskId: sibling.id,
          harnessId: "codex",
          timestamp: `2026-12-30T04:0${s}:00.000Z`,
          type: "assistant_message",
          content:
            s === 2
              ? "Exact phrase match: quasar_nexus backpressure controller stabilized latency."
              : `Scattered match: quasar_nexus telemetry for node ${s} stabilized under backpressure.`,
        },
      ]);
    }

    // 3. Seed 72 unhydrated external Codex transcripts to verify bounded 64-entry LRU cache eviction
    //    AND populate realistic multi-session workload for the <50ms warm search benchmark!
    for (let k = 0; k < 72; k++) {
      const rolloutPath = join(externalDir, `rollout-lru-${k}.jsonl`);
      writeFileSync(
        rolloutPath,
        [
          JSON.stringify({
            timestamp: "2026-12-30T02:00:00.000Z",
            type: "session_meta",
            payload: { id: `cx_lru_${k}`, session_id: `cx_lru_${k}`, cwd: tempRoot },
          }),
          JSON.stringify({
            timestamp: "2026-12-30T02:00:01.000Z",
            type: "response_item",
            payload: {
              type: "message",
              role: "user",
              content: [
                {
                  type: "input_text",
                  text: `Benchmark session ${k} inspecting hyperion_shard_${k} latency`,
                },
              ],
            },
          }),
        ].join("\n") + "\n",
        "utf-8",
      );

      store.addTask(
        {
          id: `task_w10_lru_${k}`,
          title: `Unhydrated LRU Session ${k}`,
          repoPath: tempRoot,
          branch: "main",
          activeHarnessId: "codex",
          importedFrom: {
            harnessId: "codex",
            externalId: `cx_lru_${k}`,
            sourcePath: rolloutPath,
            importedAt: "2026-12-30T02:00:02.000Z",
          },
          decisions: [],
          deadEnds: [],
          status: "idle",
          createdAt: "2026-12-30T02:00:00.000Z",
          updatedAt: "2026-12-30T02:00:02.000Z",
        },
        [],
      );
    }

    store.flushSync();

    // Cold scan populates first 64 unhydrated sessions; adding 8 newer unhydrated tasks evicts oldest and caps strictly at 64
    const firstLruScan = searchTasks(store, { query: "hyperion_shard_71" });
    assert.equal(firstLruScan.results.length, 1);
    assert.equal(firstLruScan.results[0].taskId, "task_w10_lru_71");
    assert.equal(getExternalSessionSearchCacheSize(), 64);

    for (let k = 72; k < 80; k++) {
      const rolloutPath = join(externalDir, `rollout-lru-${k}.jsonl`);
      writeFileSync(
        rolloutPath,
        [
          JSON.stringify({
            timestamp: "2026-12-30T02:05:00.000Z",
            type: "session_meta",
            payload: { id: `cx_lru_${k}`, session_id: `cx_lru_${k}`, cwd: tempRoot },
          }),
          JSON.stringify({
            timestamp: "2026-12-30T02:05:01.000Z",
            type: "response_item",
            payload: {
              type: "message",
              role: "user",
              content: [
                {
                  type: "input_text",
                  text: `Benchmark session ${k} inspecting hyperion_shard_${k} latency`,
                },
              ],
            },
          }),
        ].join("\n") + "\n",
        "utf-8",
      );
      store.addTask(
        {
          id: `task_w10_lru_${k}`,
          title: `Unhydrated LRU Session ${k}`,
          repoPath: tempRoot,
          branch: "main",
          activeHarnessId: "codex",
          importedFrom: {
            harnessId: "codex",
            externalId: `cx_lru_${k}`,
            sourcePath: rolloutPath,
            importedAt: "2026-12-30T02:05:02.000Z",
          },
          decisions: [],
          deadEnds: [],
          status: "idle",
          createdAt: "2026-12-30T02:05:00.000Z",
          updatedAt: "2026-12-30T02:05:02.000Z",
        },
        [],
      );
    }
    store.flushSync();

    const evictedLruScan = searchTasks(store, { query: "hyperion_shard_79" });
    assert.equal(evictedLruScan.results.length, 1);
    assert.equal(evictedLruScan.results[0].taskId, "task_w10_lru_79");
    assert.equal(
      getExternalSessionSearchCacheSize(),
      64,
      `Expected external session LRU cache to cap at 64 entries after eviction, got ${getExternalSessionSearchCacheSize()}`,
    );

    const { server, shutdown } = createDaemonServer({
      workspaceRoot: tempRoot,
      dataDir,
      cdpPort: 9936,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // Verify per-task cap (max 2 results per taskId) and ranking (exact phrase > multi-token; pinned boost)
      const res = await fetch(
        `${baseUrl}/api/tasks/search?q=${encodeURIComponent("quasar_nexus backpressure")}&limit=15`,
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as TaskSearchResponse;

      const countsByTask = new Map<string, TaskSearchResultItem[]>();
      for (const item of body.results) {
        assertValidHighlight(item, ["quasar_nexus", "backpressure"]);
        const arr = countsByTask.get(item.taskId) ?? [];
        arr.push(item);
        countsByTask.set(item.taskId, arr);
      }

      // Verbose task had 10 matching events, must be capped to at most 2 results with distinct eventId & matchKind!
      const verboseHits = countsByTask.get(verboseTask.id) ?? [];
      assert.equal(verboseHits.length, 2);
      assert.notEqual(verboseHits[0].eventId, verboseHits[1].eventId);
      assert.notEqual(verboseHits[0].matchKind, verboseHits[1].matchKind);

      // All 5 sibling tasks must surface without being crowded out
      for (let s = 1; s <= 5; s++) {
        assert.equal((countsByTask.get(`task_w10_sibling_${s}`) ?? []).length, 1);
      }

      // Exact phrase match ("quasar_nexus backpressure" in sibling_2) must outrank scattered multi-token matches!
      assert.equal(body.results[0].taskId, "task_w10_sibling_2");
      assert.equal(
        body.results[0].snippet
          .slice(body.results[0].matchIndex, body.results[0].matchIndex + body.results[0].matchLength)
          .toLowerCase(),
        "quasar_nexus backpressure",
      );

      // Among scattered multi-token siblings, pinned sibling_3 must outrank unpinned siblings!
      const siblingOrder = body.results
        .filter((r) => r.taskId.startsWith("task_w10_sibling_") && r.taskId !== "task_w10_sibling_2")
        .map((r) => r.taskId);
      assert.equal(siblingOrder[0], "task_w10_sibling_3");

      // Limit clamping: limit=0 -> 1, limit=999 -> capped at <= 40
      const clampedLowRes = await fetch(`${baseUrl}/api/tasks/search?q=quasar_nexus&limit=0`);
      const clampedLow = (await clampedLowRes.json()) as TaskSearchResponse;
      assert.equal(clampedLow.results.length, 1);

      const clampedHighRes = await fetch(
        `${baseUrl}/api/tasks/search?q=Benchmark%20session&limit=999`,
      );
      const clampedHigh = (await clampedHighRes.json()) as TaskSearchResponse;
      assert.equal(clampedHigh.results.length, 40);

      // Preserve code dunders and globs in cleanSnippetText
      const cleanedCode = cleanSnippetText(
        "### Fix\nUpdated **`__init__.py`** across `packages/**/src` and `apps/**/src`",
      );
      assert.ok(cleanedCode.includes("__init__.py"), `Expected __init__.py preserved in: ${cleanedCode}`);
      assert.ok(cleanedCode.includes("packages/**/src"), `Expected glob preserved in: ${cleanedCode}`);

      // Warm search speed check (< 50ms!)
      // Pre-warm once on the target query, then measure warm HTTP search & warm direct engine search
      await fetch(`${baseUrl}/api/tasks/search?q=quasar_nexus%20backpressure&limit=15`);
      const warmDirectStart = performance.now();
      const warmDirect = searchTasks(store, { query: "quasar_nexus backpressure", limit: 15 });
      const warmDirectMs = performance.now() - warmDirectStart;
      assert.ok(warmDirect.results.length >= 7);
      assert.ok(
        warmDirectMs < 50,
        `Expected warm searchTasks() to finish in <50ms, took ${warmDirectMs.toFixed(2)}ms`,
      );

      const warmHttpStart = performance.now();
      const warmHttpRes = await fetch(
        `${baseUrl}/api/tasks/search?q=quasar_nexus%20backpressure&limit=15`,
      );
      const warmHttpBody = (await warmHttpRes.json()) as TaskSearchResponse;
      const warmHttpMs = performance.now() - warmHttpStart;
      assert.equal(warmHttpRes.status, 200);
      assert.ok(warmHttpBody.results.length >= 7);
      assert.ok(
        warmHttpMs < 50,
        `Expected warm GET /api/tasks/search HTTP request to finish in <50ms, took ${warmHttpMs.toFixed(2)}ms`,
      );
    } finally {
      await shutdown();
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
