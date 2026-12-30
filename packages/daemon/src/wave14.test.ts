import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  GitServiceError,
  inspectGitCommitDetail,
  inspectGitCommitLog,
  parseGitDiffTreeNameStatusZ,
  type GitCommitFileDiffResponse,
  type GitCommitLogResponse,
  type GitCommitSummaryResponse,
} from "./git-service.js";
import { createDaemonServer } from "./server.js";

const require = createRequire(import.meta.url);

function initTestGitRepo(repoDir: string): void {
  execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "wave14@hando.local"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Wave 14 Engineer"], { cwd: repoDir });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: repoDir });
}

test("Wave 14.1: GET /api/workspace/git/log handles non-git dirs, unborn-HEAD repos, multi-commit ordering & limit clamping (1..50), and rejects untrusted ?path= with 403", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave14-log-"));
  const workspaceDir = join(tempRoot, "workspace");
  const nonGitDir = join(workspaceDir, "plain-folder");
  const unbornRepoDir = join(workspaceDir, "unborn-repo");
  const multiRepoDir = join(workspaceDir, "multi-repo");
  const outsideDir = join(tempRoot, "outside-untrusted");
  const dataDir = join(tempRoot, "data");

  mkdirSync(nonGitDir, { recursive: true });
  mkdirSync(unbornRepoDir, { recursive: true });
  mkdirSync(multiRepoDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  // 1. Unborn-HEAD repo (git init, 0 commits, plus staged file)
  initTestGitRepo(unbornRepoDir);
  writeFileSync(join(unbornRepoDir, "draft.ts"), "export const DRAFT = true;\n", "utf-8");
  execFileSync("git", ["add", "draft.ts"], { cwd: unbornRepoDir });

  // 2. Outside git repo (must NEVER be accessible)
  initTestGitRepo(outsideDir);
  writeFileSync(join(outsideDir, "secret.txt"), "OUTSIDE SECRET\n", "utf-8");
  execFileSync("git", ["add", "secret.txt"], { cwd: outsideDir });
  execFileSync("git", ["commit", "-m", "outside secret commit"], {
    cwd: outsideDir,
    stdio: "ignore",
  });
  symlinkSync(outsideDir, join(workspaceDir, "escape_symlink_repo"));

  // 3. Multi-commit repo with 55 commits to verify ordering, metadata, default limit (20), and clamping (1..50)
  initTestGitRepo(multiRepoDir);
  const createdShas: string[] = [];
  for (let i = 1; i <= 55; i++) {
    writeFileSync(join(multiRepoDir, "counter.ts"), `export const STEP = ${i};\n`, "utf-8");
    execFileSync("git", ["add", "counter.ts"], { cwd: multiRepoDir });
    const authorName = i === 55 ? "Alice Agent" : `Builder ${i}`;
    const commitDate = `2026-12-${String(((i - 1) % 28) + 1).padStart(2, "0")}T10:00:${String(i % 60).padStart(2, "0")}Z`;
    execFileSync("git", ["commit", "-m", `Commit #${i}: update step to ${i}`], {
      cwd: multiRepoDir,
      stdio: "ignore",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: authorName,
        GIT_AUTHOR_EMAIL: "alice@hando.local",
        GIT_AUTHOR_DATE: commitDate,
        GIT_COMMITTER_NAME: authorName,
        GIT_COMMITTER_EMAIL: "alice@hando.local",
        GIT_COMMITTER_DATE: commitDate,
      },
    });
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: multiRepoDir,
      encoding: "utf-8",
    }).trim();
    createdShas.push(sha);
  }

  try {
    // Direct unit check on non-git dir
    const nonGitLog = await inspectGitCommitLog(nonGitDir);
    assert.deepEqual(nonGitLog, { available: false, commits: [] });

    const { server, shutdown } = createDaemonServer({
      workspaceRoot: workspaceDir,
      dataDir,
      cdpPort: 9961,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // A. Non-git workspace directory -> HTTP 200 { available: false, commits: [] }
      const nonGitRes = await fetch(
        `${baseUrl}/api/workspace/git/log?path=${encodeURIComponent(nonGitDir)}`,
      );
      assert.equal(nonGitRes.status, 200);
      const nonGitBody = (await nonGitRes.json()) as GitCommitLogResponse;
      assert.equal(nonGitBody.available, false);
      assert.deepEqual(nonGitBody.commits, []);

      // B. Unborn-HEAD repo (0 commits) -> HTTP 200 { available: true, branch, commits: [] }
      const unbornRes = await fetch(
        `${baseUrl}/api/workspace/git/log?path=${encodeURIComponent(unbornRepoDir)}`,
      );
      assert.equal(unbornRes.status, 200);
      const unbornBody = (await unbornRes.json()) as GitCommitLogResponse;
      assert.equal(unbornBody.available, true);
      assert.ok(
        typeof unbornBody.branch === "string" && unbornBody.branch.length > 0,
        `Expected unborn repo to report active branch name, got ${JSON.stringify(unbornBody)}`,
      );
      assert.deepEqual(unbornBody.commits, []);

      // C. Multi-commit repo: default limit = 20, reverse chronological ordering, metadata fields
      const defaultRes = await fetch(
        `${baseUrl}/api/workspace/git/log?path=${encodeURIComponent(multiRepoDir)}`,
      );
      assert.equal(defaultRes.status, 200);
      const defaultBody = (await defaultRes.json()) as GitCommitLogResponse;
      assert.equal(defaultBody.available, true);
      assert.ok(defaultBody.branch);
      assert.equal(defaultBody.commits.length, 20);

      const latest = defaultBody.commits[0];
      const expectedLatestSha = createdShas[createdShas.length - 1];
      assert.equal(latest.sha, expectedLatestSha);
      assert.ok(
        expectedLatestSha.startsWith(latest.shortSha) && latest.shortSha.length >= 7,
        `Expected shortSha ${latest.shortSha} to match prefix of ${expectedLatestSha}`,
      );
      assert.equal(latest.subject, "Commit #55: update step to 55");
      assert.equal(latest.authorName, "Alice Agent");
      assert.ok(
        Number.isFinite(Date.parse(latest.authoredAt)),
        `Expected ISO 8601 authoredAt, got ${latest.authoredAt}`,
      );
      assert.equal(defaultBody.commits[1].sha, createdShas[createdShas.length - 2]);
      assert.equal(defaultBody.commits[19].sha, createdShas[createdShas.length - 20]);

      // D. Limit clamping: limit=0 and limit=-5 -> 1; limit=3 -> 3; limit=500 -> 50
      const minClampRes = await fetch(
        `${baseUrl}/api/workspace/git/log?path=${encodeURIComponent(multiRepoDir)}&limit=0`,
      );
      assert.equal(minClampRes.status, 200);
      const minClampBody = (await minClampRes.json()) as GitCommitLogResponse;
      assert.equal(minClampBody.commits.length, 1);
      assert.equal(minClampBody.commits[0].sha, expectedLatestSha);

      const negClampRes = await fetch(
        `${baseUrl}/api/workspace/git/log?path=${encodeURIComponent(multiRepoDir)}&limit=-5`,
      );
      assert.equal(negClampRes.status, 200);
      assert.equal(((await negClampRes.json()) as GitCommitLogResponse).commits.length, 1);

      const threeRes = await fetch(
        `${baseUrl}/api/workspace/git/log?path=${encodeURIComponent(multiRepoDir)}&limit=3`,
      );
      assert.equal(threeRes.status, 200);
      assert.equal(((await threeRes.json()) as GitCommitLogResponse).commits.length, 3);

      const maxClampRes = await fetch(
        `${baseUrl}/api/workspace/git/log?path=${encodeURIComponent(multiRepoDir)}&limit=500`,
      );
      assert.equal(maxClampRes.status, 200);
      const maxClampBody = (await maxClampRes.json()) as GitCommitLogResponse;
      assert.equal(maxClampBody.commits.length, 50);
      assert.equal(maxClampBody.commits[49].sha, createdShas[createdShas.length - 50]);

      // E. Untrusted ?path= rejection (403) + zero pre-sandbox fs probes on outside/UNC paths
      const cjsFs = require("node:fs") as typeof import("node:fs");
      const origExistsSync = cjsFs.existsSync;
      const origLstatSync = cjsFs.lstatSync;
      const origStatSync = cjsFs.statSync;
      const origRealpathSync = cjsFs.realpathSync;
      const probedPaths: string[] = [];

      cjsFs.existsSync = ((p: import("node:fs").PathLike) => {
        probedPaths.push(String(p));
        return origExistsSync(p);
      }) as typeof cjsFs.existsSync;
      cjsFs.lstatSync = ((p: import("node:fs").PathLike, opts?: unknown) => {
        probedPaths.push(String(p));
        return (origLstatSync as (path: unknown, options?: unknown) => unknown)(p, opts);
      }) as typeof cjsFs.lstatSync;
      cjsFs.statSync = ((p: import("node:fs").PathLike, opts?: unknown) => {
        probedPaths.push(String(p));
        return (origStatSync as (path: unknown, options?: unknown) => unknown)(p, opts);
      }) as typeof cjsFs.statSync;
      const wrappedRealpath = ((p: import("node:fs").PathLike, opts?: unknown) => {
        probedPaths.push(String(p));
        return (origRealpathSync as (path: unknown, options?: unknown) => unknown)(p, opts);
      }) as typeof cjsFs.realpathSync;
      wrappedRealpath.native = origRealpathSync.native;
      cjsFs.realpathSync = wrappedRealpath;
      syncBuiltinESMExports();

      try {
        for (const untrusted of ["\\\\evil.example\\share", "/etc", outsideDir]) {
          probedPaths.length = 0;
          const [logUntrustedRes, commitUntrustedRes] = await Promise.all([
            fetch(`${baseUrl}/api/workspace/git/log?path=${encodeURIComponent(untrusted)}`),
            fetch(
              `${baseUrl}/api/workspace/git/commit?path=${encodeURIComponent(untrusted)}&sha=${expectedLatestSha}`,
            ),
          ]);
          assert.equal(logUntrustedRes.status, 403);
          assert.equal(commitUntrustedRes.status, 403);

          const leaked = probedPaths.filter(
            (p) =>
              p.includes("evil.example") ||
              p === "/etc" ||
              p.startsWith("/etc/") ||
              p.includes("outside-untrusted"),
          );
          assert.deepEqual(leaked, []);
        }
      } finally {
        cjsFs.existsSync = origExistsSync;
        cjsFs.lstatSync = origLstatSync;
        cjsFs.statSync = origStatSync;
        cjsFs.realpathSync = origRealpathSync;
        syncBuiltinESMExports();
      }

      // Escaping symlink inside workspace -> 403 on both routes
      const escapingSymlink = join(workspaceDir, "escape_symlink_repo");
      const escLogRes = await fetch(
        `${baseUrl}/api/workspace/git/log?path=${encodeURIComponent(escapingSymlink)}`,
      );
      assert.equal(escLogRes.status, 403);
      const escCommitRes = await fetch(
        `${baseUrl}/api/workspace/git/commit?path=${encodeURIComponent(escapingSymlink)}&sha=${expectedLatestSha}`,
      );
      assert.equal(escCommitRes.status, 403);
    } finally {
      await shutdown();
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 14.2: GET /api/workspace/git/commit inspects initial root commit (--root), modify/add/delete/rename commits, and leading/trailing space filenames", async () => {
  // Direct unit check on NUL-delimited diff-tree parser
  const parsedTokens = parseGitDiffTreeNameStatusZ(
    [
      "A",
      " leading.ts",
      "M",
      "trailing.ts ",
      "D",
      "removed.ts",
      "R095",
      " old-space.ts ",
      " new-space.ts ",
      "C100",
      "src/base.ts",
      "src/copied.ts",
      "T",
      "mode-changed.sh",
      "",
    ].join("\0"),
  );
  assert.deepEqual(parsedTokens, [
    { path: " leading.ts", status: "A" },
    { path: "trailing.ts ", status: "M" },
    { path: "removed.ts", status: "D" },
    { path: " new-space.ts ", oldPath: " old-space.ts ", status: "R" },
    { path: "src/copied.ts", oldPath: "src/base.ts", status: "A" },
    { path: "mode-changed.sh", status: "M" },
  ]);

  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave14-commit-"));
  const repoDir = join(tempRoot, "repo");
  const dataDir = join(tempRoot, "data");
  mkdirSync(join(repoDir, " spaced dir "), { recursive: true });

  try {
    initTestGitRepo(repoDir);

    const fileModify = "src/app.ts";
    const fileDelete = "src/obsolete.ts";
    const fileRenameOld = " old-service.ts ";
    const fileRenameNew = " new-service.ts ";
    const fileLeading = " leading-note.ts";
    const fileTrailing = "trailing-note.ts ";
    const fileNestedSpace = " spaced dir / inner.ts ";

    mkdirSync(join(repoDir, "src"), { recursive: true });
    writeFileSync(
      join(repoDir, fileModify),
      "export const VERSION = 1;\nexport const NAME = 'hando';\n",
      "utf-8",
    );
    writeFileSync(join(repoDir, fileDelete), "export const LEGACY = true;\n", "utf-8");
    writeFileSync(
      join(repoDir, fileRenameOld),
      [
        "export function runService() {",
        "  const step1 = 'alpha';",
        "  const step2 = 'beta';",
        "  const step3 = 'gamma';",
        "  return `${step1}-${step2}-${step3}`;",
        "}",
        "",
      ].join("\n"),
      "utf-8",
    );
    writeFileSync(join(repoDir, fileLeading), "export const LEADING = 'root';\n", "utf-8");

    execFileSync("git", ["add", "-A"], { cwd: repoDir });
    execFileSync(
      "git",
      ["commit", "-m", "Initial root commit", "-m", "Bootstrapped core files with spaced names."],
      { cwd: repoDir, stdio: "ignore" },
    );
    const rootSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoDir,
      encoding: "utf-8",
    }).trim();

    // Commit #2: Modify + Add (including trailing & nested space files) + Delete + Rename (with leading/trailing spaces)
    writeFileSync(
      join(repoDir, fileModify),
      "export const VERSION = 2;\nexport const NAME = 'hando';\n",
      "utf-8",
    );
    unlinkSync(join(repoDir, fileDelete));
    execFileSync("git", ["mv", fileRenameOld, fileRenameNew], { cwd: repoDir });
    writeFileSync(
      join(repoDir, fileRenameNew),
      [
        "export function runService() {",
        "  const step1 = 'alpha';",
        "  const step2 = 'beta';",
        "  const step3 = 'gamma-v2';",
        "  return `${step1}-${step2}-${step3}`;",
        "}",
        "",
      ].join("\n"),
      "utf-8",
    );
    writeFileSync(join(repoDir, fileLeading), "export const LEADING = 'updated';\n", "utf-8");
    writeFileSync(join(repoDir, fileTrailing), "export const TRAILING = 42;\n", "utf-8");
    writeFileSync(join(repoDir, fileNestedSpace), "export const NESTED_SPACE = true;\n", "utf-8");

    execFileSync("git", ["add", "-A"], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "Multi-operation commit (M/A/D/R + spaces)"], {
      cwd: repoDir,
      stdio: "ignore",
    });
    const secondSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoDir,
      encoding: "utf-8",
    }).trim();

    // Working tree is now 100% CLEAN (simulating AI Agent having already run `git commit`)!
    const porcelainAfter = execFileSync("git", ["status", "--porcelain"], {
      cwd: repoDir,
      encoding: "utf-8",
    });
    assert.equal(porcelainAfter, "");

    const { server, shutdown } = createDaemonServer({
      workspaceRoot: repoDir,
      dataDir,
      cdpPort: 9962,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Inspect Initial Root Commit (--root) in Mode A
      const rootSummaryRes = await fetch(
        `${baseUrl}/api/workspace/git/commit?path=${encodeURIComponent(repoDir)}&sha=${rootSha}`,
      );
      assert.equal(rootSummaryRes.status, 200);
      const rootSummary = (await rootSummaryRes.json()) as GitCommitSummaryResponse;
      assert.equal(rootSummary.sha, rootSha);
      assert.ok(rootSha.startsWith(rootSummary.shortSha));
      assert.equal(rootSummary.subject, "Initial root commit");
      assert.equal(rootSummary.body, "Bootstrapped core files with spaced names.");
      assert.equal(rootSummary.authorName, "Wave 14 Engineer");
      assert.ok(Number.isFinite(Date.parse(rootSummary.authoredAt)));
      assert.ok(rootSummary.diffStat.includes("4 files changed"));

      const rootByPath = new Map(rootSummary.changedFiles.map((f) => [f.path, f]));
      assert.equal(rootSummary.changedFiles.length, 4);
      assert.deepEqual(rootByPath.get(fileModify), { path: fileModify, status: "A" });
      assert.deepEqual(rootByPath.get(fileDelete), { path: fileDelete, status: "A" });
      assert.deepEqual(rootByPath.get(fileRenameOld), { path: fileRenameOld, status: "A" });
      assert.deepEqual(rootByPath.get(fileLeading), { path: fileLeading, status: "A" });

      // Mode A also triggers when ?file= is empty string
      const emptyFileParamRes = await fetch(
        `${baseUrl}/api/workspace/git/commit?path=${encodeURIComponent(repoDir)}&sha=${rootSha}&file=`,
      );
      assert.equal(emptyFileParamRes.status, 200);
      const emptyFileSummary = (await emptyFileParamRes.json()) as GitCommitSummaryResponse;
      assert.equal(emptyFileSummary.changedFiles.length, 4);

      // Mode B on Initial Root Commit (--root) including leading-space file
      const rootFileDiffRes = await fetch(
        `${baseUrl}/api/workspace/git/commit?path=${encodeURIComponent(repoDir)}&sha=${rootSha}&file=${encodeURIComponent(fileLeading)}`,
      );
      assert.equal(rootFileDiffRes.status, 200);
      const rootFileDiff = (await rootFileDiffRes.json()) as GitCommitFileDiffResponse;
      assert.equal(rootFileDiff.sha, rootSha);
      assert.equal(rootFileDiff.file, fileLeading);
      assert.equal(rootFileDiff.status, "A");
      assert.equal(rootFileDiff.isBinary, false);
      assert.equal(rootFileDiff.truncated, false);
      assert.ok(rootFileDiff.diff.includes("+export const LEADING = 'root';"));

      // 2. Inspect Commit #2 (M / A / D / R + leading/trailing spaces) in Mode A
      const secondSummaryRes = await fetch(
        `${baseUrl}/api/workspace/git/commit?path=${encodeURIComponent(repoDir)}&sha=${secondSha}`,
      );
      assert.equal(secondSummaryRes.status, 200);
      const secondSummary = (await secondSummaryRes.json()) as GitCommitSummaryResponse;
      assert.equal(secondSummary.sha, secondSha);
      assert.equal(secondSummary.subject, "Multi-operation commit (M/A/D/R + spaces)");
      assert.equal(secondSummary.body, undefined);
      assert.ok(secondSummary.diffStat.length > 0);

      const secondByPath = new Map(secondSummary.changedFiles.map((f) => [f.path, f]));
      assert.deepEqual(secondByPath.get(fileModify), { path: fileModify, status: "M" });
      assert.deepEqual(secondByPath.get(fileDelete), { path: fileDelete, status: "D" });
      assert.deepEqual(secondByPath.get(fileRenameNew), {
        path: fileRenameNew,
        oldPath: fileRenameOld,
        status: "R",
      });
      assert.deepEqual(secondByPath.get(fileLeading), { path: fileLeading, status: "M" });
      assert.deepEqual(secondByPath.get(fileTrailing), { path: fileTrailing, status: "A" });
      assert.deepEqual(secondByPath.get(fileNestedSpace), { path: fileNestedSpace, status: "A" });

      // 3. Mode B per-file diffs across M, D (deleted from disk!), R (with oldPath), and leading/trailing spaces
      const perFileChecks: Array<{
        file: string;
        status: "M" | "A" | "D" | "R";
        oldPath?: string;
        expectedSnippets: string[];
      }> = [
        {
          file: fileModify,
          status: "M",
          expectedSnippets: ["-export const VERSION = 1;", "+export const VERSION = 2;"],
        },
        {
          file: fileDelete,
          status: "D",
          expectedSnippets: ["deleted file mode", "-export const LEGACY = true;"],
        },
        {
          file: fileRenameNew,
          status: "R",
          oldPath: fileRenameOld,
          expectedSnippets: [
            `rename from ${fileRenameOld}`,
            `rename to ${fileRenameNew}`,
            "-  const step3 = 'gamma';",
            "+  const step3 = 'gamma-v2';",
          ],
        },
        {
          file: fileLeading,
          status: "M",
          expectedSnippets: [
            "-export const LEADING = 'root';",
            "+export const LEADING = 'updated';",
          ],
        },
        {
          file: fileTrailing,
          status: "A",
          expectedSnippets: ["+export const TRAILING = 42;"],
        },
        {
          file: fileNestedSpace,
          status: "A",
          expectedSnippets: ["+export const NESTED_SPACE = true;"],
        },
      ];

      for (const check of perFileChecks) {
        const res = await fetch(
          `${baseUrl}/api/workspace/git/commit?path=${encodeURIComponent(repoDir)}&sha=${secondSha.slice(0, 8)}&file=${encodeURIComponent(check.file)}`,
        );
        assert.equal(res.status, 200, `Expected 200 for ${JSON.stringify(check.file)}`);
        const detail = (await res.json()) as GitCommitFileDiffResponse;
        assert.equal(detail.sha, secondSha);
        assert.equal(detail.file, check.file);
        assert.equal(detail.status, check.status);
        assert.equal(detail.oldPath, check.oldPath);
        assert.equal(detail.isBinary, false);
        assert.equal(detail.truncated, false);
        for (const snippet of check.expectedSnippets) {
          assert.ok(
            detail.diff.includes(snippet),
            `Expected diff for ${JSON.stringify(check.file)} to include ${JSON.stringify(snippet)}, got:\n${detail.diff}`,
          );
        }
      }
    } finally {
      await shutdown();
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 14.3: GET /api/workspace/git/commit detects binary commits (PNG + forced-text NUL bytes) and truncates >256KB multi-byte UTF-8 diffs safely without broken UTF-8 tails", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave14-bin-utf8-"));
  const repoDir = join(tempRoot, "repo");
  const dataDir = join(tempRoot, "data");
  mkdirSync(repoDir, { recursive: true });

  try {
    initTestGitRepo(repoDir);

    // 1. Standard binary file + forced-text binary file (via .gitattributes diff=text so NUL bytes appear in stdout)
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52,
    ]);
    writeFileSync(join(repoDir, "logo.png"), pngBytes);
    writeFileSync(join(repoDir, ".gitattributes"), "*.rawbin diff\n", "utf-8");
    writeFileSync(join(repoDir, "payload.rawbin"), Buffer.from("HEAD\x00RAW_BINARY_DATA\x00\n"));

    // 2. Huge >256KB multi-byte UTF-8 file (4-byte emojis + 3-byte CJK)
    const multiByteLine = "🚀🔥✨多字节UTF8安全截断边界验证-HandoCommitDiffLine-0123456789\n";
    const repeatCount = Math.ceil((340 * 1024) / Buffer.byteLength(multiByteLine, "utf-8"));
    writeFileSync(join(repoDir, "huge-utf8.txt"), multiByteLine.repeat(repeatCount), "utf-8");

    execFileSync("git", ["add", "-A"], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "Binary and huge UTF-8 commit"], {
      cwd: repoDir,
      stdio: "ignore",
    });
    const commitSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoDir,
      encoding: "utf-8",
    }).trim();

    const { server, shutdown } = createDaemonServer({
      workspaceRoot: repoDir,
      dataDir,
      cdpPort: 9963,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // A. Standard PNG binary diff ("Binary files ... differ")
      const pngRes = await fetch(
        `${baseUrl}/api/workspace/git/commit?path=${encodeURIComponent(repoDir)}&sha=${commitSha}&file=logo.png`,
      );
      assert.equal(pngRes.status, 200);
      const pngDiff = (await pngRes.json()) as GitCommitFileDiffResponse;
      assert.equal(pngDiff.sha, commitSha);
      assert.equal(pngDiff.file, "logo.png");
      assert.equal(pngDiff.status, "A");
      assert.equal(pngDiff.isBinary, true);
      assert.equal(pngDiff.truncated, false);

      // B. Forced-text binary diff containing raw \0 byte in first 8KB
      const rawBinRes = await fetch(
        `${baseUrl}/api/workspace/git/commit?path=${encodeURIComponent(repoDir)}&sha=${commitSha}&file=payload.rawbin`,
      );
      assert.equal(rawBinRes.status, 200);
      const rawBinDiff = (await rawBinRes.json()) as GitCommitFileDiffResponse;
      assert.equal(rawBinDiff.isBinary, true);
      assert.equal(rawBinDiff.diff, "");

      // C. Huge >256KB multi-byte UTF-8 diff truncated cleanly at <=256KB with zero U+FFFD replacement chars
      const hugeRes = await fetch(
        `${baseUrl}/api/workspace/git/commit?path=${encodeURIComponent(repoDir)}&sha=${commitSha}&file=huge-utf8.txt`,
      );
      assert.equal(hugeRes.status, 200);
      const hugeDiff = (await hugeRes.json()) as GitCommitFileDiffResponse;
      assert.equal(hugeDiff.isBinary, false);
      assert.equal(hugeDiff.truncated, true);
      const diffBytes = Buffer.byteLength(hugeDiff.diff, "utf-8");
      assert.ok(
        diffBytes <= 256 * 1024 && diffBytes >= 256 * 1024 - 4,
        `Expected UTF-8 safe truncation right at 256KB boundary, got ${diffBytes} bytes`,
      );
      assert.equal(
        hugeDiff.diff.includes("\uFFFD"),
        false,
        "Truncated diff must never contain broken UTF-8 U+FFFD replacement character",
      );
    } finally {
      await shutdown();
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 14.4: GET /api/workspace/git/commit enforces strict SHA validation (400), unknown/non-commit SHA (404), and file traversal/flag/NUL validation (400/403)", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave14-sec-"));
  const repoDir = join(tempRoot, "repo");
  const outsideDir = join(tempRoot, "outside");
  const dataDir = join(tempRoot, "data");
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  try {
    initTestGitRepo(repoDir);
    writeFileSync(join(repoDir, "index.ts"), "export const SAFE = 1;\n", "utf-8");
    writeFileSync(join(outsideDir, "secret.txt"), "SECRET\n", "utf-8");
    execFileSync("git", ["add", "index.ts"], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "safe init"], { cwd: repoDir, stdio: "ignore" });

    const validCommitSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repoDir,
      encoding: "utf-8",
    }).trim();
    const blobSha = execFileSync("git", ["rev-parse", "HEAD:index.ts"], {
      cwd: repoDir,
      encoding: "utf-8",
    }).trim();

    symlinkSync(outsideDir, join(repoDir, "escape_dir"));

    // Direct unit checks on inspectGitCommitDetail error codes
    for (const badSha of [
      "",
      "-n",
      "--help",
      "--output=/tmp/pwn",
      "HEAD",
      "HEAD~1",
      "abc;rm",
      "abcd123..ef01234",
      "123456",
      "a".repeat(41),
      ` ${validCommitSha}`,
      `${validCommitSha} `,
    ]) {
      await assert.rejects(
        () => inspectGitCommitDetail(repoDir, badSha),
        (err: unknown) => err instanceof GitServiceError && err.statusCode === 400,
        `Expected GitServiceError(400) for invalid sha ${JSON.stringify(badSha)}`,
      );
    }

    const { server, shutdown } = createDaemonServer({
      workspaceRoot: repoDir,
      dataDir,
      cdpPort: 9964,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Invalid SHAs -> 400
      for (const badSha of [
        "",
        "-n",
        "--format=%H",
        "HEAD~1",
        "abc;rm",
        "1234567..89abcdef",
        "deadbe",
        "f".repeat(41),
        `${validCommitSha.slice(0, 7)} `,
      ]) {
        const res = await fetch(
          `${baseUrl}/api/workspace/git/commit?sha=${encodeURIComponent(badSha)}`,
        );
        assert.equal(
          res.status,
          400,
          `Expected HTTP 400 for invalid sha ${JSON.stringify(badSha)}, got ${res.status}`,
        );
      }

      // 2. Unknown 40-hex SHA & non-commit (blob) 40-hex SHA -> 404
      const unknownSha = "deadbeef".repeat(5);
      for (const notCommitSha of [unknownSha, blobSha]) {
        const res = await fetch(
          `${baseUrl}/api/workspace/git/commit?sha=${encodeURIComponent(notCommitSha)}`,
        );
        assert.equal(
          res.status,
          404,
          `Expected HTTP 404 for unknown/non-commit sha ${notCommitSha}, got ${res.status}`,
        );
      }

      // 3. Path traversal, leading '-', absolute path, NUL byte, '.' -> 400
      for (const badFile of [
        "../x",
        "src/../../x",
        "..",
        ".",
        "/etc/passwd",
        " /etc/passwd",
        "-n",
        "--output=/tmp/pwn",
        " --flag",
        "index.ts\0evil",
        "   ",
      ]) {
        const res = await fetch(
          `${baseUrl}/api/workspace/git/commit?sha=${validCommitSha}&file=${encodeURIComponent(badFile)}`,
        );
        assert.equal(
          res.status,
          400,
          `Expected HTTP 400 for invalid file ${JSON.stringify(badFile)}, got ${res.status}`,
        );
      }

      // 4. Escaping symlink inside workspace -> 403
      const symlinkEscapeRes = await fetch(
        `${baseUrl}/api/workspace/git/commit?sha=${validCommitSha}&file=${encodeURIComponent("escape_dir/secret.txt")}`,
      );
      assert.equal(symlinkEscapeRes.status, 403);
    } finally {
      await shutdown();
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
