import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { createServer as createNetServer, Socket, type AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import type { BrowserContext, CDPSession, Page } from "playwright-core";
import { chromium } from "playwright-core";
import type { BrowserStageState, BrowserTakeoverMode, HarnessId } from "@hando/protocol";

export interface BrowserManagerCallbacks {
  onState: (state: BrowserStageState) => void;
  onFrame: (frame: { data: string; width: number; height: number }) => void;
}

export interface BrowserMcpToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    openWorldHint?: boolean;
  };
}

export const BROWSER_MCP_TOOLS: BrowserMcpToolDef[] = [
  {
    name: "browser_navigate",
    description: "Navigate Hando's shared browser stage to a URL.",
    inputSchema: {
      type: "object",
      properties: { url: { type: "string", description: "Target URL (http/https)" } },
      required: ["url"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: "browser_get_page_info",
    description:
      "Return current URL, title, live CDP endpoint, visible text summary, and interactive elements of Hando's shared browser.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "browser_click_selector",
    description: "Click an element matching a CSS or Playwright selector in the shared browser.",
    inputSchema: {
      type: "object",
      properties: { selector: { type: "string" } },
      required: ["selector"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "browser_type_selector",
    description: "Fill or type text into an input matching a selector in the shared browser.",
    inputSchema: {
      type: "object",
      properties: {
        selector: { type: "string" },
        text: { type: "string" },
        submit: { type: "boolean" },
      },
      required: ["selector", "text"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "browser_evaluate",
    description: "Evaluate a JavaScript expression in the shared browser page and return JSON result.",
    inputSchema: {
      type: "object",
      properties: { expression: { type: "string" } },
      required: ["expression"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: "browser_console_logs",
    description: "Return recent browser console logs captured on the shared page.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  },
];

const SPECIAL_KEY_CODES: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  Space: 32,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
};

function isPortActivelyListening(port: number, host: string): Promise<boolean> {
  return new Promise((resolveProbe) => {
    const socket = new Socket();
    let settled = false;
    const finish = (listening: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolveProbe(listening);
    };
    socket.setTimeout(150);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, host);
  });
}

function tryBindPort(port: number, host: string): Promise<number | null> {
  return new Promise((resolveBind) => {
    const srv = createNetServer();
    srv.unref();
    srv.once("error", () => {
      resolveBind(null);
    });
    srv.listen({ port, host, exclusive: true }, () => {
      const addr = srv.address() as AddressInfo | null;
      const boundPort = addr && typeof addr.port === "number" ? addr.port : port;
      srv.close(() => resolveBind(boundPort));
    });
  });
}

export async function isLocalPortAvailable(port: number, host = "127.0.0.1"): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return false;
  if (await isPortActivelyListening(port, host)) {
    return false;
  }
  return (await tryBindPort(port, host)) === port;
}

export async function findAvailableLocalPort(
  preferredPort: number,
  maxProbes = 30,
  host = "127.0.0.1",
): Promise<number> {
  for (let offset = 0; offset < maxProbes; offset += 1) {
    const candidate = preferredPort + offset;
    if (candidate > 0 && candidate <= 65535 && (await isLocalPortAvailable(candidate, host))) {
      return candidate;
    }
  }
  const ephemeral = await tryBindPort(0, host);
  return ephemeral ?? preferredPort;
}

function findBrowserExecutable(): string | undefined {
  const candidates = [
    process.env.HANDO_CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean) as string[];

  for (const path of candidates) {
    if (existsSync(path)) return path;
  }

  // Fallback to locally cached Playwright Chromium
  const cacheDir = join(homedir(), "Library", "Caches", "ms-playwright");
  if (existsSync(cacheDir)) {
    try {
      const dirs = readdirSync(cacheDir).filter((name) => name.startsWith("chromium-"));
      for (const dir of dirs) {
        const subCandidates = [
          join(cacheDir, dir, "chrome-mac-arm64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
          join(cacheDir, dir, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
        ];
        for (const sub of subCandidates) {
          if (existsSync(sub)) return sub;
        }
      }
    } catch {
      // ignore
    }
  }

  return undefined;
}

export class BrowserManager {
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private cdp: CDPSession | null = null;
  private startingPromise: Promise<BrowserStageState> | null = null;
  private lastFrame: { data: string; width: number; height: number } | null = null;

  private state: BrowserStageState;

  constructor(
    private readonly profileDir: string,
    private readonly callbacks: BrowserManagerCallbacks,
    private readonly cdpPort = 9222,
  ) {
    this.state = {
      sessionId: "browser_shared_01",
      status: "stopped",
      currentUrl: "https://example.com",
      cdpEndpoint: `http://127.0.0.1:${cdpPort}`,
      executablePath: findBrowserExecutable(),
      takeoverMode: "agent",
      attachedHarnessId: "claude-code",
      viewportWidth: 960,
      viewportHeight: 760,
      consoleLogs: [],
    };
    void this.refreshIdleCdpEndpoint();
  }

  private async refreshIdleCdpEndpoint(): Promise<void> {
    try {
      const freePort = await findAvailableLocalPort(this.cdpPort);
      const nextEndpoint = `http://127.0.0.1:${freePort}`;
      if (this.state.status === "stopped" && this.state.cdpEndpoint !== nextEndpoint) {
        this.state.cdpEndpoint = nextEndpoint;
        this.emitState();
      }
    } catch {
      // ignore background port probe failure
    }
  }

  getState(): BrowserStageState {
    return this.state;
  }

  getLastFrame(): { data: string; width: number; height: number } | null {
    return this.lastFrame;
  }

  setMcpConfigPath(path: string): void {
    this.state.mcpConfigPath = path;
  }

  setAttachedHarness(harnessId: HarnessId): void {
    this.state.attachedHarnessId = harnessId;
    this.emitState();
  }

  setTakeoverMode(mode: BrowserTakeoverMode): BrowserStageState {
    this.state.takeoverMode = mode;
    this.emitState();
    return this.state;
  }

  async start(initialUrl?: string): Promise<BrowserStageState> {
    if (this.context && this.page && this.state.status === "running") {
      if (initialUrl) {
        await this.navigate(initialUrl);
      }
      return this.state;
    }

    if (this.startingPromise) {
      const state = await this.startingPromise;
      if (
        initialUrl &&
        this.context &&
        this.page &&
        this.state.status === "running" &&
        this.state.currentUrl !== initialUrl
      ) {
        return this.navigate(initialUrl);
      }
      return state;
    }

    const pending = this.doStart(initialUrl);
    this.startingPromise = pending;
    try {
      return await pending;
    } finally {
      if (this.startingPromise === pending) {
        this.startingPromise = null;
      }
    }
  }

  private async doStart(initialUrl?: string): Promise<BrowserStageState> {
    this.state.status = "starting";
    this.state.lastError = undefined;
    this.emitState();

    let localContext: BrowserContext | null = null;
    try {
      mkdirSync(this.profileDir, { recursive: true });
      const executablePath = findBrowserExecutable();
      this.state.executablePath = executablePath;
      const activeCdpPort = await findAvailableLocalPort(this.cdpPort);
      this.state.cdpEndpoint = `http://127.0.0.1:${activeCdpPort}`;

      const context = await chromium.launchPersistentContext(this.profileDir, {
        executablePath,
        headless: true,
        viewport: {
          width: this.state.viewportWidth,
          height: this.state.viewportHeight,
        },
        args: [
          `--remote-debugging-port=${activeCdpPort}`,
          "--remote-debugging-address=127.0.0.1",
          "--no-first-run",
          "--no-default-browser-check",
          "--disable-blink-features=AutomationControlled",
        ],
      });
      localContext = context;

      const page = context.pages()[0] ?? (await context.newPage());
      await context.addInitScript(() => {
        (globalThis as Record<string, unknown>).__HANDO_MANAGED_BROWSER__ = true;
      });
      const cdp = await context.newCDPSession(page);

      this.context = context;
      this.page = page;
      this.cdp = cdp;

      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) {
          this.state.currentUrl = frame.url();
          void page
            .title()
            .then((title) => {
              this.state.title = title;
              this.emitState();
            })
            .catch(() => this.emitState());
        }
      });

      page.on("console", (msg) => {
        this.state.consoleLogs = [
          ...this.state.consoleLogs.slice(-39),
          {
            level: msg.type(),
            text: msg.text().slice(0, 300),
            timestamp: new Date().toISOString(),
          },
        ];
      });

      context.on("close", () => {
        this.context = null;
        this.page = null;
        this.cdp = null;
        this.lastFrame = null;
        this.state.status = "stopped";
        this.emitState();
      });

      cdp.on("Page.screencastFrame", (event) => {
        const frame = {
          data: event.data,
          width: event.metadata.deviceWidth || this.state.viewportWidth,
          height: event.metadata.deviceHeight || this.state.viewportHeight,
        };
        this.lastFrame = frame;
        this.callbacks.onFrame(frame);
        void cdp.send("Page.screencastFrameAck", { sessionId: event.sessionId }).catch(() => {});
      });

      await cdp.send("Page.startScreencast", {
        format: "jpeg",
        quality: 85,
        maxWidth: this.state.viewportWidth,
        maxHeight: this.state.viewportHeight,
        everyNthFrame: 1,
      });

      const targetUrl = initialUrl?.trim() || this.state.currentUrl || "https://example.com";
      this.state.status = "running";
      this.emitState();

      await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 20000 }).catch((err) => {
        this.state.lastError = err instanceof Error ? err.message : String(err);
      });
      this.state.currentUrl = page.url();
      this.state.title = await page.title().catch(() => undefined);
      await this.pushSnapshotFrame();
      this.emitState();

      return this.state;
    } catch (err) {
      if (localContext) {
        await localContext.close().catch(() => {});
      }
      this.context = null;
      this.page = null;
      this.cdp = null;
      this.state.status = "error";
      this.state.lastError = err instanceof Error ? err.message : String(err);
      this.emitState();
      return this.state;
    }
  }

  async stop(): Promise<BrowserStageState> {
    if (this.startingPromise) {
      await this.startingPromise.catch(() => {});
    }
    if (this.cdp) {
      await this.cdp.send("Page.stopScreencast").catch(() => {});
      this.cdp = null;
    }
    if (this.context) {
      await this.context.close().catch(() => {});
      this.context = null;
    }
    this.page = null;
    this.lastFrame = null;
    this.state.status = "stopped";
    this.emitState();
    return this.state;
  }

  async resizeViewport(rawWidth: number, rawHeight: number): Promise<BrowserStageState> {
    const width = Math.max(420, Math.min(1920, Math.round(rawWidth)));
    const height = Math.max(460, Math.min(1400, Math.round(rawHeight)));

    if (
      Math.abs(width - this.state.viewportWidth) < 16 &&
      Math.abs(height - this.state.viewportHeight) < 16
    ) {
      return this.state;
    }

    this.state.viewportWidth = width;
    this.state.viewportHeight = height;

    if (this.page && this.cdp && this.state.status === "running") {
      await this.page.setViewportSize({ width, height }).catch(() => {});
      await this.cdp.send("Page.stopScreencast").catch(() => {});
      await this.cdp
        .send("Page.startScreencast", {
          format: "jpeg",
          quality: 85,
          maxWidth: width,
          maxHeight: height,
          everyNthFrame: 1,
        })
        .catch(() => {});
      await this.pushSnapshotFrame();
    }
    this.emitState();
    return this.state;
  }

  private async pushSnapshotFrame(): Promise<void> {
    if (!this.cdp || this.state.status !== "running") return;
    try {
      const shot = (await this.cdp.send("Page.captureScreenshot", {
        format: "jpeg",
        quality: 85,
      })) as { data?: string };
      if (shot?.data) {
        const frame = {
          data: shot.data,
          width: this.state.viewportWidth,
          height: this.state.viewportHeight,
        };
        this.lastFrame = frame;
        this.callbacks.onFrame(frame);
      }
    } catch {
      // ignore if page is mid-navigation
    }
  }

  async navigate(rawUrl: string): Promise<BrowserStageState> {
    const trimmed = rawUrl.trim();
    const normalized =
      trimmed.startsWith("http://") ||
      trimmed.startsWith("https://") ||
      trimmed.startsWith("about:") ||
      trimmed.startsWith("data:")
        ? trimmed
        : `https://${trimmed}`;
    this.state.currentUrl = normalized;
    this.state.lastError = undefined;

    if (!this.page || this.state.status !== "running") {
      return this.start(normalized);
    }

    await this.page.goto(normalized, { waitUntil: "domcontentloaded", timeout: 20000 }).catch((err) => {
      this.state.lastError = err instanceof Error ? err.message : String(err);
    });
    this.state.currentUrl = this.page.url();
    this.state.title = await this.page.title().catch(() => undefined);
    await this.pushSnapshotFrame();
    this.emitState();
    return this.state;
  }

  async pageAction(action: "back" | "forward" | "reload"): Promise<BrowserStageState> {
    if (!this.page) return this.state;
    this.state.lastError = undefined;
    if (action === "back") {
      await this.page.goBack({ timeout: 8000 }).catch(() => {});
    } else if (action === "forward") {
      await this.page.goForward({ timeout: 8000 }).catch(() => {});
    } else {
      await this.page.reload({ waitUntil: "domcontentloaded", timeout: 15000 }).catch(() => {});
    }
    this.state.currentUrl = this.page.url();
    this.state.title = await this.page.title().catch(() => undefined);
    await this.pushSnapshotFrame();
    this.emitState();
    return this.state;
  }

  async dispatchMouse(payload: {
    action: "mousePressed" | "mouseReleased" | "mouseMoved" | "mouseWheel";
    x: number;
    y: number;
    button?: "left" | "right" | "middle";
    clickCount?: number;
    deltaX?: number;
    deltaY?: number;
  }): Promise<void> {
    if (!this.cdp || this.state.status !== "running") return;
    await this.cdp
      .send("Input.dispatchMouseEvent", {
        type: payload.action,
        x: Math.round(payload.x),
        y: Math.round(payload.y),
        button: payload.button ?? "left",
        clickCount: payload.clickCount ?? (payload.action === "mousePressed" || payload.action === "mouseReleased" ? 1 : 0),
        deltaX: payload.deltaX ?? 0,
        deltaY: payload.deltaY ?? 0,
      })
      .catch(() => {});
  }

  async dispatchKey(payload: {
    action: "keyDown" | "keyUp" | "char";
    key?: string;
    code?: string;
    text?: string;
  }): Promise<void> {
    if (!this.cdp || this.state.status !== "running") return;
    const keyCode = payload.key ? SPECIAL_KEY_CODES[payload.key] : undefined;
    await this.cdp
      .send("Input.dispatchKeyEvent", {
        type: payload.action,
        key: payload.key,
        code: payload.code,
        text: payload.text,
        unmodifiedText: payload.text,
        windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode,
      })
      .catch(() => {});
  }

  async executeMcpTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ ok: boolean; content: string }> {
    if (this.state.takeoverMode === "human" && name !== "browser_get_page_info" && name !== "browser_console_logs") {
      return {
        ok: false,
        content:
          "当前共享浏览器正处于「人工接管模式」，请等待用户点击「交还给 Agent」后再执行页面操作。",
      };
    }

    if (this.state.status !== "running") {
      await this.start(typeof args.url === "string" ? args.url : undefined);
    }

    if (!this.page) {
      return { ok: false, content: `共享浏览器未能启动：${this.state.lastError ?? "unknown"}` };
    }

    try {
      switch (name) {
        case "browser_navigate": {
          const url = String(args.url ?? "");
          await this.navigate(url);
          return {
            ok: true,
            content: JSON.stringify({
              url: this.state.currentUrl,
              title: this.state.title,
              cdpEndpoint: this.state.cdpEndpoint,
            }),
          };
        }
        case "browser_get_page_info": {
          const info = await this.page.evaluate(() => {
            const text = (document.body?.innerText ?? "").trim().slice(0, 3000);
            const links = Array.from(document.querySelectorAll("a, button, input, textarea"))
              .slice(0, 30)
              .map((el) => ({
                tag: el.tagName.toLowerCase(),
                id: el.id || undefined,
                text: (el.textContent ?? "").trim().slice(0, 60) || undefined,
                placeholder: (el as HTMLInputElement).placeholder || undefined,
              }));
            return { url: location.href, title: document.title, text, interactiveElements: links };
          });
          return {
            ok: true,
            content: JSON.stringify({ cdpEndpoint: this.state.cdpEndpoint, ...info }, null, 2),
          };
        }
        case "browser_click_selector": {
          const selector = String(args.selector ?? "");
          await this.page.click(selector, { timeout: 8000 });
          return { ok: true, content: `Clicked ${selector}` };
        }
        case "browser_type_selector": {
          const selector = String(args.selector ?? "");
          const text = String(args.text ?? "");
          await this.page.fill(selector, text, { timeout: 8000 });
          if (args.submit) {
            await this.page.press(selector, "Enter");
          }
          return { ok: true, content: `Typed into ${selector}` };
        }
        case "browser_evaluate": {
          const expression = String(args.expression ?? "");
          const result = await this.page.evaluate((code) => {
            // eslint-disable-next-line no-eval
            return (0, eval)(code);
          }, expression);
          return { ok: true, content: JSON.stringify(result) };
        }
        case "browser_console_logs": {
          return { ok: true, content: JSON.stringify(this.state.consoleLogs, null, 2) };
        }
        default:
          return { ok: false, content: `Unknown browser MCP tool: ${name}` };
      }
    } catch (err) {
      return { ok: false, content: err instanceof Error ? err.message : String(err) };
    }
  }

  private emitState(): void {
    this.callbacks.onState({ ...this.state });
  }
}
