import type {
  HarnessDescriptor,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
} from "@hando/protocol";
import { BaseCliHarnessAdapter } from "../base.js";

export class OpenCodeAdapter extends BaseCliHarnessAdapter {
  readonly descriptor: HarnessDescriptor = {
    id: "opencode",
    displayName: "OpenCode",
    vendor: "OpenCode",
    description: "Open-source terminal and server-capable coding agent harness.",
    binaries: ["opencode"],
    defaultTransport: "http-api",
    supportedTransports: ["http-api", "acp", "pty"],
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

  async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
    const transport = request.transport ?? this.descriptor.defaultTransport;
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
    return {
      command: "opencode",
      args: request.prompt ? ["run", request.prompt] : [],
      cwd: request.cwd,
      transport: "pty",
    };
  }
}
