import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createDaemonServer } from "./server.js";

test("daemon exposes health, harnesses, and handoff preview endpoints", async () => {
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

    const handoffRes = await fetch(`${baseUrl}/api/handoff/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fromHarnessId: "claude-code",
        toHarnessId: "codex",
        goal: "Verify daemon handoff preview",
        handoffNote: "Take over implementation from here.",
      }),
    });
    assert.equal(handoffRes.status, 200);
    const handoff = (await handoffRes.json()) as {
      packet: { target?: { harnessId: string } };
      markdown: string;
    };
    assert.equal(handoff.packet.target?.harnessId, "codex");
    assert.match(handoff.markdown, /Take over implementation from here\./);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
});
