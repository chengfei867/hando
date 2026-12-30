# Harness Adapter Strategy

Hando manages heterogeneous local coding agents through a unified two-tier adapter architecture (`@hando/adapters`):

1. **Structured Streaming Transport (Preferred)**: Connects to each harness's structured CLI JSON stream, local HTTP/WS API, or ACP transport to emit normalized `UnifiedEvent` records (incremental thinking, folded tool calls & results, live plan step checklists, and resolved model names).
2. **Interactive PTY Transport (Universal)**: Launches any CLI harness or system shell inside a managed pseudo-terminal (`PtyManager` + `xterm.js`) with zero native C++ addon compilation required, isolated per owning WebSocket connection.

---

## Supported Harnesses

| Display Name | Harness ID | Candidate Binaries | Capabilities |
| --- | --- | --- | --- |
| **Codex CLI** | `codex` | `codex`, `codex-acp` | Structured `--json` event stream (reasoning, multi-segment messages, todo checklists, MCP calls), local model & quota discovery, session resume, PTY TUI |
| **Claude Code** | `claude-code` | `claude` | Structured `stream-json` output, incremental thinking & tool result pairing, `TodoWrite` plan checklist mapping, automatic `hando-browser` MCP injection, session resume, PTY TUI |
| **Antigravity** | `agy` | `agy` | Structured JSON stream with incremental transcript thinking synchronization, `update_steps` plan checklist mapping, live quota bucket parsing, session resume, PTY TUI |
| **DeepSeek Harness** | `dsh` | `dsh` | Local config model discovery, HTTP API / PTY execution, workspace & handoff integration |
| **OpenCode** | `opencode` | `opencode` | Structured JSON stream with ANSI-clean output normalization, session ID tracking, local config model discovery, ACP / HTTP / PTY support |

---

## Real Model & Quota Probing

Each adapter implements non-intrusive local inspection methods:
- **Model Discovery**: Parses local CLI configuration files and model caches (for example `~/.codex/config.toml` & `models_cache.json`, Claude settings, Antigravity brain transcripts, `~/.dsh/config.json`, `~/.config/opencode/opencode.json`) so users can pick real installed model slugs per harness.
- **Live Quota & Local Token Telemetry**: Aggregates remaining rate-limit window percentages (5-hour, daily, weekly buckets with reset timestamps) and local token usage metrics (today's tokens, 7-day totals, output & cache breakdown) refreshed automatically after runs or on demand via `GET /api/quotas`.
- **Cross-Harness Subagent Observability**: Normalizes parallel child agent trees across `Codex CLI` (`spawn_agent` / child rollouts), `Antigravity` (`invoke_subagent` / subagent brain logs), and `Claude Code` (`Task` / `Agent` tool transcripts) into unified `SubagentSummary` and `UnifiedEvent` timelines for live inspection.

---

## Adding a New Harness Adapter

1. Create a new adapter extending `BaseCliHarnessAdapter` under `packages/adapters/src/harnesses/`.
2. Define its `HarnessDescriptor` (`id`, `displayName`, `binaries`, `defaultTransport`, `capabilities`) and implement `discoverModels()`, `fetchQuota()` (optional), and `buildLaunchPlan()`.
3. Register the adapter in `createDefaultHarnessRegistry()` inside `packages/adapters/src/registry.ts` and add stream event normalization in `HarnessRunner` if it emits a custom JSON stream schema.
