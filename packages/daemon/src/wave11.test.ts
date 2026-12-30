import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { HarnessRegistry, type HarnessAdapter } from "@hando/adapters";
import type {
  HarnessId,
  TaskWorkspace,
  UnifiedEvent,
  WorkspaceFileContentResponse,
  WorkspaceFileEntry,
  WsServerMessage,
} from "@hando/protocol";
import { WebSocket } from "ws";
import { createDaemonServer } from "./server.js";
import { StateStore } from "./store.js";
import { discoverTaskSubagents, getSubagentTimeline } from "./subagent-inspector.js";
import { clearTaskSearchCaches, searchTasks } from "./task-search.js";
import {
  clearWorkspaceFilesCache,
  listWorkspaceFiles,
  readWorkspaceFile,
  WorkspaceFileError,
} from "./workspace-files.js";

const require = createRequire(import.meta.url);

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5000,
  intervalMs = 25,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  assert.ok(predicate(), `Condition not met within ${timeoutMs}ms`);
}

test("Wave 11.1 [P0-1]: Zero pre-sandbox existsSync probing on untrusted paths & zero 403-vs-404 oracle on escaping and dangling symlinks", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave11-p0-"));
  const workspaceDir = join(tempRoot, "workspace");
  const outsideDir = join(tempRoot, "outside-secrets");
  const dataDir = join(tempRoot, "data");
  mkdirSync(join(workspaceDir, "src", "nested"), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  const insideFile = join(workspaceDir, "src", "safe.ts");
  const outsideExisting = join(outsideDir, "id_rsa_existing");
  const outsideMissing = join(outsideDir, "id_rsa_nonexistent");
  writeFileSync(insideFile, "export const SAFE = true;\n", "utf-8");
  writeFileSync(outsideExisting, "PRIVATE KEY SECRET\n", "utf-8");

  // 1. Escaping symlinks: directory symlink, existing file symlink, dangling file symlink, chained escaping symlink
  symlinkSync(outsideDir, join(workspaceDir, "escape_dir"));
  symlinkSync(outsideExisting, join(workspaceDir, "escape_existing_file"));
  symlinkSync(outsideMissing, join(workspaceDir, "escape_dangling_file"));
  symlinkSync(
    "../../outside-secrets/id_rsa_nonexistent",
    join(workspaceDir, "src", "rel_dangling_escape"),
  );
  symlinkSync("escape_dangling_file", join(workspaceDir, "chained_escape"));

  // 2. Valid in-workspace symlinks: existing target (200) and dangling internal target (404)
  symlinkSync("./safe.ts", join(workspaceDir, "src", "valid_internal_link.ts"));
  symlinkSync("./does_not_exist_inside.ts", join(workspaceDir, "src", "dangling_internal_link.ts"));

  try {
    // Part A: Prove untrusted paths NEVER trigger existsSync / lstatSync / statSync / realpathSync
    const cjsFs = require("node:fs") as typeof import("node:fs");
    const origExistsSync = cjsFs.existsSync;
    const origLstatSync = cjsFs.lstatSync;
    const origStatSync = cjsFs.statSync;
    const origRealpathSync = cjsFs.realpathSync;

    const probedPaths: Array<{ fn: string; path: string }> = [];
    const recordProbe = (fn: string, p: unknown) => {
      probedPaths.push({ fn, path: String(p) });
    };

    try {
      cjsFs.existsSync = ((p: import("node:fs").PathLike) => {
        recordProbe("existsSync", p);
        return origExistsSync(p);
      }) as typeof cjsFs.existsSync;
      cjsFs.lstatSync = ((p: import("node:fs").PathLike, opts?: unknown) => {
        recordProbe("lstatSync", p);
        return (origLstatSync as (path: unknown, options?: unknown) => unknown)(p, opts);
      }) as typeof cjsFs.lstatSync;
      cjsFs.statSync = ((p: import("node:fs").PathLike, opts?: unknown) => {
        recordProbe("statSync", p);
        return (origStatSync as (path: unknown, options?: unknown) => unknown)(p, opts);
      }) as typeof cjsFs.statSync;
      const wrappedRealpath = ((p: import("node:fs").PathLike, opts?: unknown) => {
        recordProbe("realpathSync", p);
        return (origRealpathSync as (path: unknown, options?: unknown) => unknown)(p, opts);
      }) as typeof cjsFs.realpathSync;
      wrappedRealpath.native = origRealpathSync.native;
      cjsFs.realpathSync = wrappedRealpath;
      syncBuiltinESMExports();

      const untrustedInputs = [
        "\\\\evil.example\\share\\secret.txt:10",
        "/net/evil.example/autofs/secret.txt:10:4",
        "/etc/passwd#L1-L20",
        "../outside-secrets/id_rsa_existing:1",
        "../outside-secrets/id_rsa_nonexistent:1",
        " ~/outside_probe.txt:12 ",
        " /etc/passwd ",
        `${pathToFileURL(outsideExisting).href}#L1`,
      ];

      for (const untrusted of untrustedInputs) {
        probedPaths.length = 0;
        assert.throws(
          () =>
            readWorkspaceFile({
              cwd: workspaceDir,
              file: untrusted,
              workspaceRoot: workspaceDir,
              tasks: [],
            }),
          (err: unknown) => err instanceof WorkspaceFileError && err.statusCode === 403,
          `Expected 403 for untrusted path: ${untrusted}`,
        );

        const leakedCalls = probedPaths.filter(
          ({ path: p }) =>
            p.includes("evil.example") ||
            p.includes("/etc/passwd") ||
            p.includes("outside-secrets") ||
            p.includes("outside_probe"),
        );
        assert.deepEqual(
          leakedCalls,
          [],
          `Untrusted input ${JSON.stringify(untrusted)} triggered pre-sandbox fs calls: ${JSON.stringify(leakedCalls)}`,
        );
      }
    } finally {
      cjsFs.existsSync = origExistsSync;
      cjsFs.lstatSync = origLstatSync;
      cjsFs.statSync = origStatSync;
      cjsFs.realpathSync = origRealpathSync;
      syncBuiltinESMExports();
    }

    // Part B: Verify HTTP /api/workspace/file returns identical 403 for BOTH existing and nonexistent symlink escapes
    const { server, shutdown } = createDaemonServer({
      workspaceRoot: workspaceDir,
      dataDir,
      cdpPort: 9941,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const escapingRequests = [
        "escape_dir/id_rsa_existing",
        "escape_dir/id_rsa_nonexistent",
        "escape_dir/deep/missing/file.txt:15",
        "escape_existing_file",
        "escape_dangling_file",
        "escape_dangling_file:10",
        "src/rel_dangling_escape",
        "chained_escape",
      ];

      for (const reqFile of escapingRequests) {
        const res = await fetch(
          `${baseUrl}/api/workspace/file?file=${encodeURIComponent(reqFile)}`,
        );
        assert.equal(
          res.status,
          403,
          `Expected 403 (no 404 oracle!) for escaping symlink path "${reqFile}", got ${res.status}`,
        );
      }

      // Valid in-workspace symlink reads cleanly (200) and line/col suffix still strips cleanly
      const validLinkRes = await fetch(
        `${baseUrl}/api/workspace/file?file=${encodeURIComponent("src/valid_internal_link.ts:1:1")}`,
      );
      assert.equal(validLinkRes.status, 200);
      const validLinkBody = (await validLinkRes.json()) as { file: WorkspaceFileContentResponse };
      assert.match(validLinkBody.file.content, /SAFE = true/);

      // Dangling symlink whose target stays INSIDE trusted workspace returns 404
      const internalDanglingRes = await fetch(
        `${baseUrl}/api/workspace/file?file=${encodeURIComponent("src/dangling_internal_link.ts")}`,
      );
      assert.equal(internalDanglingRes.status, 404);
    } finally {
      await shutdown();
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 11.2 [P1-7, P2-2, P2-5]: ..foo.ts & space/quote/backslash filenames, 1.5s singleflight candidate cache, BFS non-git fallback, and 3-byte UTF-8 tail cap", async () => {
  clearWorkspaceFilesCache();
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave11-files-"));
  const gitRepoDir = join(tempRoot, "git-repo");
  const nonGitDir = join(tempRoot, "non-git-bfs");
  const dataDir = join(tempRoot, "data");
  mkdirSync(join(gitRepoDir, "..snapshots"), { recursive: true });
  mkdirSync(join(nonGitDir, "src"), { recursive: true });
  mkdirSync(join(nonGitDir, "packages", "core"), { recursive: true });

  try {
    // 1. Initialize git repository with edge-case filenames: ..foo.ts, ..snapshots/a.md, spaces, quotes, backslashes
    execFileSync("git", ["init"], { cwd: gitRepoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "wave11@hando.local"], { cwd: gitRepoDir });
    execFileSync("git", ["config", "user.name", "Wave 11"], { cwd: gitRepoDir });

    const edgeFiles: Array<{ relPath: string; content: string }> = [
      { relPath: "..foo.ts", content: "export const DOUBLE_DOT = 11;\n" },
      { relPath: "..snapshots/a.md", content: "# Snapshot A\n" },
      { relPath: " leading-space.ts", content: "export const LEADING = 'ok';\n" },
      { relPath: "trailing-space.ts ", content: "export const TRAILING = 'ok';\n" },
      { relPath: 'say "hello" world.ts', content: 'export const QUOTED = "hello";\n' },
    ];
    if (process.platform !== "win32") {
      edgeFiles.push({
        relPath: "posix\\backslash.ts",
        content: "export const BACKSLASH = true;\n",
      });
    }

    for (const f of edgeFiles) {
      writeFileSync(join(gitRepoDir, f.relPath), f.content, "utf-8");
    }
    execFileSync("git", ["add", "-A"], { cwd: gitRepoDir });
    execFileSync("git", ["commit", "-m", "init edge files"], { cwd: gitRepoDir, stdio: "ignore" });

    // Modify `..foo.ts` and add untracked `'untracked "quote" file.ts'` to verify `-z` status mapping
    writeFileSync(join(gitRepoDir, "..foo.ts"), "export const DOUBLE_DOT = 22;\n", "utf-8");
    const untrackedQuoteName = 'untracked "quote" file.ts';
    writeFileSync(join(gitRepoDir, untrackedQuoteName), "export const UNTRACKED_Q = 1;\n", "utf-8");

    // Seed non-UTF-8 continuation-run binary-free file + valid 4-byte UTF-8 boundary file for P2-5
    const highBitBuf = Buffer.concat([
      Buffer.from("HEADER:", "utf-8"),
      Buffer.alloc(300, 0x80), // 300 consecutive 10xxxxxx bytes (no NUL byte)
    ]);
    writeFileSync(join(gitRepoDir, "latin-highbit.dat"), highBitBuf);
    // "abc🚀def" -> 'a'(1) 'b'(1) 'c'(1) '🚀'(4 bytes: offsets 3..6)
    writeFileSync(join(gitRepoDir, "emoji-boundary.txt"), "abc🚀def\n", "utf-8");

    // 2. Populate non-git directory where `assets/` has 3,250 files (both flat & nested) and `src/App.tsx` exists
    writeFileSync(join(nonGitDir, "src", "App.tsx"), "export function App() { return null; }\n");
    writeFileSync(join(nonGitDir, "packages", "core", "index.ts"), "export const CORE = 1;\n");
    writeFileSync(join(nonGitDir, "..config.ts"), "export default {};\n");
    for (let b = 0; b < 13; b++) {
      const batchDir =
        b === 0
          ? join(nonGitDir, "assets")
          : join(nonGitDir, "assets", `nested_${String(b).padStart(2, "0")}`, "deep");
      mkdirSync(batchDir, { recursive: true });
      const count = b === 0 ? 450 : 240;
      for (let i = 0; i < count; i++) {
        writeFileSync(join(batchDir, `img_${b}_${i}.svg`), "<svg/>");
      }
    }

    const { server, shutdown } = createDaemonServer({
      workspaceRoot: tempRoot,
      dataDir,
      cdpPort: 9942,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // A. List & read all edge-case filenames via HTTP endpoints
      const listRes = await fetch(
        `${baseUrl}/api/workspace/files?path=${encodeURIComponent(gitRepoDir)}&limit=200`,
      );
      assert.equal(listRes.status, 200);
      const { files } = (await listRes.json()) as { files: WorkspaceFileEntry[] };
      const byPath = new Map(files.map((f) => [f.path, f]));

      for (const f of edgeFiles) {
        assert.ok(
          byPath.has(f.relPath),
          `Expected "${f.relPath}" in /api/workspace/files, got: ${JSON.stringify(Array.from(byPath.keys()))}`,
        );
        const readRes = await fetch(
          `${baseUrl}/api/workspace/file?path=${encodeURIComponent(gitRepoDir)}&file=${encodeURIComponent(f.relPath)}`,
        );
        assert.equal(readRes.status, 200, `Failed reading "${f.relPath}"`);
        const readBody = (await readRes.json()) as { file: WorkspaceFileContentResponse };
        if (f.relPath === "..foo.ts") {
          assert.equal(readBody.file.content, "export const DOUBLE_DOT = 22;\n");
        } else {
          assert.equal(readBody.file.content, f.content);
        }
      }

      assert.equal(byPath.get("..foo.ts")?.status, "M");
      assert.equal(byPath.get(untrackedQuoteName)?.status, "?");

      // Verify git diff endpoint also accepts `..foo.ts` without false-positive 400
      const diffRes = await fetch(
        `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent(gitRepoDir)}&file=${encodeURIComponent("..foo.ts")}`,
      );
      assert.equal(diffRes.status, 200);
      const diffBody = (await diffRes.json()) as { fileDiff: { path: string; additions: number } };
      assert.equal(diffBody.fileDiff.path, "..foo.ts");
      assert.equal(diffBody.fileDiff.additions, 1);

      // B. Verify 1.5s singleflight candidate cache
      clearWorkspaceFilesCache();
      const concurrentResults = await Promise.all([
        listWorkspaceFiles({ cwd: gitRepoDir, query: "foo" }),
        listWorkspaceFiles({ cwd: gitRepoDir, query: "hello" }),
        listWorkspaceFiles({ cwd: gitRepoDir, query: "leading" }),
      ]);
      assert.equal(concurrentResults[0][0]?.path, "..foo.ts");
      assert.equal(concurrentResults[1][0]?.path, 'say "hello" world.ts');

      // Create a brand-new file after cache warm: within 1500ms TTL, cached candidate list is reused
      writeFileSync(join(gitRepoDir, "ephemeral-cache-probe.ts"), "export const X = 1;\n");
      const cachedDuringTtl = await listWorkspaceFiles({
        cwd: gitRepoDir,
        query: "ephemeral-cache-probe",
      });
      assert.equal(
        cachedDuringTtl.length,
        0,
        "Expected 1.5s workspace candidate cache hit without spawning git subprocesses",
      );

      clearWorkspaceFilesCache();
      const afterCacheClear = await listWorkspaceFiles({
        cwd: gitRepoDir,
        query: "ephemeral-cache-probe",
      });
      assert.equal(afterCacheClear.length, 1);
      assert.equal(afterCacheClear[0].path, "ephemeral-cache-probe.ts");

      // C. Verify BFS non-git fallback indexes `src/App.tsx`, `packages/core/index.ts`, and `..config.ts`
      //    despite `assets/` having 3,300+ files (> 3,000 cap)
      const bfsAppRes = await fetch(
        `${baseUrl}/api/workspace/files?path=${encodeURIComponent(nonGitDir)}&q=${encodeURIComponent("App.tsx")}`,
      );
      assert.equal(bfsAppRes.status, 200);
      const bfsAppFiles = ((await bfsAppRes.json()) as { files: WorkspaceFileEntry[] }).files;
      assert.ok(
        bfsAppFiles.some((f) => f.path === "src/App.tsx"),
        `Expected BFS fallback to find src/App.tsx, got ${JSON.stringify(bfsAppFiles)}`,
      );

      const bfsCoreFiles = await listWorkspaceFiles({ cwd: nonGitDir, query: "core/index.ts" });
      assert.ok(bfsCoreFiles.some((f) => f.path === "packages/core/index.ts"));

      const bfsDoubleDotFiles = await listWorkspaceFiles({ cwd: nonGitDir, query: "..config.ts" });
      assert.ok(bfsDoubleDotFiles.some((f) => f.path === "..config.ts"));

      // D. Verify P2-5: 3-byte UTF-8 continuation step-back cap
      const highBitRead = readWorkspaceFile({
        cwd: gitRepoDir,
        file: "latin-highbit.dat",
        workspaceRoot: tempRoot,
        tasks: [],
        maxBytes: 100,
      });
      assert.equal(highBitRead.truncated, true);
      assert.equal(highBitRead.isBinary, false);
      // Must preserve "HEADER:" + ~90 replacement chars instead of stepping back all 93 bytes to "HEADER:"!
      assert.ok(
        highBitRead.content.startsWith("HEADER:") && highBitRead.content.length >= 90,
        `Expected 3-byte tail cap to retain >=90 chars on 0x80 run, got length ${highBitRead.content.length}`,
      );

      // Valid 4-byte emoji cut mid-sequence at maxBytes=5 ('a','b','c' + 2 bytes of '🚀') cleanly steps back 2 bytes to "abc"
      const emojiCutRead = readWorkspaceFile({
        cwd: gitRepoDir,
        file: "emoji-boundary.txt",
        workspaceRoot: tempRoot,
        tasks: [],
        maxBytes: 5,
      });
      assert.equal(emojiCutRead.truncated, true);
      assert.equal(emojiCutRead.content, "abc");
    } finally {
      await shutdown();
    }
  } finally {
    clearWorkspaceFilesCache();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 11.3 [P1-1, P1-2, P1-3, P2-1]: Turn-1 live session_id broadcast, delayed child JSONL watcher discovery, in-place Handoff Transfer live watch, and immutable Claude subagent IDs", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave11-live-"));
  const dataDir = join(tempRoot, "data");
  const claudeRoot = join(tempRoot, "claude-projects");
  const claudeProjDir = join(claudeRoot, "-tmp-w11-proj");
  const codexSessionsRoot = join(tempRoot, "codex-sessions");
  const oldDateDir = join(codexSessionsRoot, "2026", "12", "20");
  const now = new Date();
  const todayDateDir = join(
    codexSessionsRoot,
    String(now.getFullYear()).padStart(4, "0"),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  );
  mkdirSync(claudeProjDir, { recursive: true });
  mkdirSync(oldDateDir, { recursive: true });
  mkdirSync(todayDateDir, { recursive: true });

  const prevClaudeEnv = process.env.HANDO_CLAUDE_PROJECTS_DIR;
  const prevCodexEnv = process.env.HANDO_CODEX_SESSIONS_DIR;
  process.env.HANDO_CLAUDE_PROJECTS_DIR = claudeRoot;
  process.env.HANDO_CODEX_SESSIONS_DIR = codexSessionsRoot;

  try {
    // 1. Mock Codex adapter that emits `thread.started` at T=30ms and stays running for 550ms
    const makeSlowTurn1Adapter = (id: HarnessId, sidField: string, sidVal: string): HarnessAdapter => ({
      descriptor: {
        id,
        displayName: `Mock ${id}`,
        vendor: "Test",
        binaries: ["node"],
        capabilities: {
          streamingStdout: true,
          interactivePty: true,
          sessionResume: true,
          mcpClient: true,
          worktreeFriendly: true,
        },
      },
      detect: async () => ({
        id,
        displayName: `Mock ${id}`,
        installed: true,
        binaryName: "node",
        binaryPath: process.execPath,
        capabilities: {
          streamingStdout: true,
          interactivePty: true,
          sessionResume: true,
          mcpClient: true,
          worktreeFriendly: true,
        },
      }),
      buildLaunchPlan: async ({ cwd }) => ({
        harnessId: id,
        command: process.execPath,
        args: [
          "-e",
          `
            const line1 = ${JSON.stringify(
              id === "codex"
                ? { type: "thread.started", [sidField]: sidVal }
                : { type: "system", [sidField]: sidVal, model: "claude-sonnet-4-6" },
            )};
            console.log(JSON.stringify(line1));
            setTimeout(() => {
              const line2 = ${JSON.stringify(
                id === "codex"
                  ? {
                      type: "item.completed",
                      item: { id: "msg_1", type: "agent_message", text: "Turn 1 done" },
                    }
                  : { type: "result", [sidField]: sidVal, result: "Turn 1 done" },
              )};
              console.log(JSON.stringify(line2));
              process.exit(0);
            }, 500);
          `,
        ],
        cwd,
        transport: "stream-json",
      }),
    });

    const registry = new HarnessRegistry()
      .register(makeSlowTurn1Adapter("codex", "thread_id", "cx_turn1_live_01"))
      .register(makeSlowTurn1Adapter("claude-code", "session_id", "cl_turn1_live_01"));

    const { server, shutdown } = createDaemonServer({
      workspaceRoot: tempRoot,
      dataDir,
      cdpPort: 9943,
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

    try {
      // --- A. Test P1-1: Immediate `task_updated` broadcast when Turn-1 session_id is captured while still running ---
      const createRes = await fetch(`${baseUrl}/api/tasks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: "Turn 1 Live Session ID Broadcast",
          repoPath: tempRoot,
          activeHarnessId: "codex",
        }),
      });
      assert.equal(createRes.status, 201);
      const { task: createdTask } = (await createRes.json()) as { task: TaskWorkspace };

      const runRes = await fetch(`${baseUrl}/api/tasks/${createdTask.id}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ prompt: "Start turn 1" }),
      });
      assert.equal(runRes.status, 202);

      // Must receive `task_updated` with status === "running" AND harnessSessions.codex === "cx_turn1_live_01"
      // BEFORE the 500ms process finishes!
      await waitForCondition(() =>
        wsMessages.some(
          (m) =>
            m.type === "task_updated" &&
            m.task.id === createdTask.id &&
            m.task.status === "running" &&
            m.task.harnessSessions?.codex === "cx_turn1_live_01",
        ),
      );
      const completedYet = wsMessages.some(
        (m) =>
          m.type === "task_updated" &&
          m.task.id === createdTask.id &&
          m.task.status === "completed",
      );
      assert.equal(
        completedYet,
        false,
        "Expected Turn-1 session ID task_updated broadcast while task is still actively running",
      );

      // Wait for run to finish cleanly before tearing down
      await waitForCondition(() =>
        wsMessages.some(
          (m) =>
            m.type === "task_updated" &&
            m.task.id === createdTask.id &&
            m.task.status === "completed",
        ),
      );

      // --- B. Test P1-2 & P1-3: Delayed child `.jsonl` created 300ms after parent goes silent + immutable Claude `toolUseId` ---
      const claudeSid = "cl_silent_parent_w11";
      const claudeParentPath = join(claudeProjDir, `${claudeSid}.jsonl`);
      const claudeSubDir = join(claudeProjDir, claudeSid, "subagents");
      const claudeDelayedChildPath = join(claudeSubDir, "agent-f7e6d5.jsonl");

      // Parent writes `Task` tool_use (`toolu_w11_imm_1`) and goes completely silent BEFORE child file exists!
      writeFileSync(
        claudeParentPath,
        `${JSON.stringify({
          sessionId: claudeSid,
          timestamp: new Date().toISOString(),
          type: "assistant",
          message: {
            model: "claude-sonnet-4-6",
            content: [
              {
                type: "tool_use",
                id: "toolu_w11_imm_1",
                name: "Task",
                input: {
                  description: "Delayed Security Auditor",
                  subagent_type: "Explore",
                  prompt: "Inspect symlink sandbox boundaries",
                },
              },
            ],
          },
        })}\n`,
        "utf-8",
      );

      const createWatchTaskRes = await fetch(`${baseUrl}/api/tasks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: "Delayed Subagent Watch",
          repoPath: tempRoot,
          activeHarnessId: "claude-code",
        }),
      });
      const { task: watchTask } = (await createWatchTaskRes.json()) as { task: TaskWorkspace };

      // Attach claudeSid onto watchTask via store/import or direct task patch + session file
      // Let's import the external session so watchTask has `importedFrom` / `activeHarnessId: "claude-code"`
      const importRes = await fetch(`${baseUrl}/api/import/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: "selected",
          keys: [`claude-code:${claudeSid}`],
        }),
      });
      assert.equal(importRes.status, 200);
      const importedPayload = (await importRes.json()) as { tasks: TaskWorkspace[] };
      // Note: scanExternalSessions skips sessions without a user message; if skipped, test native harnessSessions via run or direct SessionWatcher!
      let targetClaudeTask = importedPayload.tasks[0];
      if (!targetClaudeTask) {
        // Add an initial user line so import/sessions picks it up cleanly
        writeFileSync(
          claudeParentPath,
          [
            JSON.stringify({
              sessionId: claudeSid,
              timestamp: new Date().toISOString(),
              type: "user",
              cwd: tempRoot,
              message: { content: "Run security audit with subagent" },
            }),
            JSON.stringify({
              sessionId: claudeSid,
              timestamp: new Date().toISOString(),
              type: "assistant",
              message: {
                model: "claude-sonnet-4-6",
                content: [
                  {
                    type: "tool_use",
                    id: "toolu_w11_imm_1",
                    name: "Task",
                    input: {
                      description: "Delayed Security Auditor",
                      subagent_type: "Explore",
                      prompt: "Inspect symlink sandbox boundaries",
                    },
                  },
                ],
              },
            }),
          ].join("\n") + "\n",
          "utf-8",
        );
        const retryImport = await fetch(`${baseUrl}/api/import/sessions`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: "selected",
            keys: [`claude-code:${claudeSid}`],
          }),
        });
        targetClaudeTask = ((await retryImport.json()) as { tasks: TaskWorkspace[] }).tasks[0];
      }
      assert.ok(targetClaudeTask, "Expected imported Claude session task");
      void watchTask;

      // Start watching `targetClaudeTask` BEFORE child `.jsonl` exists!
      ws.send(JSON.stringify({ type: "session_watch", taskId: targetClaudeTask.id }));

      await waitForCondition(() =>
        wsMessages.some(
          (m) =>
            m.type === "task_subagents_updated" &&
            m.taskId === targetClaudeTask.id &&
            m.subagents.length === 1 &&
            m.subagents[0].id === "toolu_w11_imm_1" &&
            m.subagents[0].sourcePath === undefined,
        ),
      );

      // Wait 300ms with parent `.jsonl` completely untouched, then create child `.jsonl`!
      await new Promise((r) => setTimeout(r, 300));
      mkdirSync(claudeSubDir, { recursive: true });
      writeFileSync(
        claudeDelayedChildPath,
        [
          JSON.stringify({
            timestamp: new Date().toISOString(),
            type: "user",
            message: { content: "Inspect symlink sandbox boundaries" },
          }),
          JSON.stringify({
            timestamp: new Date().toISOString(),
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              content: [
                {
                  type: "tool_use",
                  id: "tu_child_1",
                  name: "Grep",
                  input: { path: "packages/daemon/src/workspace-files.ts" },
                },
              ],
            },
          }),
        ].join("\n") + "\n",
        "utf-8",
      );

      // SessionWatcher MUST automatically discover the delayed child `.jsonl` via `hasUnresolvedSubagentPath`!
      await waitForCondition(() =>
        wsMessages.some(
          (m) =>
            m.type === "task_subagents_updated" &&
            m.taskId === targetClaudeTask.id &&
            m.subagents.length === 1 &&
            m.subagents[0].id === "toolu_w11_imm_1" &&
            m.subagents[0].sourcePath === claudeDelayedChildPath &&
            (m.subagents[0].currentActivity ?? "").includes("Grep"),
        ),
      );

      // Now complete the Claude subagent with `toolUseResult.agentId = "f7e6d5"` and verify `id` stays immutable ("toolu_w11_imm_1")!
      appendFileSync(
        claudeParentPath,
        `${JSON.stringify({
          sessionId: claudeSid,
          timestamp: new Date().toISOString(),
          type: "user",
          toolUseResult: {
            agentId: "f7e6d5",
            status: "completed",
          },
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "toolu_w11_imm_1",
                content: "Audit complete: all symlink escapes return 403.",
              },
            ],
          },
        })}\n`,
        "utf-8",
      );

      await waitForCondition(() =>
        wsMessages.some(
          (m) =>
            m.type === "task_subagents_updated" &&
            m.taskId === targetClaudeTask.id &&
            m.subagents.length === 1 &&
            m.subagents[0].status === "completed" &&
            m.subagents[0].id === "toolu_w11_imm_1",
        ),
      );

      // Verify HTTP subagent timeline endpoint works with BOTH immutable `toolUseId` AND legacy `agentId`!
      const byToolUseIdRes = await fetch(
        `${baseUrl}/api/tasks/${targetClaudeTask.id}/subagents/toolu_w11_imm_1`,
      );
      assert.equal(byToolUseIdRes.status, 200);
      const byToolUseBody = (await byToolUseIdRes.json()) as {
        subagent: { id: string; status: string };
        events: UnifiedEvent[];
      };
      assert.equal(byToolUseBody.subagent.id, "toolu_w11_imm_1");
      assert.equal(byToolUseBody.subagent.status, "completed");
      assert.ok(byToolUseBody.events.length >= 1);

      const byAgentIdRes = await fetch(
        `${baseUrl}/api/tasks/${targetClaudeTask.id}/subagents/f7e6d5`,
      );
      assert.equal(byAgentIdRes.status, 200);
      const byAgentIdBody = (await byAgentIdRes.json()) as {
        subagent: { id: string; status: string };
      };
      assert.equal(byAgentIdBody.subagent.id, "toolu_w11_imm_1");

      // Also verify direct getSubagentTimeline backwards compatibility
      assert.equal(
        getSubagentTimeline(targetClaudeTask, "f7e6d5").subagent?.id,
        "toolu_w11_imm_1",
      );

      // --- C. Test P1-2 In-Place Handoff Transfer live watch + P2-1 cross-midnight & header-growth Codex subagent discovery ---
      const codexParentSid = "cx_transfer_parent_w11";
      const codexParentPath = join(oldDateDir, `rollout-2026-12-20-${codexParentSid}.jsonl`);
      writeFileSync(
        codexParentPath,
        [
          JSON.stringify({
            timestamp: new Date().toISOString(),
            type: "session_meta",
            payload: { id: codexParentSid, session_id: codexParentSid, cwd: tempRoot },
          }),
          JSON.stringify({
            timestamp: new Date().toISOString(),
            type: "response_item",
            payload: {
              type: "function_call",
              call_id: "call_w11_spawn_1",
              name: "spawn_agent",
              arguments: JSON.stringify({
                task_name: "cross_midnight_worker",
                agent_type: "worker",
                message: "Verify cross-midnight rollout discovery",
              }),
            },
          }),
        ].join("\n") + "\n",
        "utf-8",
      );

      // Seed a 0-byte rollout file in todayDateDir to ensure 0-byte files never break directory supplementation
      writeFileSync(join(todayDateDir, "rollout-empty-0byte.jsonl"), "", "utf-8");

      // Seed cross-midnight child rollout initially with ONLY session_meta (missing recipient!)
      const codexChildSid = "cx_child_cross_midnight_w11";
      const codexChildPath = join(todayDateDir, `rollout-today-${codexChildSid}.jsonl`);
      writeFileSync(
        codexChildPath,
        `${JSON.stringify({
          timestamp: new Date().toISOString(),
          type: "session_meta",
          payload: {
            id: codexChildSid,
            session_id: codexChildSid,
            parent_thread_id: codexParentSid,
          },
        })}\n`,
        "utf-8",
      );

      const codexCheckTask: TaskWorkspace = {
        id: "task_codex_p2_1",
        title: "Cross-Midnight Codex Task",
        repoPath: tempRoot,
        activeHarnessId: "codex",
        harnessSessions: { codex: codexParentSid },
        decisions: [],
        deadEnds: [],
        status: "running",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const firstCodexSubs = discoverTaskSubagents(codexCheckTask);
      assert.equal(firstCodexSubs.length, 1);
      assert.equal(firstCodexSubs[0].id, codexChildSid);
      assert.equal(firstCodexSubs[0].sourcePath, codexChildPath);

      // Now append `agent_message` with `recipient` + completion to child rollout within the 4s index TTL
      // and add a second spawn to verify `getIndexedCodexRollouts` re-checks cached entries missing `recipient`!
      appendFileSync(
        codexChildPath,
        [
          JSON.stringify({
            timestamp: new Date().toISOString(),
            type: "response_item",
            payload: {
              type: "agent_message",
              author: "/root",
              recipient: "/root/cross_midnight_worker",
              content: [{ type: "input_text", text: "Message Type: NEW_TASK\nPayload: Go" }],
            },
          }),
          JSON.stringify({
            timestamp: new Date().toISOString(),
            type: "event_msg",
            payload: {
              type: "task_complete",
              last_agent_message: "Cross-midnight subagent finished cleanly.",
            },
          }),
        ].join("\n") + "\n",
        "utf-8",
      );

      const updatedCodexSubs = discoverTaskSubagents(codexCheckTask);
      assert.equal(updatedCodexSubs.length, 1);
      assert.equal(updatedCodexSubs[0].status, "completed");
      assert.match(updatedCodexSubs[0].currentActivity ?? "", /Cross-midnight subagent finished/);

      // Trigger in-place Handoff Transfer on `targetClaudeTask` (currently watched by `ws`!) to `codex`
      // using a mock adapter mapped to `codexParentSid`, or verify in-place transfer switches activeHarnessId
      const transferAdapter: HarnessAdapter = {
        ...makeSlowTurn1Adapter("codex", "thread_id", codexParentSid),
        buildLaunchPlan: async ({ cwd }) => ({
          harnessId: "codex",
          command: process.execPath,
          args: [
            "-e",
            `console.log(${JSON.stringify(JSON.stringify({ type: "thread.started", thread_id: codexParentSid }))});`,
          ],
          cwd,
          transport: "stream-json",
        }),
      };
      registry.register(transferAdapter);

      const transferRes = await fetch(`${baseUrl}/api/handoff/preview`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          taskId: targetClaudeTask.id,
          fromHarnessId: "claude-code",
          toHarnessId: "codex",
          handoffMode: "transfer",
          commit: true,
          autoRun: true,
        }),
      });
      assert.equal(transferRes.status, 200);

      // SessionWatcher watching `targetClaudeTask` must switch primary origin to Codex and emit both historical Claude + new Codex subagents!
      await waitForCondition(() =>
        wsMessages.some(
          (m) =>
            m.type === "task_subagents_updated" &&
            m.taskId === targetClaudeTask.id &&
            m.subagents.some((s) => s.harnessId === "codex" && s.id === codexChildSid),
        ),
      );
    } finally {
      ws.close();
      await shutdown();
    }
  } finally {
    if (prevClaudeEnv === undefined) delete process.env.HANDO_CLAUDE_PROJECTS_DIR;
    else process.env.HANDO_CLAUDE_PROJECTS_DIR = prevClaudeEnv;
    if (prevCodexEnv === undefined) delete process.env.HANDO_CODEX_SESSIONS_DIR;
    else process.env.HANDO_CODEX_SESSIONS_DIR = prevCodexEnv;
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 11.4: task-search.ts deduplicates identical normalized per-task snippets while preserving distinct second hits", () => {
  clearTaskSearchCaches();
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave11-search-"));
  const dataDir = join(tempRoot, "data");

  try {
    const store = new StateStore(tempRoot, dataDir);

    // Task 1: Only duplicate-snippet hits (differing in whitespace, casing, and matchKind/eventId)
    const dupOnlyTask: TaskWorkspace = {
      id: "task_w11_dup_only",
      title: "Duplicate Snippet Session",
      repoPath: "/workspace/envoy-gateway",
      branch: "main",
      activeHarnessId: "claude-code",
      decisions: ["Stabilize   Envoy   xDS   delta   reconnect   backoff"],
      deadEnds: [],
      status: "idle",
      createdAt: "2026-12-30T05:00:00.000Z",
      updatedAt: "2026-12-30T05:05:00.000Z",
    };
    store.addTask(dupOnlyTask, [
      {
        id: "evt_dup_1",
        taskId: dupOnlyTask.id,
        harnessId: "claude-code",
        timestamp: "2026-12-30T05:01:00.000Z",
        type: "user_message",
        content: "stabilize envoy xds delta reconnect backoff",
      },
      {
        id: "evt_dup_2",
        taskId: dupOnlyTask.id,
        harnessId: "claude-code",
        timestamp: "2026-12-30T05:02:00.000Z",
        type: "assistant_message",
        content: "  Stabilize envoy XDS delta reconnect backoff  ",
      },
    ]);

    // Task 2: Two identical snippets PLUS a third distinct snippet -> should emit 2 distinct snippets
    const mixedTask: TaskWorkspace = {
      id: "task_w11_dup_plus_distinct",
      title: "Mixed Snippet Session",
      repoPath: "/workspace/envoy-gateway",
      branch: "main",
      activeHarnessId: "codex",
      decisions: [],
      deadEnds: [],
      status: "idle",
      createdAt: "2026-12-30T05:10:00.000Z",
      updatedAt: "2026-12-30T05:15:00.000Z",
    };
    store.addTask(mixedTask, [
      {
        id: "evt_mix_1",
        taskId: mixedTask.id,
        harnessId: "codex",
        timestamp: "2026-12-30T05:11:00.000Z",
        type: "user_message",
        content: "Audit delta reconnect jitter curve",
      },
      {
        id: "evt_mix_2",
        taskId: mixedTask.id,
        harnessId: "codex",
        timestamp: "2026-12-30T05:12:00.000Z",
        type: "user_message",
        content: "audit   delta  reconnect   jitter   curve",
      },
      {
        id: "evt_mix_3",
        taskId: mixedTask.id,
        harnessId: "codex",
        timestamp: "2026-12-30T05:13:00.000Z",
        type: "assistant_message",
        content: "Added exponential cap to delta reconnect timer in stream_client.ts.",
      },
    ]);

    const res = searchTasks(store, { query: "delta reconnect", limit: 15 });

    const dupOnlyHits = res.results.filter((r) => r.taskId === dupOnlyTask.id);
    assert.equal(
      dupOnlyHits.length,
      1,
      `Expected identical normalized snippets on ${dupOnlyTask.id} to deduplicate to 1 hit, got ${JSON.stringify(dupOnlyHits)}`,
    );

    const mixedHits = res.results.filter((r) => r.taskId === mixedTask.id);
    assert.equal(
      mixedHits.length,
      2,
      `Expected ${mixedTask.id} to skip duplicate second hit and select distinct third hit, got ${JSON.stringify(mixedHits)}`,
    );
    assert.notEqual(
      mixedHits[0].snippet.replace(/\s+/g, " ").trim().toLowerCase(),
      mixedHits[1].snippet.replace(/\s+/g, " ").trim().toLowerCase(),
    );
  } finally {
    clearTaskSearchCaches();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
