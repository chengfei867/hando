# Hando

> 本地优先的多 Agent Harness 协同与交接工作台（基于 Material Design 3，默认简体中文，支持中英切换）。

如今的 AI Coding Agent（`Claude Code`、`Codex CLI`、`Antigravity`、`DeepSeek Harness`、`OpenCode` 等）各自运行在孤立终端里：来回切换繁琐、跨 Agent 交接上下文困难、纯控制台操作浏览器等可视化任务体验很差。

**Hando** 将 **工作区、对话历史与共享浏览器舞台** 从具体的 **Agent Harness** 中解耦，让你在一个清爽的本地网页工作台中统一管理所有本机 Agent。

---

## 核心特性

- **多 Harness 统一纳管与真实探测**
  - 自动探测本机已安装的 `Codex CLI`、`Claude Code`、`Antigravity`、`DeepSeek Harness`、`OpenCode`（自动隐藏未安装项）。
  - 真实读取各 CLI 本地配置与缓存，支持动态选择模型型号，以及实时查看各 Agent 剩余额度 / Token 用量并一键刷新。
- **沉浸式流式对话体验**
  - 支持 `Claude Code`、`Codex CLI`、`Antigravity` 原生结构化流式输出（`stream-json` / `--json`），思考过程与工具调用统一聚合折叠，执行中实时展开、结束后自动收纳。
  - 自动解析并实时展示任务进度清单（Steps，兼容 `update_steps`、`TodoWrite`、`update_plan`）。
  - 输入框支持 **`Cmd+V` 粘贴截图 / 拖拽图片 / 点击上传**，并支持**运行中继续发消息**（`Enter` 加入待发送队列自动顺延执行，`⌘+Enter` 立即打断并补充指令）。
- **本地历史会话一键导入与按需实时同步**
  - 左侧按 `Agent → 工作区目录 → Session` 三级目录归档，支持搜索、内联双击改标题、单条删除、批量多选清理与目录一键清空。
  - 打开导入的外部 CLI 会话时自动**按需实时监听**对应记录文件，在终端里的对话进展会动态同步到 Hando；未点开的会话零监听、零轮询。
- **跨 Agent 无损交接与分叉对比**
  - 自动汇总对话进展、已沉淀的决策与避坑清单、实时 Git 快照与共享浏览器现场，生成中文 `handoff/v0.1` 交接包（落盘于 `.hando/handoffs/`）。
  - 支持 **Fork 复制交接**（保留原会话并复制到目标 Agent）与 **完全交接转移**，并支持 **Fork & Compare** 在独立 Git Worktree 中让双 Agent 并行解题对比。
- **共享浏览器舞台与交互终端**
  - 右侧面板默认收起、按需展开（支持标准 / 宽屏 / 全屏），集成持久化 **Chromium 共享浏览器**（CDP 实时画面 + 一键人工接管登录/验证码 + 自动注入 `hando-browser` MCP）、**原生 PTY 交互终端**（`xterm.js`）以及 **Git 代码变更视图**。

---

## 从源码启动

> 当前为源码运行模式（暂未发布 npm 包），所有数据均保存在本地 `.hando/` 目录，不经过任何第三方服务器。

### 1. 环境要求

| 依赖 | 最低版本 | 说明 |
| --- | --- | --- |
| **Node.js** | `>= 22.0.0` | 执行 `node -v` 检查版本 |
| **pnpm** | `>= 9.0.0` | 执行 `pnpm -v` 检查；若未安装可运行 `corepack enable` 或 `npm install -g pnpm` |
| **AI Agent CLI** | 至少安装 1 个 | 如 `claude`、`codex`、`agy` 等，且已在本机终端完成登录与基本配置 |
| **Python 3**（可选） | `3.x` | 用于原生 PTY 交互终端（macOS / Linux 通常系统自带） |
| **Chrome / Chromium**（可选） | 任意近期版本 | 用于启动右侧「共享浏览器」舞台 |

### 2. 克隆仓库并安装依赖

```bash
git clone https://github.com/chengfei867/hando.git
cd hando
pnpm install
```

### 3. 编译工作区包并启动

```bash
# 首次克隆建议先完整编译一次内部 workspace 包（protocol / adapters / daemon / web）
pnpm build

# 启动本地控制面 Daemon (4310) 与 Web 前端 (4311)
pnpm dev
```

启动成功后，终端会输出类似日志：

```text
[hando-daemon] listening on http://127.0.0.1:4310
[hando-daemon] workspace root: /path/to/hando
  ➜  Local:   http://127.0.0.1:4311/
```

在浏览器打开 **`http://127.0.0.1:4311`** 即可开始使用。

### 4. 可选环境变量

如需自定义监听端口、地址或默认工作区路径，可在启动前传入环境变量：

