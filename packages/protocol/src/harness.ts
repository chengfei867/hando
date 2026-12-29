export type HarnessId =
  | "codex"
  | "claude-code"
  | "agy"
  | "dsh"
  | "opencode"
  | "custom";

export type HarnessTransport = "acp" | "stream-json" | "http-api" | "pty";

export type HarnessModelConfig = Partial<Record<HarnessId, string>>;

export interface HarnessCapabilities {
  structuredStream: boolean;
  acp: boolean;
  approvals: boolean;
  mcp: boolean;
  resumeSession: boolean;
  ptyFallback: boolean;
}

export interface HarnessDescriptor {
  id: HarnessId;
  displayName: string;
  vendor: string;
  description: string;
  binaries: string[];
  defaultTransport: HarnessTransport;
  supportedTransports: HarnessTransport[];
  recommendedModels?: string[];
  capabilities: HarnessCapabilities;
  homepage: string;
}

export interface HarnessDetectionResult {
  id: HarnessId;
  descriptor: HarnessDescriptor;
  installed: boolean;
  binaryName?: string;
  binaryPath?: string;
  version?: string;
  detectedTransports: HarnessTransport[];
  discoveredModels: string[];
  defaultModel?: string;
  modelSource?: string;
  checkedAt: string;
}

export interface HarnessLaunchPlan {
  command: string;
  args: string[];
  cwd: string;
  transport: HarnessTransport;
  env?: Record<string, string>;
}

export interface HarnessLaunchRequest {
  cwd: string;
  prompt?: string;
  model?: string;
  transport?: HarnessTransport;
  mcpConfigPath?: string;
  sessionId?: string;
  images?: string[];
}
