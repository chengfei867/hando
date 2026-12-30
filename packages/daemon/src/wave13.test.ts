import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { GitChangedFile, GitFileDiffResponse } from "@hando/protocol";
import {
  GitServiceError,
  inspectGitFileDiff,
  isTrustedWorkspacePath,
  resolveSafeCandidateInTrustedRoots,
} from "./git-service.js";
import {
  inspectGitWorkspace,
  parseGitPorcelainStatus,
  parseGitPorcelainStatusZ,
  type GitWorkspaceSnapshot,
} from "./handoff-builder.js";
import { createDaemonServer } from "./server.js";
import {
  clearWorkspaceFilesCache,
  resolveSafeCandidateInTrustedRoots as resolveSafeWorkspaceFileCandidate,
  WorkspaceFileError,
} from "./workspace-files.js";

const require = createRequire(import.meta.url);

test("Wave 13.1 [P1-1a]: isTrustedWorkspacePath & GET /api/workspace/*?path=... reject UNC and outside paths with 403 and zero fs probes, plus reject escaping symlinks", async () => {
  clearWorkspaceFilesCache();
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave13-p1a-"));
  const workspaceDir = join(tempRoot, "workspace");
  const outsideDir = join(tempRoot, "outside-secrets");
  const dataDir = join(tempRoot, "data");
  mkdirSync(join(workspaceDir, "valid_subdir"), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  execFileSync("git", ["init"], { cwd: workspaceDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "wave13@hando.local"], { cwd: workspaceDir });
  execFileSync("git", ["config", "user.name", "Wave 13"], { cwd: workspaceDir });
  writeFileSync(join(workspaceDir, "valid_subdir", "ok.ts"), "export const OK = 1;\n", "utf-8");
  writeFileSync(join(outsideDir, "secret.txt"), "TOP SECRET\n", "utf-8");
  execFileSync("git", ["add", "-A"], { cwd: workspaceDir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: workspaceDir, stdio: "ignore" });

  // Symlinks inside workspace pointing outside (existing, dangling, and 2-hop chained) + valid internal symlink
  symlinkSync(outsideDir, join(workspaceDir, "escape_symlink_dir"));
  symlinkSync(join(outsideDir, "nonexistent_subdir"), join(workspaceDir, "dangling_escape_dir"));
  symlinkSync("escape_symlink_dir", join(workspaceDir, "chained_escape_dir"));
  symlinkSync("./valid_subdir", join(workspaceDir, "valid_internal_symlink_dir"));

  try {
    const cjsFs = require("node:fs") as typeof import("node:fs");
    const origExistsSync = cjsFs.existsSync;
    const origLstatSync = cjsFs.lstatSync;
    const origStatSync = cjsFs.statSync;
    const origRealpathSync = cjsFs.realpathSync;
    const origReadlinkSync = cjsFs.readlinkSync;

    const probedPaths: Array<{ fn: string; path: string }> = [];
    const recordProbe = (fn: string, p: unknown) => {
      probedPaths.push({ fn, path: String(p) });
    };

    const installFsSpy = () => {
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
      cjsFs.readlinkSync = ((p: import("node:fs").PathLike, opts?: unknown) => {
        recordProbe("readlinkSync", p);
        return (origReadlinkSync as (path: unknown, options?: unknown) => unknown)(p, opts);
      }) as typeof cjsFs.readlinkSync;
      syncBuiltinESMExports();
    };

    const restoreFsSpy = () => {
      cjsFs.existsSync = origExistsSync;
      cjsFs.lstatSync = origLstatSync;
      cjsFs.statSync = origStatSync;
      cjsFs.realpathSync = origRealpathSync;
      cjsFs.readlinkSync = origReadlinkSync;
      syncBuiltinESMExports();
    };

    const untrustedTargets = [
      "\\\\evil.example\\share",
      "\\\\evil.example\\share\\repo",
      " \\\\evil.example\\share ",
      "//evil.example/share",
      "/net/evil.example/autofs/share",
      " /net/evil.example/autofs/share ",
      "/etc",
      "/etc/passwd",
      outsideDir,
      `${workspaceDir}\0/evil`,
    ];

    // Part A: Direct unit check on isTrustedWorkspacePath with fs spy installed
    installFsSpy();
    try {
      for (const untrusted of untrustedTargets) {
        probedPaths.length = 0;
        assert.equal(
          isTrustedWorkspacePath(untrusted, workspaceDir, []),
          false,
          `Expected isTrustedWorkspacePath to reject ${JSON.stringify(untrusted)}`,
        );

        if (untrusted.trim().startsWith("\\\\") || untrusted.trim().startsWith("//")) {
          assert.deepEqual(
            probedPaths,
            [],
            `Expected literally zero fs calls for UNC path ${JSON.stringify(untrusted)}, got ${JSON.stringify(probedPaths)}`,
          );
        }

        const leakedProbes = probedPaths.filter(
          ({ path: p }) =>
            p.includes("evil.example") ||
            p === "/etc" ||
            p.startsWith("/etc/") ||
            p.startsWith("/net/") ||
            p.includes("outside-secrets"),
        );
        assert.deepEqual(
          leakedProbes,
          [],
          `Untrusted target ${JSON.stringify(untrusted)} triggered pre-sandbox fs probes: ${JSON.stringify(leakedProbes)}`,
        );
      }
    } finally {
      restoreFsSpy();
    }

    // Part B: End-to-end HTTP GET /api/workspace/*?path=... check (zero fs probes on untrusted ?path= + 403 on symlink escape dirs)
    const { server, shutdown } = createDaemonServer({
      workspaceRoot: workspaceDir,
      dataDir,
      cdpPort: 9951,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const endpoints = [
        (qPath: string) => `${baseUrl}/api/workspace/git?path=${encodeURIComponent(qPath)}`,
        (qPath: string) =>
          `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent(qPath)}&file=ok.ts`,
        (qPath: string) => `${baseUrl}/api/workspace/files?path=${encodeURIComponent(qPath)}`,
        (qPath: string) =>
          `${baseUrl}/api/workspace/file?path=${encodeURIComponent(qPath)}&file=ok.ts`,
      ];

      installFsSpy();
      try {
        for (const untrusted of [
          "\\\\evil.example\\share",
          "//evil.example/share",
          "/net/evil.example/autofs/share",
          "/etc",
          outsideDir,
        ]) {
          for (const buildUrl of endpoints) {
            probedPaths.length = 0;
            const url = buildUrl(untrusted);
            const res = await fetch(url);
            assert.equal(res.status, 403, `Expected 403 for ${url}, got ${res.status}`);

            const leakedProbes = probedPaths.filter(
              ({ path: p }) =>
                p.includes("evil.example") ||
                p === "/etc" ||
                p.startsWith("/etc/") ||
                p.startsWith("/net/") ||
                p.includes("outside-secrets"),
            );
            assert.deepEqual(
              leakedProbes,
              [],
              `HTTP request ${url} triggered pre-sandbox fs probes: ${JSON.stringify(leakedProbes)}`,
            );
          }
        }
      } finally {
        restoreFsSpy();
      }

      // Symlink directories inside workspace pointing outside (existing, dangling, chained) MUST be rejected with 403
      for (const escapingWorkspaceSubdir of [
        join(workspaceDir, "escape_symlink_dir"),
        join(workspaceDir, "escape_symlink_dir", "missing_nested"),
        join(workspaceDir, "dangling_escape_dir"),
        join(workspaceDir, "chained_escape_dir"),
      ]) {
        assert.equal(
          isTrustedWorkspacePath(escapingWorkspaceSubdir, workspaceDir, []),
          false,
          `Expected isTrustedWorkspacePath=false for escaping symlink path ${escapingWorkspaceSubdir}`,
        );
        for (const buildUrl of endpoints) {
          const res = await fetch(buildUrl(escapingWorkspaceSubdir));
          assert.equal(
            res.status,
            403,
            `Expected 403 for escaping symlink workspace ?path=${escapingWorkspaceSubdir}`,
          );
        }
      }

      // Valid symlink directory staying strictly inside workspaceRoot succeeds (200)
      const validSymlinkDir = join(workspaceDir, "valid_internal_symlink_dir");
      assert.equal(isTrustedWorkspacePath(validSymlinkDir, workspaceDir, []), true);
      const validFilesRes = await fetch(
        `${baseUrl}/api/workspace/files?path=${encodeURIComponent(validSymlinkDir)}`,
      );
      assert.equal(validFilesRes.status, 200);
    } finally {
      await shutdown();
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 13.2 [P1-1b]: GET /api/workspace/git/diff eliminates intermediate & 2-hop chained symlink existence oracles (deterministic 403 whether outside target exists or not)", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave13-p1b-"));
  const workspaceDir = join(tempRoot, "workspace");
  const outsideDir = join(tempRoot, "outside-secrets");
  const dataDir = join(tempRoot, "data");
  mkdirSync(join(workspaceDir, "src", "nested"), { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  const safeInsideFile = join(workspaceDir, "src", "safe.ts");
  const outsideExisting = join(outsideDir, "id_rsa_existing");
  const outsideNonexistent = join(outsideDir, "id_rsa_nonexistent");
  writeFileSync(safeInsideFile, "export const SAFE = 1;\n", "utf-8");
  writeFileSync(outsideExisting, "SECRET_PRIVATE_KEY\n", "utf-8");

  execFileSync("git", ["init"], { cwd: workspaceDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "wave13@hando.local"], { cwd: workspaceDir });
  execFileSync("git", ["config", "user.name", "Wave 13"], { cwd: workspaceDir });
  execFileSync("git", ["add", "-A"], { cwd: workspaceDir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: workspaceDir, stdio: "ignore" });

  // Modify safe.ts so valid internal symlinks have a real diff
  writeFileSync(safeInsideFile, "export const SAFE = 2;\n", "utf-8");

  // 1. Intermediate directory symlink (`escape_dir -> outsideDir`)
  symlinkSync(outsideDir, join(workspaceDir, "escape_dir"));

  // 2. 2-hop chained directory symlink (`hop1_dir -> src/hop2_dir -> outsideDir`)
  symlinkSync(outsideDir, join(workspaceDir, "src", "hop2_dir"));
  symlinkSync("src/hop2_dir", join(workspaceDir, "hop1_dir"));

  // 3. 2-hop chained file symlinks (both existing outside file & nonexistent outside file)
  symlinkSync(outsideExisting, join(workspaceDir, "src", "hop2_file_existing"));
  symlinkSync("src/hop2_file_existing", join(workspaceDir, "hop1_file_existing"));

  symlinkSync(outsideNonexistent, join(workspaceDir, "src", "hop2_file_missing"));
  symlinkSync("src/hop2_file_missing", join(workspaceDir, "hop1_file_missing"));

  // 4. Relative multi-hop symlink with `..` after intermediate escaping symlink (`escape_dir/../outside-secrets/...`)
  symlinkSync(
    "escape_dir/../outside-secrets/id_rsa_existing",
    join(workspaceDir, "sneaky_existing"),
  );
  symlinkSync(
    "escape_dir/../outside-secrets/id_rsa_nonexistent",
    join(workspaceDir, "sneaky_missing"),
  );

  // 5. Symlink cycle (>32 hops)
  symlinkSync("loop_b", join(workspaceDir, "loop_a"));
  symlinkSync("loop_a", join(workspaceDir, "loop_b"));

  // 6. Valid 2-hop in-workspace symlink & dangling in-workspace symlink
  symlinkSync("./safe.ts", join(workspaceDir, "src", "valid_hop2.ts"));
  symlinkSync("./valid_hop2.ts", join(workspaceDir, "src", "valid_hop1.ts"));
  symlinkSync("./does_not_exist_inside.ts", join(workspaceDir, "src", "dangling_internal.ts"));

  try {
    const realWorkspaceDir = realpathSync(workspaceDir);

    // Direct walker verification from both git-service.ts and workspace-files.ts exports
    for (const relEscape of [
      "escape_dir/id_rsa_existing",
      "escape_dir/id_rsa_nonexistent",
      "hop1_dir/id_rsa_existing",
      "hop1_dir/id_rsa_nonexistent",
      "hop1_file_existing",
      "hop1_file_missing",
      "sneaky_existing",
      "sneaky_missing",
      "loop_a",
    ]) {
      const candidateAbs = join(workspaceDir, relEscape);
      assert.throws(
        () =>
          resolveSafeCandidateInTrustedRoots(candidateAbs, [
            { lexical: workspaceDir, real: realWorkspaceDir },
          ]),
        (err: unknown) => err instanceof GitServiceError && err.statusCode === 403,
        `Expected GitServiceError(403) from git-service walker for ${relEscape}`,
      );
      assert.throws(
        () =>
          resolveSafeWorkspaceFileCandidate(candidateAbs, [
            { lexical: workspaceDir, real: realWorkspaceDir },
          ]),
        (err: unknown) => err instanceof WorkspaceFileError && err.statusCode === 403,
        `Expected WorkspaceFileError(403) from workspace-files walker for ${relEscape}`,
      );
      await assert.rejects(
        () => inspectGitFileDiff({ cwd: workspaceDir, file: relEscape }),
        (err: unknown) => err instanceof GitServiceError && err.statusCode === 403,
        `Expected inspectGitFileDiff to throw GitServiceError(403) for ${relEscape}`,
      );
    }

    // End-to-end HTTP GET /api/workspace/git/diff zero-oracle assertions
    const { server, shutdown } = createDaemonServer({
      workspaceRoot: workspaceDir,
      dataDir,
      cdpPort: 9952,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const oraclePairs: Array<[string, string]> = [
        ["escape_dir/id_rsa_existing", "escape_dir/id_rsa_nonexistent"],
        ["escape_dir/deep/existing", "escape_dir/deep/nonexistent"],
        ["hop1_dir/id_rsa_existing", "hop1_dir/id_rsa_nonexistent"],
        ["hop1_file_existing", "hop1_file_missing"],
        ["sneaky_existing", "sneaky_missing"],
      ];

      for (const [existingRel, missingRel] of oraclePairs) {
        const [resExisting, resMissing] = await Promise.all([
          fetch(`${baseUrl}/api/workspace/git/diff?file=${encodeURIComponent(existingRel)}`),
          fetch(`${baseUrl}/api/workspace/git/diff?file=${encodeURIComponent(missingRel)}`),
        ]);
        const [bodyExisting, bodyMissing] = await Promise.all([
          resExisting.json() as Promise<{ error: string }>,
          resMissing.json() as Promise<{ error: string }>,
        ]);

        assert.equal(
          resExisting.status,
          403,
          `Expected 403 for existing outside symlink target "${existingRel}", got ${resExisting.status}`,
        );
        assert.equal(
          resMissing.status,
          403,
          `Expected 403 (zero oracle!) for nonexistent outside symlink target "${missingRel}", got ${resMissing.status}`,
        );
        assert.equal(
          bodyExisting.error,
          bodyMissing.error,
          `Error messages must be identical for "${existingRel}" vs "${missingRel}" to prevent existence oracle`,
        );
      }

      const loopRes = await fetch(`${baseUrl}/api/workspace/git/diff?file=loop_a`);
      assert.equal(loopRes.status, 403);

      // Valid 2-hop internal symlink returns 200; internal dangling symlink returns 404
      const validHopRes = await fetch(
        `${baseUrl}/api/workspace/git/diff?file=${encodeURIComponent("src/valid_hop1.ts")}`,
      );
      assert.equal(validHopRes.status, 200);

      const danglingInternalRes = await fetch(
        `${baseUrl}/api/workspace/git/diff?file=${encodeURIComponent("src/dangling_internal.ts")}`,
      );
      assert.equal(danglingInternalRes.status, 404);
    } finally {
      await shutdown();
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 13.3 [P2-3]: parseGitPorcelainStatusZ, GET /api/workspace/git, and GET /api/workspace/git/diff preserve leading & trailing space filenames across modified, staged, renamed, and untracked files", async () => {
  clearWorkspaceFilesCache();

  // 1. Direct unit test of parseGitPorcelainStatusZ (and backwards-compatible parseGitPorcelainStatus)
  const rawZ = [
    " M  leading.ts",
    "M  trailing.ts ",
    "A   staged-both.ts ",
    "R   after-rename.ts ",
    " before-rename.ts ",
    "??  untracked-space.ts ",
    "!!  ignored-space.ts ",
    "",
  ].join("\0");

  const parsedZ: GitChangedFile[] = parseGitPorcelainStatusZ(rawZ);
  assert.deepEqual(parsedZ, [
    { path: " leading.ts", status: "M", staged: false },
    { path: "trailing.ts ", status: "M", staged: true },
    { path: " staged-both.ts ", status: "A", staged: true },
    {
      path: " after-rename.ts ",
      oldPath: " before-rename.ts ",
      status: "R",
      staged: true,
    },
    { path: " untracked-space.ts ", status: "?", staged: false },
  ]);

  // Verify legacy line-based parseGitPorcelainStatus remains intact
  const legacyParsed = parseGitPorcelainStatus(" M src/index.ts\n?? docs/note.md");
  assert.deepEqual(legacyParsed.changedFiles, ["src/index.ts", "docs/note.md"]);

  // 2. Real git repository + HTTP /api/workspace/git and /api/workspace/git/diff test
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave13-p2-3-"));
  const repoDir = join(tempRoot, "repo");
  const dataDir = join(tempRoot, "data");
  mkdirSync(join(repoDir, " spaced dir "), { recursive: true });

  try {
    execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "wave13@hando.local"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Wave 13"], { cwd: repoDir });

    const leadingMod = " leading.ts";
    const trailingStagedMod = "trailing.ts ";
    const renameOld = " old-renamed.ts ";
    const renameNew = " new-renamed.ts ";
    const stagedAdded = " staged-added.ts ";
    const untrackedLeading = " untracked-leading.ts";
    const untrackedTrailing = "untracked-trailing.ts ";
    const nestedSpaceFile = " spaced dir / inner.ts ";

    writeFileSync(join(repoDir, leadingMod), "export const LEADING = 1;\n", "utf-8");
    writeFileSync(join(repoDir, trailingStagedMod), "export const TRAILING = 1;\n", "utf-8");
    writeFileSync(join(repoDir, renameOld), "export const RENAMED = 'before';\nconst keep = 1;\n", "utf-8");
    execFileSync("git", ["add", "-A"], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "initial commit with leading/trailing spaces"], {
      cwd: repoDir,
      stdio: "ignore",
    });

    // Apply modified (unstaged), staged modified, newly staged, renamed, and untracked changes
    writeFileSync(join(repoDir, leadingMod), "export const LEADING = 2;\n", "utf-8");

    writeFileSync(join(repoDir, trailingStagedMod), "export const TRAILING = 2;\n", "utf-8");
    execFileSync("git", ["add", "--", trailingStagedMod], { cwd: repoDir });

    writeFileSync(join(repoDir, stagedAdded), "export const STAGED_NEW = true;\n", "utf-8");
    execFileSync("git", ["add", "--", stagedAdded], { cwd: repoDir });

    execFileSync("git", ["mv", renameOld, renameNew], { cwd: repoDir });
    writeFileSync(
      join(repoDir, renameNew),
      "export const RENAMED = 'after';\nconst keep = 1;\n",
      "utf-8",
    );

    writeFileSync(join(repoDir, untrackedLeading), "export const UL = 10;\n", "utf-8");
    writeFileSync(join(repoDir, untrackedTrailing), "export const UT = 20;\n", "utf-8");
    writeFileSync(join(repoDir, nestedSpaceFile), "export const INNER = 30;\n", "utf-8");

    // Direct inspectGitWorkspace verification
    const directSnapshot = await inspectGitWorkspace(repoDir);
    const expectedFiles = [
      leadingMod,
      trailingStagedMod,
      stagedAdded,
      renameNew,
      untrackedLeading,
      untrackedTrailing,
      nestedSpaceFile,
    ];
    for (const expectedPath of expectedFiles) {
      assert.ok(
        directSnapshot.changedFiles.includes(expectedPath),
        `Expected inspectGitWorkspace changedFiles to contain exact ${JSON.stringify(expectedPath)}, got ${JSON.stringify(directSnapshot.changedFiles)}`,
      );
    }

    const { server, shutdown } = createDaemonServer({
      workspaceRoot: repoDir,
      dataDir,
      cdpPort: 9953,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // A. GET /api/workspace/git preserves exact whitespace paths & rename oldPath
      const gitRes = await fetch(
        `${baseUrl}/api/workspace/git?path=${encodeURIComponent(repoDir)}`,
      );
      assert.equal(gitRes.status, 200);
      const { git } = (await gitRes.json()) as { git: GitWorkspaceSnapshot };

      const detailByPath = new Map(git.changedFileDetails.map((d) => [d.path, d]));
      assert.deepEqual(detailByPath.get(leadingMod), {
        path: leadingMod,
        status: "M",
        staged: false,
      });
      assert.deepEqual(detailByPath.get(trailingStagedMod), {
        path: trailingStagedMod,
        status: "M",
        staged: true,
      });
      assert.deepEqual(detailByPath.get(stagedAdded), {
        path: stagedAdded,
        status: "A",
        staged: true,
      });
      assert.deepEqual(detailByPath.get(renameNew), {
        path: renameNew,
        oldPath: renameOld,
        status: "R",
        staged: true,
      });
      assert.deepEqual(detailByPath.get(untrackedLeading), {
        path: untrackedLeading,
        status: "?",
        staged: false,
      });
      assert.deepEqual(detailByPath.get(untrackedTrailing), {
        path: untrackedTrailing,
        status: "?",
        staged: false,
      });
      assert.deepEqual(detailByPath.get(nestedSpaceFile), {
        path: nestedSpaceFile,
        status: "?",
        staged: false,
      });

      // B. GET /api/workspace/git/diff returns valid 200 diffs (zero 404s!) for every whitespace filename
      const expectedDiffChecks: Array<{
        file: string;
        status: string;
        oldPath?: string;
        snippet: string;
      }> = [
        { file: leadingMod, status: "M", snippet: "+export const LEADING = 2;" },
        { file: trailingStagedMod, status: "M", snippet: "+export const TRAILING = 2;" },
        { file: stagedAdded, status: "A", snippet: "+export const STAGED_NEW = true;" },
        {
          file: renameNew,
          status: "R",
          oldPath: renameOld,
          snippet: "+export const RENAMED = 'after';",
        },
        { file: untrackedLeading, status: "?", snippet: "+export const UL = 10;" },
        { file: untrackedTrailing, status: "?", snippet: "+export const UT = 20;" },
        { file: nestedSpaceFile, status: "?", snippet: "+export const INNER = 30;" },
      ];

      for (const check of expectedDiffChecks) {
        const diffRes = await fetch(
          `${baseUrl}/api/workspace/git/diff?path=${encodeURIComponent(repoDir)}&file=${encodeURIComponent(check.file)}`,
        );
        assert.equal(
          diffRes.status,
          200,
          `Expected 200 diff for ${JSON.stringify(check.file)}, got ${diffRes.status}`,
        );
        const { fileDiff } = (await diffRes.json()) as { fileDiff: GitFileDiffResponse };
        assert.equal(fileDiff.path, check.file);
        assert.equal(fileDiff.status, check.status);
        if (check.oldPath) {
          assert.equal(fileDiff.oldPath, check.oldPath);
        }
        assert.ok(
          fileDiff.additions >= 1,
          `Expected additions >= 1 for ${JSON.stringify(check.file)}, got ${fileDiff.additions}`,
        );
        assert.ok(
          fileDiff.diff.includes(check.snippet),
          `Expected diff for ${JSON.stringify(check.file)} to include ${JSON.stringify(check.snippet)}, got:\n${fileDiff.diff}`,
        );
      }
    } finally {
      await shutdown();
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
