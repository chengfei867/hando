import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import type {
  HarnessDescriptor,
  HarnessDetectionResult,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  HarnessQuotaSnapshot,
  HarnessTransport,
  HarnessUpgradePlan,
} from "@hando/protocol";

const execFileAsync = promisify(execFile);

// eslint-disable-next-line no-control-regex
const ANSI_ESCAPE_REGEX = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;

export function stripAnsi(input: string): string {
  return input.replace(ANSI_ESCAPE_REGEX, "");
}

export interface DiscoveredModelsResult {
  models: string[];
  defaultModel?: string;
  source?: string;
  authoritative?: boolean;
}

export interface HarnessAdapter {
  readonly descriptor: HarnessDescriptor;
  detect(): Promise<HarnessDetectionResult>;
  buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan>;
  buildUpgradePlan?(detection: HarnessDetectionResult): Promise<HarnessUpgradePlan | null>;
  fetchQuota?(): Promise<HarnessQuotaSnapshot>;
}

export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(2)}B`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return String(Math.round(tokens));
}

export function buildEnrichedPath(basePath = process.env.PATH ?? ""): string {
  if (process.platform === "win32") return basePath;
  const home = homedir();
  const extraDirs = [
    join(home, ".local", "bin"),
    join(home, ".baidu-cc", "baidu-cc", "bin"),
    join(home, ".comate", "baidu-cc", "bin"),
    join(home, ".baidu-cx", "baidu-cx", "bin"),
    join(home, ".baidu-cx", "baidu-cx", "codex", "bin"),
    "/Applications/Codex.app/Contents/Resources/codex-cli/bin",
    join(home, ".antigravity", "antigravity", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".cargo", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".opencode", "bin"),
  ];
  const existing = basePath.split(delimiter).filter(Boolean);
  const seen = new Set(existing);
  for (const dir of extraDirs) {
    if (!seen.has(dir) && existsSync(dir)) {
      seen.add(dir);
      existing.push(dir);
    }
  }
  return existing.join(delimiter);
}

export async function resolveBinary(binaryName: string): Promise<string | undefined> {
  const lookupCmd = process.platform === "win32" ? "where" : "which";
  try {
    const { stdout } = await execFileAsync(lookupCmd, [binaryName], {
      timeout: 2000,
      env: {
        ...process.env,
        PATH: buildEnrichedPath(),
      },
    });
    const firstLine = stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    return firstLine || undefined;
  } catch {
    return undefined;
  }
}

export async function probeBinaryVersion(binaryPath: string): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await execFileAsync(binaryPath, ["--version"], {
      timeout: 2500,
      env: {
        ...process.env,
        PATH: buildEnrichedPath(),
        FORCE_COLOR: "0",
        DISABLE_AUTOUPDATER: "1",
        DISABLE_BAIDU_CLAUDE_UPDATE: "1",
        DISABLE_BAIDU_CODEX_UPDATE: "1",
      },
    });
    const output = (stdout || stderr)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    return output?.slice(0, 120);
  } catch {
    return undefined;
  }
}

export function dedupeModels(list: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const trimmed = item?.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export abstract class BaseCliHarnessAdapter implements HarnessAdapter {
  abstract readonly descriptor: HarnessDescriptor;

  async detect(): Promise<HarnessDetectionResult> {
    const checkedAt = new Date().toISOString();
    const foundBinaries: Array<{ name: string; path: string }> = [];

    for (const candidate of this.descriptor.binaries) {
      const resolved = await resolveBinary(candidate);
      if (resolved) {
        foundBinaries.push({ name: candidate, path: resolved });
      }
    }

    const primary = foundBinaries[0];
    const discovered = await this.discoverModels(primary?.path).catch(
      (): DiscoveredModelsResult => ({ models: [] }),
    );

    if (!primary) {
      return {
        id: this.descriptor.id,
        descriptor: this.descriptor,
        installed: false,
        detectedTransports: [],
        discoveredModels: discovered.models,
        defaultModel: discovered.defaultModel,
        modelSource: discovered.source,
        modelListAuthoritative: discovered.authoritative,
        checkedAt,
      };
    }

    const version = await probeBinaryVersion(primary.path);
    const detectedTransports = this.inferDetectedTransports(
      foundBinaries.map((entry) => entry.name),
    );

    return {
      id: this.descriptor.id,
      descriptor: this.descriptor,
      installed: true,
      binaryName: primary.name,
      binaryPath: primary.path,
      version,
      detectedTransports,
      discoveredModels: discovered.models,
      defaultModel: discovered.defaultModel,
      modelSource: discovered.source,
      modelListAuthoritative: discovered.authoritative,
      checkedAt,
    };
  }

  protected async discoverModels(_binaryPath?: string): Promise<DiscoveredModelsResult> {
    return { models: [] };
  }

  protected inferDetectedTransports(_foundBinaryNames: string[]): HarnessTransport[] {
    return [...this.descriptor.supportedTransports];
  }

  async fetchQuota(): Promise<HarnessQuotaSnapshot> {
    return {
      harnessId: this.descriptor.id,
      status: "unsupported",
      buckets: [],
      metrics: [],
      checkedAt: new Date().toISOString(),
    };
  }

  async buildUpgradePlan(_detection: HarnessDetectionResult): Promise<HarnessUpgradePlan | null> {
    return null;
  }

  abstract buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan>;
}
