import type { HandoffLocale } from "@hando/protocol";

export type Locale = HandoffLocale;

export interface CopyDict {
  subtitle: string;
  daemonOnline: string;
  daemonOffline: string;
  harnessesDetected: (installed: number, total: number) => string;
  guideBtn: string;
  themeDark: string;
  themeLight: string;
  tasksHeading: string;
  newTaskPlaceholder: string;
  addTaskBtn: string;
  harnessesHeading: string;
  refresh: string;
  scanning: string;
  installed: string;
  notInstalled: string;
  notInPath: (bins: string) => string;
  activeHarnessLabel: string;
  tabTimeline: string;
  tabHandoff: string;
  startHandoffBtn: string;
  emptyTaskTitle: string;
  composerModePrompt: string;
  composerModeDecision: string;
  composerModeDeadEnd: string;
  composerPlaceholderPrompt: string;
  composerPlaceholderDecision: string;
  composerPlaceholderDeadEnd: string;
  sendBtn: string;
  decisionsLabel: string;
  deadEndsLabel: string;
  handoffHeroTitle: string;
  handoffHeroDesc: string;
  fromLabel: string;
  toLabel: string;
  handoffNoteLabel: string;
  handoffNotePlaceholder: string;
  generateHandoffBtn: string;
  generating: string;
  packetReady: string;
  copyMarkdown: string;
  copiedToast: string;
  handoffDoneToast: (from: string, to: string) => string;
  taskCreatedToast: (title: string) => string;
  harnessRefreshedToast: (count: number) => string;
  takeoverHumanToast: string;
  takeoverAgentToast: string;
  decisionAddedToast: string;
  deadEndAddedToast: string;
  stageBrowser: string;
  stageDiff: string;
  stageLaunch: string;
  stagePreview: string;
  takeOverBtn: string;
  handBackBtn: string;
  controlHuman: string;
  controlAgent: (harness: string) => string;
  humanBannerTitle: string;
  humanBannerDesc: string;
  agentStageDesc: string;
  cdpEndpointLabel: string;
  sharedMcpLabel: string;
  sessionPersistenceLabel: string;
  sessionPersistenceValue: string;
  gitRefreshBtn: string;
  gitBranchLabel: string;
  gitHeadLabel: string;
  gitChangedFilesLabel: string;
  gitCleanTree: string;
  gitDiffPreviewLabel: string;
  launchHarnessLabel: string;
  launchTransportLabel: string;
  launchPromptLabel: string;
  launchPromptPlaceholder: string;
  launchCopyBtn: string;
  previewUrlPlaceholder: string;
  previewLoadBtn: string;
  previewHint: string;
  eventSystem: string;
  eventUser: string;
  eventHandoff: string;
  guideTitle: string;
  guideClose: string;
  guideSteps: Array<{ title: string; desc: string }>;
}

