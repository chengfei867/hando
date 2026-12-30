# Hando

> **Local-First Multi-Agent Harness Workbench** — 本地优先的多 Agent 协同、无损上下文交接、分叉对比竞技与共享交互工作台（基于 Material Design 3，原生支持简体中文 / English 双语与深浅主题切换）。

![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-339933?logo=node.js&logoColor=white)
![pnpm >= 9](https://img.shields.io/badge/pnpm-%3E%3D9.0.0-F69220?logo=pnpm&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)
![Local First](https://img.shields.io/badge/Privacy-100%25%20Local--First-0F766E)
![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)

如今的 AI Coding Agent（`Codex CLI`、`Claude Code`、`Antigravity`、`DeepSeek Harness`、`OpenCode` 等）各自运行在孤立的终端进程中：多个终端来回切换割裂、跨 Agent 交接时上下文严重丢失、脏 Git 工作区难以并行隔离、需要登录态的浏览器验证与代码 Diff 审阅在纯命令行里体验极其受限。

**Hando** 将 **代码工作区（Git & Worktrees）**、**统一对话与决策记忆** 以及 **右侧可扩展交互工作台（共享浏览器 · 保活终端 · 双行号 Git Diff）** 从具体的 **Agent Harness** 中彻底解耦。所有进程与数据 100% 运行并持久化在你的本机 `.hando/` 目录，不经过任何第三方云端中转。

---

## 架构与工作流全景

### 1. 系统分层架构

```mermaid
flowchart TB
  subgraph Web["Web Workbench (@hando/web · React 19 + MUI MD3)"]
    Left["左侧导航栏: 三级会话树 · 一键导入 · 实时额度与 Token 面板"]
    Center["主画布: 流式时间线 · 待发队列与 Steer 打断 · 双栏分叉对比竞技场"]
    Right["右侧可扩展工作台: 共享 Chromium 舞台 · 保活 PTY 终端 · 双行号 Git Diff"]
    Tools["极客工具链: ⌘K 命令面板 · ⌘F 全文检索 · / 快捷模板 · .md/.json 归档导出"]
  end

  subgraph Daemon["Local Control-Plane Daemon (@hando/daemon · HTTP + WebSocket)"]
    Runner["Harness Runner: 结构化流解析 · 并发队列 · ⌘+Enter 即时打断"]
    Handoff["Handoff Engine: 原 Agent 总结 · 新 Agent 消化全量历史 · 快速快照"]
    Sync["Session Importer & Lazy Watcher: 本地 CLI 扫描与按需零闲置监听"]
    GitSvc["Git & Worktree Service: 独立分支隔离 · 脏工作区同步 · 单文件 Diff"]
    StageSvc["Shared Stage: Playwright/CDP 浏览器 + 内置 Browser MCP + PTY 会话管理"]
  end

  subgraph Contracts["Protocol & Adapters (@hando/protocol · @hando/adapters)"]
    Adapters["统一适配器注册表 · 真实模型型号探测 · 剩余配额与本地用量采集"]
  end

  subgraph Harnesses["本机已安装的 AI Agent CLI"]
    H1["Codex CLI"]
    H2["Claude Code"]
    H3["Antigravity"]
    H4["DeepSeek Harness"]
    H5["OpenCode"]
  end

  Web <-->|"HTTP REST + WebSocket 实时事件流"| Daemon
  Daemon --> Contracts
  Contracts <--> Harnesses
```

### 2. 跨 Agent 无损交接与分叉对比流转

```mermaid
flowchart LR
  Source["当前会话上下文 + 决策/避坑记录 + 实时 Git 脏工作区"] --> Strategy{"选择跨 Agent 交接策略"}

  Strategy -->|"① 原 Agent 深度总结"| S1["后台无痕拉起原 Agent 提炼高密度交接文档"]
  Strategy -->|"② 新 Agent 自主消化"| S2["100% 导出带轮次索引的完整清洗历史文件"]
  Strategy -->|"③ 0 Token 快速快照"| S3["零模型调用直传核心进展与实时代码变更"]

  S1 --> Mode{"流转与竞技模式"}
  S2 --> Mode
  S3 --> Mode

  Mode -->|"完全移交 (Transfer)"| Transfer["原会话原地切换至目标 Agent 无缝续跑"]
  Mode -->|"Fork 复制交接"| Fork["保留原会话 · 可选新建 Worktree 自动继承未提交脏改动"]
  Mode -->|"Fork & Compare Arena"| Arena["双 Agent 独立 Worktree 并排解题 · 双路广播追问"]
  Arena -->|"Pick Winner"| Winner["一键采纳胜出方案 · 自动清理败方临时 Worktree 与分支"]
```

---

## 核心价值与最新特性全景

### 1. 多 Agent Harness 统一纳管与真实模型探测
- **自动本机探测**：开箱自动识别本机已安装的 `Codex CLI`、`Claude Code`、`Antigravity`、`DeepSeek Harness`、`OpenCode`（自动隐藏未安装项，随时支持一键刷新探测）。
- **真实模型型号发现**：直接解析各 CLI 本地配置文件与模型缓存，自动加载真实可用模型列表，支持按 Agent 独立指定默认模型并持久化。

### 2. 本地 CLI 历史会话一键导入与按需实时同步
- **一键扫描归档**：自动扫描本机 CLI 历史对话记录，在左侧按 `Agent → 工作区目录 → Session` 三级目录树聚合，支持关键词过滤、双击内联重命名、单条删除、批量多选清理与目录级一键清空。
- **按需实时同步（Lazy Live Sync）**：点开任意导入的外部 CLI 会话时自动挂载增量监听，你在外部终端继续对话的最新消息、思考轨迹、工具调用与步骤清单会实时同步到 Hando；切换或关闭会话即刻释放文件句柄，后台闲置会话**零监听、零轮询**。
- **子 Agent 实时协作透视（Live Subagent Observability）**：自动识别主会话派生的并行子 Agent（支持 `Antigravity` `invoke_subagent`、`Codex CLI` `spawn_agent` 与 `Claude Code` `Task`/`Agent`），只要名下任意子 Agent 仍在运行，左侧栏会话图标持续联动转圈；对话底部展示「子 Agent 协作面板」（实时显示每个子 Agent 角色、步数与当前正在执行的工具/思考动作），**点击任意子 Agent 即可展开侧滑透视抽屉，实时流式查看该子 Agent 自己的完整思考过程、工具轨迹与执行步骤**。

### 3. 三种跨 Agent 无损交接模式与脏工作区同步
告别手工复制粘贴上下文，Hando 自动整合任务目标、已确认**决策（Decisions）**、已排除**避坑清单（Dead Ends）**、实时 Git Diff 摘要与共享浏览器现场，提供三种交接策略：
1. **原 Agent 无痕深度总结（`source_summary`）**：后台静默执行只读汇总子进程，由最了解上下文的原 Agent 提炼结构化交接文档，绝不污染原对话时间线；
2. **新 Agent 自主消化 100% 完整清洗历史（`target_digest`）**：自动剥离冗余工具输出噪音，**100% 无截断保留全部早期与近期对话轮次**，生成带头部轮次索引的清洗历史文件供新 Agent 自主精读接棒；
3. **0 Token 快速快照直传（`quick_snapshot`）**：零额外 Token 消耗、零等待耗时，秒级组装近期进展、决策避坑记录与 Git 工作区快照直接移交。
- **灵活流转与脏改动继承**：同时支持 **完全移交（Transfer）** 与 **Fork 复制交接（Fork）**；当勾选「创建独立 Git Worktree」时，Hando 会自动将当前未提交的**已修改文件、重命名文件与未跟踪新文件**完整同步至新 Worktree，并将交接包路径精准指向新分支目录。

### 4. 主画布双栏并排「分叉对比竞技场（Fork & Compare Arena）」
- **双 Agent 同台竞技**：可基于已有会话上下文（自动为左、右分支分别构建匹配各自 `Target Harness` 的专属交接包）或空白上下文，让两个 Agent 在各自独立的 Git Worktree 中并行解题。
- **双路广播追问 & 一键采纳胜出者**：主画布原生双栏并排实时呈现两侧思考与工具轨迹，底部输入框支持**双路广播追问**同步向两侧补充约束；确认结果后点击「**采纳此方案（Pick Winner）**」，持久化记录胜出分支并自动回收清理败方临时 Worktree 物理目录与 `hando/*` 临时分支。

### 5. 运行中待发送队列、`⌘+Enter` 即时打断（Steer）与多模态输入
- **无阻塞连续交互**：Agent 运行过程中无需干等——按 `Enter` 将补充指令排入**待发送队列**（本轮结束后自动顺延执行，队列项支持随时单条删除或点击「立即发送」插队）；按 `⌘+Enter`（Windows/Linux 为 `Ctrl+Enter`）**即时打断（Steer）**当前执行并立刻注入新指令。
- **多模态贴图输入**：输入框支持 **`⌘V` / `Ctrl+V` 剪贴板直接粘贴截图、拖拽图片与点击上传**，服务端内置严格的附件目录沙箱、防符号链接逃逸与 `nosniff` 安全头校验。

### 6. 各 Agent 实时剩余额度与本地 Token 用量面板
- **配额与消耗透明化**：统一展示各已安装 Agent 的实时剩余配额百分比（如 5 小时滚动窗口、每日/每周额度及重置时间）与本地 Token 用量指标（今日调用量、近 7 日累计、输出与缓存命中明细）。每轮对话结束后自动静默刷新，也可随时手动一键刷新。

### 7. 右侧可扩展工作台（浏览器 · 终端 · 双行号 Git Diff）
右侧工作台默认按需折叠，支持**侧边标准栏 / 宽屏 / 全屏（`Esc` 退出）**及拖拽无级调节宽度：
- **持久化共享 Chromium 浏览器**：通过 CDP 实时流式投射页面画面，并自动生成内置 `hando-browser` MCP 服务供各 Agent 直接操控网页；遇到登录鉴权、扫码或复杂交互排障时，点击「**人工接管**」即可直接在网页画布内键鼠操作，完成后「**交还给 Agent**」完整保留登录 Cookie 与 DOM 现场。
- **保活交互式 PTY 终端**：基于 `xterm.js` 与零原生编译 PTY 桥接，一键启动系统原生 Shell 或任意已安装 Agent 的交互式 TUI；面板收起或切换 Tab 期间终端持续保活，WebSocket 断开时按归属安全清理子进程。
- **双行号交互式单文件 Git Diff 代码审阅器**：自动追踪工作区已修改（`M`）、新增（`A`）、删除（`D`）、重命名（`R`）及未跟踪新文件（`?`），提供旧/新双列行号对照、逐文件增删行数统计、二进制文件识别与超大文件（128KB）安全截断。

### 8. 极客效率工具链
- **`⌘K` 全局命令面板**：全键盘秒级检索并切换任意历史会话、新建任务、发起跨 Agent 交接、开启分叉对比、切换工作台面板或调整主题与语言。
- **`⌘F` 会话内全文检索**：在当前对话的消息正文、折叠思考过程、工具调用摘要与交接包中实时高亮检索，支持 `Enter` / `Shift+Enter` 上下快速跳转。
- **`/` 快捷指令模板库**：输入框键入 `/` 即刻唤起内置双语工程模板（`/review`、`/arch`、`/bug`、`/test`、`/refactor`、`/summary`）与快捷动作菜单；支持可视化新增、编辑与删除**自定义 `/指令` 模板**（持久化保存于 `.hando/prompt-templates.json` 并通过 WebSocket 多端实时同步）。
- **一键导出 `.md` / `.json` 会话归档**：随时将完整会话（含任务元信息、已确认决策、避坑清单、最新步骤清单、折叠思考过程、工具轨迹及分叉对比胜出标记）导出为排版精美的 `.md` 文档（支持中/英双语）或结构化 `.json` 归档。
- **中/英双语与深/浅色主题**：一键切换简体中文 / English 界面文案，以及炭墨深色（Dark）与宣纸浅色（Light）高对比度视觉主题。

---

## 快速开始（两种源码启动方式）

### 环境要求

| 依赖项 | 版本要求 | 说明 |
| --- | --- | --- |
| **Node.js** | `>= 22.0.0` | 执行 `node -v` 检查版本 |
| **pnpm** | `>= 9.0.0` | 执行 `pnpm -v` 检查；可通过 `corepack enable` 启用 |
| **AI Agent CLI** | 至少安装 1 个 | 支持 `codex`、`claude`、`agy`、`dsh`、`opencode`（需已在本机完成登录配置） |
| **Git** | `>= 2.20` | 用于 Git 状态快照、单文件 Diff 审阅与独立 Worktree 分支隔离 |
| **Python 3**（可选） | `3.x` | 用于零编译原生 PTY 交互式终端（macOS / Linux 通常系统自带） |
| **Chrome / Chromium**（可选） | 近期版本 | 用于右侧工作台「共享浏览器」实时画面与内置 Browser MCP |

克隆仓库后进入项目根目录：

```bash
git clone <repository-url> hando
cd hando
```

### 方式一：开发热重载模式（前后端双端口联调）

适合本地二次开发、调试前端 UI 或修改守护进程代码：

```bash
pnpm install && pnpm dev
```

- 自动预构建 `@hando/protocol` 与 `@hando/adapters`，并同时拉起前后端热重载服务：
  - **Web 前端工作台**：`http://127.0.0.1:4311`（浏览器访问此地址）
  - **本地控制面守护进程（Daemon HTTP / WS）**：`http://127.0.0.1:4310`

### 方式二：单端口生产运行模式（构建后统一托管）

适合日常主力自用，资源占用更低，由守护进程在单一端口同时提供前端 SPA 静态资源与后端 API / WebSocket 服务：

```bash
pnpm install && pnpm start:prod
```

- 构建完成后直接访问：**`http://127.0.0.1:4310`**
- 如需启动完成后**自动打开系统默认浏览器**，可透传 `--open` 参数：

```bash
pnpm start:prod -- --open
```

### 可选环境变量

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HANDO_HOST` | `127.0.0.1` | 守护进程 HTTP / WebSocket 监听地址 |
| `HANDO_PORT` | `4310` | 守护进程监听端口（单端口生产模式下亦为网页访问端口） |
| `HANDO_WORKSPACE` | 当前启动工作区根目录 | 新建任务与目录选择器的默认起始路径 |
| `HANDO_WEB_DIST` | `packages/web/dist` | 单端口托管模式下自定义前端静态构建产物目录 |

### 常用工程命令

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 开发热重载模式启动（Web `4311` + Daemon `4310`） |
| `pnpm start:prod` | 全量构建并以单端口生产模式启动（统一访问 `4310`） |
| `pnpm start:prod -- --open` | 全量构建、单端口启动并自动在默认浏览器中打开工作台 |
| `pnpm build` | 按拓扑顺序完整编译 `protocol` → `adapters` → `web` → `daemon` |
| `pnpm typecheck` | 运行全仓库 TypeScript 严格类型检查 |
| `pnpm test` | 运行全仓库单元测试与端到端全链路集成测试套件 |

---

## 常用快捷键速查表

> macOS 下使用 `⌘`（Command），Windows / Linux 下对应使用 `Ctrl`。

| 快捷键 | 触发位置 | 功能说明 |
| --- | --- | --- |
| `⌘K` (`Ctrl+K`) | 全局任意位置 | 打开 / 关闭**全局命令面板**（快速跳转会话、新建任务、交接、分叉对比、切换设置） |
| `⌘F` (`Ctrl+F`) | 当前对话视图 | 打开**会话内全文检索栏**（跨消息、思考过程、工具调用与交接包高亮匹配） |
| `/` | 底部消息输入框 | 唤起 **`/` 快捷指令模板库与动作菜单**（`↑`/`↓` 切换条目，`Enter`/`Tab` 填入或触发） |
| `Enter` | 底部输入框 / 检索栏 | 空闲时**立即发送消息**；Agent 运行中**加入待发送队列**；检索栏中跳转下一处匹配 |
| `Shift+Enter` | 底部输入框 / 检索栏 | 消息输入框内**插入换行**；会话检索栏中跳转上一处匹配 |
| `⌘+Enter` (`Ctrl+Enter`) | 底部消息输入框（运行中） | **即时打断（Steer）**当前正在运行的 Agent 进程，并立即发送补充指令 |
| `Esc` | 全局弹窗 / 全屏工作台 | 关闭命令面板、`/` 模板菜单或会话检索栏；全屏工作台下退回侧边分栏视图 |
| `⌘V` (`Ctrl+V`) | 底部消息输入框 | 直接从剪贴板**粘贴截图 / 图片**作为多模态附件随消息发送 |

---

## 包目录结构说明

```text
hando/
├── packages/
│   ├── protocol/          # @hando/protocol — 跨端共享协议与强类型契约
│   │                      #   涵盖 Harness 描述符、会话与统一事件流、3 种交接包结构、Git Diff、快捷模板与 WS 消息协议
│   ├── adapters/          # @hando/adapters — 多 Agent Harness 适配器层
│   │                      #   封装 Codex CLI、Claude Code、Antigravity、DeepSeek Harness、OpenCode 的探测、模型/配额读取与启动计划
│   ├── daemon/            # @hando/daemon — 本地控制面守护进程
│   │                      #   提供 HTTP/WS API、单端口静态托管、Runner 队列/Steer、会话导入与按需监听、Git/Worktree、Browser CDP/MCP、PTY 终端与归档导出
│   └── web/               # @hando/web — React + Material Design 3 本地工作台前端
│                          #   包含三级会话树、流式对话画布、双栏分叉对比竞技场、共享浏览器舞台、终端、双行号 Diff 审阅器与命令面板
├── docs/                  # 架构与协议设计文档
│   ├── architecture.md    #   三平面解耦架构与单端口/开发双模式设计说明
│   ├── handoff-spec.md    #   跨 Agent 无损交接包结构、三种交接策略与 Worktree 同步规范
│   └── harness-adapters.md#   多 Harness 结构化流与 PTY 双层适配策略
└── .hando/                # 运行时自动生成的纯本地数据目录（已加入 .gitignore）
    ├── state.json         #   任务、事件时间线、分叉对比组与模型偏好持久化状态
    ├── prompt-templates.json # 用户自定义 / 快捷指令模板持久化文件
    ├── handoffs/          #   落盘的跨 Agent 交接包 Markdown 与 100% 完整清洗历史文件
    ├── attachments/       #   剪贴板粘贴与上传的本地多模态图片附件沙箱目录
    ├── worktrees/         #   各隔离任务与分叉对比分支对应的 Git Worktree 目录
    ├── browser-profile/   #   共享 Chromium 持久化用户目录（保留 Cookie 与登录态）
    └── browser-mcp.json   #   自动生成的内置 hando-browser MCP 接入配置
```

---

## 进阶设计文档

- [系统架构设计 (`docs/architecture.md`)](./docs/architecture.md)
- [跨 Agent 无损交接与分叉对比规范 (`docs/handoff-spec.md`)](./docs/handoff-spec.md)
- [多 Harness 适配器规范 (`docs/harness-adapters.md`)](./docs/harness-adapters.md)

---

## 常见问题

- **为什么左侧列表没有显示某个 Agent（如 `OpenCode` 或 `DeepSeek Harness`）？**
  Hando 默认只展示本机实际探测到已安装且位于 `PATH` 中的 Agent CLI。安装对应 CLI 后，点击左侧栏顶部的刷新图标（或在 `⌘K` 命令面板执行刷新探测）即可自动出现。
- **右侧「共享浏览器」启动提示未找到浏览器？**
  请确认本机已安装 Google Chrome 或 Chromium，且已执行 `pnpm install` 完成依赖安装。
- **在 Hando 中向一条外部导入的会话发送了新消息，为什么原先一直开着的终端窗口里没自动刷新？**
  正在运行的外部 CLI 进程将上下文缓存在自身内存中，不会热加载其他进程追加到磁盘的轮次；退出原终端进程并使用对应 CLI 的 `--resume` 重新打开该会话即可看到完整最新记录。

---

## License

[MIT](./LICENSE)
