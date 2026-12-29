import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import type {
  ForkCompareGroup,
  GitChangedFile,
  GitFileDiffResponse,
  PromptTemplate,
  TaskWorkspace,
  WsServerMessage,
} from "@hando/protocol";
import { createDaemonServer } from "./server.js";

const execFileAsync = promisify(execFile);

function rawHttpGetStatus(port: number, rawRequestTarget: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method: "GET",
        path: rawRequestTarget,
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("Wave 3.1: persistent prompt-templates CRUD, 6 bilingual built-ins protection, and WS broadcast", async () => {
  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-w3-tpl-"));
  let daemon = createDaemonServer({
    workspaceRoot: process.cwd(),
    dataDir: tempDataDir,
    cdpPort: 9531,
  });

  await new Promise<void>((resolve) => daemon.server.listen(0, "127.0.0.1", resolve));
  let { port } = daemon.server.address() as AddressInfo;
  let baseUrl = `http://127.0.0.1:${port}`;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const wsBroadcasts: PromptTemplate[][] = [];

  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString("utf-8")) as WsServerMessage;
    if (msg.type === "prompt_templates_updated") {
      wsBroadcasts.push(msg.templates);
    }
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });

  try {
    // 1. Default 6 built-in bilingual templates
    const initRes = await fetch(`${baseUrl}/api/prompt-templates`);
    assert.equal(initRes.status, 200);
    const initData = (await initRes.json()) as { templates: PromptTemplate[] };
    const builtinSlashes = initData.templates.filter((t) => t.isBuiltin).map((t) => t.slash);
    assert.deepEqual(builtinSlashes, ["review", "arch", "bug", "test", "refactor", "summary"]);
    for (const tpl of initData.templates) {
      assert.ok(tpl.title && tpl.titleEn && tpl.content && tpl.contentEn);
    }

    // 2. Create custom template with leading slashes normalized
    const createRes = await fetch(`${baseUrl}/api/prompt-templates`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slash: "///Sec-Audit ",
        title: "安全专项审计",
        titleEn: "Security Audit",
        description: "排查鉴权与注入漏洞",
        content: "请审计当前模块的鉴权、CSRF 与路径校验逻辑。",
        contentEn: "Audit auth, CSRF, and path validation in this module.",
        category: "review",
      }),
    });
    assert.equal(createRes.status, 201);
    const createdData = (await createRes.json()) as {
      template: PromptTemplate;
      templates: PromptTemplate[];
    };
    assert.equal(createdData.template.slash, "sec-audit");
    assert.equal(createdData.template.isBuiltin, false);
    assert.equal(createdData.templates.length, 7);
    assert.equal(existsSync(join(tempDataDir, "prompt-templates.json")), true);

    // Duplicate slash collision with built-in "review" -> 400
    const dupRes = await fetch(`${baseUrl}/api/prompt-templates`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slash: "/review",
        title: "Dup",
        content: "Dup",
      }),
    });
    assert.equal(dupRes.status, 400);

    // 3. Built-in templates cannot be PATCHed or DELETEd -> 400
    const builtinId = initData.templates[0].id;
    const patchBuiltinRes = await fetch(`${baseUrl}/api/prompt-templates/${builtinId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Tamper" }),
    });
    assert.equal(patchBuiltinRes.status, 400);

    const delBuiltinRes = await fetch(`${baseUrl}/api/prompt-templates/${builtinId}`, {
      method: "DELETE",
    });
    assert.equal(delBuiltinRes.status, 400);

    // 4. Update custom template
    const patchCustomRes = await fetch(
      `${baseUrl}/api/prompt-templates/${createdData.template.id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          slash: "/sec-check",
          title: "安全深度审计 v2",
        }),
      },
    );
    assert.equal(patchCustomRes.status, 200);
    const patchedData = (await patchCustomRes.json()) as { template: PromptTemplate };
    assert.equal(patchedData.template.slash, "sec-check");
    assert.equal(patchedData.template.title, "安全深度审计 v2");

    await new Promise((r) => setTimeout(r, 60));
    assert.ok(wsBroadcasts.length >= 2, "WS must receive prompt_templates_updated broadcasts");

    // 5. Restart server against same dataDir -> custom template + 6 built-ins persist cleanly
    ws.close();
    await daemon.shutdown();

    daemon = createDaemonServer({
      workspaceRoot: process.cwd(),
      dataDir: tempDataDir,
      cdpPort: 9531,
    });
    await new Promise<void>((resolve) => daemon.server.listen(0, "127.0.0.1", resolve));
    port = (daemon.server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;

    const afterRestart = (await (
      await fetch(`${baseUrl}/api/prompt-templates`)
    ).json()) as { templates: PromptTemplate[] };
    assert.equal(afterRestart.templates.length, 7);
    assert.ok(afterRestart.templates.some((t) => t.slash === "sec-check" && !t.isBuiltin));

    // 6. Delete custom template
    const delCustomRes = await fetch(
      `${baseUrl}/api/prompt-templates/${createdData.template.id}`,
      { method: "DELETE" },
    );
    assert.equal(delCustomRes.status, 200);
    const delData = (await delCustomRes.json()) as { ok: boolean; templates: PromptTemplate[] };
    assert.equal(delData.ok, true);
    assert.equal(delData.templates.length, 6);
  } finally {
    ws.close();
    await daemon.shutdown();
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test("Wave 3.2: single-file Git diff API (tracked/renamed/deleted/untracked/binary/128KB truncation/unborn HEAD) and workspace path boundary", async () => {
  const tempRepo = mkdtempSync(join(tmpdir(), "hando-w3-git-repo-"));
  const untrustedOutsideDir = mkdtempSync(join(tmpdir(), "hando-w3-untrusted-"));
  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-w3-git-data-"));

  // First verify unborn HEAD fallback before initial commit!
  await execFileAsync("git", ["init", "-b", "main"], { cwd: tempRepo });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: tempRepo });
  await execFileAsync("git", ["config", "user.name", "Hando Test"], { cwd: tempRepo });
  writeFileSync(join(tempRepo, "unborn.ts"), "export const stage = 1;\n", "utf-8");
  await execFileAsync("git", ["add", "unborn.ts"], { cwd: tempRepo });
  writeFileSync(join(tempRepo, "unborn.ts"), "export const stage = 1;\nexport const next = 2;\n", "utf-8");

  const { server, shutdown } = createDaemonServer({
    workspaceRoot: tempRepo,
    dataDir: tempDataDir,
    cdpPort: 9532,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 0. Unborn HEAD diff works cleanly
    const unbornRes = await fetch(
      `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent(tempRepo)}&file=unborn.ts`,
    );
    assert.equal(unbornRes.status, 200);
    const unbornDiff = ((await unbornRes.json()) as { fileDiff: GitFileDiffResponse }).fileDiff;
    assert.equal(unbornDiff.status, "A");
    assert.ok(unbornDiff.additions >= 2);

    // Commit baseline files
    writeFileSync(join(tempRepo, "mod.ts"), "line1\nline2\nline3\n", "utf-8");
    writeFileSync(join(tempRepo, "to-delete.ts"), "gone1\ngone2\n", "utf-8");
    writeFileSync(join(tempRepo, "before-rename.ts"), "const a = 1;\nconst b = 2;\n", "utf-8");
    await execFileAsync("git", ["add", "."], { cwd: tempRepo });
    await execFileAsync("git", ["commit", "-m", "baseline"], { cwd: tempRepo });

    // Apply workspace mutations: M, D, R, untracked text, untracked binary, and >128KB huge untracked file
    writeFileSync(join(tempRepo, "mod.ts"), "line1\nline2_changed\nline3\nline4_added\n", "utf-8");
    rmSync(join(tempRepo, "to-delete.ts"));
    await execFileAsync("git", ["mv", "before-rename.ts", "after-rename.ts"], { cwd: tempRepo });
    writeFileSync(join(tempRepo, "after-rename.ts"), "const a = 1;\nconst b = 200;\n", "utf-8");
    mkdirSync(join(tempRepo, "新目录"), { recursive: true });
    writeFileSync(join(tempRepo, "新目录", "未跟踪.ts"), "export const hello = '世界';\nexport const ok = true;\n", "utf-8");
    writeFileSync(join(tempRepo, "logo.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
    writeFileSync(
      join(tempRepo, "huge.txt"),
      Array.from({ length: 4000 }, (_, i) => `Line ${i}: ${"中文与ASCII混合内容_".repeat(4)}`).join("\n") + "\n",
      "utf-8",
    );

    // 1. Untrusted workspace path -> 403 on both /api/workspace/git and /api/workspace/git/diff
    const untrustedGitRes = await fetch(
      `${baseUrl}/api/workspace/git?path=${encodeURIComponent(untrustedOutsideDir)}`,
    );
    assert.equal(untrustedGitRes.status, 403);

    const untrustedDiffRes = await fetch(
      `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent(untrustedOutsideDir)}&file=mod.ts`,
    );
    assert.equal(untrustedDiffRes.status, 403);

    // 2. Invalid relPath (traversal "..", leading "-", empty) -> 400
    for (const badFile of ["", "../outside.ts", "/etc/passwd", "-o/tmp/pwn"]) {
      const badRes = await fetch(
        `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent(tempRepo)}&file=${encodeURIComponent(badFile)}`,
      );
      assert.equal(badRes.status, 400, `Expected 400 for file=${badFile}`);
    }

    // 3. GET /api/workspace/git includes changedFileDetails
    const gitRes = await fetch(`${baseUrl}/api/workspace/git?path=${encodeURIComponent(tempRepo)}`);
    assert.equal(gitRes.status, 200);
    const gitSnap = ((await gitRes.json()) as { git: { changedFileDetails: GitChangedFile[] } }).git;
    assert.ok(gitSnap.changedFileDetails.some((f) => f.path === "mod.ts" && f.status === "M"));
    assert.ok(
      gitSnap.changedFileDetails.some(
        (f) => f.path === "after-rename.ts" && f.oldPath === "before-rename.ts" && f.status === "R",
      ),
    );

    // 4. Modified tracked file diff
    const modDiff = (
      (await (
        await fetch(
          `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent(tempRepo)}&file=mod.ts&context=2`,
        )
      ).json()) as { fileDiff: GitFileDiffResponse }
    ).fileDiff;
    assert.equal(modDiff.status, "M");
    assert.equal(modDiff.isBinary, false);
    assert.equal(modDiff.truncated, false);
    assert.equal(modDiff.additions, 2);
    assert.equal(modDiff.deletions, 1);
    assert.match(modDiff.diff, /\+line2_changed/);

    // 5. Renamed file diff
    const renDiff = (
      (await (
        await fetch(
          `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent(tempRepo)}&file=after-rename.ts`,
        )
      ).json()) as { fileDiff: GitFileDiffResponse }
    ).fileDiff;
    assert.equal(renDiff.status, "R");
    assert.equal(renDiff.oldPath, "before-rename.ts");
    assert.equal(renDiff.additions, 1);
    assert.equal(renDiff.deletions, 1);

    // 6. Deleted file diff
    const delDiff = (
      (await (
        await fetch(
          `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent(tempRepo)}&file=to-delete.ts`,
        )
      ).json()) as { fileDiff: GitFileDiffResponse }
    ).fileDiff;
    assert.equal(delDiff.status, "D");
    assert.equal(delDiff.additions, 0);
    assert.equal(delDiff.deletions, 2);

    // 7. Untracked file inside untracked Chinese directory (git diff --no-index exit code 1)
    const untrackedDiff = (
      (await (
        await fetch(
          `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent(tempRepo)}&file=${encodeURIComponent("新目录/未跟踪.ts")}`,
        )
      ).json()) as { fileDiff: GitFileDiffResponse }
    ).fileDiff;
    assert.equal(untrackedDiff.status, "?");
    assert.equal(untrackedDiff.isBinary, false);
    assert.equal(untrackedDiff.additions, 2);
    assert.equal(untrackedDiff.deletions, 0);
    assert.match(untrackedDiff.diff, /\+export const hello = '世界';/);

    // 8. Untracked binary file (null byte in first 8KB)
    const binDiff = (
      (await (
        await fetch(
          `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent(tempRepo)}&file=logo.bin`,
        )
      ).json()) as { fileDiff: GitFileDiffResponse }
    ).fileDiff;
    assert.equal(binDiff.status, "?");
    assert.equal(binDiff.isBinary, true);
    assert.equal(binDiff.additions, 0);
    assert.equal(binDiff.deletions, 0);

    // 9. >128KB diff truncation
    const hugeDiff = (
      (await (
        await fetch(
          `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent(tempRepo)}&file=huge.txt`,
        )
      ).json()) as { fileDiff: GitFileDiffResponse }
    ).fileDiff;
    assert.equal(hugeDiff.truncated, true);
    assert.equal(hugeDiff.additions, 4000);
    assert.ok(Buffer.byteLength(hugeDiff.diff, "utf-8") <= 128 * 1024);
  } finally {
    await shutdown();
    rmSync(tempRepo, { recursive: true, force: true });
    rmSync(untrustedOutsideDir, { recursive: true, force: true });
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test("Wave 3.3: POST /api/fork-compare/:groupId/pick-winner records winner, cleans loser worktree, and broadcasts", async () => {
  const tempRepo = mkdtempSync(join(tmpdir(), "hando-w3-fork-repo-"));
  const tempDataDir = mkdtempSync(join(tmpdir(), "hando-w3-fork-data-"));

  await execFileAsync("git", ["init", "-b", "main"], { cwd: tempRepo });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: tempRepo });
  await execFileAsync("git", ["config", "user.name", "Hando Test"], { cwd: tempRepo });
  writeFileSync(join(tempRepo, "app.ts"), "export const v = 1;\n", "utf-8");
  await execFileAsync("git", ["add", "."], { cwd: tempRepo });
  await execFileAsync("git", ["commit", "-m", "init"], { cwd: tempRepo });

  const { server, shutdown } = createDaemonServer({
    workspaceRoot: tempRepo,
    dataDir: tempDataDir,
    cdpPort: 9533,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);

  const groupUpdates: ForkCompareGroup[] = [];
  const taskUpdates: TaskWorkspace[] = [];
  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString("utf-8")) as WsServerMessage;
    if (msg.type === "fork_group_updated") groupUpdates.push(msg.group);
    if (msg.type === "task_updated") taskUpdates.push(msg.task);
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });

  try {
    const forkRes = await fetch(`${baseUrl}/api/fork-compare`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        repoPath: tempRepo,
        prompt: "Compare caching implementations",
        harnessA: "claude-code",
        harnessB: "codex",
        useWorktrees: true,
        autoRun: false,
      }),
    });
    assert.equal(forkRes.status, 201);
    const { group, leftTask, rightTask } = (await forkRes.json()) as {
      group: ForkCompareGroup;
      leftTask: TaskWorkspace;
      rightTask: TaskWorkspace;
    };
    assert.ok(leftTask.worktreePath && existsSync(leftTask.worktreePath));
    assert.ok(rightTask.worktreePath && existsSync(rightTask.worktreePath));
    const loserOldWorktree = rightTask.worktreePath!;
    const loserOldBranch = rightTask.branch!;

    // Invalid group -> 404; invalid winnerTaskId -> 400
    const missingGroupRes = await fetch(`${baseUrl}/api/fork-compare/fork_missing/pick-winner`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ winnerTaskId: leftTask.id }),
    });
    assert.equal(missingGroupRes.status, 404);

    const invalidWinnerRes = await fetch(
      `${baseUrl}/api/fork-compare/${group.id}/pick-winner`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ winnerTaskId: "task_someone_else" }),
      },
    );
    assert.equal(invalidWinnerRes.status, 400);

    // Pick leftTask as winner and cleanup loser (rightTask) worktree
    const pickRes = await fetch(`${baseUrl}/api/fork-compare/${group.id}/pick-winner`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        winnerTaskId: leftTask.id,
        cleanupLoserWorktree: true,
      }),
    });
    assert.equal(pickRes.status, 200);
    const pickData = (await pickRes.json()) as {
      group: ForkCompareGroup;
      winnerTask: TaskWorkspace;
    };
    assert.equal(pickData.group.winnerTaskId, leftTask.id);
    assert.equal(pickData.winnerTask.id, leftTask.id);

    // Winner worktree stays intact; loser worktree & temporary hando/* branch are removed
    assert.equal(existsSync(leftTask.worktreePath!), true);
    assert.equal(existsSync(loserOldWorktree), false);
    const { stdout: branchCheck } = await execFileAsync(
      "git",
      ["branch", "--list", loserOldBranch],
      { cwd: tempRepo },
    );
    assert.equal(branchCheck.trim(), "");

    await new Promise((r) => setTimeout(r, 60));
    assert.ok(groupUpdates.some((g) => g.id === group.id && g.winnerTaskId === leftTask.id));
    assert.ok(taskUpdates.some((t) => t.id === rightTask.id && t.worktreePath === undefined));
  } finally {
    ws.close();
    await shutdown();
    rmSync(tempRepo, { recursive: true, force: true });
    rmSync(tempDataDir, { recursive: true, force: true });
  }
});

