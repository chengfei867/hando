# Hando User Guide (使用与功能全指南)

Welcome to **Hando** — the local-first multi-agent orchestration, lossless context handoff, side-by-side Fork Arena, and interactive code/browser workbench. Every process, transcript, attachment, and Git worktree stays 100% on your local machine under `.hando/`.

---

## 1. Multi-Agent Workbench Overview & Session Management

- **Workbench Overview Dashboard**: Click the top-left **`Hando`** logo (or run `Workbench Overview` from `⌘K`) anytime to inspect all auto-detected local harnesses (`Codex CLI`, `Claude Code`, `Antigravity`, `DeepSeek Harness`, `OpenCode`), **1-click Quick-Resume cards for Running, Pinned & Recent Sessions** (with inline pin/unpin toggling and active subagent badges), live remaining quota buckets & 7-day token telemetry, and one-click workspace session launchers.
- **Three-Level Workspace Tree & Session Pinning**: Sessions are organized under `Agent → Workspace Folder → Session`. Hover any session to **Pin** it to the top of its folder and `⌘K` jump list, double-click to rename inline, or batch-select sessions for cleanup.
- **One-Click Local CLI Import & Lazy Live Sync**: Click **Import (`一键导入`)** to scan local transcripts from `Codex CLI`, `Claude Code`, and `Antigravity`. While an imported session is open in Hando, a zero-idle-cost incremental watcher streams live CLI updates in real time and releases file handles immediately when you switch away.
- **1-Click Failed / Interrupted Turn Recovery**: Whenever a turn fails or is manually interrupted, clean inline actions appear directly on the notice banner:
  - **Copy Error (`复制报错`)**: Copies the exact error context to the clipboard.
  - **Retry Turn (`重试本轮`)**: Re-dispatches the preceding user prompt in one click once the session is idle.

---

## 2. Live Cross-Harness Subagent Tracking & Real-Time Inspector Drawer

Hando automatically discovers and tracks parallel subagents spawned by parent sessions across heterogeneous harnesses — scaling smoothly to **`92+` subagents** in complex orchestration runs:
- **Supported Subagent Mechanisms**:
  - `Codex CLI`: `spawn_agent` / multi-agent rollout trees
  - `Antigravity`: `invoke_subagent` / subagent brain transcripts
  - `Claude Code`: `Task` / `Agent` subagent invocations
- **Live Activity Bar & Top Badge**: Whenever any child subagent is running, the parent session stays marked active in the sidebar, and the bottom **Subagent Activity Bar** displays each subagent's role, step count, and current tool/thinking action.
- **Subagent Live Inspector Drawer**: Click any subagent pill (or jump directly from a `⌘K` / `⌘⇧F` search hit) to open the slide-over inspector:
  - **Instant Filtering & Search**: Filter large `92+` subagent pools by `All / Running / Done / Error` and search by role, model, or tool activity.
  - **Keyboard Sibling Cycling**: Press **`[`** and **`]`** (or `Alt+←` / `Alt+→`) to cycle through sibling subagents without touching the mouse.
  - **Duration & `.md` Report Copy**: View exact execution duration (`14s`, `2m 18s`) and click **Copy Report (`.md`)** to copy a structured Markdown report of that subagent's full execution trace.

---

## 3. Global Cross-Session Search (`⌘K` / `⌘⇧F`) & In-Chat Search (`⌘F`)

- **Global Cross-Session Full-Text Search (`⌘K` or `⌘⇧F` / `Ctrl+Shift+F`)**:
  - Type 2+ characters in the Command Palette to query `GET /api/tasks/search` across **every session** in your workbench — indexing user messages, assistant replies, thinking blocks, tool call inputs/outputs, confirmed decisions, dead ends, handoff packets, error notices, and subagent transcripts.
  - Results appear in the **`Message & Trace Matches` (`跨会话内容命中`)** section with a harness avatar, session title, match-kind micro-badge (`Chat` / `Thought` / `Tool` / `Decision` / `Dead End` / `Handoff` / `Subagent` / `Error`), and highlighted snippet.
  - Pressing `Enter` on a **Subagent** hit opens `SubagentInspectorDrawer` directly on that subagent; pressing `Enter` on any conversation/trace hit switches to that session, opens `ChatSearchBar` pre-filled with your query, scrolls smoothly to the matched turn, and **automatically expands collapsed thinking/tool traces or handoff packets**.
