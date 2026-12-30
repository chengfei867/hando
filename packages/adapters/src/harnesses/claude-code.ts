import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import type {
  HarnessDescriptor,
  HarnessDetectionResult,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  HarnessQuotaSnapshot,
  HarnessUpgradePlan,
  HarnessUsageMetric,
} from "@hando/protocol";
import {
  BaseCliHarnessAdapter,
  dedupeModels,
  formatCompactTokens,
  stripAnsi,
  type DiscoveredModelsResult,
} from "../base.js";

const execFileAsync = promisify(execFile);

/**
 * Parse `claude models` CLI output (e.g. baidu-cc / Ducc wrapper):
 *   Available Models:
 *   ERNIE-5.5-Flash-内测版, auto, GLM-5.4, ..., Opus 5.5, Kimi K2.6
 */
export function parseClaudeModelsOutput(raw: string): string[] {
  const clean = stripAnsi(raw);
  const models: string[] = [];
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^available\s+models\s*:?$/i.test(line)) continue;
    if (/^(?:error|warning|usage|permission allow rule)/i.test(line)) continue;
    const stripped = line.replace(/^available\s+models\s*:\s*/i, "");
    for (const part of stripped.split(",")) {
      const name = part.trim();
      if (!name || name.length > 80 || /^<.*>$/.test(name)) continue;
      models.push(name);
    }
  }
  return dedupeModels(models);
}

function isBaiduCcBinary(binaryPath?: string): boolean {
  return Boolean(binaryPath && /baidu-cc/i.test(binaryPath));
}

export class ClaudeCodeAdapter extends BaseCliHarnessAdapter {
  readonly descriptor: HarnessDescriptor = {
    id: "claude-code",
    displayName: "Claude Code",
    vendor: "Anthropic",
    description: "Anthropic Claude Code CLI with stream-json output, MCP support, and PTY fallback.",
    binaries: ["claude"],
    defaultTransport: "stream-json",
    supportedTransports: ["stream-json", "pty"],
    capabilities: {
      structuredStream: true,
      acp: false,
      approvals: true,
      mcp: true,
      resumeSession: true,
      ptyFallback: true,
    },
    homepage: "https://docs.anthropic.com/en/docs/claude-code",
  };

