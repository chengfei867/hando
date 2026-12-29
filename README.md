# Hando

> Local-first web workbench for multi-agent harnesses, seamless context handoffs, and a shared interactive browser.

Modern AI coding agents (`Codex`, `Claude Code`, `Antigravity / agy`, `DeepSeek Harness / dsh`, `OpenCode`, etc.) each live in their own terminal silo with incompatible transcripts, isolated browser sessions, and fragmented approval prompts.

**Hando** decouples the **workspace & live stage** from the **agent harness**:

1. **Unified Harness Control Plane** — Manage multiple coding agent harnesses side-by-side in a local web UI, organized by task and isolated Git worktree, with unified status tracking and approval flows.
2. **First-class Cross-Agent Handoff** — Hand off an in-progress task from Agent A to Agent B with a structured `Handoff Packet` (distilled decisions, dead ends to avoid, git diff snapshot, next steps, and shared live runtime handles).
3. **Shared Interactive Browser Stage** — Give every agent access to a persistent, platform-managed browser (via CDP/MCP) embedded right inside the web UI, with one-click **Human Takeover** (login, MFA, visual debugging) and **Hand Back** without losing page state across agent handoffs.

## Target Harness Support

Hando uses a two-layer adapter strategy: **structured protocol integration** (ACP / JSON stream / native server API) where available, plus **PTY fallback** so any CLI agent works out of the box.

| Harness | ID | CLI Binary | Planned Modes |
| --- | --- | --- | --- |
| OpenAI Codex | `codex` | `codex` / `codex-acp` | ACP / JSON stream / PTY |
| Anthropic Claude Code | `claude-code` | `claude` | `stream-json` / PTY |
| Antigravity | `agy` | `agy` / `duagy` | CLI / ACP / PTY |
| DeepSeek Harness | `dsh` | `dsh` | Plugin / Web-API / PTY |
| OpenCode | `opencode` | `opencode` | Server API / ACP / PTY |
| Any Custom CLI Agent | `custom` | User-configured | PTY fallback |

## Architecture

```text
+----------------------------------------------------------------------+
|                         Local Web UI (@hando/web)                    |
|  [Tasks & Harnesses]   [Unified Session & Handoff]   [Live Stage]    |
+----------------------------------------------------------------------+
                                  | HTTP / WebSocket
+----------------------------------------------------------------------+
|                        Local Daemon (@hando/daemon)                  |
|  +--------------------+  +--------------------+  +----------------+  |
|  | @hando/adapters    |  | Handoff Engine     |  | Shared Runtime |  |
|  | Codex/Claude/agy/  |  | Event Normalizer   |  | Git Worktrees  |  |
|  | dsh/OpenCode/PTY   |  | Packet Distiller   |  | Managed CDP    |  |
|  +--------------------+  +--------------------+  +----------------+  |
+----------------------------------------------------------------------+
```

See [docs/architecture.md](./docs/architecture.md), [docs/handoff-spec.md](./docs/handoff-spec.md), and [docs/harness-adapters.md](./docs/harness-adapters.md) for detailed designs.

## Quick Start (Development)

Requires Node.js `>= 22` and `pnpm >= 9`.

```bash
pnpm install
pnpm dev
```

- Local Daemon API: `http://127.0.0.1:4310`
- Local Web Workbench: `http://127.0.0.1:4311`

## Roadmap

- [x] **M0: Repository Bootstrap** — Monorepo scaffold, `@hando/protocol` contracts, `Handoff Packet v0.1` spec, harness auto-detection, local daemon & web workbench shell.
- [ ] **M1: Live Harness Runner** — Spawn and stream real sessions for Codex, Claude Code, Antigravity (`agy`), DeepSeek Harness (`dsh`), and OpenCode (structured adapters + PTY fallback) with Git worktree isolation.
- [ ] **M2: One-Click Cross-Agent Handoff** — Normalize transcripts into unified events, distill editable `Handoff Packets`, inject into target harness, and support Fork & Compare across two harnesses.
- [ ] **M3: Shared Interactive Browser Stage** — Managed Chromium (Playwright/CDP) exposed via built-in MCP, live screencast panel, `Take Over / Hand Back` human-in-the-loop controls, and cross-agent session persistence.

## License

[MIT](./LICENSE)