- **In-Conversation Search (`⌘F` / `Ctrl+F`)**:
  - Searches within the active conversation timeline (`Enter` for next match, `Shift+Enter` for previous match) and auto-expands any collapsed trace or plan checklist containing a match.

---

## 4. `@file` Fuzzy Picker & 4-Tab Expandable Right Stage

### `@file` Workspace Mentions & Dynamic `/` Prompt Templates
- **`@file` Fuzzy File Picker**: Type `@` followed by any filename or path fragment in the composer (e.g. `@App.tsx` or `@subagent`) to fuzzy-search tracked and untracked workspace files and insert a clean backticked path reference.
- **Dynamic `/` Slash Prompt Templates**: Type `/` at the start of the composer to trigger built-in bilingual templates (`/review`, `/arch`, `/bug`, `/test`, `/refactor`, `/summary`) or create custom templates stored in `.hando/prompt-templates.json`. Templates automatically interpolate live workspace variables:
  - `{{branch}}` — active Git branch name
  - `{{workspace}}` — active worktree or repository path
  - `{{changed_files}}` — comma-separated uncommitted changed files from live `git status`

### 4-Tab Right Stage (`Side` / `Wide` / `Fullscreen`)
1. **Browser (`浏览器`)**: Persistent CDP Chromium screencast with built-in `hando-browser` MCP tools. Click **Take Over (`人工接管`)** to log in or complete complex UI interactions directly in the canvas, then **Hand Back (`交还给 Agent`)** without losing cookies or DOM state.
2. **Terminal (`终端`)**: Keep-alive `xterm.js` PTY shell for running native agent TUIs or zsh commands without C++ addon compilation.
3. **Diff (`代码变更`) — 2-Mode Workbench (`未提交变更` ↔ `最近提交` with In-Diff `⌘F` & `.diff` Export)**:
   - **Working Tree (`未提交变更`)**: Per-file dual-line-number Git Diff reviewer covering modified, staged, renamed, deleted, and untracked files, with changed-file quick filtering (`>= 4` files), **In-Diff `⌘F` search (automatically uncollapsing matched hunks)**, collapsible hunks, **1-click `.diff` patch file download**, and 1-click **"Review Changes"**.
   - **Recent Commits (`最近提交`)**: Inspect the last 20 Git commits, commit metadata/diffstat overview, and per-file dual-line diffs even after an Agent commits its changes and leaves a clean working tree — plus 1-click **"Ask Agent to Review Commit" (`请 Agent 审查此提交`)**.
   - **Clickable Inline Commit `sha` Pills in Chat**: Click any backticked commit hash in chat (e.g. `` `302e658` ``) to open `代码变更 · 最近提交` focused directly on that commit's diff.