  protected override async discoverModels(binaryPath?: string): Promise<DiscoveredModelsResult> {
    const home = homedir();
    const models: string[] = [];
    const sources: string[] = [];
    let defaultModel: string | undefined;

    const rawSettingsPaths = process.env.HANDO_CLAUDE_SETTINGS_PATHS?.trim();
    const customSettingsPaths = rawSettingsPaths
      ? rawSettingsPaths
          .split(process.platform === "win32" ? new RegExp(`[${delimiter},]`) : /[:,]/)
          .map((p) => p.trim())
          .filter(Boolean)
          .map((p) => resolve(p.replace(/^~(?=$|\/)/, home)))
      : [];

    // 1. When running baidu-cc / Ducc wrapper (and not overridden by explicit test settings),
    // prefer live `claude models` + `~/.baidu-cc/user.json` so stale `~/.claude/settings.json`
    // entries (e.g. retired Opus 4.8) and internal upstream response slugs (e.g. claude-opus-5-5)
    // never pollute the selectable model list.
    if (isBaiduCcBinary(binaryPath) && customSettingsPaths.length === 0) {
      const baiduUserPath = join(home, ".baidu-cc", "user.json");
      if (existsSync(baiduUserPath)) {
        try {
          const parsed = JSON.parse(readFileSync(baiduUserPath, "utf-8")) as {
            env?: Record<string, string>;
          };
          const envModel =
            parsed.env?.ANTHROPIC_MODEL?.trim() ||
            parsed.env?.ANTHROPIC_DEFAULT_OPUS_MODEL?.trim() ||
            parsed.env?.ANTHROPIC_DEFAULT_MODEL?.trim();
          if (envModel) {
            defaultModel = envModel;
            sources.push("~/.baidu-cc/user.json");
          }
        } catch {
          // ignore
        }
      }

      if (binaryPath) {
        try {
          const { stdout } = await execFileAsync(binaryPath, ["models"], {
            timeout: 5000,
            env: {
              ...process.env,
              FORCE_COLOR: "0",
              DISABLE_BAIDU_CLAUDE_UPDATE: "1",
              DISABLE_AUTOUPDATER: "1",
            },
          });
          const liveModels = parseClaudeModelsOutput(stdout);
          if (liveModels.length > 0) {
            // Put user's configured default model first, followed by live authorized proxy models
            const ordered = dedupeModels([defaultModel, ...liveModels]);
            const resolvedDefault = defaultModel ?? ordered[0];
            sources.push("claude models");
            return {
              models: ordered,
              defaultModel: resolvedDefault,
              source: sources.join(" · "),
              authoritative: true,
            };
          }
        } catch {
          // fall through to local session settings fallback
        }
      }

      // Fallback for baidu-cc if `claude models` timed out: read newest `.settings.session.*.json` DUCC_ALLOWED_MODELS
      const baiduCcDir = join(home, ".baidu-cc", "baidu-cc");
      if (existsSync(baiduCcDir)) {
        try {
          const sessionFiles = readdirSync(baiduCcDir)
            .filter((n) => n.startsWith(".settings.session.") && n.endsWith(".json"))
            .map((n) => {
              const full = join(baiduCcDir, n);
              return { path: full, mtime: statSync(full).mtimeMs };
            })
            .sort((a, b) => b.mtime - a.mtime);
          for (const entry of sessionFiles.slice(0, 2)) {
            const parsed = JSON.parse(readFileSync(entry.path, "utf-8")) as {
              env?: Record<string, string>;
            };
            const rawAllowed = parsed.env?.DUCC_ALLOWED_MODELS;
            if (typeof rawAllowed === "string" && rawAllowed.trim().startsWith("[")) {
              const allowed = JSON.parse(rawAllowed) as unknown;
              if (Array.isArray(allowed)) {
                const cleaned = allowed
                  .filter((m): m is string => typeof m === "string" && Boolean(m.trim()))
                  .map((m) => m.replace(/\[1m\]$/i, "").trim());
                if (cleaned.length > 0) {
                  const ordered = dedupeModels([defaultModel, ...cleaned]);
                  return {
                    models: ordered,
                    defaultModel: defaultModel ?? ordered[0],
                    source: "~/.baidu-cc/user.json · ducc session",
                    authoritative: true,
                  };
                }
              }
            }
          }
        } catch {
          // ignore
        }
      }

      if (defaultModel) {
        return {
          models: [defaultModel],
          defaultModel,
          source: sources.join(" · ") || "~/.baidu-cc/user.json",
          authoritative: true,
        };
      }
    }

    const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR?.trim()
      ? resolve(process.env.CLAUDE_CONFIG_DIR.trim().replace(/^~(?=$|\/)/, home))
      : undefined;

    const settingsCandidates = Array.from(
      new Set([
        ...customSettingsPaths,
        ...(claudeConfigDir
          ? [join(claudeConfigDir, "settings.json"), join(claudeConfigDir, "settings.local.json")]
          : []),
        join(home, ".claude", "settings.json"),
        join(home, ".claude", "settings.local.json"),
        join(home, ".baidu-cc", "baidu-cc", "settings.json"),
      ]),
    );

    for (const file of settingsCandidates) {
      if (!existsSync(file)) continue;
      try {
        const parsed = JSON.parse(readFileSync(file, "utf-8")) as {
          model?: string;
          availableModels?: string[];
          env?: Record<string, string>;
        };
        let hit = false;
        if (typeof parsed.model === "string" && parsed.model.trim()) {
          defaultModel ??= parsed.model.trim();
          models.push(parsed.model.trim());
          hit = true;
        }
        if (typeof parsed.env?.ANTHROPIC_MODEL === "string" && parsed.env.ANTHROPIC_MODEL.trim()) {
          defaultModel ??= parsed.env.ANTHROPIC_MODEL.trim();
          models.push(parsed.env.ANTHROPIC_MODEL.trim());
          hit = true;
        }
        if (Array.isArray(parsed.availableModels)) {
          for (const m of parsed.availableModels) {
            if (typeof m === "string" && m.trim()) {
              models.push(m.trim());
              hit = true;
            }
          }
        }
        if (hit) sources.push(file.replace(home, "~"));
      } catch {
        // ignore
      }
    }

    // Also inspect recent Claude Code project transcripts for real runtime model IDs
    const projectDirs = Array.from(
      new Set([
        ...(claudeConfigDir ? [join(claudeConfigDir, "projects")] : []),
        join(home, ".claude", "projects"),
      ]),
    );
    let hitTranscript = false;
    for (const projectsDir of projectDirs) {
      if (!existsSync(projectsDir)) continue;
      try {
        for (const folder of readdirSync(projectsDir).slice(0, 15)) {
          const dir = join(projectsDir, folder);
          if (!statSync(dir).isDirectory()) continue;
          for (const f of readdirSync(dir)
            .filter((n) => n.endsWith(".jsonl"))
            .slice(-3)) {
            const raw = readFileSync(join(dir, f), "utf-8");
            for (const line of raw.split(/\r?\n/)) {
              if (!line.includes('"assistant"') || !line.includes('"model"')) continue;
              try {
                const obj = JSON.parse(line) as { message?: { model?: unknown } };
                if (
                  typeof obj.message?.model === "string" &&
                  obj.message.model.trim() &&
                  !/^<.*>$/.test(obj.message.model.trim())
                ) {
                  models.push(obj.message.model.trim());
                  hitTranscript = true;
                }
              } catch {
                // ignore
              }
            }
          }
        }
      } catch {
        // ignore
      }
    }
    if (hitTranscript) sources.push("claude sessions");

    return {
      models: dedupeModels([defaultModel, ...models]),
      defaultModel,
      source: sources.join(" · ") || undefined,
    };
  }

