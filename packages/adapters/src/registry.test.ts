import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeSync, openSync, closeSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { createDefaultHarnessRegistry } from "./registry.js";
import { parseAgyUsageOutput } from "./harnesses/agy.js";
import { parseClaudeModelsOutput } from "./harnesses/claude-code.js";

test("default registry registers all six target harnesses including ducc", () => {
  const registry = createDefaultHarnessRegistry();
  const ids = registry.list().map((adapter) => adapter.descriptor.id);

  assert.deepEqual(ids, ["codex", "claude-code", "ducc", "agy", "dsh", "opencode"]);
});

test("codex adapter builds workspace-write vs readonly+ephemeral launch plans with top-level flags and -- separator", async () => {
  const registry = createDefaultHarnessRegistry();
  const codex = registry.get("codex");
  assert.ok(codex);

  const normalNew = await codex.buildLaunchPlan({
    cwd: "/tmp/demo",
    prompt: "- fix failing tests",
    model: "gpt-5.3-codex",
    additionalDirs: ["/tmp/handoffs"],
    transport: "stream-json",
  });
  assert.equal(normalNew.command, "codex");
  assert.deepEqual(normalNew.args, [
    "-s",
    "workspace-write",
    "-a",
    "never",
    "-c",
    "sandbox_workspace_write.network_access=true",
    "--add-dir",
    "/tmp/handoffs",
    "exec",
    "-c",
    'approval_policy="never"',
    "-m",
    "gpt-5.3-codex",
    "--json",
    "--skip-git-repo-check",
    "-C",
    "/tmp/demo",
    "--",
    "- fix failing tests",
  ]);

  const normalResume = await codex.buildLaunchPlan({
    cwd: "/tmp/demo",
    prompt: "# Cross-Agent Handoff Packet",
    sessionId: "thread-abc",
    additionalDirs: ["/tmp/handoffs"],
    transport: "stream-json",
  });
  assert.deepEqual(normalResume.args, [
    "-s",
    "workspace-write",
    "-a",
    "never",
    "-c",
    "sandbox_workspace_write.network_access=true",
    "--add-dir",
    "/tmp/handoffs",
    "exec",
    "resume",
    "thread-abc",
    "-c",
    'approval_policy="never"',
    "--json",
    "--skip-git-repo-check",
    "--",
    "# Cross-Agent Handoff Packet",
  ]);

  const tmpMcpDir = mkdtempSync(join(tmpdir(), "hando-codex-mcp-"));
  const mcpConfigPath = join(tmpMcpDir, "browser-mcp.json");
  writeFileSync(
    mcpConfigPath,
    JSON.stringify({
      mcpServers: {
        "hando-browser": {
          command: "/usr/local/bin/node",
          args: ["/opt/hando/dist/mcp-browser-stdio.js"],
          env: { HANDO_DAEMON_URL: "http://127.0.0.1:4310" },
        },
      },
    }),
    "utf-8",
  );
  try {
    const withBrowserMcp = await codex.buildLaunchPlan({
      cwd: "/tmp/demo",
      prompt: "Inspect shared browser page",
      mcpConfigPath,
      transport: "stream-json",
    });
    assert.ok(withBrowserMcp.args.includes('mcp_servers.hando_browser.command="/usr/local/bin/node"'));
    assert.ok(
      withBrowserMcp.args.includes(
        'mcp_servers.hando_browser.args=["/opt/hando/dist/mcp-browser-stdio.js"]',
      ),
    );
    assert.ok(
      withBrowserMcp.args.includes(
        'mcp_servers.hando_browser.env={HANDO_DAEMON_URL="http://127.0.0.1:4310"}',
      ),
    );
    assert.ok(withBrowserMcp.args.includes('projects."/tmp/demo".trust_level="trusted"'));

    const readonlyWithMcp = await codex.buildLaunchPlan({
      cwd: "/tmp/demo",
      prompt: "Summarize only",
      mcpConfigPath,
      readonly: true,
      ephemeral: true,
      transport: "stream-json",
    });
    assert.ok(!readonlyWithMcp.args.some((a) => a.includes("mcp_servers.")));
    assert.ok(!readonlyWithMcp.args.includes("sandbox_workspace_write.network_access=true"));
  } finally {
    rmSync(tmpMcpDir, { recursive: true, force: true });
  }

  const readonlySummary = await codex.buildLaunchPlan({
    cwd: "/tmp/demo",
    prompt: "Write handoff summary",
    sessionId: "thread-abc",
    readonly: true,
    ephemeral: true,
    transport: "stream-json",
  });
  assert.deepEqual(readonlySummary.args, [
    "-s",
    "read-only",
    "exec",
    "resume",
    "thread-abc",
    "--ephemeral",
    "--json",
    "--skip-git-repo-check",
    "--",
    "Write handoff summary",
  ]);
});

