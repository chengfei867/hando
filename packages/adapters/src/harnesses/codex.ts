import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  HarnessDescriptor,
  HarnessDetectionResult,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  HarnessQuotaBucket,
  HarnessQuotaSnapshot,
  HarnessTransport,
  HarnessUpgradePlan,
  HarnessUsageMetric,
} from "@hando/protocol";
import {
  BaseCliHarnessAdapter,
  dedupeModels,
  formatCompactTokens,
  probeBinaryVersion,
  resolveBinary,
  type DiscoveredModelsResult,
} from "../base.js";

async function resolveWorkingCodexBinary(): Promise<
  { path: string; version?: string } | undefined
> {
  const envBin = process.env.HANDO_CODEX_BIN?.trim();
  if (envBin) {
    if (envBin.includes("/") || envBin.includes("\\")) {
      if (existsSync(envBin)) {
        const version = await probeBinaryVersion(envBin);
        return { path: envBin, version };
      }
    } else {
      const resolved = await resolveBinary(envBin);
      if (resolved) {
        const version = await probeBinaryVersion(resolved);
        return { path: resolved, version };
      }
    }
  }

  const home = homedir();
  const pathCandidate = await resolveBinary("codex");
  const candidates = Array.from(
    new Set(
      [
        pathCandidate,
        "/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex",
        join(home, ".baidu-cx", "baidu-cx", "codex", "bin", "codex"),
        join(home, ".comate", ".baidu-cx", "baidu-cx", "bin", "codex"),
        join(home, ".comate", ".baidu-cx", "baidu-cx", "codex", "bin", "codex"),
      ].filter((p): p is string => Boolean(p && existsSync(p))),
    ),
  );

  for (const candidate of candidates) {
    const version = await probeBinaryVersion(candidate);
    if (version) {
      return { path: candidate, version };
    }
  }

  return undefined;
}

function collectRecentJsonl(dir: string, limit = 20, depth = 0): string[] {
  if (depth > 4 || !existsSync(dir)) return [];
  const found: Array<{ path: string; mtime: number }> = [];
  const walk = (cur: string, d: number) => {
    if (d > 4) return;
    let names: string[];
    try {
      names = readdirSync(cur);
    } catch {
      return;
    }
    for (const name of names) {
      const full = join(cur, name);
      try {
        const st = statSync(full);
        if (st.isDirectory()) walk(full, d + 1);
        else if (name.endsWith(".jsonl")) found.push({ path: full, mtime: st.mtimeMs });
      } catch {
        // skip
      }
    }
  };
  walk(dir, depth);
  return found
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit)
    .map((f) => f.path);
}

function buildCodexMcpConfigArgs(mcpConfigPath: string | undefined, cwd: string): string[] {
  if (!mcpConfigPath || !existsSync(mcpConfigPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(mcpConfigPath, "utf-8")) as {
      mcpServers?: Record<
        string,
        {
          command?: unknown;
          args?: unknown;
          env?: Record<string, unknown>;
        }
      >;
    };
    const servers = parsed.mcpServers;
    if (!servers || typeof servers !== "object") return [];

    const args: string[] = [];
    let addedCount = 0;
    for (const [rawName, entry] of Object.entries(servers)) {
      if (!entry || typeof entry !== "object") continue;
      if (typeof entry.command !== "string" || !entry.command.trim()) continue;
      const key = rawName.replace(/[^a-zA-Z0-9_]/g, "_");
      if (!key) continue;

      args.push("-c", `mcp_servers.${key}.command=${JSON.stringify(entry.command.trim())}`);
      if (Array.isArray(entry.args)) {
        const serializedArgs = entry.args.map((item) => JSON.stringify(String(item))).join(", ");
        args.push("-c", `mcp_servers.${key}.args=[${serializedArgs}]`);
      }
      if (entry.env && typeof entry.env === "object") {
        const envPairs = Object.entries(entry.env)
          .filter(([, val]) => typeof val === "string")
          .map(([envKey, val]) => {
            const safeKey = /^[A-Za-z_][A-Za-z0-9_]*$/.test(envKey)
              ? envKey
              : JSON.stringify(envKey);
            return `${safeKey}=${JSON.stringify(val)}`;
          });
        if (envPairs.length > 0) {
          args.push("-c", `mcp_servers.${key}.env={${envPairs.join(", ")}}`);
        }
      }
      addedCount += 1;
    }

    if (addedCount > 0 && cwd.trim()) {
      args.push("-c", `projects.${JSON.stringify(cwd.trim())}.trust_level="trusted"`);
    }
    return args;
  } catch {
    return [];
  }
}

