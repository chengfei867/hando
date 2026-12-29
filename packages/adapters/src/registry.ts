import type { HarnessDetectionResult, HarnessId } from "@hando/protocol";
import type { HarnessAdapter } from "./base.js";
import { AntigravityAdapter } from "./harnesses/agy.js";
import { ClaudeCodeAdapter } from "./harnesses/claude-code.js";
import { CodexAdapter } from "./harnesses/codex.js";
import { DeepSeekHarnessAdapter } from "./harnesses/dsh.js";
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
}

export function createDefaultHarnessRegistry(): HarnessRegistry {
  return new HarnessRegistry()
    .register(new CodexAdapter())
    .register(new ClaudeCodeAdapter())
    .register(new AntigravityAdapter())
    .register(new DeepSeekHarnessAdapter())
    .register(new OpenCodeAdapter());
}