```bash
# 示例：修改控制面端口或默认工作区目录
HANDO_PORT=4310 HANDO_WORKSPACE=/path/to/your/project pnpm dev
```

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HANDO_HOST` | `127.0.0.1` | 后端 Daemon 监听地址 |
| `HANDO_PORT` | `4310` | 后端 Daemon 监听端口（前端 Vite 开发代理默认转发至 `4310`） |
| `HANDO_WORKSPACE` | 当前仓库根目录 | 新建任务与目录选择器的默认工作区 |

### 5. 常用开发命令

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 自动预构建内部依赖并同时启动后端 Daemon（`4310`）与前端 Web（`4311`） |
| `pnpm build` | 按依赖顺序编译全部 4 个包（`protocol` → `adapters` → `web` → `daemon`） |
| `pnpm typecheck` | 运行全仓库 TypeScript 类型检查 |
| `pnpm test` | 运行 `protocol`、`adapters`、`daemon` 单元测试 |
| `pnpm --filter @hando/daemon dev:watch` | 以文件监听热重载模式单独启动后端（适合调试后端代码） |

---

## 基础用法

1. **导入已有会话或新建任务**
   - 点击左上角「**一键导入**」，自动扫描本机 `Codex CLI`、`Claude Code`、`Antigravity` 的历史记录并按工作区归档；点开某条导入会话后，顶栏会显示「**实时同步**」，实时跟随该会话在 CLI 中的最新进展。
   - 或点击「**新建**」，弹窗选择本地项目目录与目标 Harness，可勾选「创建独立 Git Worktree 隔离分支」避免多 Agent 修改同一仓库冲突。
2. **对话、贴图与运行中追问**
   - 直接在底部输入框发指令，可按 `Cmd+V` 粘贴截图或拖拽图片随消息发送。
   - Agent 执行过程中仍可继续输入补充说明：按 `Enter` 加入「待发送队列」（当前轮结束后自动发送），按 `⌘+Enter` 或点「立即发送」打断当前执行并立即处理补充指令。
   - 切换 `+ 决策` / `+ 避坑` 可随时沉淀结构化上下文，跨 Agent 交接时会自动打包。
3. **跨 Agent 交接与分叉对比**
   - 点击顶栏「**跨 Agent 交接**」，选择目标 Agent 与交接模式（**Fork 复制** / **完全转移**），确认或编辑交接包后可一键让目标 Agent 直接接棒执行。
   - 点击顶栏分叉图标「**分叉对比**」，可选基于某个已有会话或空白上下文，让两个 Agent 在各自 Worktree 中并行尝试。
4. **共享浏览器与交互终端**
   - 点击顶栏「**浏览器 / 终端**」展开右侧舞台：在「共享浏览器」启动持久化 Chromium，遇登录或验证码时点「人工接管」直接在网页画布里操作，完成后点「交还给 Agent」即可保留登录态。
   - 切换到「交互终端」可一键拉起原生 Shell 或任意已安装 Harness 的完整交互式 TUI。

---

## 项目结构

```text
hando/
├── packages/
│   ├── protocol/   # 统一协议类型定义（Harness、Session、Event、Handoff、WebSocket）
│   ├── adapters/   # 各 Agent Harness 适配器（CLI 探测、模型/额度探测、启动计划）
│   ├── daemon/     # 本地控制面服务（HTTP/WS API、Runner、队列、会话导入监听、PTY、Browser CDP/MCP）
│   └── web/        # React + MUI (MD3) 前端工作台
└── .hando/         # 运行时自动生成的本地持久化目录（状态、交接包、图片附件、浏览器配置，已 gitignore）
```

---

## 常见问题

- **首次运行 `pnpm dev` 提示找不到 `@hando/protocol` 或 `@hando/adapters`？**
  请确认已执行 `pnpm install && pnpm build`（`pnpm dev` 已内置 `predev` 自动预构建核心包；若切换分支或更新依赖，重跑一次 `pnpm build` 即可）。
- **左侧没有显示某个 Agent（例如 `OpenCode` 或 `DeepSeek Harness`）？**
  Hando 默认仅展示本机实际探测到已安装的 Harness。安装对应 CLI 并确保其在 `PATH` 中后，点击左侧目录栏的刷新按钮重新探测即可。
- **右侧「共享浏览器」启动失败？**
  请确认本机已安装 Google Chrome 或 Chromium，且 `playwright-core` 依赖已通过 `pnpm install` 安装完整。
- **为什么在 Hando 里对一条外部导入的会话发了消息，原来已经开着的 CLI 终端里看不到？**
  正在运行的 CLI 进程把会话状态缓存在各自内存中，不会自动热加载另一个进程写入磁盘的轮次；如需回到终端继续，在该终端退出后使用对应 CLI 的 `--resume <会话ID>` 重新进入即可同步最新上下文。

---

## License

[MIT](./LICENSE)