test("claude-code adapter builds stream-json launch plan with acceptEdits vs readonly plan+ephemeral and custom settings env", async () => {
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
    "--permission-mode",
    "acceptEdits",
    "--model",
    "claude-sonnet-4-6",
  ]);

  const readonlyPlan = await claude.buildLaunchPlan({
    cwd: "/tmp/demo",
    prompt: "Summarize session",
    sessionId: "sess-001",
    readonly: true,
    ephemeral: true,
    transport: "stream-json",
  });
  assert.deepEqual(readonlyPlan.args, [
    "-p",
    "Summarize session",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-mode",
    "plan",
    "--no-session-persistence",
    "--resume",
    "sess-001",
  ]);

  const tmpClaudeDir = mkdtempSync(join(tmpdir(), "hando-claude-cfg-"));
  const extraSettingsPath = join(tmpClaudeDir, "custom-settings.json");
  writeFileSync(
    extraSettingsPath,
    JSON.stringify({
      model: "claude-opus-4-6-custom",
      availableModels: ["claude-sonnet-4-6-custom"],
    }),
    "utf-8",
  );
  const prevSettingsEnv = process.env.HANDO_CLAUDE_SETTINGS_PATHS;
  const prevConfigDir = process.env.CLAUDE_CONFIG_DIR;
  try {
    process.env.HANDO_CLAUDE_SETTINGS_PATHS = extraSettingsPath;
    process.env.CLAUDE_CONFIG_DIR = tmpClaudeDir;
    const det = await claude.detect();
    assert.ok(det.discoveredModels.includes("claude-opus-4-6-custom"));
    assert.ok(det.discoveredModels.includes("claude-sonnet-4-6-custom"));
  } finally {
    if (prevSettingsEnv === undefined) delete process.env.HANDO_CLAUDE_SETTINGS_PATHS;
    else process.env.HANDO_CLAUDE_SETTINGS_PATHS = prevSettingsEnv;
    if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = prevConfigDir;
    rmSync(tmpClaudeDir, { recursive: true, force: true });
  }
});

test("agy adapter supports HANDO_AGY_BIN, --mode accept-edits, and omits --resume when readonly", async () => {
  const registry = createDefaultHarnessRegistry();
  const agy = registry.get("agy");
  assert.ok(agy);

  const prevBin = process.env.HANDO_AGY_BIN;
  try {
    process.env.HANDO_AGY_BIN = "/opt/custom/bin/agy";
    const plan = await agy.buildLaunchPlan({
      cwd: "/tmp/demo",
      prompt: "Summarize changes",
      model: "gemini-4-neon-xhigh",
      sessionId: "conv-123",
      transport: "stream-json",
    });

    assert.equal(plan.command, "/opt/custom/bin/agy");
    assert.equal(plan.transport, "stream-json");
    assert.ok(plan.args.includes("-p"));
    assert.ok(plan.args.includes("Summarize changes"));
    assert.ok(plan.args.includes("--output-format"));
    assert.ok(plan.args.includes("stream-json"));
    assert.ok(plan.args.includes("--mode"));
    assert.ok(plan.args.includes("accept-edits"));
    assert.ok(plan.args.includes("--model"));
    assert.ok(plan.args.includes("gemini-4-neon-xhigh"));
    assert.ok(plan.args.includes("--resume"));
    assert.ok(plan.args.includes("conv-123"));

    const readonlyPlan = await agy.buildLaunchPlan({
      cwd: "/tmp/demo",
      prompt: "Read history and summarize",
      sessionId: "conv-123",
      additionalDirs: ["/tmp/handoffs"],
      readonly: true,
      ephemeral: true,
      transport: "stream-json",
    });
    assert.ok(!readonlyPlan.args.includes("--resume"));
    assert.ok(!readonlyPlan.args.includes("conv-123"));
    assert.ok(!readonlyPlan.args.includes("accept-edits"));
    assert.ok(readonlyPlan.args.includes("--add-dir"));
    assert.ok(readonlyPlan.args.includes("/tmp/handoffs"));
  } finally {
    if (prevBin === undefined) delete process.env.HANDO_AGY_BIN;
    else process.env.HANDO_AGY_BIN = prevBin;
  }
});

