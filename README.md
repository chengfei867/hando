# Hando

> 本地优先的多 Agent Harness 协同与交接工作台（Local-first web workbench for multi-agent harnesses, seamless context handoffs, and a shared interactive browser）.

如今的 AI Coding Agent（`Codex`、`Claude Code`、`Antigravity / agy`、`DeepSeek Harness / dsh`、`OpenCode` 等）各自处在孤立的终端与私有会话里：来回切换繁琐、跨 Agent 交接上下文困难、纯控制台操作浏览器等可视化任务体验极差。

**Hando** 将 **工作区与运行现场** 从具体的 **Agent Harness** 中解耦：

1. **多 Harness 统一控制面**：在一个本地 Web 界面中按任务与独立 Git Worktree 统一纳管多个主流 Agent Harness，统一状态追踪与审批。
2. **一等公民级跨 Agent 交接（Handoff）**：将当前任务的已确认决策、避坑清单、实时 Git 变更快照和共享运行现场自动打包为标准 `handoff/v0.1` 交接包，丝滑交给下一棒 Agent。
3. **共享可接管交互舞台（Interactive Stage）**：内置持久化托管浏览器（CDP + Browser MCP）供所有 Agent 共享，支持一键 **人工接管 / 交还 Agent**，换 Agent 不丢登录态与页面现场。

## 目标支持的 Harness

采用「**结构化协议优先（ACP / stream-json / 本地 API）+ PTY 兜底**」双层适配策略：

| Harness | ID | CLI 可执行名 | 计划接入模式 |
| --- | --- | --- | --- |
| OpenAI Codex | `codex` | `codex` / `codex-acp` | ACP / stream-json / PTY |
| Anthropic Claude Code | `claude-code` | `claude` | `stream-json` / PTY |
| Antigravity | `agy` | `agy` / `duagy` | CLI / ACP / PTY |
| DeepSeek Harness | `dsh` | `dsh` | Plugin / HTTP API / PTY |
| OpenCode | `opencode` | `opencode` | Server API / ACP / PTY |
| 自定义 CLI Agent | `custom` | 用户自定义 | PTY 兜底 |

## 快速启动

环境要求：Node.js `>= 22`、`pnpm >= 9`。

```bash
pnpm install
pnpm dev
```

启动后访问：
- **本地 Web 工作台**：`http://127.0.0.1:4311`（默认中文，支持右上角切换 `中 / EN` 与炭墨深色 / 宣纸浅色主题）
- **本地控制面 Daemon**：`http://127.0.0.1:4310`

## 基础用法

1. **查看本机 Harness**：打开页面后，左侧「本机 Harness」会自动探测已安装的 `codex`、`claude`、`agy/duagy`、`dsh`、`opencode` 及其路径与支持协议；安装新工具后可点击「重新探测」。
2. **按任务沉淀上下文**：在左侧创建任务；在中间「对话与时间线」底部切换「任务指令 / 记录决策 / 记录避坑点」，让关键结论和已排除路线结构化沉淀，避免交接时信息淹没。
3. **发起跨 Agent 交接**：点击顶部「交接给其他 Agent」（或切换到「跨 Agent 交接台」），选择目标 Harness 并填写一句交接指令，点击「生成交接包并完成切换」。Hando 会自动读取实时 Git 分支与变更文件，生成标准中文 `handoff/v0.1` Markdown 交接包供一键复制，同时切换当前任务与共享浏览器的挂载 Harness。
4. **使用右侧共享交互舞台**：
   - **实时浏览器**：可编辑地址栏，点击「人工接管 / 交还给 Agent」切换浏览器控制权。
   - **代码 Diff**：实时查看当前仓库分支、最新提交、变更文件与 Diff 摘要。
   - **启动透视**：选择任意 Harness 和传输协议，实时预览并复制 Hando 生成的启动命令。
   - **本地预览**：输入本地开发服务地址直接内嵌预览。
   - 拖动左右分割线可自由调整三栏宽度（双击复位）。

## 设计文档与路线图

- [docs/architecture.md](./docs/architecture.md) — 整体分层与 Daemon + Web 架构
- [docs/handoff-spec.md](./docs/handoff-spec.md) — `handoff/v0.1` 交接包规范
- [docs/harness-adapters.md](./docs/harness-adapters.md) — 多 Harness 适配策略

- [x] **M0**：Monorepo 脚手架、核心协议、`handoff/v0.1` 规范、5 大 Harness 自动探测、中文优先三栏本地工作台。
- [ ] **M1**：真实拉起 Codex / Claude Code / agy / dsh / OpenCode 会话（结构化流 + PTY 兜底）与 Git Worktree 自动隔离。
- [ ] **M2**：自动上下文蒸馏、一键注入目标 Harness 启动、支持双 Agent 分叉对比（Fork & Compare）。
- [ ] **M3**：内置 Playwright/CDP 托管浏览器实况画面流、Built-in Browser MCP 与真实点击级人工接管。

## License

[MIT](./LICENSE)
