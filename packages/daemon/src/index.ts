import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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

function resolveDefaultWebDistDir(): string | undefined {
  const candidate = process.env.HANDO_WEB_DIST?.trim()
    ? resolve(process.env.HANDO_WEB_DIST.trim())
    : resolve(dirname(fileURLToPath(import.meta.url)), "../../web/dist");
  return existsSync(join(candidate, "index.html")) ? candidate : undefined;
}

const host = process.env.HANDO_HOST ?? "127.0.0.1";
const port = Number(process.env.HANDO_PORT ?? "4310");
const workspaceRoot = resolveDefaultWorkspaceRoot();
const webDistDir = resolveDefaultWebDistDir();

const { server, shutdown } = createDaemonServer({ host, port, workspaceRoot, webDistDir });

server.listen(port, host, () => {
  console.log(`[hando-daemon] listening on http://${host}:${port}`);
  console.log(`[hando-daemon] workspace root: ${workspaceRoot}`);
  if (webDistDir) {
    console.log(`[hando-daemon] serving static web UI from: ${webDistDir}`);
  }
  // Pre-warm harness detection and live quota cache in background so initial UI loads are instant
  const baseUrl = `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`;
  setTimeout(() => {
    void fetch(`${baseUrl}/api/quotas`).catch(() => undefined);
  }, 150);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void shutdown().finally(() => process.exit(0));
  });
}
