import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type {
  HarnessDescriptor,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
} from "@hando/protocol";
import {
  BaseCliHarnessAdapter,
  dedupeModels,
  resolveBinary,
  type DiscoveredModelsResult,
} from "../base.js";

export class AntigravityAdapter extends BaseCliHarnessAdapter {
  readonly descriptor: HarnessDescriptor = {
    id: "agy",
    displayName: "Antigravity (agy)",
    vendor: "Google",
    description: "Antigravity CLI (agy / duagy) agent harness with local workspace and MCP workflows.",
    binaries: ["agy", "duagy"],
    defaultTransport: "stream-json",
    supportedTransports: ["stream-json", "acp", "pty"],
    capabilities: {
      structuredStream: true,
      acp: true,
      approvals: true,
      mcp: true,
      resumeSession: true,
      ptyFallback: true,
    },
    homepage: "https://antigravity.google",
  };

  protected override async discoverModels(): Promise<DiscoveredModelsResult> {
    const home = homedir();
    const models: string[] = [];
    const sources: string[] = [];
    let defaultModel: string | undefined;

    const brainRoots = [
      join(home, ".duagy", "gemini", "antigravity-cli", "brain"),
      join(home, ".gemini", "antigravity", "brain"),
    ];

    const transcripts: Array<{ path: string; mtime: number }> = [];
    for (const root of brainRoots) {
      if (!existsSync(root)) continue;
      try {
        for (const dir of readdirSync(root)) {
          const p = join(root, dir, ".system_generated", "logs", "transcript.jsonl");
          if (existsSync(p)) {
            transcripts.push({ path: p, mtime: statSync(p).mtimeMs });
          }
        }
      } catch {
        // ignore
      }
    }

    transcripts.sort((a, b) => b.mtime - a.mtime);
    for (const entry of transcripts.slice(0, 20)) {
      try {
        const raw = readFileSync(entry.path, "utf-8");
        for (const line of raw.split(/\r?\n/)) {
          if (!line.includes('"PLANNER_RESPONSE"') || !line.includes('"model"')) continue;
          const obj = JSON.parse(line) as { model?: unknown };
          if (typeof obj.model === "string" && obj.model.trim()) {
            const m = obj.model.trim();
            if (!defaultModel) defaultModel = m;
            models.push(m);
          }
        }
      } catch {
        // ignore
      }
    }

    if (models.length > 0) {
      sources.push("antigravity local transcripts");
    }

    return {
      models: dedupeModels([defaultModel, ...models]),
      defaultModel,
      source: sources.join(" · ") || undefined,
    };
  }

  async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
    const command = (await resolveBinary("agy")) ? "agy" : "duagy";
    const isDuagy = command === "duagy";
    const transport =
      request.transport ?? (request.prompt ? "stream-json" : "pty");
    const env = request.model?.trim() ? { AGY_MODEL: request.model.trim() } : undefined;

    if (request.prompt && transport !== "pty") {
      const images = request.images?.filter(Boolean) ?? [];
      const effectivePrompt =
        images.length > 0
          ? `${request.prompt}\n\n[用户附带了本地图片，请使用 read_file 读取以下图片文件查看内容：\n${images.map((p) => `- ${p}`).join("\n")}\n]`
          : request.prompt;
      const imageDirs = Array.from(new Set(images.map((p) => dirname(p))));
      const agyArgs = [
        "-p",
        effectivePrompt,
        "--output-format",
        "stream-json",
        ...imageDirs.flatMap((dir) => ["--add-dir", dir]),
      ];
      if (request.model?.trim()) {
        agyArgs.push("--model", request.model.trim());
      }
      if (request.sessionId?.trim()) {
        agyArgs.push("--resume", request.sessionId.trim());
      }
      return {
        command,
        args: isDuagy ? ["--", ...agyArgs] : agyArgs,
        cwd: request.cwd,
        transport: "stream-json",
        env,
      };
    }

    const ptyArgs: string[] = [];
    if (request.model?.trim()) {
      ptyArgs.push("--model", request.model.trim());
    }
    if (request.sessionId?.trim()) {
      ptyArgs.push("--resume", request.sessionId.trim());
    }
    if (request.prompt) {
      ptyArgs.push("-i", request.prompt);
    }

    return {
      command,
      args: isDuagy && ptyArgs.length > 0 ? ["--", ...ptyArgs] : ptyArgs,
      cwd: request.cwd,
      transport: "pty",
      env,
    };
  }
}
