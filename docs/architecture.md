# Hando Architecture

## Core Principle: Decouple the Workspace from the Harness

Most coding agents bundle UI, conversation state, Git working tree, and browser tooling into a single vertical terminal silo. Switching agents mid-task usually means losing both reasoning context and live runtime state.

Hando separates these concerns into three clean planes running 100% locally:

1. **Web Workbench (`@hando/web`)**
   - Local-first React + Material Design 3 application communicating with the daemon over HTTP REST and WebSocket streams (bilingual Simplified Chinese / English, dark and light themes).
   - **Left Sidebar**: Three-level `Agent → Workspace → Session` tree, one-click external CLI session importer, batch cleanup, and live remaining quota / local token usage panel.
   - **Center Canvas**:
     - Unified streaming session timeline (auto-folding thoughts, tool calls, and live plan steps), multimodal image paste/drag composer, mid-run follow-up queue, and `⌘+Enter` immediate interrupt (`Steer`).
     - Side-by-side **Fork & Compare Arena** for running two agents in isolated Git worktrees simultaneously, broadcasting follow-up prompts to both sides, and picking a winner with automatic loser worktree cleanup.
     - Productivity toolchain: `⌘K` global command palette, `⌘F` in-session full-text search, `/` prompt template library, and one-click `.md` / `.json` session archive export.
   - **Right Expandable Stage**:
     - Persistent shared Chromium browser (CDP live screencast + human `Take Over / Hand Back` + built-in `hando-browser` MCP),
     - Keep-alive interactive PTY terminal (`xterm.js`),
     - Dual-line-number interactive single-file Git Diff code reviewer.

2. **Local Control-Plane Daemon (`@hando/daemon`)**
   - Owns all long-lived agent, PTY, file-watcher, and browser processes so refreshing or closing the web tab never interrupts active work.
   - Supports two deployment modes:
     - **Dev Dual-Port Mode (`pnpm dev`)**: Daemon API/WS on `127.0.0.1:4310` paired with Vite HMR frontend on `127.0.0.1:4311`.
     - **Single-Port Production Mode (`pnpm start:prod`)**: Daemon directly serves compiled SPA static assets (with immutable asset caching, SPA route fallback, and strict path-traversal guards) alongside `/api/*` and `/ws` on `127.0.0.1:4310`.
   - Core subsystems:
     - `HarnessRunner`: Spawns structured streaming processes, manages per-task follow-up queues, handles immediate `Steer` interrupts, and enforces strict local attachment containment.
     - `Handoff Engine`: Compiles cross-agent `HandoffPacket` bundles across three context strategies (`source_summary`, `target_digest`, `quick_snapshot`) and exports 100% lossless cleaned turn histories.
     - `SessionImporter` & `SessionWatcher`: Scans local CLI session transcripts and attaches zero-idle-cost on-demand watchers only while an imported session is open.
     - `WorktreeManager` & `GitService`: Creates isolated `hando/*` Git worktrees, syncs uncommitted dirty files (modified, renamed, untracked) across forked worktrees, and serves per-file unified diffs.
     - `BrowserManager` & `PtyManager`: Manages persistent CDP Chromium with `hando-browser` MCP tools and WebSocket-owned interactive PTY shells.

3. **Shared Contracts & Adapters (`@hando/protocol`, `@hando/adapters`)**
   - `@hando/protocol` defines harness-agnostic TypeScript contracts for tasks, unified events, queue items, cross-agent handoff packets, Git diffs, prompt templates, and WebSocket envelopes.
   - `@hando/adapters` encapsulates binary detection, real local model discovery, remaining quota / local token telemetry, and launch command generation for `Codex CLI`, `Claude Code`, `Antigravity`, `DeepSeek Harness`, and `OpenCode`.

## Local Security Boundaries

- Mutating HTTP endpoints and WebSocket upgrades validate trusted loopback `Origin` headers (`127.0.0.1`, `localhost`, `[::1]`) and enforce `application/json` content types to prevent cross-site request forgery.
- Image attachments, static assets, and Git workspace diff queries enforce realpath containment, symlink-escape rejection, and `X-Content-Type-Options: nosniff`.
