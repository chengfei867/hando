import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createDaemonServer } from "./server.js";

test("daemon exposes health, git snapshot, launch plan, and Chinese handoff preview", async () => {
  const server = createDaemonServer({ workspaceRoot: process.cwd() });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean; service: string };
    assert.equal(health.ok, true);
    assert.equal(health.service, "hando-daemon");

    const gitRes = await fetch(`${baseUrl}/api/workspace/git`);
    assert.equal(gitRes.status, 200);
    const gitPayload = (await gitRes.json()) as { git: { repoPath: string } };
    assert.ok(gitPayload.git.repoPath);

    const planRes = await fetch(`${baseUrl}/api/harnesses/launch-plan`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        harnessId: "codex",
        prompt: "检查当前改动",
        transport: "stream-json",
      }),
    });
    assert.equal(planRes.status, 200);
    const planPayload = (await planRes.json()) as { plan: { command: string; args: string[] } };
    assert.equal(planPayload.plan.command, "codex");
    assert.equal(planPayload.plan.args[0], "exec");

    const handoffRes = await fetch(`${baseUrl}/api/handoff/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fromHarnessId: "claude-code",
        toHarnessId: "codex",
        goal: "验证跨 Agent 中文交接包",
        handoffNote: "架构已确认，请接手补充测试。",
      }),
    });
    assert.equal(handoffRes.status, 200);
    const handoff = (await handoffRes.json()) as {
      packet: { target?: { harnessId: string } };
      markdown: string;
    };
    assert.equal(handoff.packet.target?.harnessId, "codex");
    assert.match(handoff.markdown, /# 跨 Agent 交接包/);
    assert.match(handoff.markdown, /架构已确认，请接手补充测试。/);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});