4. **Files (`代码浏览`), In-File `⌘F` Search, Markdown `Preview ↔ Source` Mode & Clickable Inline `file:line` Pills**: Fast workspace code & documentation viewer with fuzzy file search (`:line` / `file:line` quick jump), instant **`O(N)` In-File Code Search (`⌘F` / `Ctrl+F` inside Files or click the search icon to highlight matches and cycle with `Enter` / `Shift+Enter`)**, and syntax-aligned line numbers:
   - **Markdown `Preview ↔ Source` (`预览 ↔ 源码`) Toggle**: Opening any `.md` / `.mdx` file without a line target renders a rich formatted **Preview** (complete with GFM tables, relative doc navigation, clickable `file://` / `file:line` / commit `sha` pills, and interactive Mermaid `<svg>` diagrams); switching to **Source**, pressing `⌘F` to find in file, typing `:line` in the Go-To-Line input, or opening a `#L10-L25` link automatically reveals and highlights the exact line-numbered source code.
   - **Built-in Zero-Dependency Mermaid `<svg>` Interactive Previewer (Fullscreen Lightbox & `.svg` Export)**: Both chat replies and `Files` Markdown previews natively render `flowchart` (with nested subgraphs & obstacle-avoiding multi-rank skip-edge arcs) and `sequenceDiagram` blocks into crisp interactive `<svg>` cards with **Fullscreen Lightbox inspection (`50%–250%` zoom, or double-click diagram), 1-click standalone `.svg` vector download**, `Diagram ↔ Source` toggle, and 1-click source copy.
   - Click any backticked **`path/to/file.ts:120`** inline code pill or **`file:///...#L10-L25`** file link pill rendered in chat replies to open `代码浏览` (`Files`) scrolled and highlighted directly on line `120` (or lines `10–25`).
   - Click a line number (or **`Shift+Click`** a second line number to select a range) and click **Cite in Chat (`引用到对话`)** to insert `` `path/to/file.ts#L10-L25` `` straight into the composer.

> **Resilient Panel Isolation**: The Right Stage, Fork Compare Arena, and Subagent Inspector Drawer are each wrapped in an isolated `PanelErrorBoundary` so an unexpected render error in any panel offers a 1-click **Reload Panel (`重新加载面板`)** recovery card without affecting your active session.

---

## 5. Cross-Agent Handoffs, Fork Arena & Session Archive Export

- **Three Lossless Handoff Strategies**:
  1. **Source Agent Deep Summary (`source_summary`)**: Silent read-only background summary pass by the outgoing agent.
  2. **Target Agent Self-Digest (`target_digest`)**: Exports 100% of early and recent turns (noise-cleaned with a turn index) to `.hando/handoffs/history_<id>.md`.
  3. **0-Token Quick Snapshot (`quick_snapshot`)**: Instant zero-latency transfer of recent highlights, recorded `+ Decision` / `+ Dead End` notes, live Git diff stats, and shared browser handles.
- **Side-by-Side Fork & Compare Arena**: Run two harnesses in parallel inside isolated `hando/*` Git worktrees (automatically inheriting uncommitted dirty changes), send multi-round prompts to both via the **Broadcast Composer**, toggle the **Right Stage Target (`Branch A` / `Branch B`)** to inspect each branch's live Git Diff, Files, or Terminal side-by-side, and click **🏆 Pick Winner** to adopt the winning branch and clean up the loser's temporary worktree.
- **`.md` & `.json` Session Archive Export**: Click **Export (`导出`)** at the top of any conversation (or via `⌘K`) to copy/download a structured Markdown transcript (with balanced collapsible `<details>` traces) or a full `.json` session archive.

---

## 6. Common Keyboard Shortcuts

| Shortcut | Scope | Action |
| --- | --- | --- |
| `⌘K` (`Ctrl+K`) | Global | Open Global Command & Session Palette |
| `⌘⇧F` (`Ctrl+Shift+F`) | Global | Open Command Palette focused for **Global Cross-Session Full-Text Search** |
| `⌘F` (`Ctrl+F`) | Conversation / Files / Diff | Search in active conversation, open source file, or diff view |
| `@file` | Composer | Fuzzy-search and cite workspace files |
| `/template` | Composer | Trigger slash prompt templates (supports `{{branch}}`, `{{workspace}}`, `{{changed_files}}`) |
| `Enter` | Composer / Search | Send prompt (auto-queues while running) / Next search match |
| `Shift+Enter` | Composer / Search | Insert newline in composer / Previous search match |
| `⌘+Enter` (`Ctrl+Enter`) | Composer (while running) | Immediately interrupt (`Steer`) active run and send follow-up |
| `[` / `]` | Subagent Inspector | Cycle previous / next sibling subagent |
| `Shift+Click` | Files Code Viewer | Select code line range for 1-click chat citation |
| `Esc` | Global | Exit fullscreen Right Stage or close active dialog / drawer |
