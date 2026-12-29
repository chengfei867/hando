import type {
  HarnessDescriptor,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
} from "@hando/protocol";
import { BaseCliHarnessAdapter } from "../base.js";

export class DeepSeekHarnessAdapter extends BaseCliHarnessAdapter {
  readonly descriptor: HarnessDescriptor = {
    id: "dsh",
    displayName: "DeepSeek Harness (dsh)",
    vendor: "DeepSeek",
    description: "DeepSeek Harness (dsh) plugin-first agent runtime via local API or PTY.",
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

  async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
    const transport = request.transport ?? this.descriptor.defaultTransport;
    if (transport === "http-api") {
      return {
        command: "dsh",
        args: ["web"],
        cwd: request.cwd,
        transport: "http-api",
      };
    }

    return {
      command: "dsh",
      args: request.prompt ? [request.prompt] : [],
      cwd: request.cwd,
      transport: "pty",
    };
  }
}