test("Wave 3.4: single-port static webDistDir hosting, cache headers, SPA fallback, API 404 isolation, and traversal blocking", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-w3-static-"));
  const webDistDir = join(tempRoot, "dist");
  const assetsDir = join(webDistDir, "assets");
  const dataDir = join(tempRoot, "data");
  mkdirSync(assetsDir, { recursive: true });

  const secretOutsideFile = join(tempRoot, "outside-secret.txt");
  writeFileSync(secretOutsideFile, "TOP_SECRET_DO_NOT_SERVE", "utf-8");
  writeFileSync(
    join(webDistDir, "index.html"),
    "<!doctype html><html><body><div id=\"root\">Hando SPA</div></body></html>",
    "utf-8",
  );
  writeFileSync(join(assetsDir, "index-hash123.js"), "console.log('hando-bundle');", "utf-8");
  writeFileSync(join(assetsDir, "theme-hash123.css"), "body { margin: 0; }", "utf-8");
  symlinkSync(secretOutsideFile, join(webDistDir, "escape-link.txt"));

  const { server, shutdown } = createDaemonServer({
    workspaceRoot: process.cwd(),
    dataDir,
    webDistDir,
    cdpPort: 9534,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Root "/" serves index.html with no-cache
    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.headers.get("content-type") ?? "", /text\/html/);
    assert.equal(rootRes.headers.get("cache-control"), "no-cache");
    assert.equal(rootRes.headers.get("x-content-type-options"), "nosniff");
    assert.match(await rootRes.text(), /Hando SPA/);

    // 2. Hashed asset under /assets/ serves immutable cache header + correct MIME (GET & HEAD)
    const jsRes = await fetch(`${baseUrl}/assets/index-hash123.js`);
    assert.equal(jsRes.status, 200);
    assert.match(jsRes.headers.get("content-type") ?? "", /javascript/);
    assert.equal(jsRes.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(await jsRes.text(), "console.log('hando-bundle');");

    const headCssRes = await fetch(`${baseUrl}/assets/theme-hash123.css`, { method: "HEAD" });
    assert.equal(headCssRes.status, 200);
    assert.match(headCssRes.headers.get("content-type") ?? "", /text\/css/);
    assert.equal(await headCssRes.text(), "");

    // 3. Extensionless client route falls back to SPA index.html
    const spaRes = await fetch(`${baseUrl}/workspace/tasks/task_123`);
    assert.equal(spaRes.status, 200);
    assert.equal(spaRes.headers.get("cache-control"), "no-cache");
    assert.match(await spaRes.text(), /Hando SPA/);

    // 4. Missing asset with extension returns 404 (must NOT return index.html)
    const missingAssetRes = await fetch(`${baseUrl}/assets/nonexistent.js`);
    assert.equal(missingAssetRes.status, 404);

    // 5. Unknown /api/* route still returns JSON 404
    const api404Res = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(api404Res.status, 404);
    const api404Body = (await api404Res.json()) as { error: string };
    assert.equal(api404Body.error, "Not found");

    // 6. Path traversal & symlink escapes blocked with 403 (both with extension and extensionless over raw HTTP wire)
    // Note: Node's fetch() normalizes /%2e%2e/ on the client before sending, so use raw HTTP requests to send literal /%2e%2e/ & /../ over TCP.
    const encodedTraversal1Status = await rawHttpGetStatus(port, "/%2e%2e/outside-secret.txt");
    assert.equal(encodedTraversal1Status, 403);

    const encodedTraversalNoExtStatus = await rawHttpGetStatus(port, "/%2e%2e/outside-secret");
    assert.equal(encodedTraversalNoExtStatus, 403);

    const nestedTraversalStatus = await rawHttpGetStatus(port, "/assets/../../outside-secret.txt");
    assert.equal(nestedTraversalStatus, 403);

    const rawTraversalStatus = await rawHttpGetStatus(port, "/../outside-secret.txt");
    assert.equal(rawTraversalStatus, 403);

    const symlinkEscapeRes = await fetch(`${baseUrl}/escape-link.txt`);
    assert.equal(symlinkEscapeRes.status, 403);
  } finally {
    await shutdown();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
