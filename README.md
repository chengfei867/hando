# Hando

> 本地优先的多 Agent Harness 协同与交接工作台（基于 Google Material Design 3，默认简体中文）。

如今的 AI Coding Agent（`Codex`、`Claude Code`、`Antigravity / agy`、`DeepSeek Harness / dsh`、`OpenCode` 等）各自运行在孤立终端里：来回切换繁琐、跨 Agent 交接上下文困难、纯控制台操作浏览器等可视化任务体验很差。

**Hando** 将 **工作区、对话历史与共享浏览器舞台** 从具体的 **Agent Harness** 中解耦：

- **M1 · 多 Harness 统一纳管与隔离**：自动探测本机 `Codex`、`Claude Code`、`Antigravity (agy/duagy)`、`DeepSeek Harness (dsh)`、`OpenCode`，支持结构化流式运行（`stream-json` / `codex exec --json`）、原生交互式 PTY 终端（`xterm.js`）、独立 **Git Worktree 隔离** 与本地持久化状态。
- **M2 · 一键跨 Agent 交接 & 分叉对比**：自动结合对话进展、已确认决策、避坑清单、实时 Git 快照与共享浏览器句柄生成中文 `handoff/v0.1` 交接包（落盘 `.hando/handoffs/`），支持**交接并立即注入目标 Harness 执行**，以及 **Fork & Compare** 双 Agent 并行对比。
- **M3 · 共享托管浏览器 + 实时人工接管 + Built-in Browser MCP**：内置持久化 Chromium（CDP Screencast 实时画面流），点击「人工接管」可直接在网页画布里点击、滚动和输入（完成登录/验证码/排障），「交还给 Agent」后登录态与页面现场完整保留，并通过自动生成的 `hando-browser` MCP 共享给所有 Agent。

## 快速启动

环境要求：Node.js `>= 22`、`pnpm >= 9`、Python 3（用于零编译原生 PTY 终端）、Chrome 或 Chromium（用于共享浏览器舞台）。

```bash
pnpm install
pnpm dev
```

启动后访问：**`http://127.0.0.1:4311`**（本地控制面 Daemon 运行在 `http://127.0.0.1:4310`）。

## 核心用法

1. **新建任务与 Worktree 隔离**：点左上角「新建任务」，选择本地仓库与初始 Harness，勾选「创建独立 Git Worktree 隔离工作区」，多 Agent 并行修改代码互不干扰。
2. **驱动 Agent 执行**：
   - 在中间输入框直接发指令给 **Claude Code** / **Codex** 等支持结构化流式输出的 Harness，工具调用会自动折叠成清爽卡片。
   - 对于交互式 TUI 工具（如 **Antigravity `duagy`**、**DeepSeek Harness `dsh`** 或交互式 `claude`/`codex`），切到右侧「交互终端」一键拉起原生 PTY 终端。
   - 点击输入框左下角的 `+ 决策` / `+ 避坑` 可随时记录结构化上下文，交接时自动打包。
3. **跨 Agent 交接与分叉对比**：
   - 点击顶栏「跨 Agent 交接」，预览或微调自动生成的中文交接包，点「交接并立即让目标 Agent 执行」即可无缝换棒。
   - 点击顶栏分叉图标打开「分叉对比」，同一条指令可同时交给两个不同 Harness 在各自 Worktree 并行尝试并并排对比。
4. **共享浏览器人工接管**：
   - 在右侧「共享浏览器」点击「启动」，打开目标网址；需要登录或手动操作时点「人工接管」，直接在画面中点击、滚轮、打字，完成后点「交还给 Agent」。

## License

[MIT](./LICENSE)
