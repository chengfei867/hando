import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  HarnessDescriptor,
  HarnessDetectionResult,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  HarnessTransport,
} from "@hando/protocol";

const execFileAsync = promisify(execFile);

export interface HarnessAdapter {
  readonly descriptor: HarnessDescriptor;
  detect(): Promise<HarnessDetectionResult>;
  buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan>;
}

export async function resolveBinary(binaryName: string): Promise<string | undefined> {
  const lookupCmd = process.platform === "win32" ? "where" : "which";
  try {
    const { stdout } = await execFileAsync(lookupCmd, [binaryName], { timeout: 2000 });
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
    const { stdout, stderr } = await execFileAsync(binaryPath, ["--version"], { timeout: 2500 });
    const output = (stdout || stderr)
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean);
    return output?.slice(0, 120);
  } catch {
    return undefined;
  }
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
    if (!primary) {
      return {
        id: this.descriptor.id,
        descriptor: this.descriptor,
        installed: false,
        detectedTransports: [],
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
      checkedAt,
    };
  }

  protected inferDetectedTransports(_foundBinaryNames: string[]): HarnessTransport[] {
    return [...this.descriptor.supportedTransports];
  }

  abstract buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan>;
}
