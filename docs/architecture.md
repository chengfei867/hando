# Hando Architecture

## Core Principle: Decouple the Workspace from the Harness

Most coding agents bundle UI, conversation state, git working tree, and browser tooling into one vertical silo. Switching agents means losing both conversation context and live runtime state.

Hando separates these layers into three planes:

1. **Web Workbench (`@hando/web`)**
   - Local-first React application connecting to the daemon over HTTP/WebSocket.
   - Three-pane layout:
     - **Left**: Tasks (with isolated Git worktrees) & detected local harnesses.
     - **Center**: Unified session timeline, centralized permission approval bar, and one-click `Handoff to...` dialog.
     - **Right (Interactive Stage)**: Live browser panel with `Take Over / Hand Back`, PR-style code diff reviewer, dev server preview, and embedded terminal.

2. **Local Control-Plane Daemon (`@hando/daemon`)**
   - Owns all long-lived processes so closing or refreshing the browser tab never kills an active agent.
   - Manages:
     - Harness adapter lifecycles (`@hando/adapters`)
     - Unified event persistence (append-only JSONL / SQLite)
     - Git worktree lifecycle per task
     - Handoff packet compilation (`Handoff Engine`)
     - Shared managed browser pool (Playwright / Chrome CDP) and built-in Browser MCP server

3. **Shared Contracts & Adapters (`@hando/protocol`, `@hando/adapters`)**
   - `@hando/protocol` defines harness-agnostic types for sessions, events, interactive stage state, and `HandoffPacket v0.1`.
   - `@hando/adapters` isolates harness-specific CLI flags, structured protocols (ACP / JSON streams / local servers), and PTY fallback logic.

## Why Local Daemon + Web First?

- Fast iteration in TypeScript across daemon and UI.
- Zero lock-in to a specific OS desktop shell during early prototyping (Tauri/Electron wrapper can be added later without touching daemon internals).
- Naturally extensible to remote supervision (daemon runs on a dev box; web UI is accessed over SSH tunnel or private tailnet).
