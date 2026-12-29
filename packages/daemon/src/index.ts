import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { createDaemonServer } from "./server.js";

function resolveDefaultWorkspaceRoot(): string {
  if (process.env.HANDO_WORKSPACE?.trim()) {
    return resolve(process.env.HANDO_WORKSPACE.trim());
  }
  const cwd = process.cwd();
  if (basename(cwd) === "daemon" && basename(dirname(cwd)) === "packages") {
    const repoRoot = resolve(cwd, "../..");
    if (existsSync(join(repoRoot, "pnpm-workspace.yaml"))) {
      return repoRoot;
    }
  }
  return cwd;
}

const host = process.env.HANDO_HOST ?? "127.0.0.1";
const port = Number(process.env.HANDO_PORT ?? "4310");
const workspaceRoot = resolveDefaultWorkspaceRoot();

const { server, shutdown } = createDaemonServer({ host, port, workspaceRoot });

server.listen(port, host, () => {
  console.log(`[hando-daemon] listening on http://${host}:${port}`);
  console.log(`[hando-daemon] workspace root: ${workspaceRoot}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void shutdown().finally(() => process.exit(0));
  });
}
