import type {
  HarnessDescriptor,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
} from "@hando/protocol";
import { BaseCliHarnessAdapter } from "../base.js";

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

  async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
    const transport = request.transport ?? this.descriptor.defaultTransport;

    if (transport === "stream-json" && request.prompt) {
      const args = ["-p", request.prompt, "--output-format", "stream-json", "--verbose"];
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

    const args: string[] = [];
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
