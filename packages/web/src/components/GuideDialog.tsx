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
    title: "1. 统一纳管本机所有 Agent Harness（M1）",
    desc: "左侧栏自动探测你电脑上的 Codex、Claude Code、Antigravity (agy/duagy)、DeepSeek Harness (dsh) 和 OpenCode。在中间输入框发送指令，可直接流式驱动 Claude Code / Codex；对交互式 TUI 工具（如 duagy、dsh），切到右侧「交互终端」一键拉起原生 PTY 终端。",
  },
  {
    title: "2. 独立 Git Worktree 隔离",
    desc: "点击左上角「新建任务」并开启 Git Worktree 隔离，Hando 会在 .hando/worktrees/ 下自动切出独立分支，多 Agent 并行改代码互不污染。",
  },
  {
    title: "3. 一键跨 Agent 交接 & 分叉对比（M2）",
    desc: "随时在输入框切换「记录决策 / 记录避坑点」沉淀上下文；点右上角「跨 Agent 交接」即可自动结合实时 Git 快照与对话摘要生成中文 handoff/v0.1 交接包，并支持一键注入目标 Harness 立即接力执行。也可点「分叉对比」同时让两个 Agent 在各自 Worktree 并行解题。",
  },
  {
    title: "4. 共享托管浏览器 + 实时人工接管（M3）",
    desc: "在右侧「共享浏览器」点击启动，即可运行持久化 Chromium（自动暴露 Browser MCP 给 Agent）。遇到登录、验证码或页面排障时点「人工接管」，直接在画面里点击、滚动和输入；完成后点「交还给 Agent」，登录态与页面现场会原封不动留给当前及后续交接的 Agent。",
  },
];

const STEPS_EN = [
  {
    title: "1. Unified Multi-Harness Control (M1)",
    desc: "Auto-detects Codex, Claude Code, Antigravity (agy/duagy), DeepSeek Harness (dsh), and OpenCode. Run structured streaming prompts directly in the center chat or launch full interactive TUIs in the right-side PTY terminal.",
  },
  {
    title: "2. Isolated Git Worktrees",
    desc: "Enable Git Worktree isolation when creating tasks so concurrent agents never stomp on each other's working tree.",
  },
  {
    title: "3. Seamless Cross-Agent Handoff & Fork Compare (M2)",
    desc: "Click Handoff to compile decisions, dead ends, live git diffs, and shared browser handles into a portable handoff/v0.1 packet — optionally launching the receiving agent immediately. Or use Fork & Compare to run two harnesses side-by-side.",
  },
  {
    title: "4. Shared Chromium Stage with Live Human Takeover (M3)",
    desc: "Start the persistent Chromium stage (exposed via built-in Browser MCP). Click Take Over anytime to click, scroll, and type directly on the live stream, then Hand Back without losing session cookies.",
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
        <Stack spacing={1.5} sx={{ mt: 0.5 }}>
          {steps.map((step) => (
            <Paper key={step.title} variant="outlined" sx={{ p: 2, borderRadius: 3 }}>
              <Typography variant="subtitle2" color="primary" fontWeight={600} gutterBottom>
                {step.title}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.65 }}>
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
