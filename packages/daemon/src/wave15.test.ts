import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type {
  GitWorkspaceSnapshot,
  WorkspaceFileContentResponse,
  WorkspaceFileEntry,
} from "@hando/protocol";
import { createDaemonServer } from "./server.js";
import { clearWorkspaceFilesCache } from "./workspace-files.js";

function initTestGitRepo(repoDir: string): void {
  execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "wave15@hando.local"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Wave 15 Engineer"], { cwd: repoDir });
  execFileSync("git", ["config", "commit.gpgsign", "false"], { cwd: repoDir });
}

test("Wave 15.1 [P2-A]: GET /api/workspace/files surfaces dirty files ahead of 160 clean files under limit=120 and excludes deleted files while /api/workspace/git retains status 'D'", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave15-files-"));
  const repoDir = join(tempRoot, "repo");
  const dataDir = join(tempRoot, "data");

  mkdirSync(join(repoDir, "z_src"), { recursive: true });

  try {
    initTestGitRepo(repoDir);

    // 1. Seed 160 clean files (a_000.ts .. a_159.ts), a_deleted.ts, and z_src/feature.ts
    for (let i = 0; i < 160; i++) {
      const fileName = `a_${String(i).padStart(3, "0")}.ts`;
      writeFileSync(join(repoDir, fileName), `export const CLEAN_${i} = ${i};\n`, "utf-8");
    }
    writeFileSync(join(repoDir, "a_deleted.ts"), "export const TO_BE_DELETED = true;\n", "utf-8");
    writeFileSync(
      join(repoDir, "z_src", "feature.ts"),
      "export const FEATURE_VERSION = 1;\n",
      "utf-8",
    );

    execFileSync("git", ["add", "-A"], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "seed 160 clean files + tracked targets"], {
      cwd: repoDir,
      stdio: "ignore",
    });

    // 2. Apply working-tree mutations:
    // - Modify z_src/feature.ts (alphabetically after all 160 a_XXX.ts files) -> status "M"
    writeFileSync(
      join(repoDir, "z_src", "feature.ts"),
      "export const FEATURE_VERSION = 2;\nexport const DIRTY_FIRST = true;\n",
      "utf-8",
    );
    // - Add untracked z_src/new.ts (also alphabetically last) -> status "?"
    writeFileSync(join(repoDir, "z_src", "new.ts"), "export const NEW_FILE = true;\n", "utf-8");
    // - Delete tracked a_deleted.ts -> status "D"
    unlinkSync(join(repoDir, "a_deleted.ts"));

    clearWorkspaceFilesCache();

    const { server, shutdown } = createDaemonServer({
      workspaceRoot: repoDir,
      dataDir,
      cdpPort: 9971,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // A. Empty query with limit=120 (< 162 readable files): dirty files MUST appear at the top!
      const filesRes = await fetch(
        `${baseUrl}/api/workspace/files?path=${encodeURIComponent(repoDir)}&q=&limit=120`,
      );
      assert.equal(filesRes.status, 200);
      const { files } = (await filesRes.json()) as { files: WorkspaceFileEntry[] };

      assert.equal(files.length, 120);
      assert.equal(files[0]?.path, "z_src/feature.ts");
      assert.equal(files[0]?.status, "M");
      assert.ok(typeof files[0]?.size === "number" && files[0].size > 0);

      assert.equal(files[1]?.path, "z_src/new.ts");
      assert.equal(files[1]?.status, "?");
      assert.ok(typeof files[1]?.size === "number" && files[1].size > 0);

      // Remaining 118 entries must be the first 118 clean files in alphabetical order
      const cleanSlice = files.slice(2);
      assert.equal(cleanSlice.length, 118);
      for (let i = 0; i < cleanSlice.length; i++) {
        const expectedPath = `a_${String(i).padStart(3, "0")}.ts`;
        assert.equal(cleanSlice[i]?.path, expectedPath);
        assert.equal(cleanSlice[i]?.status, undefined);
      }

      // Deleted file a_deleted.ts must NEVER appear in /api/workspace/files (neither empty query nor fuzzy query)
      assert.ok(
        !files.some((f) => f.path === "a_deleted.ts"),
        "Deleted file a_deleted.ts must be excluded from /api/workspace/files",
      );

      const searchDeletedRes = await fetch(
        `${baseUrl}/api/workspace/files?path=${encodeURIComponent(repoDir)}&q=${encodeURIComponent("a_deleted")}&limit=120`,
      );
      assert.equal(searchDeletedRes.status, 200);
      const { files: searchedDeleted } = (await searchDeletedRes.json()) as {
        files: WorkspaceFileEntry[];
      };
      assert.deepEqual(searchedDeleted, []);

      // Both surfaced dirty files must be readable via /api/workspace/file without 404
      for (const readableDirtyPath of ["z_src/feature.ts", "z_src/new.ts"]) {
        const readRes = await fetch(
          `${baseUrl}/api/workspace/file?path=${encodeURIComponent(repoDir)}&file=${encodeURIComponent(readableDirtyPath)}`,
        );
        assert.equal(readRes.status, 200);
        const { file } = (await readRes.json()) as { file: WorkspaceFileContentResponse };
        assert.equal(file.path, readableDirtyPath);
        assert.ok(file.content.length > 0);
      }

      // B. /api/workspace/git MUST still report a_deleted.ts with status: "D" for DiffStagePane
      const gitRes = await fetch(
        `${baseUrl}/api/workspace/git?path=${encodeURIComponent(repoDir)}`,
      );
      assert.equal(gitRes.status, 200);
      const { git } = (await gitRes.json()) as { git: GitWorkspaceSnapshot };
      const detailsByPath = new Map(git.changedFileDetails.map((d) => [d.path, d]));

      assert.equal(detailsByPath.get("a_deleted.ts")?.status, "D");
      assert.equal(detailsByPath.get("z_src/feature.ts")?.status, "M");
      assert.equal(detailsByPath.get("z_src/new.ts")?.status, "?");
    } finally {
      await shutdown();
    }
  } finally {
    clearWorkspaceFilesCache();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("Wave 15.2 [P2-A]: staged deletions (git rm) are excluded while staged additions/renames/modifications/untracked sort alphabetically ahead of clean files (including bare '@' autocomplete query)", async () => {
  const tempRoot = mkdtempSync(join(tmpdir(), "hando-wave15-staged-"));
  const repoDir = join(tempRoot, "repo");
  const dataDir = join(tempRoot, "data");

  mkdirSync(join(repoDir, "z_pkg"), { recursive: true });

  try {
    initTestGitRepo(repoDir);

    writeFileSync(join(repoDir, "a_clean_1.ts"), "export const C1 = 1;\n", "utf-8");
    writeFileSync(join(repoDir, "a_clean_2.ts"), "export const C2 = 2;\n", "utf-8");
    writeFileSync(join(repoDir, "a_staged_delete.ts"), "export const DEL = 1;\n", "utf-8");
    writeFileSync(join(repoDir, "b_to_rename.ts"), "export const REN = 1;\n", "utf-8");
    writeFileSync(join(repoDir, "z_pkg", "mod.ts"), "export const MOD = 1;\n", "utf-8");

    execFileSync("git", ["add", "-A"], { cwd: repoDir });
    execFileSync("git", ["commit", "-m", "initial commit"], { cwd: repoDir, stdio: "ignore" });

    // Staged deletion (`D `)
    execFileSync("git", ["rm", "a_staged_delete.ts"], { cwd: repoDir, stdio: "ignore" });
    // Staged rename (`R `) to z_pkg/renamed.ts
    execFileSync("git", ["mv", "b_to_rename.ts", "z_pkg/renamed.ts"], { cwd: repoDir });
    // Staged addition (`A `) at z_pkg/added.ts
    writeFileSync(join(repoDir, "z_pkg", "added.ts"), "export const ADD = 1;\n", "utf-8");
    execFileSync("git", ["add", "z_pkg/added.ts"], { cwd: repoDir });
    // Unstaged modification (` M`) at z_pkg/mod.ts
    writeFileSync(join(repoDir, "z_pkg", "mod.ts"), "export const MOD = 2;\n", "utf-8");
    // Untracked (`??`) at z_pkg/untracked.ts
    writeFileSync(join(repoDir, "z_pkg", "untracked.ts"), "export const UNT = 1;\n", "utf-8");

    clearWorkspaceFilesCache();

    const { server, shutdown } = createDaemonServer({
      workspaceRoot: repoDir,
      dataDir,
      cdpPort: 9972,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      for (const emptyLikeQuery of ["", "@"]) {
        const res = await fetch(
          `${baseUrl}/api/workspace/files?path=${encodeURIComponent(repoDir)}&q=${encodeURIComponent(emptyLikeQuery)}&limit=10`,
        );
        assert.equal(res.status, 200);
        const { files } = (await res.json()) as { files: WorkspaceFileEntry[] };

        assert.deepEqual(
          files.map((f) => ({ path: f.path, status: f.status ?? null })),
          [
            { path: "z_pkg/added.ts", status: "A" },
            { path: "z_pkg/mod.ts", status: "M" },
            { path: "z_pkg/renamed.ts", status: "R" },
            { path: "z_pkg/untracked.ts", status: "?" },
            { path: "a_clean_1.ts", status: null },
            { path: "a_clean_2.ts", status: null },
          ],
        );
      }

      // Staged deletion & old rename source remain absent from /api/workspace/files,
      // while /api/workspace/git still exposes a_staged_delete.ts with status: "D"
      const gitRes = await fetch(
        `${baseUrl}/api/workspace/git?path=${encodeURIComponent(repoDir)}`,
      );
      assert.equal(gitRes.status, 200);
      const { git } = (await gitRes.json()) as { git: GitWorkspaceSnapshot };
      const stagedDeleted = git.changedFileDetails.find((d) => d.path === "a_staged_delete.ts");
      assert.equal(stagedDeleted?.status, "D");
      assert.equal(stagedDeleted?.staged, true);
    } finally {
      await shutdown();
    }
  } finally {
    clearWorkspaceFilesCache();
    rmSync(tempRoot, { recursive: true, force: true });
  }
});
