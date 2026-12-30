import type { HarnessDetectionResult, HarnessId, HarnessQuotaSnapshot } from "@hando/protocol";
import type { HarnessAdapter } from "./base.js";
import { AntigravityAdapter } from "./harnesses/agy.js";
import { ClaudeCodeAdapter } from "./harnesses/claude-code.js";
import { CodexAdapter } from "./harnesses/codex.js";
import { DeepSeekHarnessAdapter } from "./harnesses/dsh.js";
import { DuccAdapter } from "./harnesses/ducc.js";
import { OpenCodeAdapter } from "./harnesses/opencode.js";

export class HarnessRegistry {
  private readonly adapters = new Map<HarnessId, HarnessAdapter>();

  register(adapter: HarnessAdapter): this {
    this.adapters.set(adapter.descriptor.id, adapter);
    return this;
  }

  get(id: HarnessId): HarnessAdapter | undefined {
    return this.adapters.get(id);
  }

  list(): HarnessAdapter[] {
    return Array.from(this.adapters.values());
  }

  async detectAll(): Promise<HarnessDetectionResult[]> {
    return Promise.all(this.list().map((adapter) => adapter.detect()));
  }

  async fetchQuota(id: HarnessId): Promise<HarnessQuotaSnapshot | undefined> {
    const adapter = this.adapters.get(id);
    if (!adapter) return undefined;
    if (!adapter.fetchQuota) {
      return {
        harnessId: id,
        status: "unsupported",
        buckets: [],
        metrics: [],
        checkedAt: new Date().toISOString(),
      };
    }
    return adapter.fetchQuota();
  }

  async fetchAllQuotas(onlyIds?: HarnessId[]): Promise<Record<string, HarnessQuotaSnapshot>> {
    const targets = onlyIds
      ? onlyIds
          .map((id) => this.adapters.get(id))
          .filter((a): a is HarnessAdapter => Boolean(a))
      : this.list();
    const results = await Promise.all(
      targets.map(async (adapter) => {
        const snap = adapter.fetchQuota
          ? await adapter.fetchQuota().catch(
              (err): HarnessQuotaSnapshot => ({
                harnessId: adapter.descriptor.id,
                status: "error",
                buckets: [],
                metrics: [],
                note: err instanceof Error ? err.message : "Failed to fetch quota",
                checkedAt: new Date().toISOString(),
              }),
            )
          : {
              harnessId: adapter.descriptor.id,
              status: "unsupported" as const,
              buckets: [],
              metrics: [],
              checkedAt: new Date().toISOString(),
            };
        return [adapter.descriptor.id, snap] as const;
      }),
    );
    return Object.fromEntries(results);
  }
}

export function createDefaultHarnessRegistry(): HarnessRegistry {
  return new HarnessRegistry()
    .register(new CodexAdapter())
    .register(new ClaudeCodeAdapter())
    .register(new DuccAdapter())
    .register(new AntigravityAdapter())
    .register(new DeepSeekHarnessAdapter())
    .register(new OpenCodeAdapter());
}
