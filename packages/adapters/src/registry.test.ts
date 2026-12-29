import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultHarnessRegistry } from "./registry.js";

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
