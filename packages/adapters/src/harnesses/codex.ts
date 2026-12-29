import type {
  HarnessDescriptor,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  HarnessTransport,
} from "@hando/protocol";
import { BaseCliHarnessAdapter } from "../base.js";

export class CodexAdapter extends BaseCliHarnessAdapter {
  readonly descriptor: HarnessDescriptor = {
    id: "codex",
    displayName: "Codex CLI",
    vendor: "OpenAI",
    description: "OpenAI Codex CLI and codex-acp bridge for structured or PTY-driven coding tasks.",
    binaries: ["codex", "codex-acp"],
    defaultTransport: "stream-json",
    supportedTransports: ["acp", "stream-json", "pty"],
    capabilities: {
      structuredStream: true,
      acp: true,
      approvals: true,
      mcp: true,
      resumeSession: true,
      ptyFallback: true,
    },
    homepage: "https://github.com/openai/codex",
  };

  protected override inferDetectedTransports(foundBinaryNames: string[]): HarnessTransport[] {
    const transports: HarnessTransport[] = [];
    if (foundBinaryNames.includes("codex-acp")) {
      transports.push("acp");
    }
    if (foundBinaryNames.includes("codex")) {
      transports.push("stream-json", "pty");
    }
    return transports;
  }

  async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
    const transport = request.transport ?? this.descriptor.defaultTransport;
    if (transport === "acp") {
      return {
        command: "codex-acp",
        args: [],
        cwd: request.cwd,
        transport: "acp",
      };
    }

    if (transport === "stream-json" && request.prompt) {
      if (request.sessionId) {
        return {
          command: "codex",
          args: ["exec", "resume", request.sessionId, "--json", "--skip-git-repo-check", request.prompt],
          cwd: request.cwd,
          transport: "stream-json",
        };
      }
      return {
        command: "codex",
        args: ["exec", "--json", "--skip-git-repo-check", "-C", request.cwd, request.prompt],
        cwd: request.cwd,
        transport: "stream-json",
      };
    }

    return {
      command: "codex",
      args: request.prompt ? [request.prompt] : [],
      cwd: request.cwd,
      transport: "pty",
    };
  }
}