  override async buildUpgradePlan(
    detection: HarnessDetectionResult,
  ): Promise<HarnessUpgradePlan | null> {
    if (!detection.installed) return null;
    const bin = detection.binaryPath || detection.binaryName || "claude";
    if (isBaiduCcBinary(detection.binaryPath)) {
      return {
        command: bin,
        args: ["--auto-update=true", "--version"],
        displayCommand: "claude --auto-update=true --version",
        unsetEnv: ["DISABLE_BAIDU_CLAUDE_UPDATE", "DISABLE_AUTOUPDATER"],
      };
    }
    return {
      command: bin,
      args: ["update"],
      displayCommand: "claude update",
      unsetEnv: ["DISABLE_AUTOUPDATER"],
    };
  }

  override async fetchQuota(): Promise<HarnessQuotaSnapshot> {
    const checkedAt = new Date().toISOString();
    const home = homedir();
    const projectsDir = join(home, ".claude", "projects");

    const nowMs = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayMs = startOfToday.getTime();
    const sevenDaysMs = nowMs - 7 * 24 * 60 * 60 * 1000;

    const candidateFiles: Array<{ path: string; mtimeMs: number }> = [];
    if (existsSync(projectsDir)) {
      try {
        for (const folder of readdirSync(projectsDir)) {
          const dir = join(projectsDir, folder);
          try {
            if (!statSync(dir).isDirectory()) continue;
            for (const f of readdirSync(dir)) {
              if (!f.endsWith(".jsonl")) continue;
              const full = join(dir, f);
              const st = statSync(full);
              if (st.mtimeMs >= sevenDaysMs && st.size <= 25 * 1024 * 1024) {
                candidateFiles.push({ path: full, mtimeMs: st.mtimeMs });
              }
            }
          } catch {
            // skip unreadable dir
          }
        }
      } catch {
        // ignore
      }
    }

    candidateFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);

    let todayTotal = 0;
    let todayOutput = 0;
    let todayCacheRead = 0;
    let weekTotal = 0;
    let weekTurns = 0;

    for (const entry of candidateFiles.slice(0, 60)) {
      let raw: string;
      try {
        raw = readFileSync(entry.path, "utf-8");
      } catch {
        continue;
      }

      // Deduplicate by message.id so streaming chunks aren't double-counted
      const usageByMsgId = new Map<
        string,
        { tsMs: number; total: number; output: number; cacheRead: number }
      >();
      let anonIdx = 0;

      for (const line of raw.split(/\r?\n/)) {
        if (!line || !line.includes('"usage"')) continue;
        try {
          const obj = JSON.parse(line) as {
            timestamp?: string;
            message?: {
              id?: string;
              usage?: {
                input_tokens?: number;
                output_tokens?: number;
                cache_creation_input_tokens?: number;
                cache_read_input_tokens?: number;
              };
            };
          };
          const u = obj.message?.usage;
          if (!u) continue;
          const tsMs = obj.timestamp ? Date.parse(obj.timestamp) : entry.mtimeMs;
          if (!Number.isFinite(tsMs) || tsMs < sevenDaysMs) continue;

          const input = Number(u.input_tokens ?? 0);
          const output = Number(u.output_tokens ?? 0);
          const cacheCreate = Number(u.cache_creation_input_tokens ?? 0);
          const cacheRead = Number(u.cache_read_input_tokens ?? 0);
          const total = input + output + cacheCreate + cacheRead;
          if (total <= 0) continue;

          const key = obj.message?.id || `anon_${anonIdx++}`;
          usageByMsgId.set(key, { tsMs, total, output, cacheRead });
        } catch {
          // ignore malformed line
        }
      }

      for (const rec of usageByMsgId.values()) {
        weekTotal += rec.total;
        weekTurns += 1;
        if (rec.tsMs >= todayMs) {
          todayTotal += rec.total;
          todayOutput += rec.output;
          todayCacheRead += rec.cacheRead;
        }
      }
    }

