import { spawn } from "node:child_process";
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

function openSystemBrowser(url: string): void {
  const opener =
    process.platform === "darwin" ? "open" : process.platform === "linux" ? "xdg-open" : undefined;
  if (!opener) return;
  try {
    const child = spawn(opener, [url], {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // Best-effort browser launch
  }
}

const host = process.env.HANDO_HOST ?? "127.0.0.1";
const port = Number(process.env.HANDO_PORT ?? "4310");
const workspaceRoot = resolveDefaultWorkspaceRoot();
const webDistDir = resolveDefaultWebDistDir();
const shouldOpenBrowser = process.argv.slice(2).includes("--open");
const localHost = host === "0.0.0.0" ? "127.0.0.1" : host;
const localUrl = `http://${localHost}:${port}`;

async function tryHandoverExistingDaemon(): Promise<boolean> {
  try {
    const healthRes = await fetch(`${localUrl}/api/health`, {
      signal: AbortSignal.timeout(800),
    });
    if (!healthRes.ok) return false;
    const health = (await healthRes.json()) as { service?: unknown };
    if (health.service !== "hando-daemon") return false;

    console.log(
      `[hando-daemon] 检测到旧的 Hando 守护进程正在占用 ${localHost}:${port}，正在平滑接管…`,
    );
    const stopRes = await fetch(`${localUrl}/api/shutdown`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-hando-takeover": "1",
      },
      body: "{}",
      signal: AbortSignal.timeout(2500),
    });
    if (!stopRes.ok) return false;

    for (let i = 0; i < 20; i += 1) {
      await new Promise((r) => setTimeout(r, 120));
      try {
        await fetch(`${localUrl}/api/health`, { signal: AbortSignal.timeout(250) });
      } catch {
        return true;
      }
    }
  } catch {
    // No existing daemon listening
  }
  return false;
}

async function boot(): Promise<void> {
  await tryHandoverExistingDaemon();

  const { server, shutdown } = createDaemonServer({
    host,
    port,
    workspaceRoot,
    webDistDir,
    allowLocalTakeover: true,
    onTakeoverShutdown: () => process.exit(0),
  });

  let retriedTakeover = false;
  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE" && !retriedTakeover) {
      retriedTakeover = true;
      void tryHandoverExistingDaemon().then((reclaimed) => {
        if (reclaimed) {
          server.listen(port, host);
          return;
        }
        console.error(
          `[hando-daemon] 启动失败：端口 ${host}:${port} 已被占用（请关闭占用该端口的旧进程，或通过 HANDO_PORT=4320 pnpm dev 指定其他端口）。`,
        );
        void shutdown().finally(() => process.exit(1));
      });
      return;
    }
    console.error(`[hando-daemon] 服务器错误: ${err.message}`);
    void shutdown().finally(() => process.exit(1));
  });

  server.listen(port, host, () => {
    console.log(`[hando-daemon] listening on http://${host}:${port}`);
    console.log(`[hando-daemon] workspace root: ${workspaceRoot}`);
    if (webDistDir) {
      console.log(`[hando-daemon] single-port web workbench ready at http://${host}:${port}`);
    }
    if (shouldOpenBrowser) {
      openSystemBrowser(localUrl);
    }
    // Pre-warm harness detection and live quota cache in background so initial UI loads are instant
    setTimeout(() => {
      void fetch(`${localUrl}/api/quotas`).catch(() => undefined);
    }, 150);
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      void shutdown().finally(() => process.exit(0));
    });
  }
}

void boot();
