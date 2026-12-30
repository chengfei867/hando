import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
  HarnessDescriptor,
  HarnessDetectionResult,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  HarnessUpgradePlan,
} from "@hando/protocol";
import { BaseCliHarnessAdapter, dedupeModels, type DiscoveredModelsResult } from "../base.js";

const execFileAsync = promisify(execFile);

export class OpenCodeAdapter extends BaseCliHarnessAdapter {
  readonly descriptor: HarnessDescriptor = {
    id: "opencode",
    displayName: "OpenCode",
    vendor: "OpenCode",
    description: "Open-source terminal and server-capable coding agent harness.",
    binaries: ["opencode"],
    defaultTransport: "http-api",
    supportedTransports: ["stream-json", "http-api", "acp", "pty"],
    capabilities: {
      structuredStream: true,
      acp: true,
      approvals: true,
      mcp: true,
      resumeSession: true,
      ptyFallback: true,
    },
    homepage: "https://github.com/anomalyco/opencode",
  };

  protected override async discoverModels(binaryPath?: string): Promise<DiscoveredModelsResult> {
    const home = homedir();
    const models: string[] = [];
    const sources: string[] = [];
    let defaultModel: string | undefined;

    for (const file of [
      join(home, ".config", "opencode", "opencode.json"),
      join(home, ".opencode", "config.json"),
    ]) {
      if (!existsSync(file)) continue;
      try {
        const parsed = JSON.parse(readFileSync(file, "utf-8")) as { model?: string };
        if (typeof parsed.model === "string" && parsed.model.trim()) {
          defaultModel = parsed.model.trim();
          models.push(defaultModel);
          sources.push(file.replace(home, "~"));
        }
      } catch {
        // ignore
      }
    }

    if (binaryPath) {
      try {
        const { stdout } = await execFileAsync(binaryPath, ["models"], { timeout: 3000 });
        const lines = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith("#") && !l.includes(" "));
        if (lines.length > 0) {
          models.push(...lines.slice(0, 60));
          sources.push("opencode models");
        }
      } catch {
        // ignore if command unsupported
      }
    }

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
    const bin = detection.binaryPath || detection.binaryName || "opencode";
    return {
      command: bin,
      args: ["upgrade"],
      displayCommand: "opencode upgrade",
    };
  }

  async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
    const transport = request.transport ?? this.descriptor.defaultTransport;
    const modelArgs = request.model?.trim() ? ["-m", request.model.trim()] : [];

    if (transport === "acp") {
      return {
        command: "opencode",
        args: ["acp"],
        cwd: request.cwd,
        transport: "acp",
      };
    }
    if (transport === "http-api") {
      return {
        command: "opencode",
        args: ["serve"],
        cwd: request.cwd,
        transport: "http-api",
      };
    }
    if (transport === "stream-json" && request.prompt) {
      const sessionArgs =
        !request.readonly && request.sessionId?.trim() ? ["-s", request.sessionId.trim()] : [];
      const promptArgs = request.prompt.startsWith("-") ? ["--", request.prompt] : [request.prompt];
      return {
        command: "opencode",
        args: ["run", "--format", "json", ...modelArgs, ...sessionArgs, ...promptArgs],
        cwd: request.cwd,
        transport: "stream-json",
      };
    }
    return {
      command: "opencode",
      args: request.prompt ? ["run", ...modelArgs, request.prompt] : [...modelArgs],
      cwd: request.cwd,
      transport: "pty",
    };
  }
}
