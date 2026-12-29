import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
  HarnessDescriptor,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
} from "@hando/protocol";
import { BaseCliHarnessAdapter, dedupeModels, type DiscoveredModelsResult } from "../base.js";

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

  protected override async discoverModels(): Promise<DiscoveredModelsResult> {
    const home = homedir();
    const models: string[] = [];
    const sources: string[] = [];
    let defaultModel: string | undefined;

    const settingsCandidates = [
      join(home, ".claude", "settings.json"),
      join(home, ".claude", "settings.local.json"),
      join(home, ".baidu-cc", "baidu-cc", "settings.json"),
    ];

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
    const projectsDir = join(home, ".claude", "projects");
    if (existsSync(projectsDir)) {
      let hitTranscript = false;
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
      if (hitTranscript) sources.push("claude sessions");
    }

    return {
      models: dedupeModels([defaultModel, ...models]),
      defaultModel,
      source: sources.join(" · ") || undefined,
    };
  }

  async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
    const transport = request.transport ?? this.descriptor.defaultTransport;
    const modelArgs = request.model?.trim() ? ["--model", request.model.trim()] : [];

    if (transport === "stream-json" && request.prompt) {
      const images = request.images?.filter(Boolean) ?? [];
      const effectivePrompt =
        images.length > 0
          ? `${request.prompt}\n\n[用户附带了本地图片，请直接读取以下图片文件查看内容：\n${images.map((p) => `- ${p}`).join("\n")}\n]`
          : request.prompt;
      const imageDirs = Array.from(new Set(images.map((p) => dirname(p))));
      const args = [
        "-p",
        effectivePrompt,
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        ...modelArgs,
        ...imageDirs.flatMap((dir) => ["--add-dir", dir]),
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
