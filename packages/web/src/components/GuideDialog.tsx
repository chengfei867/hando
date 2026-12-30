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

import KeyboardRoundedIcon from "@mui/icons-material/KeyboardRounded";

interface GuideDialogProps {
  open: boolean;
  onClose: () => void;
  onOpenShortcuts?: () => void;
  isZh: boolean;
}

const STEPS_ZH = [
  {
    title: "1. 多 Harness 流式协同与外部 CLI 实时同步",
    desc: "自动探测本机 Codex CLI、Claude Code、Antigravity、DeepSeek Harness 与 OpenCode，支持流式对话、粘贴截图、折叠思考与工具轨迹、步骤进度条及实时剩余额度监控；支持「一键导入」本机历史会话，并在打开会话时按需实时同步外部 CLI 最新进展。",
  },
  {
    title: "2. 三种跨 Agent 无损上下文交接模式",
    desc: "随时在输入框底部用「+ 决策 / + 避坑」沉淀关键上下文；点右上角「跨 Agent 交接」可按需选择「原 Agent 深度总结」、「新 Agent 读取清洗历史自主消化」或「快速快照」三种策略（支持 Fork 复制交接或完全转移），自动打包实时 Git 现场一键接力。",
  },
  {
    title: "3. 主画布双栏「分叉对比竞技场」与胜出采纳",
    desc: "开启独立 Git Worktree 分支隔离，让两个 Agent 在主画布左右并排同台解题；支持底部双路广播追问开启多轮同台比拼，完成后一键「🏆 采纳此方案」（直达胜出会话深耕，或自动清理另一分支的临时 Worktree）。",
  },
  {
    title: "4. 交互式单文件 Git Diff 审阅与共享托管浏览器",
    desc: "右侧舞台提供按文件切换的双行号 Git Diff 代码审阅台（支持 Hunk 折叠、复制单文件 Diff、一键引用填入输入框让 Agent 审查/修改），以及内置 Browser MCP 的持久化 Chromium 舞台（随时人工接管登录与调试再无损交还）与宽屏交互终端。",
  },
  {
    title: "5. 高效快捷键与指令模板",
    desc: "按 ⌘K 唤起全局命令面板秒跳会话或分叉竞技场；按 ⌘F 在对话内全文检索，并支持一键导出结构化 .md 对话记录；在输入框键入 / 唤起或自定义快捷指令模板；Agent 运行时按 Enter 加入待发队列，按 ⌘+Enter 即时打断并发送补充指令。",
  },
];

const STEPS_EN = [
  {
    title: "1. Multi-Harness Streaming & Live External CLI Sync",
    desc: "Auto-detects Codex CLI, Claude Code, Antigravity, DeepSeek Harness, and OpenCode with live quota tracking. Stream replies, paste images, inspect collapsible thinking/tool traces & step checklists, and one-click import local sessions with on-demand live CLI transcript sync.",
  },
  {
    title: "2. Three Lossless Cross-Agent Handoff Modes",
    desc: "Capture key context anytime via + Decision / + Dead End. Click Handoff to choose Source Agent Deep Summary, Target Agent Self-Digest (full cleaned history), or Quick Snapshot — via Fork Copy or Full Transfer — bundled with live Git state and shared runtime handles.",
  },
  {
    title: "3. Side-by-Side Fork Arena & Winner Adoption",
    desc: "Isolate branches in dedicated Git Worktrees and compare two agents side-by-side on the main canvas. Use the bottom Broadcast Composer for multi-round showdowns, then click 🏆 Pick Winner to jump into the winning session or clean up the other branch's temporary worktree.",
  },
  {
    title: "4. Interactive Single-File Git Diff & Shared Browser Stage",
    desc: "Inspect per-file dual-line-number Git diffs with collapsible hunks, one-click diff copy, and direct Agent review prompts. Launch the persistent Chromium stage (with built-in Browser MCP & instant human takeover) or a wide interactive PTY terminal anytime.",
  },
  {
    title: "5. Keyboard-First Shortcuts & Slash Templates",
    desc: "Press ⌘K for the Command Palette (jump to sessions or Fork Arenas), ⌘F for in-session search plus structured .md export, type / for built-in or custom prompt templates, Enter to queue follow-ups while running, and ⌘+Enter to interrupt & send immediately.",
  },
];

export function GuideDialog({ open, onClose, onOpenShortcuts, isZh }: GuideDialogProps) {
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
      <DialogActions sx={{ px: 3, pb: 2.5, justifyContent: "space-between" }}>
        {onOpenShortcuts ? (
          <Button
            size="small"
            variant="outlined"
            startIcon={<KeyboardRoundedIcon sx={{ fontSize: "16px !important" }} />}
            onClick={() => {
              onClose();
              onOpenShortcuts();
            }}
            sx={{ borderRadius: "999px", px: 1.75 }}
          >
            {isZh ? "键盘快捷键一览 (?)" : "Keyboard Shortcuts (?)"}
          </Button>
        ) : (
          <span />
        )}
        <Button variant="contained" onClick={onClose}>
          {isZh ? "开始使用" : "Got it"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
