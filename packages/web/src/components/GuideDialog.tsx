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
    title: "1. 统一纳管本机所有 Agent Harness",
    desc: "左侧栏自动探测本机的 Codex CLI、Claude Code、Antigravity、DeepSeek Harness 与 OpenCode，支持「一键导入」本机已有会话并查看各 Agent 实时剩余额度。在中间输入框发送指令即可直接流式对话、粘贴图片、查看实时思考与步骤进度。",
  },
  {
    title: "2. 独立 Git Worktree 隔离",
    desc: "点击左上角「新建」并开启独立 Git Worktree 分支隔离，Hando 会在 .hando/worktrees/ 下自动切出独立分支，多 Agent 并行改代码互不污染，删除会话时自动清理。",
  },
  {
    title: "3. 一键跨 Agent 交接 & 分叉对比",
    desc: "随时在输入框底部点击「+ 决策 / + 避坑」沉淀关键上下文；点右上角「跨 Agent 交接」可按需选择「原 Agent 深度总结」、「新 Agent 自主消化」或「快速快照」三种交接模式（支持 Fork 复制交接或完全转移），结合实时 Git 快照一键接力执行。也可点「分叉对比」让两个 Agent 并行解题。",
  },
  {
    title: "4. 共享托管浏览器 + 实时人工接管",
    desc: "在右侧「共享浏览器」点击启动，即可运行持久化 Chromium（自动暴露 Browser MCP 给 Agent）。遇到登录、验证码或页面排障时点「人工接管」，直接在画面里点击、滚动和输入；完成后点「交还给 Agent」，登录态与页面现场会原封不动留给当前及后续交接的 Agent。",
  },
];

const STEPS_EN = [
  {
    title: "1. Unified Multi-Harness Control",
    desc: "Auto-detects Codex CLI, Claude Code, Antigravity, DeepSeek Harness, and OpenCode, with one-click session import and live quota tracking. Stream responses, paste images, track live thinking & steps directly in chat, or expand the right-side PTY terminal and shared browser.",
  },
  {
    title: "2. Isolated Git Worktrees",
    desc: "Click New in the top-left sidebar and enable Git Worktree isolation so concurrent agents edit in dedicated .hando/worktrees/ branches without conflicts.",
  },
  {
    title: "3. Cross-Agent Handoff & Fork Compare",
    desc: "Use + Decision / + Dead End in the composer to capture key context. Click Handoff to choose between Source Agent Summary, Target Self-Digest, or Quick Snapshot (via Fork Copy or Full Transfer) with live Git diffs and shared browser handles. Or use Fork & Compare to run two agents side-by-side.",
  },
  {
    title: "4. Shared Chromium Stage with Live Human Takeover",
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