test("opencode adapter builds stream-json launch plan with run --format json, -m, and -s", async () => {
  const registry = createDefaultHarnessRegistry();
  const opencode = registry.get("opencode");
  assert.ok(opencode);

  const plan = await opencode.buildLaunchPlan({
    cwd: "/tmp/demo",
    prompt: "Implement feature",
    model: "anthropic/claude-sonnet-4-5",
    sessionId: "ses_abc",
    transport: "stream-json",
  });
  assert.equal(plan.command, "opencode");
  assert.equal(plan.transport, "stream-json");
  assert.deepEqual(plan.args, [
    "run",
    "--format",
    "json",
    "-m",
    "anthropic/claude-sonnet-4-5",
    "-s",
    "ses_abc",
    "Implement feature",
  ]);
});

test("parseAgyUsageOutput strips ANSI escapes, parses tab-separated usage lines, and sorts 5h before weekly", () => {
  const sample = [
    "\x1b[1m\x1b[36mGemini Models\x1b[0m\t\x1b[33mWeekly Limit Remaining\x1b[0m\t\x1b[32m97%\x1b[0m\t2026-12-30T12:37:36Z",
    "Gemini Models\tFive Hour Limit Remaining\t\x1b[38;5;82m99%\x1b[0m\t2026-12-29T18:49:47Z",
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

test("codex fetchQuota computes accurate per-day incremental token deltas, resets expired windows, and reads >35MB tail", async () => {
  const tmpCodexHome = mkdtempSync(join(tmpdir(), "hando-codex-quota-"));
  const sessionsDir = join(tmpCodexHome, "sessions", "2026", "12");
  mkdirSync(sessionsDir, { recursive: true });

  const now = Date.now();
  const tenDaysAgoIso = new Date(now - 10 * 24 * 60 * 60 * 1000).toISOString();
  const twoDaysAgoIso = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();
  const todayIso1 = new Date(now - 10 * 1000).toISOString();
  const todayIso2 = new Date(now - 5 * 1000).toISOString();
  const pastResetSec = Math.floor((now - 60 * 1000) / 1000);
  const futureResetSec = Math.floor((now + 3600 * 1000) / 1000);

  // Cross-day session starting 10 days ago with 700M cumulative tokens, adding 20K two days ago and 5K today
  const crossDaySessionPath = join(sessionsDir, "cross-day.jsonl");
  const crossDayLines = [
    JSON.stringify({
      timestamp: tenDaysAgoIso,
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { total_tokens: 700_000_000, output_tokens: 1_000_000, cached_input_tokens: 600_000_000 },
          last_token_usage: { total_tokens: 50_000 },
        },
      },
    }),
    JSON.stringify({
      timestamp: twoDaysAgoIso,
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { total_tokens: 700_020_000, output_tokens: 1_002_000, cached_input_tokens: 600_010_000 },
          last_token_usage: { total_tokens: 20_000 },
        },
      },
    }),
    // Duplicate token_count line with identical cumulative total (must NOT double count)
    JSON.stringify({
      timestamp: todayIso1,
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { total_tokens: 700_020_000, output_tokens: 1_002_000, cached_input_tokens: 600_010_000 },
          last_token_usage: { total_tokens: 20_000 },
        },
      },
    }),
    JSON.stringify({
      timestamp: todayIso2,
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { total_tokens: 700_025_000, output_tokens: 1_003_000, cached_input_tokens: 600_012_000 },
          last_token_usage: { total_tokens: 5_000 },
        },
      },
    }),
  ];
  writeFileSync(crossDaySessionPath, `${crossDayLines.join("\n")}\n`, "utf-8");

  // Sparse >35MB active session file with latest rate_limits (expired 5h window + active weekly window) in tail 128KB
  const hugeSessionPath = join(sessionsDir, "huge-active.jsonl");
  const baseSize = 36 * 1024 * 1024;
  writeFileSync(hugeSessionPath, "", "utf-8");
  truncateSync(hugeSessionPath, baseSize);
  const tailLine = `\n${JSON.stringify({
    timestamp: new Date(now).toISOString(),
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: { total_tokens: 900_000_000, output_tokens: 2_000_000, cached_input_tokens: 800_000_000 },
        last_token_usage: { total_tokens: 3_000, output_tokens: 500, cached_input_tokens: 1_000 },
        model_context_window: 200_000,
      },
      rate_limits: {
        plan_type: "pro",
        primary: { used_percent: 82, resets_at: pastResetSec, window_minutes: 300 },
        secondary: { used_percent: 35, resets_at: futureResetSec, window_minutes: 10080 },
      },
    },
  })}\n`;
  const fd = openSync(hugeSessionPath, "r+");
  try {
    const tailBuf = Buffer.from(tailLine, "utf-8");
    writeSync(fd, tailBuf, 0, tailBuf.length, baseSize);
  } finally {
    closeSync(fd);
  }

  const prevCodexHome = process.env.CODEX_HOME;
  try {
    process.env.CODEX_HOME = tmpCodexHome;
    const registry = createDefaultHarnessRegistry();
    const snap = await registry.fetchQuota("codex");
    assert.ok(snap);
    assert.equal(snap.status, "ok");
    assert.equal(snap.planLabel, "pro");
    // Expired 5h window must reset to 100% remaining / 0% used
    assert.equal(snap.buckets[0]?.remainingPercent, 100);
    assert.equal(snap.buckets[0]?.usedPercent, 0);
    // Active weekly window retains 65% remaining / 35% used
    assert.equal(snap.buckets[1]?.remainingPercent, 65);
    assert.equal(snap.buckets[1]?.usedPercent, 35);
    // Today's usage must be 5K + 3K = 8.0K tok (NOT 700M or 900M!)
    const todayMetric = snap.metrics.find((m) => m.label === "今日用量");
    assert.equal(todayMetric?.value, "8.0K tok");
    // 7-day usage must be 20K + 5K + 3K = 28.0K tok
    const weekMetric = snap.metrics.find((m) => m.label === "近 7 日");
    assert.equal(weekMetric?.value, "28.0K tok");
    // Context window extracted from >35MB tail
    const ctxMetric = snap.metrics.find((m) => m.label === "最近上下文");
    assert.equal(ctxMetric?.value, "3.0K / 200.0K");
  } finally {
    if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodexHome;
    rmSync(tmpCodexHome, { recursive: true, force: true });
  }
});

