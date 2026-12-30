export type HarnessId =
  | "codex"
  | "claude-code"
  | "ducc"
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
  modelListAuthoritative?: boolean;
  checkedAt: string;
}

export interface HarnessUpgradePlan {
  command: string;
  args: string[];
  displayCommand: string;
  env?: Record<string, string>;
  unsetEnv?: string[];
}

export interface HarnessUpgradeResult {
  harnessId: HarnessId;
  ok: boolean;
  command: string;
  previousVersion?: string;
  currentVersion?: string;
  upgraded: boolean;
  output: string;
  error?: string;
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
  additionalDirs?: string[];
  readonly?: boolean;
  ephemeral?: boolean;
}

export interface HarnessQuotaBucket {
  id: string;
  group?: string;
  label: string;
  remainingPercent: number;
  usedPercent?: number;
  resetsAt?: string;
}

export interface HarnessUsageMetric {
  label: string;
  value: string;
  sublabel?: string;
}

export interface HarnessQuotaSnapshot {
  harnessId: HarnessId;
  status: "ok" | "usage_only" | "unavailable" | "unsupported" | "error";
  summary?: string;
  primaryPercent?: number;
  planLabel?: string;
  buckets: HarnessQuotaBucket[];
  metrics: HarnessUsageMetric[];
  source?: string;
  note?: string;
  checkedAt: string;
}
