import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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
    defaultTransport: "pty",
    supportedTransports: ["acp", "pty"],
    capabilities: {
      structuredStream: false,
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
    const env = request.model?.trim() ? { AGY_MODEL: request.model.trim() } : undefined;
    return {
      command,
      args: request.prompt ? [request.prompt] : [],
      cwd: request.cwd,
      transport: request.transport ?? this.descriptor.defaultTransport,
      env,
    };
  }
}
