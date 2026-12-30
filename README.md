# Hando

> **Local-First Multi-Agent Harness Workbench** — 本地优先的多 Agent 协同、无损上下文交接、分叉对比竞技与共享交互工作台（基于 Material Design 3，原生支持简体中文 / English 双语与深浅主题切换）。

![Node.js >= 22](https://img.shields.io/badge/Node.js-%3E%3D22.0.0-339933?logo=node.js&logoColor=white)
![pnpm >= 9](https://img.shields.io/badge/pnpm-%3E%3D9.0.0-F69220?logo=pnpm&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)
![Local First](https://img.shields.io/badge/Privacy-100%25%20Local--First-0F766E)
![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)

如今的 AI Coding Agent（`Codex CLI`、`Claude Code`、`Antigravity`、`DeepSeek Harness`、`OpenCode` 等）各自运行在孤立的终端进程中：多个终端来回切换割裂、跨 Agent 交接时上下文严重丢失、脏 Git 工作区难以并行隔离、需要登录态的浏览器验证与代码 Diff 审阅在纯命令行里体验极其受限。

**Hando** 将 **代码工作区（Git & Worktrees）**、**统一对话与决策记忆** 以及 **右侧四合一可扩展交互工作台（共享浏览器 · 保活终端 · 双行号 Git Diff · 代码浏览 Files）** 从具体的 **Agent Harness** 中彻底解耦。所有进程与数据 100% 运行并持久化在你的本机 `.hando/` 目录，不经过任何第三方云端中转。

---

## 架构与工作流全景

### 1. 系统分层架构

```mermaid
flowchart TB
  subgraph Web["Web Workbench (@hando/web · React 19 + MUI MD3)"]
    Left["左侧导航栏: 工作台总览入口 · 三级会话树与置顶 · 实时额度与 Token 面板"]
    Center["主画布: 流式时间线 · 零依赖 Mermaid SVG 交互图 · 92+ 子 Agent 透视抽屉 · 双栏分叉竞技场"]
    Right["右侧四合一工作台: 共享 Chromium 舞台 · 保活 PTY 终端 · 双模式 Git Diff · 代码浏览 & Markdown 预览"]
    Tools["极客工具链: ⌘K/⌘⇧F 跨会话全文搜索 · ⌘F 会话检索 · @file 引用 · 动态 / 模板 · ? 快捷键"]
  end

  subgraph Daemon["Local Control-Plane Daemon (@hando/daemon · HTTP + WebSocket)"]
    Runner["Harness Runner: 结构化流解析 · 并发队列 · ⌘+Enter 即时打断"]
    Handoff["Handoff Engine: 原 Agent 总结 · 新 Agent 消化全量历史 · 快速快照"]
    Sync["Session Importer · Subagent Inspector & Cross-Task Search: 按需监听与全文检索"]
    GitSvc["Git · Worktree & File Explorer: 独立分支隔离 · 未提交与历史提交 Diff · 工作区源码检索"]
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

### 1. 多 Agent 工作台总览、统一纳管与真实模型探测
- **工作台总览仪表盘（Workbench Overview）**：点击左上角 **`Hando`** 标志（或在 `⌘K` 中选择「工作台总览」），一屏总览本机已探测的 Agent 状态、实时剩余配额、运行中会话与活跃子 Agent 数量及最近工作区快捷入口。
- **自动本机探测与真实模型发现**：开箱自动识别本机已安装的 `Codex CLI`、`Claude Code`、`Antigravity`、`DeepSeek Harness`、`OpenCode`；直接解析各 CLI 本地配置文件与模型缓存加载真实模型列表，支持按 Agent 独立指定默认模型并持久化。

### 2. 本地 CLI 会话导入、置顶与 `92+` 跨 Harness 子 Agent 实时透视
- **三级会话树与会话置顶（Session Pinning）**：自动扫描本机 CLI 历史对话记录，在左侧按 `Agent → 工作区目录 → Session` 三级目录树聚合；支持**一键置顶关键会话**（在文件夹与 `⌘K` 列表优先置顶）、关键词过滤、双击内联重命名、单条删除与批量清理。
- **按需实时同步（Lazy Live Sync）**：点开任意导入或绑定原生会话 ID 的任务时自动挂载增量监听，外部终端最新消息、思考轨迹、工具调用与步骤清单实时同步；切换或关闭会话即刻释放句柄，后台闲置会话**零监听、零轮询**。
- **跨 Harness 子 Agent 实时追踪与透视抽屉（Live Subagent Inspector）**：自动识别并实时追踪主会话派生的 **`92+` 并行子 Agent**（原生支持 `Codex CLI` `spawn_agent`、`Antigravity` `invoke_subagent` 与 `Claude Code` `Task`/`Agent`）。只要任意子 Agent 仍在运行，左侧栏会话图标持续联动转圈；点击顶部子 Agent 徽章或底部协作面板即可展开**侧滑透视抽屉**：
  - 支持在海量（`92+`）子 Agent 场景下按状态（`全部 / 运行中 / 已完成 / 异常`）与关键词秒级筛选；
  - 支持按 **`[` / `]`**（或 `Alt+←` / `Alt+→`）全键盘丝滑切换上/下一个兄弟子 Agent；
  - 实时流式展示子 Agent 思考过程、工具轨迹、**精确执行耗时**，并支持一键**复制子 Agent 完整 `.md` 执行报告**。

### 3. 三种跨 Agent 无损交接模式与脏工作区同步
告别手工复制粘贴上下文，Hando 自动整合任务目标、已确认**决策（Decisions）**、已排除**避坑清单（Dead Ends）**、实时 Git Diff 摘要与共享浏览器现场，提供三种交接策略：
1. **原 Agent 无痕深度总结（`source_summary`）**：后台静默执行只读汇总子进程，由最了解上下文的原 Agent 提炼结构化交接文档，绝不污染原对话时间线；
2. **新 Agent 自主消化 100% 完整清洗历史（`target_digest`）**：自动剥离冗余工具输出噪音，**100% 无截断保留全部早期与近期对话轮次**，生成带头部轮次索引的清洗历史文件供新 Agent 自主精读接棒；
3. **0 Token 快速快照直传（`quick_snapshot`）**：零额外 Token 消耗、零等待耗时，秒级组装近期进展、决策避坑记录与 Git 工作区快照直接移交。
- **灵活流转与脏改动继承**：同时支持 **完全移交（Transfer）** 与 **Fork 复制交接（Fork）**；当勾选「创建独立 Git Worktree」时，Hando 会自动将当前未提交的**已修改文件、重命名文件与未跟踪新文件**完整同步至新 Worktree，并将交接包路径精准指向新分支目录。

### 4. 主画布双栏并排「分叉对比竞技场（Fork & Compare Arena）」
- **双 Agent 同台竞技**：可基于已有会话上下文（自动为左、右分支分别构建匹配各自 `Target Harness` 的专属交接包）或空白上下文，让两个 Agent 在各自独立的 Git Worktree 中并行解题。
- **双路广播追问、右侧舞台 A/B 分支秒切 & 一键采纳胜出者**：主画布原生双栏并排实时呈现两侧思考与工具轨迹，底部输入框支持**双路广播追问**同步向两侧补充约束；右侧舞台顶部提供 **`分支 A / 分支 B` 聚焦切换条**，随时并排对比任一分支的实时 Git Diff、源码文件或终端现场；确认结果后点击「**🏆 采纳此方案（Pick Winner）**」，直达胜出会话或自动清理败方临时 Worktree 与 `hando/*` 分支。

### 5. 运行中队列、`⌘+Enter` 即时打断、失败轮次一键重试与多模态输入
- **无阻塞连续交互**：Agent 运行过程中无需干等——按 `Enter` 将补充指令排入**待发送队列**（支持单条删除或「立即发送」插队）；按 `⌘+Enter`（`Ctrl+Enter`）**即时打断（Steer）**当前执行并立刻注入新指令。
- **失败 / 中断轮次一键重试（1-Click Turn Retry）**：遇到模型报错、配额超限或手动停止后，错误横幅右侧自动提供 **「复制报错（Copy Error）」** 与 **「重试本轮（Retry Turn）」** 快捷按钮，无需重新翻找复制上一轮提示词，一键即可原地重跑。
- **多模态贴图输入**：输入框支持 **`⌘V` / `Ctrl+V` 剪贴板直接粘贴截图、拖拽图片与点击上传**，服务端内置严格的附件目录沙箱、防符号链接逃逸与 `nosniff` 安全头校验。

### 6. 各 Agent 实时剩余额度与本地 Token 用量面板
- **配额与消耗透明化**：统一展示各已安装 Agent 的实时剩余配额百分比（如 5 小时滚动窗口、每日/每周额度及重置时间）与本地 Token 用量指标（今日调用量、近 7 日累计、输出与缓存命中明细）。每轮对话结束后自动静默刷新，也可随时手动一键刷新。

### 7. 右侧四合一可扩展工作台（浏览器 · 终端 · 双模式 Git Diff · 代码浏览 Files）
右侧工作台默认按需折叠，支持**侧边标准栏 / 宽屏 / 全屏（`Esc` 退出）**，并内置面板级 `PanelErrorBoundary` 异常隔离保护（单面板渲染异常可一键「重新加载面板」，绝不影响主会话）：
- **持久化共享 Chromium 浏览器**：通过 CDP 实时流式投射页面画面，并自动生成内置 `hando-browser` MCP 服务供各 Agent 直接操控网页；遇到登录鉴权、扫码或复杂交互排障时，点击「**人工接管**」即可直接在网页画布内键鼠操作，完成后「**交还给 Agent**」完整保留登录 Cookie 与 DOM 现场。
- **保活交互式 PTY 终端**：基于 `xterm.js` 与零原生编译 PTY 桥接，一键启动系统原生 Shell 或任意已安装 Agent 的交互式 TUI；面板收起或切换 Tab 期间终端持续保活，WebSocket 断开时按归属安全清理子进程。
- **`代码变更`（`Diff`）双模式代码审阅台（`未提交变更` ↔ `最近提交` · 支持 `⌘F` Diff 查找与导出 `.diff`）**：既可实时追踪当前工作区未提交的修改（`M`）、新增（`A`）、删除（`D`）、重命名（`R`）及未跟踪新文件（`?`），也可在 Agent 完成 `git commit` 后无缝切换至 **`最近提交`** 审阅最近 20 条 Git 提交记录与单文件双行号 Diff（支持变更文件快速筛选、**面板内 `⌘F` 差异全文查找并自动展开命中的折叠 Hunk**、Hunk 折叠、复制 Diff、**一键导出 `.diff` 补丁文件**以及**一键「请 Agent 审查此提交」**）；在对话回复中**点击任意反引号提交哈希胶囊（如 `` `302e658` ``）**即可直接展开 `代码变更 · 最近提交` 并定位到该次提交的 Diff！
- **`代码浏览`（`Files`）、文件内 `⌘F` 代码查找、Markdown `预览 ↔ 源码` 双模式与对话内 `file:line` 胶囊直达**：内置工作区文件模糊检索（支持输入 `:行号` 或 `文件:行号` 直达）、**打开文件内 `O(N)` 极速全文查找（在代码浏览区按 `⌘F` 或点击放大镜即可高亮当前文件全部命中并 `Enter` / `Shift+Enter` 上下跳转，零干扰万行级虚拟滚动）**与带行号源码阅读器；打开 `.md` / `.mdx` 文档时原生支持 **`预览 ↔ 源码`（`Preview ↔ Source`）一键切换**（无行号打开默认进入排版预览，输入 `:行号`、触发文件内查找或带 `#L10-L25` 跳转时自动切回高亮源码行）；在对话或 Markdown 预览中**点击任意反引号 `` `path/to/file.ts:120` ``、`file:///...#L10-L25` 文件胶囊或相对文档链接**即可精准打开并滚动高亮目标行；点击行号列单行或 **`Shift+Click` 选择连续行区间**，即可一键将 `` `path/to/file.ts#L10-L25` `` 引用填入对话输入框。

### 8. 极客效率工具链
- **内置零依赖 Mermaid 流程图与时序图 `<svg>` 交互式预览器（支持全屏 Lightbox 与 `.svg` 导出）**：对话流与 `代码浏览` Markdown 预览模式原生内置确定性 `<svg>` 图表引擎，零第三方运行时依赖即可渲染 `flowchart`（支持子图嵌套、多形状节点与跨层级跳线自动绕障弧线）和 `sequenceDiagram`（支持参与者、自调用与 `Note` 注解），支持 **全屏沉浸检视（双击图表或点击全屏按钮，支持 50%–250% 缩放）、一键导出独立 `.svg` 矢量图**、`图表预览 ↔ 源码` 切换与一键复制源码。
- **`⌘K` / `⌘⇧F` 全局命令与跨会话全文搜索**：除秒级切换会话、置顶与执行工作台动作外，输入 2 个以上字符即刻**跨所有历史会话全文检索**用户消息、助手回复、思考轨迹、工具调用、决策/避坑、交接包与子 Agent（展示 `对话` / `思考` / `工具` / `决策` / `避坑` / `交接` / `子 Agent` / `报错` 命中标签与高亮摘要）：命中子 Agent 一键直达 `SubagentInspectorDrawer`，命中对话自动跳转并展开对应折叠轨迹！
- **`⌘F` 会话内全文检索（自动展开折叠轨迹）**：在当前对话的消息正文、折叠思考过程、工具调用摘要、步骤清单与交接包中实时高亮检索，自动展开命中的折叠思考/工具块，支持 `Enter` / `Shift+Enter` 上下跳转。
- **`@file` 工作区文件模糊引用**：在底部输入框任意位置键入 `@`（如 `@App.tsx`）即刻弹出工作区文件模糊选择器，回车即可插入标准反引号路径引用。
- **支持动态变量的 `/` 快捷指令模板库**：输入框键入 `/` 唤起内置双语工程模板（`/review`、`/arch`、`/bug`、`/test`、`/refactor`、`/summary`）或自定义 `/指令` 模板（持久化于 `.hando/prompt-templates.json`），原生支持 **`{{branch}}`、`{{workspace}}`、`{{changed_files}}`** 实时工作区上下文变量自动插值。
- **一键导出 `.md` / `.json` 会话归档**：随时将完整会话（含元信息、决策/避坑清单、折叠 `<details>` 思考与工具轨迹及完整对话）导出为 `.md` 文档或结构化 `.json` 归档。
- **`?` 键盘快捷键速查面板 & 双语深浅主题**：在非输入焦点处按 `?` 随时唤起全量快捷键面板；一键切换简体中文 / English 双语（英文模式下零中文系统前缀残留）与深浅视觉主题。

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
| `⌘K` (`Ctrl+K`) | 全局任意位置 | 打开 / 关闭**全局命令与跨会话全文检索面板**（跳转会话、搜索全文内容、交接、分叉对比、切换设置） |
| `⌘⇧F` (`Ctrl+Shift+F`) | 全局任意位置 | 一键唤起命令面板并聚焦**跨会话全文搜索**（跨所有历史会话消息、思考、工具与子 Agent） |
| `⌘F` (`Ctrl+F`) | 当前对话 / 代码浏览 / Diff | 在**当前对话、打开源码或代码变更 Diff** 内查找（自动展开命中的折叠思考/工具轨迹与 Hunk） |
| `@file` | 底部消息输入框 | 模糊搜索并插入当前工作区文件路径引用 |
| `/` | 底部消息输入框 | 唤起 **`/` 快捷指令模板库**（支持 `{{branch}}`、`{{workspace}}`、`{{changed_files}}` 动态变量插值） |
| `Enter` | 底部输入框 / 检索栏 | 空闲时**立即发送消息**；Agent 运行中**加入待发送队列**；检索栏中跳转下一处匹配 |
| `Shift+Enter` | 底部输入框 / 检索栏 | 消息输入框内**插入换行**；会话检索栏中跳转上一处匹配 |
| `⌘+Enter` (`Ctrl+Enter`) | 底部消息输入框（运行中） | **即时打断（Steer）**当前正在运行的 Agent 进程，并立即发送补充指令 |
| `[` / `]` | 子 Agent 透视抽屉 | 在子 Agent 实时工作透视抽屉中循环切换上 / 下一个兄弟子 Agent |
| `Shift+Click` | 右侧 `Files` 代码浏览 | 在行号列选择连续代码行区间并一键引用到对话输入框 |
| `Esc` | 全局弹窗 / 全屏工作台 | 关闭当前弹窗/抽屉/菜单；全屏右侧舞台下退回侧边分栏视图 |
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
├── docs/                  # 使用指南、架构与协议设计文档
│   ├── USER_GUIDE.md      #   完整功能使用全指南（子 Agent 透视、跨会话检索、@file、Files 代码浏览与快捷键）
│   ├── architecture.md    #   三平面解耦架构与单端口/开发双模式设计说明
│   ├── handoff-spec.md    #   跨 Agent 无损交接包结构、三种交接策略与 Worktree 同步规范
│   └── harness-adapters.md#   多 Harness 结构化流、子 Agent 发现与 PTY 双层适配策略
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

## 进阶使用与设计文档

- [完整功能与快捷键使用指南 (`docs/USER_GUIDE.md`)](./docs/USER_GUIDE.md)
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