export const COPY: Record<Locale, CopyDict> = {
  zh: {
    subtitle: "本地多 Agent 协同与交接工作台",
    daemonOnline: "控制面在线",
    daemonOffline: "控制面离线",
    harnessesDetected: (installed, total) => `已探测 ${installed}/${total} 个 Harness`,
    guideBtn: "使用指南",
    themeDark: "炭墨深色",
    themeLight: "宣纸浅色",
    tasksHeading: "任务与工作区",
    newTaskPlaceholder: "输入新任务标题，回车创建…",
    addTaskBtn: "新建",
    harnessesHeading: "本机 Harness",
    refresh: "重新探测",
    scanning: "探测中…",
    installed: "已就绪",
    notInstalled: "未检测到",
    notInPath: (bins) => `未在 PATH 中找到（${bins}）`,
    activeHarnessLabel: "当前执行 Harness",
    tabTimeline: "对话与时间线",
    tabHandoff: "跨 Agent 交接台",
    startHandoffBtn: "交接给其他 Agent",
    emptyTaskTitle: "请选择或创建一个任务",
    composerModePrompt: "任务指令",
    composerModeDecision: "记录决策",
    composerModeDeadEnd: "记录避坑点",
    composerPlaceholderPrompt: "给当前 Agent 记录指令或进展说明（Enter 发送）…",
    composerPlaceholderDecision: "记录已敲定的方案/约束，交接时将自动带入交接包…",
    composerPlaceholderDeadEnd: "记录已试错并排除的路线，避免下一棒 Agent 重复踩坑…",
    sendBtn: "记录",
    decisionsLabel: "已确认决策",
    deadEndsLabel: "避坑清单",
    handoffHeroTitle: "无损跨 Agent 接力交接",
    handoffHeroDesc:
      "自动汇总当前任务决策、避坑记录、实时 Git 变更快照以及共享浏览器句柄，生成标准 handoff/v0.1 交接包并切换下一棒 Harness。",
    fromLabel: "当前来源",
    toLabel: "选择下一棒接收方",
    handoffNoteLabel: "给下一棒的交接指令（可选）",
    handoffNotePlaceholder: "例如：架构方案已定，请 Codex 接手补齐单元测试并修复边界条件",
    generateHandoffBtn: "生成交接包并完成切换",
    generating: "正在打包现场…",
    packetReady: "标准交接包已生成（可直接复制注入任意 Agent）",
    copyMarkdown: "复制 Markdown",
    copiedToast: "已复制到剪贴板",
    handoffDoneToast: (from, to) => `已完成交接：${from} → ${to}`,
    taskCreatedToast: (title) => `已新建任务「${title}」`,
    harnessRefreshedToast: (count) => `探测完成：本机可用 ${count} 个 Harness`,
    takeoverHumanToast: "已切换为人工接管模式，页面状态会完整保留",
    takeoverAgentToast: "已将共享浏览器交还给当前 Agent",
    decisionAddedToast: "已加入任务决策（交接时自动打包）",
    deadEndAddedToast: "已加入避坑清单（交接时自动打包）",
    stageBrowser: "实时浏览器",
    stageDiff: "代码 Diff",
    stageLaunch: "启动透视",
    stagePreview: "本地预览",
    takeOverBtn: "人工接管",
    handBackBtn: "交还给 Agent",
    controlHuman: "人工接管中",
    controlAgent: (harness) => `Agent 托管中 · ${harness}`,
    humanBannerTitle: "你已接管共享浏览器",
    humanBannerDesc:
      "现在可以亲自完成登录、验证码、MFA 或页面排障；点击「交还给 Agent」后，登录态与当前页面现场将完整保留给 Agent 继续执行。",
    agentStageDesc:
      "由 Hando 统一托管的持久化 Chromium 舞台（通过内置 Browser MCP 共享给所有 Harness）。切换 Agent 时无需重新登录或重新复现页面现场。",
    cdpEndpointLabel: "CDP 调试端点",
    sharedMcpLabel: "共享 MCP 服务",
    sessionPersistenceLabel: "跨 Agent 会话保持",
    sessionPersistenceValue: "已启用（切换 Harness 不断电）",
    gitRefreshBtn: "刷新快照",
    gitBranchLabel: "当前分支",
    gitHeadLabel: "最新提交",
    gitChangedFilesLabel: "未提交变更文件",
    gitCleanTree: "当前工作树干净，暂无未提交改动。",
    gitDiffPreviewLabel: "Diff 摘要预览",
    launchHarnessLabel: "目标 Harness",
    launchTransportLabel: "接入协议",
    launchPromptLabel: "测试指令",
    launchPromptPlaceholder: "输入一段指令，实时预览 Hando 生成的启动命令…",
    launchCopyBtn: "复制命令",
    previewUrlPlaceholder: "输入本地开发服务地址，如 http://127.0.0.1:3000",
    previewLoadBtn: "载入预览",
    previewHint: "支持直接内嵌查看本地运行的 Web 项目，配合左侧多 Agent 边改边看。",
    eventSystem: "系统",
    eventUser: "指令",
    eventHandoff: "跨 Agent 交接",
    guideTitle: "Hando 快速上手指南",
    guideClose: "知道了",
    guideSteps: [
      {
        title: "1. 查看本机已接入的 Harness",
        desc: "左侧「本机 Harness」会自动探测你电脑上已安装的 Codex、Claude Code、Antigravity (agy/duagy)、DeepSeek Harness (dsh) 和 OpenCode，并显示路径与支持协议（ACP / stream-json / PTY）。",
      },
      {
        title: "2. 按任务组织工作区并沉淀上下文",
        desc: "在左侧新建任务，在中间面板记录「任务指令」「已确认决策」和「避坑点」。这些结构化要点不会淹没在冗长聊天里，而是会成为后续交接的精华。",
      },
      {
        title: "3. 一键跨 Agent 交接（Handoff）",
        desc: "点击顶部「交接给其他 Agent」，选择下一棒接收方并补充一句交接说明。Hando 会自动读取当前仓库实时 Git 分支与变更快照，生成标准中文 handoff/v0.1 交接包并切换当前任务挂载的 Agent。",
      },
      {
        title: "4. 右侧共享舞台：随时人工接管浏览器 / 看 Diff / 查启动命令",
        desc: "右侧「实时浏览器」支持一键「人工接管 / 交还给 Agent」；切到「代码 Diff」可实时查看本地仓库改动；切到「启动透视」可预览每个 Harness 对应的精确命令行参数。",
      },
    ],
  },
  en: {
    subtitle: "Local Multi-Agent Harness Workbench",
    daemonOnline: "Daemon Online",
    daemonOffline: "Daemon Offline",
    harnessesDetected: (installed, total) => `${installed}/${total} Harnesses Ready`,
    guideBtn: "Quick Guide",
    themeDark: "Obsidian Dark",
    themeLight: "Paper Light",
    tasksHeading: "Tasks & Worktrees",
    newTaskPlaceholder: "New task title, press Enter…",
    addTaskBtn: "New",
    harnessesHeading: "Local Harnesses",
    refresh: "Rescan",
    scanning: "Scanning…",
    installed: "Ready",
    notInstalled: "Not found",
    notInPath: (bins) => `Not in PATH (${bins})`,
    activeHarnessLabel: "Active Harness",
    tabTimeline: "Session Timeline",
    tabHandoff: "Cross-Agent Handoff",
    startHandoffBtn: "Handoff to Agent",
    emptyTaskTitle: "Select or create a task",
    composerModePrompt: "Prompt",
    composerModeDecision: "Decision",
    composerModeDeadEnd: "Dead End",
    composerPlaceholderPrompt: "Log an instruction or progress note (Enter to send)…",
    composerPlaceholderDecision: "Record a settled constraint — auto-bundled on handoff…",
    composerPlaceholderDeadEnd: "Record a ruled-out path so the next agent avoids it…",
    sendBtn: "Add",
    decisionsLabel: "Confirmed Decisions",
    deadEndsLabel: "Dead Ends",
    handoffHeroTitle: "Lossless Cross-Agent Handoff",
    handoffHeroDesc:
      "Bundle confirmed decisions, dead ends, live git diff snapshots, and shared browser handles into a portable handoff/v0.1 packet.",
    fromLabel: "Source",
    toLabel: "Target Harness",
    handoffNoteLabel: "Instruction for Receiving Agent (optional)",
    handoffNotePlaceholder: "e.g. Architecture settled — please implement tests and edge cases",
    generateHandoffBtn: "Generate Packet & Switch",
    generating: "Compiling snapshot…",
    packetReady: "Portable handoff packet ready",
    copyMarkdown: "Copy Markdown",
    copiedToast: "Copied to clipboard",
    handoffDoneToast: (from, to) => `Handed off: ${from} → ${to}`,
    taskCreatedToast: (title) => `Created task "${title}"`,
    harnessRefreshedToast: (count) => `Scan complete: ${count} harnesses detected`,
    takeoverHumanToast: "Switched to Human Takeover — session state preserved",
    takeoverAgentToast: "Browser handed back to active agent",
    decisionAddedToast: "Added to task decisions",
    deadEndAddedToast: "Added to dead-end notes",
    stageBrowser: "Live Browser",
    stageDiff: "Git Diff",
    stageLaunch: "Launch Plan",
    stagePreview: "Preview",
    takeOverBtn: "Take Over",
    handBackBtn: "Hand Back",
    controlHuman: "HUMAN TAKEOVER",
    controlAgent: (harness) => `AGENT CONTROL · ${harness}`,
    humanBannerTitle: "You are in control of the shared browser",
    humanBannerDesc:
      "Complete login, MFA, or visual inspection directly. Click Hand Back to return the live authenticated session to the agent.",
    agentStageDesc:
      "Persistent Chromium managed by Hando and exposed via built-in Browser MCP. Switching harnesses preserves cookies and live page state.",
    cdpEndpointLabel: "CDP Endpoint",
    sharedMcpLabel: "Shared MCP",
    sessionPersistenceLabel: "Cross-Agent Persistence",
    sessionPersistenceValue: "Active (survives harness switch)",
    gitRefreshBtn: "Refresh",
    gitBranchLabel: "Branch",
    gitHeadLabel: "HEAD",
    gitChangedFilesLabel: "Changed Files",
    gitCleanTree: "Working tree is clean.",
    gitDiffPreviewLabel: "Diff Preview",
    launchHarnessLabel: "Harness",
    launchTransportLabel: "Transport",
    launchPromptLabel: "Sample Prompt",
    launchPromptPlaceholder: "Enter a prompt to preview the exact adapter command…",
    launchCopyBtn: "Copy Command",
    previewUrlPlaceholder: "Local dev server URL, e.g. http://127.0.0.1:3000",
    previewLoadBtn: "Load",
    previewHint: "Inspect your live local web app side-by-side while agents iterate.",
    eventSystem: "System",
    eventUser: "Prompt",
    eventHandoff: "Handoff",
    guideTitle: "Hando Quick Guide",
    guideClose: "Got it",
    guideSteps: [
      {
        title: "1. Auto-Detected Local Harnesses",
        desc: "Hando scans your PATH for Codex, Claude Code, Antigravity (agy/duagy), DeepSeek Harness (dsh), and OpenCode, displaying supported transports.",
      },
      {
        title: "2. Capture Structured Context per Task",
        desc: "Log prompts, confirmed decisions, and dead ends as you work so high-signal context is always ready.",
      },
      {
        title: "3. One-Click Cross-Agent Handoff",
        desc: "Compile decisions, live git diff snapshots, and shared browser handles into a portable handoff/v0.1 packet and switch the active harness.",
      },
      {
        title: "4. Shared Interactive Stage",
        desc: "Toggle Human Takeover on the shared browser, inspect live git diffs, preview adapter launch plans, or embed a local dev server.",
      },
    ],
  },
};
