import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Paper,
  Stack,
  Typography,
} from "@mui/material";

interface GuideDialogProps {
  open: boolean;
  onClose: () => void;
  isZh: boolean;
}

const STEPS_ZH = [
  {
    title: "1. 工作台总览、多 Harness 协同与外部 CLI 实时同步",
    desc: "点击左上角 Hando 标志随时进入「工作台总览」仪表盘，一屏总览本机已探测的 Codex CLI、Claude Code、Antigravity、DeepSeek Harness 与 OpenCode 状态、实时剩余配额与活跃会话。支持会话置顶（Pin）、粘贴截图、失败/中断轮次「一键重试 & 复制报错」，以及「一键导入」本机历史会话并按需实时同步外部 CLI 最新进展。",
  },
  {
    title: "2. 跨 Harness 当前轮次子 Agent 实时透视",
    desc: "当本轮对话派生并行子 Agent（Codex spawn_agent、Antigravity invoke_subagent、Claude Code Task/Agent）时，对话框上方自动浮现当前轮次子 Agent 进度栏（新一轮对话自动清空历史旧子任务，保持界面清爽）。点击即可打开侧滑透视抽屉查看实时轨迹与耗时。",
  },
  {
    title: "3. 三种跨 Agent 无损交接模式与双栏分叉对比竞技场",
    desc: "随时用「+ 决策 / + 避坑」沉淀关键上下文；发起「跨 Agent 交接」可任选「原 Agent 深度总结」、「新 Agent 自主消化 100% 清洗历史」或「0 Token 快速快照」一键接力。开启「分叉对比竞技场」让双 Agent 在独立 Git Worktree 并排同台解题，支持双路广播追问、右侧舞台 A/B 分支 Diff 一键切换及「🏆 采纳胜出方案」。",
  },
  {
    title: "4. 四合一可扩展右侧舞台（浏览器 · 终端 · 双模式 Git Diff · 代码浏览）",
    desc: "右侧舞台提供：① 内置 Browser MCP 与随时人工接管登录的持久化共享 Chromium；② 保活宽屏 PTY 交互终端；③「代码变更 (Diff)」双模式审阅台（「未提交变更」↔「最近提交」近 20 条 Git 提交与单文件双行号 Diff，支持 Hunk 折叠、一键「请 Agent 审查此提交」，点击对话内反引号提交哈希如 `302e658` 直接定位该提交）；④「代码浏览 (Files)」，支持打开文件内 ⌘F 代码查找、Markdown 文件「预览 ↔ 源码」一键切换（对话与 Markdown 文档均内置支持全屏 Lightbox 与一键导出 .svg 的零依赖 Mermaid 流程图与时序图预览）、点击 `path/to/file.ts:120` 胶囊直达目标行，以及 Shift+Click 选行一键引用。",
  },
  {
    title: "5. 跨会话全文搜索、对话框模型秒切、@file 与动态 / 模板",
    desc: "在底部对话框可直接查看并一键切换当前模型；按 ⌘K 或 ⌘⇧F 跨所有会话全文检索消息、思考过程、工具调用与交接包；按 ⌘F 在当前会话、代码浏览或 Diff 内查找；输入 @file 模糊引用工作区文件，输入 / 唤起支持 {{branch}}、{{workspace}}、{{changed_files}} 动态变量的指令模板，并支持导出 .md / .json 归档。",
  },
];

const STEPS_EN = [
  {
    title: "1. Workbench Overview, Multi-Harness Streaming & Turn Retry",
    desc: "Click the top-left Hando logo anytime to open the Workbench Overview dashboard showing detected harnesses (Codex CLI, Claude Code, Antigravity, DeepSeek Harness, OpenCode), live remaining quotas, and active sessions. Pin key sessions, paste images, 1-click Retry Turn or Copy Error on failed/interrupted turns, and import local CLI transcripts with on-demand live sync.",
  },
  {
    title: "2. Current-Turn Subagent Live Tracking & Inspector Drawer",
    desc: "Whenever the current turn spawns parallel subagents across Codex, Antigravity, or Claude Code, a live progress bar appears right above the composer (automatically clearing previous turns' finished subagents so your workspace stays clean). Click any subagent to inspect its live trace and duration.",
  },
  {
    title: "3. Three Lossless Handoff Modes & Side-by-Side Fork Arena",
    desc: "Record + Decision / + Dead End notes anytime, then hand off via Source Agent Deep Summary, Target Agent Self-Digest (100% cleaned turn history), or 0-Token Quick Snapshot. Launch the Fork Arena to pit two agents side-by-side in isolated Git Worktrees with broadcast follow-ups, A/B Stage Diff switching, and 1-click 🏆 Pick Winner adoption.",
  },
  {
    title: "4. 4-Tab Right Stage: Browser, PTY Terminal, 2-Mode Git Diff & Files",
    desc: "Expand the Right Stage for: (1) Persistent Chromium with built-in Browser MCP & instant human takeover; (2) Keep-alive wide PTY terminal; (3) 2-mode Git Diff workbench (Working Tree ↔ Recent Commits for the last 20 commits & per-file dual-line diffs, 1-click \"Ask Agent to Review Commit\", or click any backticked commit hash like `302e658` in chat to inspect that commit); and (4) Files Code & Markdown Viewer — use ⌘F in-file search, toggle Markdown files between Preview ↔ Source (with built-in zero-dependency <svg> Mermaid Flowchart & Sequence Diagram previews featuring Fullscreen Lightbox & 1-click .svg export), click `path/to/file.ts:120` pills to jump to lines, or Shift+Click line numbers to cite code ranges.",
  },
  {
    title: "5. Composer Model Picker, Global Search (⌘K / ⌘⇧F), @file & / Templates",
    desc: "Switch models directly inside the composer toolbar. Press ⌘K or ⌘⇧F to search full-text across all sessions, or ⌘F to search inside the active conversation, open file, or diff. Type @file to cite workspace files, / for prompt templates with live {{branch}}, {{workspace}}, and {{changed_files}} variables, and export .md / .json archives.",
  },
];

export function GuideDialog({ open, onClose, isZh }: GuideDialogProps) {
  const steps = isZh ? STEPS_ZH : STEPS_EN;

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle sx={{ fontWeight: 600 }}>
        {isZh ? "Hando 使用指南" : "Hando Quick Guide"}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={1.35} sx={{ mt: 0.5 }}>
          {steps.map((step) => (
            <Paper key={step.title} variant="outlined" sx={{ p: 1.85, borderRadius: 3 }}>
              <Typography variant="subtitle2" color="primary" fontWeight={600} gutterBottom>
                {step.title}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.62 }}>
                {step.desc}
              </Typography>
            </Paper>
          ))}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button variant="contained" onClick={onClose}>
          {isZh ? "开始使用" : "Got it"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