    const metrics: HarnessUsageMetric[] = [
      {
        label: "今日用量",
        value: `${formatCompactTokens(todayTotal)} tok`,
        sublabel:
          todayTotal > 0
            ? `输出 ${formatCompactTokens(todayOutput)} · 缓存 ${formatCompactTokens(todayCacheRead)}`
            : "今日暂无调用",
      },
      {
        label: "近 7 日",
        value: `${formatCompactTokens(weekTotal)} tok`,
        sublabel: `${weekTurns} 次模型回复`,
      },
    ];

    return {
      harnessId: "claude-code",
      status: "usage_only",
      summary: todayTotal > 0 ? `今日 ${formatCompactTokens(todayTotal)} tok` : "今日 0 tok",
      planLabel: "本地用量统计",
      buckets: [],
      metrics,
      source: "~/.claude/projects",
      note: "Claude Code 本地 CLI 未开放剩余额度百分比接口，展示最近 7 天本地真实 Token 用量统计。",
      checkedAt,
    };
  }

  async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
    const transport = request.transport ?? this.descriptor.defaultTransport;
    const rawModel = request.model?.trim();
    const normalizedModel =
      rawModel && /^claude-opus-5-5$/i.test(rawModel) && existsSync(join(homedir(), ".baidu-cc", "user.json"))
        ? "Opus 5.5"
        : rawModel;
    const modelArgs = normalizedModel ? ["--model", normalizedModel] : [];

    if (transport === "stream-json" && request.prompt) {
      const images = request.images?.filter(Boolean) ?? [];
      const effectivePrompt =
        images.length > 0
          ? `${request.prompt}\n\n[用户附带了本地图片，请直接读取以下图片文件查看内容：\n${images.map((p) => `- ${p}`).join("\n")}\n]`
          : request.prompt;
      const extraDirs = Array.from(
        new Set([
          ...images.map((p) => dirname(p)),
          ...(request.additionalDirs ?? []).filter(Boolean),
        ]),
      );
      const permissionArgs = request.readonly
        ? [
            "--permission-mode",
            "plan",
            ...(request.ephemeral ? ["--no-session-persistence"] : []),
          ]
        : ["--permission-mode", "acceptEdits"];
      const args = [
        "-p",
        effectivePrompt,
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        ...permissionArgs,
        ...modelArgs,
        ...extraDirs.flatMap((dir) => ["--add-dir", dir]),
      ];
      if (request.mcpConfigPath) {
        args.push("--mcp-config", request.mcpConfigPath);
      }
      if (request.sessionId) {
        args.push("--resume", request.sessionId);
      }
      return {
        command: "claude",
        args,
        cwd: request.cwd,
        transport: "stream-json",
        // Prevent surprise mid-chat CLI self-updates from hijacking stream-json stdout;
        // users trigger upgrades explicitly via Hando's Harness Upgrade action.
        env: {
          DISABLE_BAIDU_CLAUDE_UPDATE: "1",
          DISABLE_AUTOUPDATER: "1",
        },
      };
    }

    const args: string[] = [...modelArgs];
    if (request.mcpConfigPath) {
      args.push("--mcp-config", request.mcpConfigPath);
    }
    if (request.sessionId) {
      args.push("--resume", request.sessionId);
    }
    if (request.prompt) {
      args.push(request.prompt);
    }

    return {
      command: "claude",
      args,
      cwd: request.cwd,
      transport: "pty",
    };
  }
}