export class CodexAdapter extends BaseCliHarnessAdapter {
  readonly descriptor: HarnessDescriptor = {
    id: "codex",
    displayName: "Codex CLI",
    vendor: "OpenAI",
    description: "OpenAI Codex CLI and codex-acp bridge for structured or PTY-driven coding tasks.",
    binaries: ["codex", "codex-acp"],
    defaultTransport: "stream-json",
    supportedTransports: ["acp", "stream-json", "pty"],
    capabilities: {
      structuredStream: true,
      acp: true,
      approvals: true,
      mcp: true,
      resumeSession: true,
      ptyFallback: true,
    },
    homepage: "https://github.com/openai/codex",
  };

  protected override async discoverModels(): Promise<DiscoveredModelsResult> {
    const codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
    const models: string[] = [];
    const sources: string[] = [];
    let defaultModel: string | undefined;

    const configPath = join(codexHome, "config.toml");
    if (existsSync(configPath)) {
      try {
        const raw = readFileSync(configPath, "utf-8");
        const matches = Array.from(raw.matchAll(/^\s*model\s*=\s*["']([^"']+)["']/gm));
        for (const m of matches) {
          if (m[1]) {
            if (!defaultModel) defaultModel = m[1];
            models.push(m[1]);
          }
        }
        if (matches.length > 0) sources.push("~/.codex/config.toml");
      } catch {
        // ignore
      }
    }

    const cachePath = join(codexHome, "models_cache.json");
    if (existsSync(cachePath)) {
      try {
        const parsed = JSON.parse(readFileSync(cachePath, "utf-8")) as {
          models?: Array<{ slug?: string; id?: string; name?: string }>;
        };
        for (const item of parsed.models ?? []) {
          const slug = item.slug || item.id || item.name;
          if (slug) models.push(slug);
        }
        if ((parsed.models?.length ?? 0) > 0) sources.push("models_cache.json");
      } catch {
        // ignore
      }
    }

    const sessionFiles = collectRecentJsonl(join(codexHome, "sessions"), 20);
    let foundInSessions = false;
    for (const file of sessionFiles) {
      try {
        const text = readFileSync(file, "utf-8");
        for (const line of text.split(/\r?\n/)) {
          if (!line.includes('"turn_context"') || !line.includes('"model"')) continue;
          const obj = JSON.parse(line) as { payload?: { model?: unknown } };
          if (typeof obj.payload?.model === "string" && obj.payload.model.trim()) {
            models.push(obj.payload.model.trim());
            foundInSessions = true;
          }
        }
      } catch {
        // ignore
      }
    }
    if (foundInSessions) sources.push("codex sessions");

    return {
      models: dedupeModels([defaultModel, ...models]),
      defaultModel,
      source: sources.join(" · ") || undefined,
    };
  }

  override async detect(): Promise<HarnessDetectionResult> {
    const checkedAt = new Date().toISOString();
    const [codexBin, acpPath, discovered] = await Promise.all([
      resolveWorkingCodexBinary(),
      resolveBinary("codex-acp"),
      this.discoverModels().catch((): DiscoveredModelsResult => ({ models: [] })),
    ]);

    const foundNames: string[] = [];
    if (codexBin) foundNames.push("codex");
    if (acpPath) foundNames.push("codex-acp");

    // Require a runnable `codex` CLI binary (not just `codex-acp`) before marking Codex CLI installed,
    // preventing `spawn codex ENOENT` when only `codex-acp` or a broken npm wrapper exists.
    if (!codexBin) {
      return {
        id: this.descriptor.id,
        descriptor: this.descriptor,
        installed: false,
        detectedTransports: this.inferDetectedTransports(foundNames),
        discoveredModels: discovered.models,
        defaultModel: discovered.defaultModel,
        modelSource: discovered.source,
        modelListAuthoritative: discovered.authoritative,
        checkedAt,
      };
    }

    return {
      id: this.descriptor.id,
      descriptor: this.descriptor,
      installed: true,
      binaryName: "codex",
      binaryPath: codexBin.path,
      version: codexBin.version,
      detectedTransports: this.inferDetectedTransports(foundNames),
      discoveredModels: discovered.models,
      defaultModel: discovered.defaultModel,
      modelSource: discovered.source,
      modelListAuthoritative: discovered.authoritative,
      checkedAt,
    };
  }

  protected override inferDetectedTransports(foundBinaryNames: string[]): HarnessTransport[] {
    const transports: HarnessTransport[] = [];
    if (foundBinaryNames.includes("codex-acp")) {
      transports.push("acp");
    }
    if (foundBinaryNames.includes("codex")) {
      transports.push("stream-json", "pty");
    }
    return transports;
  }

