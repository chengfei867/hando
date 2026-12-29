import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultHarnessRegistry } from "./registry.js";
import { parseAgyUsageOutput } from "./harnesses/agy.js";

test("default registry registers all five initial target harnesses", () => {
  const registry = createDefaultHarnessRegistry();
  const ids = registry.list().map((adapter) => adapter.descriptor.id);

  assert.deepEqual(ids, ["codex", "claude-code", "agy", "dsh", "opencode"]);
});

test("claude-code adapter builds stream-json launch plan when prompt is provided", async () => {
  const registry = createDefaultHarnessRegistry();
  const claude = registry.get("claude-code");
  assert.ok(claude);

  const plan = await claude.buildLaunchPlan({
    cwd: "/tmp/demo",
    prompt: "Inspect failing tests",
    model: "claude-sonnet-4-6",
    transport: "stream-json",
  });

  assert.equal(plan.command, "claude");
  assert.equal(plan.transport, "stream-json");
  assert.deepEqual(plan.args, [
    "-p",
    "Inspect failing tests",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--model",
    "claude-sonnet-4-6",
  ]);
});

test("agy adapter builds stream-json launch plan with resume and model", async () => {
  const registry = createDefaultHarnessRegistry();
  const agy = registry.get("agy");
  assert.ok(agy);

  const plan = await agy.buildLaunchPlan({
    cwd: "/tmp/demo",
    prompt: "Summarize changes",
    model: "gemini-4-neon-xhigh",
    sessionId: "conv-123",
    transport: "stream-json",
  });

  assert.equal(plan.transport, "stream-json");
  assert.ok(plan.args.includes("-p"));
  assert.ok(plan.args.includes("Summarize changes"));
  assert.ok(plan.args.includes("--output-format"));
  assert.ok(plan.args.includes("stream-json"));
  assert.ok(plan.args.includes("--model"));
  assert.ok(plan.args.includes("gemini-4-neon-xhigh"));
  assert.ok(plan.args.includes("--resume"));
  assert.ok(plan.args.includes("conv-123"));
});

test("parseAgyUsageOutput parses real tab-separated usage lines and sorts 5h before weekly", () => {
  const sample = [
    "Gemini Models\tWeekly Limit Remaining\t97%\t2026-12-30T12:37:36Z",
    "Gemini Models\tFive Hour Limit Remaining\t99%\t2026-12-29T18:49:47Z",
    "Claude and GPT models\tWeekly Limit Remaining\t50%\t2027-01-04T09:18:16Z",
    "Claude and GPT models\tFive Hour Limit Remaining\t100%\t",
  ].join("\n");

  const buckets = parseAgyUsageOutput(sample);
  assert.equal(buckets.length, 4);
  const gemini = buckets.filter((b) => b.group === "Gemini Models");
  assert.equal(gemini.length, 2);
  assert.equal(gemini[0].label, "5 小时剩余");
  assert.equal(gemini[0].remainingPercent, 99);
  assert.equal(gemini[1].label, "每周剩余");
  assert.equal(gemini[1].remainingPercent, 97);
  assert.equal(gemini[1].resetsAt, "2026-12-30T12:37:36Z");
});
