import type {
  HarnessDescriptor,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
} from "@hando/protocol";
import { BaseCliHarnessAdapter, resolveBinary } from "../base.js";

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

  async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
    const command = (await resolveBinary("agy")) ? "agy" : "duagy";
    return {
      command,
      args: request.prompt ? [request.prompt] : [],
      cwd: request.cwd,
      transport: request.transport ?? this.descriptor.defaultTransport,
    };
  }
}