  override async fetchQuota(): Promise<HarnessQuotaSnapshot> {
    const checkedAt = new Date().toISOString();
    const codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
    const sessionsDir = join(codexHome, "sessions");
    const files = collectRecentJsonl(sessionsDir, 60);

    const nowMs = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayMs = startOfToday.getTime();
    const sevenDaysMs = nowMs - 7 * 24 * 60 * 60 * 1000;

    let latestRateLimits: Record<string, unknown> | null = null;
    let latestRateLimitsTsMs = -1;
    let latestContextUsed = 0;
    let latestContextWindow = 0;
    let latestContextTsMs = -1;
    let todayTotal = 0;
    let todayOutput = 0;
    let todayCached = 0;
    let weekTotal = 0;
    let weekSessions = 0;

    const LARGE_FILE_THRESHOLD_BYTES = 35 * 1024 * 1024;
    const TAIL_READ_BYTES = 128 * 1024;

    for (const filePath of files) {
      let mtimeMs = 0;
      let fileSize = 0;
      try {
        const st = statSync(filePath);
        mtimeMs = st.mtimeMs;
        fileSize = st.size;
      } catch {
        continue;
      }
      if (mtimeMs < sevenDaysMs && latestRateLimits) continue;

      let raw = "";
      let isTailSlice = false;
      try {
        if (fileSize > LARGE_FILE_THRESHOLD_BYTES) {
          isTailSlice = true;
          const readLen = Math.min(fileSize, TAIL_READ_BYTES);
          const startOffset = Math.max(0, fileSize - readLen);
          const fd = openSync(filePath, "r");
          try {
            const buf = Buffer.allocUnsafe(readLen);
            const bytesRead = readSync(fd, buf, 0, readLen, startOffset);
            raw = buf.subarray(0, bytesRead).toString("utf-8");
          } finally {
            closeSync(fd);
          }
          if (startOffset > 0) {
            const firstNl = raw.indexOf("\n");
            raw = firstNl >= 0 ? raw.slice(firstNl + 1) : "";
          }
        } else {
          raw = readFileSync(filePath, "utf-8");
        }
      } catch {
        continue;
      }

      const lines = raw.split(/\r?\n/);
      let prevTotal: number | null = null;
      let prevOutput = 0;
      let prevCached = 0;
      let hasWeekUsageInFile = false;

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line || !line.includes('"token_count"')) continue;
        try {
          const obj = JSON.parse(line) as {
            timestamp?: string;
            payload?: {
              type?: string;
              info?: {
                total_token_usage?: {
                  total_tokens?: number;
                  output_tokens?: number;
                  cached_input_tokens?: number;
                };
                last_token_usage?: {
                  total_tokens?: number;
                  output_tokens?: number;
                  cached_input_tokens?: number;
                };
                model_context_window?: number;
              } | null;
              rate_limits?: Record<string, unknown>;
            };
          };
          if (obj.payload?.type !== "token_count") continue;

          const parsedTs = typeof obj.timestamp === "string" ? Date.parse(obj.timestamp) : NaN;
          const hasValidTs = Number.isFinite(parsedTs);
          const orderingTs = hasValidTs ? parsedTs : mtimeMs;

          if (obj.payload.rate_limits) {
            const rl = obj.payload.rate_limits;
            if ((rl.primary || rl.secondary || rl.credits) && orderingTs >= latestRateLimitsTsMs) {
              latestRateLimits = rl;
              latestRateLimitsTsMs = orderingTs;
            }
          }

          const info = obj.payload.info;
          if (info?.model_context_window && orderingTs >= latestContextTsMs) {
            latestContextWindow = Number(info.model_context_window);
            latestContextUsed = Number(info.last_token_usage?.total_tokens ?? 0);
            latestContextTsMs = orderingTs;
          }

          const totalUsage = info?.total_token_usage;
          const lastUsage = info?.last_token_usage;
          let deltaTotal = 0;
          let deltaOutput = 0;
          let deltaCached = 0;

          if (
            totalUsage &&
            typeof totalUsage.total_tokens === "number" &&
            Number.isFinite(totalUsage.total_tokens)
          ) {
            const currTotal = Number(totalUsage.total_tokens);
            const currOutput = Number(totalUsage.output_tokens ?? 0);
            const currCached = Number(totalUsage.cached_input_tokens ?? 0);

            if (prevTotal === null || currTotal < prevTotal) {
              if (
                lastUsage &&
                typeof lastUsage.total_tokens === "number" &&
                Number.isFinite(lastUsage.total_tokens)
              ) {
                deltaTotal = Math.max(0, Number(lastUsage.total_tokens));
                deltaOutput = Math.max(0, Number(lastUsage.output_tokens ?? 0));
                deltaCached = Math.max(0, Number(lastUsage.cached_input_tokens ?? 0));
              } else if (!isTailSlice) {
                deltaTotal = Math.max(0, currTotal);
                deltaOutput = Math.max(0, currOutput);
                deltaCached = Math.max(0, currCached);
              }
              prevTotal = currTotal;
              prevOutput = currOutput;
              prevCached = currCached;
            } else {
              deltaTotal = currTotal - prevTotal;
              deltaOutput = Math.max(0, currOutput - prevOutput);
              deltaCached = Math.max(0, currCached - prevCached);
              if (deltaTotal > 0) {
                prevTotal = currTotal;
                prevOutput = currOutput;
                prevCached = currCached;
              }
            }
          } else if (
            lastUsage &&
            typeof lastUsage.total_tokens === "number" &&
            Number.isFinite(lastUsage.total_tokens)
          ) {
            deltaTotal = Math.max(0, Number(lastUsage.total_tokens));
            deltaOutput = Math.max(0, Number(lastUsage.output_tokens ?? 0));
            deltaCached = Math.max(0, Number(lastUsage.cached_input_tokens ?? 0));
          }

          if (hasValidTs && deltaTotal > 0 && parsedTs >= sevenDaysMs) {
            weekTotal += deltaTotal;
            hasWeekUsageInFile = true;
            if (parsedTs >= todayMs) {
              todayTotal += deltaTotal;
              todayOutput += deltaOutput;
              todayCached += deltaCached;
            }
          }
        } catch {
          // ignore malformed line
        }
      }