test("ducc adapter builds stream-json launch plan, disables mid-chat auto-update, builds upgrade plan, and parses live model list", async () => {
  const registry = createDefaultHarnessRegistry();
  const ducc = registry.get("ducc");
  assert.ok(ducc);

  const plan = await ducc.buildLaunchPlan({
    cwd: "/tmp/demo",
    prompt: "检查当前代码",
    model: "Opus 5.5",
    sessionId: "ducc-sess-1",
    transport: "stream-json",
  });
  assert.equal(plan.command, "ducc");
  assert.equal(plan.transport, "stream-json");
  assert.equal(plan.env?.DISABLE_BAIDU_CLAUDE_UPDATE, "1");
  assert.ok(plan.args.includes("--model"));
  assert.ok(plan.args.includes("Opus 5.5"));
  assert.ok(plan.args.includes("--resume"));
  assert.ok(plan.args.includes("ducc-sess-1"));

  const upgrade = await ducc.buildUpgradePlan!({
    id: "ducc",
    descriptor: ducc.descriptor,
    installed: true,
    binaryName: "ducc",
    binaryPath: "/Users/test/.baidu-cc/baidu-cc/bin/ducc",
    detectedTransports: ["stream-json", "pty"],
    discoveredModels: ["Opus 5.5"],
    checkedAt: new Date().toISOString(),
  });
  assert.ok(upgrade);
  assert.equal(upgrade.command, "/Users/test/.baidu-cc/baidu-cc/bin/ducc");
  assert.deepEqual(upgrade.args, ["--auto-update=true", "--version"]);
  assert.ok(upgrade.unsetEnv?.includes("DISABLE_BAIDU_CLAUDE_UPDATE"));

  const parsedModels = parseClaudeModelsOutput(
    "\x1b[32mAvailable Models:\x1b[0m\nERNIE-5.5-Flash-内测版, auto, gpt-6.3-astra, MiniMax-M4, Opus 5.5, Kimi K2.6\n",
  );
  assert.deepEqual(parsedModels, [
    "ERNIE-5.5-Flash-内测版",
    "auto",
    "gpt-6.3-astra",
    "MiniMax-M4",
    "Opus 5.5",
    "Kimi K2.6",
  ]);
});
