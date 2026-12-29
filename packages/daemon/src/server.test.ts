import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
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

    const handoffRes = await fetch(`${baseUrl}/api/handoff/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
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
