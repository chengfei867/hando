# Hando Architecture

## Core Principle: Decouple the Workspace from the Harness

Most coding agents bundle UI, conversation state, Git working tree, and browser tooling into a single vertical terminal silo. Switching agents mid-task usually means losing both reasoning context and live runtime state.

Hando separates these concerns into three clean planes running 100% locally:

1. **Web Workbench (`@hando/web`)**
   - Local-first React + Material Design 3 application communicating with the daemon over HTTP REST and WebSocket streams (bilingual Simplified Chinese / English, dark and light themes), protected by per-panel `PanelErrorBoundary` isolation around lazy stage panes, Fork Arena, and drawers.
   - **Workbench Overview & Left Sidebar**: Clickable `Hando` logo opens the Multi-Agent Workbench Overview Dashboard; left sidebar provides a three-level `Agent → Workspace → Session` tree with session pinning, one-click external CLI session importer, batch cleanup, and live remaining quota / local token usage panel.
   - **Center Canvas & Subagent Observability**:
     - Unified streaming session timeline (auto-folding thoughts, tool calls, and live plan steps), clickable `file://...#L10-L25` source pills, 1-click failed/interrupted **Retry Turn & Copy Error**, multimodal image paste/drag composer, `@file` fuzzy workspace file picker, mid-run follow-up queue, and `⌘+Enter` immediate interrupt (`Steer`).
     - Live cross-harness **Subagent Activity Bar & Slide-Over Inspector Drawer** (`[` / `]` sibling cycling, status/keyword filter across `92+` subagents, duration telemetry, and 1-click `.md` report copy).
     - Side-by-side **Fork & Compare Arena** for running two agents in isolated Git worktrees simultaneously, broadcasting follow-up prompts, switching the Right Stage between **Branch A / Branch B** diffs/files/terminals, and picking a winner with automatic loser worktree cleanup.
     - Productivity toolchain: `⌘K` / `⌘⇧F` global command palette & cross-session full-text content search, `⌘F` in-session search (auto-expanding matched traces), dynamic `/` prompt templates (`{{branch}}`, `{{workspace}}`, `{{changed_files}}`), `?` keyboard shortcuts cheat-sheet, and one-click `.md` / `.json` session archive export.
   - **Right Expandable 4-Tab Stage**:
     - **Browser**: Persistent shared Chromium browser (CDP live screencast + human `Take Over / Hand Back` + built-in `hando-browser` MCP),
     - **Terminal**: Keep-alive interactive PTY terminal (`xterm.js`),
     - **Diff**: Dual-line-number interactive single-file Git Diff code reviewer with hunk folding and 1-click agent review prompts,
     - **Files**: Workspace fuzzy file finder and line-numbered code viewer with `Shift+Click` line-range chat citation.

2. **Local Control-Plane Daemon (`@hando/daemon`)**
   - Owns all long-lived agent, PTY, file-watcher, and browser processes so refreshing or closing the web tab never interrupts active work.
   - Supports two deployment modes:
     - **Dev Dual-Port Mode (`pnpm dev`)**: Daemon API/WS on `127.0.0.1:4310` paired with Vite HMR frontend on `127.0.0.1:4311`.
     - **Single-Port Production Mode (`pnpm start:prod`)**: Daemon directly serves compiled SPA static assets (with immutable asset caching, SPA route fallback, and strict path-traversal guards) alongside `/api/*` and `/ws` on `127.0.0.1:4310`.
   - Core subsystems:
     - `HarnessRunner`: Spawns structured streaming processes, manages per-task follow-up queues, handles immediate `Steer` interrupts, and enforces strict local attachment containment.
     - `Handoff Engine`: Compiles cross-agent `HandoffPacket` bundles across three context strategies (`source_summary`, `target_digest`, `quick_snapshot`) and exports 100% lossless cleaned turn histories.
     - `SessionImporter`, `SessionWatcher` & `SubagentInspector`: Scans local CLI session transcripts, attaches zero-idle-cost on-demand watchers while a session or subagent drawer is open, discovers `92+` parallel subagents across Codex / Antigravity / Claude Code, and powers `GET /api/tasks/search` cross-session full-text search.
     - `WorktreeManager`, `GitService` & `WorkspaceFileService`: Creates isolated `hando/*` Git worktrees, syncs uncommitted dirty files (modified, renamed, untracked) across forked worktrees, serves per-file unified diffs, and indexes workspace files for `@file` mentions and the `Files` code viewer.
     - `BrowserManager` & `PtyManager`: Manages persistent CDP Chromium with `hando-browser` MCP tools and WebSocket-owned interactive PTY shells.

3. **Shared Contracts & Adapters (`@hando/protocol`, `@hando/adapters`)**
   - `@hando/protocol` defines harness-agnostic TypeScript contracts for tasks, unified events, queue items, cross-agent handoff packets, Git diffs, prompt templates, and WebSocket envelopes.
   - `@hando/adapters` encapsulates binary detection, real local model discovery, remaining quota / local token telemetry, and launch command generation for `Codex CLI`, `Claude Code`, `Antigravity`, `DeepSeek Harness`, and `OpenCode`.

## Local Security Boundaries

- Mutating HTTP endpoints and WebSocket upgrades validate trusted loopback `Origin` headers (`127.0.0.1`, `localhost`, `[::1]`) and enforce `application/json` content types to prevent cross-site request forgery.
- Image attachments, static assets, and Git workspace diff queries enforce realpath containment, symlink-escape rejection, and `X-Content-Type-Options: nosniff`.
