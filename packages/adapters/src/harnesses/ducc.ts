import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import type {
  HarnessDescriptor,
  HarnessDetectionResult,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  HarnessQuotaSnapshot,
  HarnessUpgradePlan,
} from "@hando/protocol";
import {
  BaseCliHarnessAdapter,
  dedupeModels,
  type DiscoveredModelsResult,
} from "../base.js";
import { ClaudeCodeAdapter, parseClaudeModelsOutput } from "./claude-code.js";

const execFileAsync = promisify(execFile);

export class DuccAdapter extends BaseCliHarnessAdapter {
  readonly descriptor: HarnessDescriptor = {
    id: "ducc",
    displayName: "Ducc",
    vendor: "Baidu",
    description:
      "Baidu Ducc (百度版 Claude Code) CLI with live proxy model discovery, stream-json output, MCP support, and PTY fallback.",
    binaries: ["ducc"],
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
    homepage: "https://comate.baidu.com",
  };

  protected override async discoverModels(binaryPath?: string): Promise<DiscoveredModelsResult> {
    const home = homedir();
    const sources: string[] = [];
    let defaultModel: string | undefined;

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
          const ordered = dedupeModels([defaultModel, ...liveModels]);
          sources.push("ducc models");
          return {
            models: ordered,
            defaultModel: defaultModel ?? ordered[0],
            source: sources.join(" · "),
            authoritative: true,
          };
        }
      } catch {
        // fall through to session settings fallback
      }
    }

    // Fallback: newest `.settings.session.*.json` DUCC_ALLOWED_MODELS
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

    return {
      models: dedupeModels([defaultModel]),
      defaultModel,
      source: sources.join(" · ") || undefined,
      authoritative: Boolean(defaultModel),
    };
  }

  override async fetchQuota(): Promise<HarnessQuotaSnapshot> {
    const snap = await new ClaudeCodeAdapter().fetchQuota();
    return {
      ...snap,
      harnessId: "ducc",
      note: "Ducc 复用本地 Claude 会话用量统计（近 7 天真实 Token 消耗）。",
    };
  }

  override async buildUpgradePlan(
    detection: HarnessDetectionResult,
  ): Promise<HarnessUpgradePlan | null> {
    if (!detection.installed) return null;
    const bin = detection.binaryPath || detection.binaryName || "ducc";
    return {
      command: bin,
      args: ["--auto-update=true", "--version"],
      displayCommand: "ducc --auto-update=true --version",
      unsetEnv: ["DISABLE_BAIDU_CLAUDE_UPDATE", "DISABLE_AUTOUPDATER"],
    };
  }

  async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
    const transport = request.transport ?? this.descriptor.defaultTransport;
    const rawModel = request.model?.trim();
    const normalizedModel =
      rawModel && /^claude-opus-5-5$/i.test(rawModel) ? "Opus 5.5" : rawModel;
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
        command: "ducc",
        args,
        cwd: request.cwd,
        transport: "stream-json",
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
      command: "ducc",
      args,
      cwd: request.cwd,
      transport: "pty",
    };
  }
}
