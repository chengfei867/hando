import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  HarnessDescriptor,
  HarnessLaunchPlan,
  HarnessLaunchRequest,
  HarnessTransport,
} from "@hando/protocol";
import { BaseCliHarnessAdapter, dedupeModels, type DiscoveredModelsResult } from "../base.js";

function collectRecentJsonl(dir: string, limit = 20, depth = 0): string[] {
  if (depth > 4 || !existsSync(dir)) return [];
  const found: Array<{ path: string; mtime: number }> = [];
  const walk = (cur: string, d: number) => {
    if (d > 4) return;
    let names: string[];
    try {
      names = readdirSync(cur);
    } catch {
      return;
    }
    for (const name of names) {
      const full = join(cur, name);
      try {
        const st = statSync(full);
        if (st.isDirectory()) walk(full, d + 1);
        else if (name.endsWith(".jsonl")) found.push({ path: full, mtime: st.mtimeMs });
      } catch {
        // skip
      }
    }
  };
  walk(dir, depth);
  return found
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit)
    .map((f) => f.path);
}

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

  protected override async discoverModels(): Promise<DiscoveredModelsResult> {
    const codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), ".codex");
    const models: string[] = [];
    const sources: string[] = [];
    let defaultModel: string | undefined;

    const configPath = join(codexHome, "config.toml");
    if (existsSync(configPath)) {
      try {
        const raw = readFileSync(configPath, "utf-8");
        const matches = Array.from(raw.matchAll(/^\s*model\s*=\s*["']([^"']+)["']/gm));
        for (const m of matches) {
          if (m[1]) {
            if (!defaultModel) defaultModel = m[1];
            models.push(m[1]);
          }
        }
        if (matches.length > 0) sources.push("~/.codex/config.toml");
      } catch {
        // ignore
      }
    }

    const cachePath = join(codexHome, "models_cache.json");
    if (existsSync(cachePath)) {
      try {
        const parsed = JSON.parse(readFileSync(cachePath, "utf-8")) as {
          models?: Array<{ slug?: string; id?: string; name?: string }>;
        };
        for (const item of parsed.models ?? []) {
          const slug = item.slug || item.id || item.name;
          if (slug) models.push(slug);
        }
        if ((parsed.models?.length ?? 0) > 0) sources.push("models_cache.json");
      } catch {
        // ignore
      }
    }

    const sessionFiles = collectRecentJsonl(join(codexHome, "sessions"), 20);
    let foundInSessions = false;
    for (const file of sessionFiles) {
      try {
        const text = readFileSync(file, "utf-8");
        for (const line of text.split(/\r?\n/)) {
          if (!line.includes('"turn_context"') || !line.includes('"model"')) continue;
          const obj = JSON.parse(line) as { payload?: { model?: unknown } };
          if (typeof obj.payload?.model === "string" && obj.payload.model.trim()) {
            models.push(obj.payload.model.trim());
            foundInSessions = true;
          }
        }
      } catch {
        // ignore
      }
    }
    if (foundInSessions) sources.push("codex sessions");

    return {
      models: dedupeModels([defaultModel, ...models]),
      defaultModel,
      source: sources.join(" · ") || undefined,
    };
  }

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
    const modelArgs = request.model?.trim() ? ["-m", request.model.trim()] : [];

    if (transport === "acp") {
      return {
        command: "codex-acp",
        args: [],
        cwd: request.cwd,
        transport: "acp",
      };
    }

    if (transport === "stream-json" && request.prompt) {
      const imageArgs = (request.images ?? []).flatMap((img) => ["-i", img]);
      if (request.sessionId) {
        return {
          command: "codex",
          args: [
            "exec",
            "resume",
            request.sessionId,
            ...modelArgs,
            ...imageArgs,
            "--json",
            "--skip-git-repo-check",
            request.prompt,
          ],
          cwd: request.cwd,
          transport: "stream-json",
        };
      }
      return {
        command: "codex",
        args: [
          "exec",
          ...modelArgs,
          ...imageArgs,
          "--json",
          "--skip-git-repo-check",
          "-C",
          request.cwd,
          request.prompt,
        ],
        cwd: request.cwd,
        transport: "stream-json",
      };
    }

    return {
      command: "codex",
      args: [...modelArgs, ...(request.prompt ? [request.prompt] : [])],
      cwd: request.cwd,
      transport: "pty",
    };
  }
}
