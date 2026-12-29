# Handoff Packet Specification (`handoff/v0.1`)

A **Handoff Packet** is a compact, harness-agnostic context bundle passed when transferring an active task from Harness A to Harness B.

Raw chat transcripts transfer poorly across agents: they contain stale file reads, verbose command logs, and incompatible tool-call schemas. Instead, Hando packages four structured layers:

## 1. Task Brief (Distilled Reasoning)
- `goal`: Original user objective.
- `summary`: Concise summary of progress made so far.
- `decisions`: Confirmed architectural/product constraints agreed upon with the user.
- `deadEnds`: Failed hypotheses or approaches already ruled out (prevents the incoming agent from repeating the same mistakes).

## 2. Workspace Snapshot (Objective Ground Truth)
- `repoPath` / `worktreePath` / `branch` / `headCommit`
- `changedFiles` & `diffStat`: Current uncommitted delta generated directly from `git`.
- `keyFiles`: File path pointers with short annotations (pointers instead of pasting entire files so the incoming agent reads fresh content on demand).

## 3. Open Items (The Baton)
- `blockers`: Current failures, errors, or unanswered questions.
- `nextSteps`: Ordered checklist of remaining actions.
- `handoffNote`: User's explicit instruction for the receiving agent (e.g., *"Architecture is settled; please write integration tests and fix the remaining edge case"*).

## 4. Shared Runtime Handles (Live Environment)
- `browserCdpUrl` / `browserCurrentUrl`: Active managed browser session so the incoming agent inherits authenticated pages and UI reproduction state.
- `devServerUrls`: Running local dev servers.
- `mcpServers`: Shared MCP endpoints available in the workspace.

## Delivery Format

`renderHandoffMarkdown(packet)` serializes a `HandoffPacket` into a deterministic Markdown document that can be:
- Previewed and edited by the human before sending,
- Injected as the initial user/system prompt of any receiving harness (Codex, Claude Code, Antigravity, DeepSeek Harness, OpenCode, or PTY CLI),
- Persisted under `.hando/handoffs/<id>.md` for auditability and Fork & Compare workflows.
