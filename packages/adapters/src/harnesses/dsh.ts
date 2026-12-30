import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  HarnessDescriptor,
  HarnessDetectionResult,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  HarnessUpgradePlan,
} from "@hando/protocol";
import { BaseCliHarnessAdapter, dedupeModels, type DiscoveredModelsResult } from "../base.js";

export class DeepSeekHarnessAdapter extends BaseCliHarnessAdapter {
  readonly descriptor: HarnessDescriptor = {
    id: "dsh",
    displayName: "DeepSeek Harness",
    vendor: "DeepSeek",
    description: "DeepSeek Harness plugin-first agent runtime via local API or PTY.",
    binaries: ["dsh"],
    defaultTransport: "pty",
    supportedTransports: ["http-api", "pty"],
    capabilities: {
      structuredStream: true,
      acp: false,
      approvals: true,
      mcp: true,
      resumeSession: true,
      ptyFallback: true,
    },
    homepage: "https://github.com/deepseek-ai/deepseek-harness",
  };

  protected override async discoverModels(): Promise<DiscoveredModelsResult> {
    const home = homedir();
    const models: string[] = [];
    let defaultModel: string | undefined;
    let source: string | undefined;

    for (const file of [
      join(home, ".dsh", "config.json"),
      join(home, ".config", "dsh", "config.json"),
    ]) {
      if (!existsSync(file)) continue;
      try {
        const parsed = JSON.parse(readFileSync(file, "utf-8")) as {
          model?: string;
          models?: string[];
        };
        if (typeof parsed.model === "string" && parsed.model.trim()) {
          defaultModel = parsed.model.trim();
          models.push(defaultModel);
          source = file.replace(home, "~");
        }
        if (Array.isArray(parsed.models)) {
          for (const m of parsed.models) {
            if (typeof m === "string" && m.trim()) {
              models.push(m.trim());
              source = file.replace(home, "~");
            }
          }
        }
      } catch {
        // ignore
      }
    }

    return { models: dedupeModels(models), defaultModel, source };
  }

  override async buildUpgradePlan(
    detection: HarnessDetectionResult,
  ): Promise<HarnessUpgradePlan | null> {
    if (!detection.installed) return null;
    const bin = detection.binaryPath || detection.binaryName || "dsh";
    return {
      command: bin,
      args: ["update"],
      displayCommand: "dsh update",
    };
  }

  async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
    const transport = request.transport ?? this.descriptor.defaultTransport;
    const env = request.model?.trim() ? { DSH_MODEL: request.model.trim() } : undefined;
    if (transport === "http-api") {
      return {
        command: "dsh",
        args: ["web"],
        cwd: request.cwd,
        transport: "http-api",
        env,
      };
    }

    return {
      command: "dsh",
      args: request.prompt ? [request.prompt] : [],
      cwd: request.cwd,
      transport: "pty",
      env,
    };
  }
}
