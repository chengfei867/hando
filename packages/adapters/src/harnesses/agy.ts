import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import type {
  HarnessDescriptor,
  HarnessDetectionResult,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  HarnessQuotaBucket,
  HarnessQuotaSnapshot,
  HarnessUpgradePlan,
} from "@hando/protocol";

import {
  BaseCliHarnessAdapter,
  dedupeModels,
  probeBinaryVersion,
  resolveBinary,
  stripAnsi,
  type DiscoveredModelsResult,
} from "../base.js";

const execFileAsync = promisify(execFile);

export function parseAgyUsageOutput(raw: string): HarnessQuotaBucket[] {
  const buckets: HarnessQuotaBucket[] = [];
  const cleanRaw = stripAnsi(raw);
  for (const line of cleanRaw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cols = trimmed.split("\t").map((c) => c.trim());
    if (cols.length < 3) continue;
    const [group, rawLabel, pctCol, resetsCol] = cols;
    const pctMatch = pctCol.match(/(\d+(?:\.\d+)?)\s*%/);
    if (!pctMatch) continue;
    const remainingPercent = Math.max(0, Math.min(100, Math.round(Number(pctMatch[1]))));
    const lowerLabel = rawLabel.toLowerCase();
    const label = lowerLabel.includes("five hour")
      ? "5 小时剩余"
      : lowerLabel.includes("weekly")
        ? "每周剩余"
        : lowerLabel.includes("daily")
          ? "每日剩余"
          : rawLabel;
    const resetsAt =
      resetsCol && Number.isFinite(Date.parse(resetsCol)) ? resetsCol : undefined;
    buckets.push({
      id: `${group.toLowerCase().replace(/[^a-z0-9]+/g, "_")}_${lowerLabel.replace(/[^a-z0-9]+/g, "_")}`,
      group,
      label,
      remainingPercent,
      usedPercent: 100 - remainingPercent,
      resetsAt,
    });
  }

  // Sort so Five Hour appears before Weekly inside each group
  return buckets.sort((a, b) => {
    const ga = a.group ?? "";
    const gb = b.group ?? "";
    if (ga !== gb) return ga.localeCompare(gb);
    const rank = (l: string) => (l.includes("5 小时") ? 0 : l.includes("每日") ? 1 : 2);
    return rank(a.label) - rank(b.label);
  });
}

async function resolveConfiguredAgyBinary(): Promise<
  { name: string; path: string; isDuagy: boolean } | undefined
> {
  const envBin = process.env.HANDO_AGY_BIN?.trim();
  if (envBin) {
    const resolved =
      envBin.includes("/") || envBin.includes("\\")
        ? existsSync(envBin)
          ? envBin
          : undefined
        : await resolveBinary(envBin);
    if (resolved) {
      return {
        name: envBin,
        path: resolved,
        isDuagy: basename(envBin) === "duagy" || basename(resolved) === "duagy",
      };
    }
  }
  const agyPath = await resolveBinary("agy");
  if (agyPath) {
    return { name: "agy", path: agyPath, isDuagy: false };
  }
  const duagyPath = await resolveBinary("duagy");
  if (duagyPath) {
    return { name: "duagy", path: duagyPath, isDuagy: true };
  }
  return undefined;
}

export class AntigravityAdapter extends BaseCliHarnessAdapter {
  readonly descriptor: HarnessDescriptor = {
    id: "agy",
    displayName: "Antigravity",
    vendor: "Google",
    description: "Antigravity CLI (agy / duagy) agent harness with local workspace and MCP workflows.",
    binaries: ["agy", "duagy"],
    defaultTransport: "stream-json",
    supportedTransports: ["stream-json", "acp", "pty"],
    capabilities: {
      structuredStream: true,
      acp: true,
      approvals: true,
      mcp: true,
      resumeSession: true,
      ptyFallback: true,
    },
    homepage: "https://antigravity.google",
  };

