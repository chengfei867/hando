# Harness Adapter Strategy

Hando supports heterogeneous agent harnesses via a two-tier adapter model:

1. **Structured Transport (Preferred)**: Uses a harness's structured protocol (ACP, streaming JSON CLI flags, or local HTTP/WS API) to emit clean `UnifiedEvent` records, token/cost telemetry, and structured approval requests.
2. **PTY Fallback (Universal)**: Spawns the harness CLI inside a managed pseudo-terminal (`node-pty`) so any CLI agent can immediately participate in Hando's workspace, worktree isolation, git-backed handoffs, and shared browser MCP.

## Initial Target Harnesses

| Harness | ID | Candidate Binaries | Structured Integration Plan |
| --- | --- | --- | --- |
| **OpenAI Codex** | `codex` | `codex`, `codex-acp` | ACP (`codex-acp`) / `codex exec --json` / app-server + PTY fallback |
| **Claude Code** | `claude-code` | `claude` | `claude -p --output-format stream-json --verbose` + session resume + PTY fallback |
| **Antigravity (`agy`)** | `agy` | `agy`, `duagy` | CLI structured mode / ACP when available + PTY fallback |
| **DeepSeek Harness (`dsh`)** | `dsh` | `dsh` | Local `dsh` plugin/web bridge + PTY fallback |
| **OpenCode** | `opencode` | `opencode` | OpenCode local server API / ACP + PTY fallback |

## Adding a New Harness

1. Add a descriptor and adapter class under `packages/adapters/src/harnesses/`.
2. Register it in `createDefaultHarnessRegistry()`.
3. Implement `detect()`, `buildLaunchCommand()`, and optionally structured stream parsing to map native events onto `UnifiedEvent`.