      if (hasWeekUsageInFile) {
        weekSessions += 1;
      }
    }

    const buckets: HarnessQuotaBucket[] = [];
    let planLabel: string | undefined;

    if (latestRateLimits) {
      if (typeof latestRateLimits.plan_type === "string" && latestRateLimits.plan_type.trim()) {
        planLabel = latestRateLimits.plan_type.trim();
      }
      const parseWindow = (rawWin: unknown, id: string, defaultLabel: string) => {
        if (!rawWin || typeof rawWin !== "object") return;
        const w = rawWin as {
          used_percent?: number;
          resets_at?: number | string;
          window_minutes?: number;
        };
        if (typeof w.used_percent !== "number" || !Number.isFinite(w.used_percent)) return;
        let usedPercent = Math.max(0, Math.min(100, Math.round(w.used_percent)));
        let remainingPercent = 100 - usedPercent;
        let resetsAt: string | undefined;
        if (typeof w.resets_at === "number" && w.resets_at > 0) {
          resetsAt = new Date(w.resets_at * (w.resets_at < 1e12 ? 1000 : 1)).toISOString();
        } else if (typeof w.resets_at === "string" && Number.isFinite(Date.parse(w.resets_at))) {
          resetsAt = w.resets_at;
        }
        if (resetsAt && Date.parse(resetsAt) <= nowMs) {
          usedPercent = 0;
          remainingPercent = 100;
        }
        const label =
          w.window_minutes === 300
            ? "5 小时剩余"
            : w.window_minutes === 10080
              ? "每周剩余"
              : defaultLabel;
        buckets.push({
          id,
          group: "Codex",
          label,
          remainingPercent,
          usedPercent,
          resetsAt,
        });
      };

      parseWindow(latestRateLimits.primary, "codex_primary", "主窗口剩余");
      parseWindow(latestRateLimits.secondary, "codex_secondary", "周期剩余");
    }

    const metrics: HarnessUsageMetric[] = [
      {
        label: "今日用量",
        value: `${formatCompactTokens(todayTotal)} tok`,
        sublabel:
          todayTotal > 0
            ? `输出 ${formatCompactTokens(todayOutput)} · 缓存 ${formatCompactTokens(todayCached)}`
            : "今日暂无调用",
      },
      {
        label: "近 7 日",
        value: `${formatCompactTokens(weekTotal)} tok`,
        sublabel: `${weekSessions} 个活跃会话`,
      },
    ];
    if (latestContextWindow > 0) {
      const ctxPct = Math.min(100, Math.round((latestContextUsed / latestContextWindow) * 100));
      metrics.push({
        label: "最近上下文",
        value: `${formatCompactTokens(latestContextUsed)} / ${formatCompactTokens(latestContextWindow)}`,
        sublabel: `占比 ${ctxPct}%`,
      });
    }

    if (buckets.length > 0) {
      const primary = buckets[0];
      const secondary = buckets[1];
      return {
        harnessId: "codex",
        status: "ok",
        summary: secondary
          ? `5h ${primary.remainingPercent}% · 周 ${secondary.remainingPercent}%`
          : `剩余 ${primary.remainingPercent}%`,
        primaryPercent: primary.remainingPercent,
        planLabel,
        buckets,
        metrics,
        source: "~/.codex/sessions",
        checkedAt,
      };
    }

    return {
      harnessId: "codex",
      status: "usage_only",
      summary: todayTotal > 0 ? `今日 ${formatCompactTokens(todayTotal)} tok` : "今日 0 tok",
      planLabel: "API / 代理模式",
      buckets: [],
      metrics,
      source: "~/.codex/sessions",
      note: "当前 Codex 代理/API 账号未返回剩余百分比配额，展示本地真实 Token 用量统计。",
      checkedAt,
    };
  }

  override async buildUpgradePlan(
    detection: HarnessDetectionResult,
  ): Promise<HarnessUpgradePlan | null> {
    if (!detection.installed) return null;
    const bin = detection.binaryPath || "codex";
    if (bin.includes(".baidu-cx")) {
      const ducxPath =
        join(homedir(), ".baidu-cx", "baidu-cx", "bin", "ducx");
      if (existsSync(ducxPath)) {
        return {
          command: ducxPath,
          args: ["--auto-update=true", "--version"],
          displayCommand: "ducx --auto-update=true --version",
          unsetEnv: ["DISABLE_BAIDU_CODEX_UPDATE", "DISABLE_AUTOUPDATER"],
        };
      }
    }
    return {
      command: bin,
      args: ["update"],
      displayCommand: "codex update",
      unsetEnv: ["DISABLE_AUTOUPDATER"],
    };
  }

  async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
    const transport = request.transport ?? this.descriptor.defaultTransport;
    const modelArgs = request.model?.trim() ? ["-m", request.model.trim()] : [];

    if (transport === "acp") {
      return {
        command: "codex-acp",
        args: [],
        cwd: request.cwd,
        transport: "acp",
      };
    }

    if (transport === "stream-json" && request.prompt) {
      const imageArgs = (request.images ?? []).flatMap((img) => ["-i", img]);
      const extraDirs = Array.from(new Set((request.additionalDirs ?? []).filter(Boolean)));
      const addDirArgs = extraDirs.flatMap((dir) => ["--add-dir", dir]);
      const sandboxArgs = request.readonly
        ? ["-s", "read-only"]
        : [
            "-s",
            "workspace-write",
            "-a",
            "never",
            "-c",
            "sandbox_workspace_write.network_access=true",
          ];
      const mcpArgs = request.readonly
        ? []
        : buildCodexMcpConfigArgs(request.mcpConfigPath, request.cwd);
      const approvalConfigArgs = request.readonly
        ? []
        : ["-c", 'approval_policy="never"'];
      const ephemeralArgs = request.ephemeral ? ["--ephemeral"] : [];
      if (request.sessionId) {
        return {
          command: "codex",
          args: [
            ...sandboxArgs,
            ...mcpArgs,
            ...addDirArgs,
            "exec",
            "resume",
            request.sessionId,
            ...approvalConfigArgs,
            ...modelArgs,
            ...imageArgs,
            ...ephemeralArgs,
            "--json",
            "--skip-git-repo-check",
            "--",
            request.prompt,
          ],
          cwd: request.cwd,
          transport: "stream-json",
          env: {
            DISABLE_BAIDU_CODEX_UPDATE: "1",
            DISABLE_AUTOUPDATER: "1",
          },
        };
      }
      return {
        command: "codex",
        args: [
          ...sandboxArgs,
          ...mcpArgs,
          ...addDirArgs,
          "exec",
          ...approvalConfigArgs,
          ...modelArgs,
          ...imageArgs,
          ...ephemeralArgs,
          "--json",
          "--skip-git-repo-check",
          "-C",
          request.cwd,
          "--",
          request.prompt,
        ],
        cwd: request.cwd,
        transport: "stream-json",
        env: {
          DISABLE_BAIDU_CODEX_UPDATE: "1",
          DISABLE_AUTOUPDATER: "1",
        },
      };
    }

    return {
      command: "codex",
      args: [...modelArgs, ...(request.prompt ? [request.prompt] : [])],
      cwd: request.cwd,
      transport: "pty",
    };
  }
}