  protected override async discoverModels(): Promise<DiscoveredModelsResult> {
    const home = homedir();
    const models: string[] = [];
    const sources: string[] = [];
    let defaultModel: string | undefined;

    const brainRoots = [
      join(home, ".duagy", "gemini", "antigravity-cli", "brain"),
      join(home, ".gemini", "antigravity", "brain"),
    ];

    const transcripts: Array<{ path: string; mtime: number }> = [];
    for (const root of brainRoots) {
      if (!existsSync(root)) continue;
      try {
        for (const dir of readdirSync(root)) {
          const p = join(root, dir, ".system_generated", "logs", "transcript.jsonl");
          if (existsSync(p)) {
            transcripts.push({ path: p, mtime: statSync(p).mtimeMs });
          }
        }
      } catch {
        // ignore
      }
    }

    transcripts.sort((a, b) => b.mtime - a.mtime);
    for (const entry of transcripts.slice(0, 20)) {
      try {
        const raw = readFileSync(entry.path, "utf-8");
        for (const line of raw.split(/\r?\n/)) {
          if (!line.includes('"PLANNER_RESPONSE"') || !line.includes('"model"')) continue;
          const obj = JSON.parse(line) as { model?: unknown };
          if (typeof obj.model === "string" && obj.model.trim()) {
            const m = obj.model.trim();
            if (!defaultModel) defaultModel = m;
            models.push(m);
          }
        }
      } catch {
        // ignore
      }
    }

    if (models.length > 0) {
      sources.push("antigravity local transcripts");
    }

    return {
      models: dedupeModels([defaultModel, ...models]),
      defaultModel,
      source: sources.join(" · ") || undefined,
    };
  }

  override async detect() {
    const envBin = process.env.HANDO_AGY_BIN?.trim();
    if (!envBin) {
      return super.detect();
    }
    const checkedAt = new Date().toISOString();
    const resolved = await resolveConfiguredAgyBinary();
    const discovered = await this.discoverModels().catch(
      (): DiscoveredModelsResult => ({ models: [] }),
    );
    if (!resolved) {
      return {
        id: this.descriptor.id,
        descriptor: this.descriptor,
        installed: false,
        detectedTransports: [],
        discoveredModels: discovered.models,
        defaultModel: discovered.defaultModel,
        modelSource: discovered.source,
        checkedAt,
      };
    }
    const version = await probeBinaryVersion(resolved.path);
    return {
      id: this.descriptor.id,
      descriptor: this.descriptor,
      installed: true,
      binaryName: resolved.name,
      binaryPath: resolved.path,
      version,
      detectedTransports: this.inferDetectedTransports([basename(resolved.name)]),
      discoveredModels: discovered.models,
      defaultModel: discovered.defaultModel,
      modelSource: discovered.source,
      checkedAt,
    };
  }

  override async fetchQuota(): Promise<HarnessQuotaSnapshot> {
    const checkedAt = new Date().toISOString();
    const resolved = await resolveConfiguredAgyBinary();
    const binPath = resolved?.path;
    const isDuagy = resolved?.isDuagy ?? false;
    if (!binPath) {
      return {
        harnessId: "agy",
        status: "unavailable",
        buckets: [],
        metrics: [],
        note: "未检测到 agy / duagy 可执行文件",
        checkedAt,
      };
    }

    const args = isDuagy ? ["--", "usage"] : ["usage"];
    const sourceLabel = isDuagy ? "duagy -- usage" : `${basename(resolved!.name)} usage`;
    try {
      const { stdout, stderr } = await execFileAsync(binPath, args, {
        timeout: 12000,
        env: { ...process.env, FORCE_COLOR: "0" },
      });
      const buckets = parseAgyUsageOutput(stdout || stderr || "");
      if (buckets.length === 0) {
        return {
          harnessId: "agy",
          status: "unavailable",
          buckets: [],
          metrics: [],
          source: sourceLabel,
          note: "暂未获取到 Antigravity 额度信息（请确认已登录）",
          checkedAt,
        };
      }

      const geminiFiveHour = buckets.find(
        (b) => (b.group ?? "").toLowerCase().includes("gemini") && b.label.includes("5 小时"),
      );
      const geminiWeekly = buckets.find(
        (b) => (b.group ?? "").toLowerCase().includes("gemini") && b.label.includes("每周"),
      );
      const primary = geminiFiveHour ?? buckets[0];
      const summaryParts: string[] = [];
      if (geminiFiveHour) summaryParts.push(`5h ${geminiFiveHour.remainingPercent}%`);
      if (geminiWeekly) summaryParts.push(`周 ${geminiWeekly.remainingPercent}%`);
      const summary =
        summaryParts.length > 0 ? summaryParts.join(" · ") : `剩余 ${primary.remainingPercent}%`;

      return {
        harnessId: "agy",
        status: "ok",
        summary,
        primaryPercent: primary.remainingPercent,
        buckets,
        metrics: [],
        source: sourceLabel,
        checkedAt,
      };
    } catch (err) {
      return {
        harnessId: "agy",
        status: "error",
        buckets: [],
        metrics: [],
        source: sourceLabel,
        note: err instanceof Error ? err.message.slice(0, 180) : "查询额度超时或失败",
        checkedAt,
      };
    }
  }

  override async buildUpgradePlan(
    detection: HarnessDetectionResult,
  ): Promise<HarnessUpgradePlan | null> {
    if (!detection.installed) return null;
    const bin = detection.binaryPath || detection.binaryName || "agy";
    const isDuagy = basename(bin) === "duagy" || detection.binaryName === "duagy";
    return {
      command: bin,
      args: ["update"],
      displayCommand: isDuagy ? "duagy update" : "agy update",
    };
  }

  async buildLaunchPlan(request: HarnessLaunchRequest): Promise<HarnessLaunchPlan> {
    const envBin = process.env.HANDO_AGY_BIN?.trim();
    const command = envBin || ((await resolveBinary("agy")) ? "agy" : "duagy");
    const isDuagy = basename(command) === "duagy";
    const transport =
      request.transport ?? (request.prompt ? "stream-json" : "pty");
    const env = request.model?.trim() ? { AGY_MODEL: request.model.trim() } : undefined;

    if (request.prompt && transport !== "pty") {
      const images = request.images?.filter(Boolean) ?? [];
      const effectivePrompt =
        images.length > 0
          ? `${request.prompt}\n\n[用户附带了本地图片，请使用 read_file 读取以下图片文件查看内容：\n${images.map((p) => `- ${p}`).join("\n")}\n]`
          : request.prompt;
      const extraDirs = Array.from(
        new Set([
          ...images.map((p) => dirname(p)),
          ...(request.additionalDirs ?? []).filter(Boolean),
        ]),
      );
      const agyArgs = [
        "-p",
        effectivePrompt,
        "--output-format",
        "stream-json",
        ...(!request.readonly ? ["--mode", "accept-edits"] : []),
        ...extraDirs.flatMap((dir) => ["--add-dir", dir]),
      ];
      if (request.model?.trim()) {
        agyArgs.push("--model", request.model.trim());
      }
      if (!request.readonly && request.sessionId?.trim()) {
        agyArgs.push("--resume", request.sessionId.trim());
      }
      return {
        command,
        args: isDuagy ? ["--", ...agyArgs] : agyArgs,
        cwd: request.cwd,
        transport: "stream-json",
        env,
      };
    }

    const ptyArgs: string[] = [];
    if (request.model?.trim()) {
      ptyArgs.push("--model", request.model.trim());
    }
    if (request.sessionId?.trim()) {
      ptyArgs.push("--resume", request.sessionId.trim());
    }
    if (request.prompt) {
      ptyArgs.push("-i", request.prompt);
    }

    return {
      command,
      args: isDuagy && ptyArgs.length > 0 ? ["--", ...ptyArgs] : ptyArgs,
      cwd: request.cwd,
      transport: "pty",
      env,
    };
  }
}
