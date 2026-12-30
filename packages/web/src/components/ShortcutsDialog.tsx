import { memo, useEffect, useRef } from "react";
import {
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import KeyboardRoundedIcon from "@mui/icons-material/KeyboardRounded";
import { isMacPlatform } from "../utils/keyboardHelpers.js";

interface ShortcutsDialogProps {
  open: boolean;
  onClose: () => void;
  isZh: boolean;
}

interface ShortcutRowItem {
  keys: string[];
  labelZh: string;
  labelEn: string;
}

interface ShortcutSection {
  titleZh: string;
  titleEn: string;
  items: ShortcutRowItem[];
}

function KeyBadge({ label }: { label: string }) {
  return (
    <Box
      component="kbd"
      sx={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        px: 0.85,
        minWidth: 24,
        height: 23,
        borderRadius: "7px",
        fontSize: 11.5,
        fontWeight: 600,
        fontFamily: '"JetBrains Mono", monospace',
        color: "text.primary",
        bgcolor: (t) =>
          t.palette.mode === "dark" ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.055)",
        border: "1px solid",
        borderColor: "divider",
        boxShadow: (t) =>
          t.palette.mode === "dark"
            ? "0 1px 0 rgba(255,255,255,0.06)"
            : "0 1px 0 rgba(15,23,42,0.08)",
        lineHeight: 1,
      }}
    >
      {label}
    </Box>
  );
}

export const ShortcutsDialog = memo(function ShortcutsDialog({
  open,
  onClose,
  isZh,
}: ShortcutsDialogProps) {
  const mod = isMacPlatform() ? "⌘" : "Ctrl";
  const dialogRootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (dialogRootRef.current?.getAttribute("aria-hidden") === "true") return;
      const dialogs = document.querySelectorAll('.MuiModal-root:not([aria-hidden="true"])');
      if (dialogs.length > 1) return;
      if (
        dialogs.length === 1 &&
        dialogRootRef.current &&
        dialogs[0] !== dialogRootRef.current
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const sections: ShortcutSection[] = [
    {
      titleZh: "全局导航与检索",
      titleEn: "Global Navigation & Search",
      items: [
        {
          keys: [mod, "K"],
          labelZh: "打开全局命令与会话秒跳面板",
          labelEn: "Open Global Command & Session Palette",
        },
        {
          keys: [mod, "Shift", "F"],
          labelZh: "跨会话全文检索（搜索所有历史对话、思考轨迹、工具与子 Agent）",
          labelEn: "Global Cross-Session Search (messages, thoughts, tools & subagents)",
        },
        {
          keys: [mod, "F"],
          labelZh: "在当前对话内全文搜索（自动展开命中的折叠轨迹）",
          labelEn: "Search in Conversation (auto-expands matched traces)",
        },
        {
          keys: ["?"],
          labelZh: "随时唤起键盘快捷键一览",
          labelEn: "Open Keyboard Shortcuts Cheat-Sheet",
        },
        {
          keys: ["Esc"],
          labelZh: "退出右侧舞台全屏 / 关闭当前弹窗或抽屉",
          labelEn: "Exit Fullscreen Stage or Close Active Overlay",
        },
      ],
    },
    {
      titleZh: "对话输入与快捷指令",
      titleEn: "Composer & Prompt Templates",
      items: [
        {
          keys: ["@file"],
          labelZh: "模糊搜索并引用当前工作区文件",
          labelEn: "Fuzzy-search & cite workspace files",
        },
        {
          keys: ["/template"],
          labelZh: "唤起快捷指令模板（支持 {{branch}} / {{changed_files}} 动态变量）",
          labelEn: "Trigger slash prompt templates (supports {{branch}}, {{changed_files}})",
        },
        {
          keys: ["Enter"],
          labelZh: "发送指令（Agent 运行中自动加入待发队列）",
          labelEn: "Send prompt (auto-queues while Agent is running)",
        },
        {
          keys: ["Shift", "Enter"],
          labelZh: "在输入框内插入换行",
          labelEn: "Insert a new line in composer",
        },
        {
          keys: [mod, "Enter"],
          labelZh: "立即打断当前执行并优先发送补充指令",
          labelEn: "Interrupt active run & send follow-up immediately",
        },
      ],
    },
    {
      titleZh: "子 Agent 透视与审阅协同",
      titleEn: "Subagent Inspector & Review",
      items: [
        {
          keys: ["[", "]"],
          labelZh: "在子 Agent 透视抽屉内快速切换上 / 下一个子 Agent",
          labelEn: "Cycle previous / next sibling subagent in Inspector Drawer",
        },
        {
          keys: ["Enter", "Shift+Enter"],
          labelZh: "在对话搜索栏中跳转下一处 / 上一处匹配",
          labelEn: "Jump to next / previous match in chat search bar",
        },
      ],
    },
  ];

  return (
    <Dialog
      ref={dialogRootRef}
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth="sm"
      slotProps={{
        paper: {
          sx: {
            borderRadius: "18px",
            maxWidth: 560,
          },
        },
      }}
    >
      <DialogTitle
        component="div"
        sx={{
          px: 2.75,
          pt: 2.25,
          pb: 1.25,
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Stack direction="row" spacing={1.1} alignItems="center">
          <Box
            sx={{
              width: 30,
              height: 30,
              borderRadius: "9px",
              display: "grid",
              placeItems: "center",
              bgcolor: (t) =>
                t.palette.mode === "dark" ? "rgba(138,180,248,0.14)" : "rgba(26,115,232,0.09)",
              color: "primary.main",
            }}
          >
            <KeyboardRoundedIcon sx={{ fontSize: 18 }} />
          </Box>
          <Box>
            <Typography variant="subtitle1" fontWeight={700} lineHeight={1.25}>
              {isZh ? "键盘快捷键一览" : "Keyboard Shortcuts"}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {isZh
                ? "在非输入焦点处按 ? 可随时打开此面板"
                : "Press ? anywhere outside text inputs to open this cheat-sheet"}
            </Typography>
          </Box>
        </Stack>

        <IconButton size="small" onClick={onClose}>
          <CloseRoundedIcon fontSize="small" />
        </IconButton>
      </DialogTitle>

      <DialogContent sx={{ px: 2.75, py: 1 }}>
        <Stack spacing={1.75}>
          {sections.map((section) => (
            <Paper
              key={section.titleEn}
              variant="outlined"
              sx={{
                p: 1.6,
                borderRadius: "14px",
                bgcolor: (t) =>
                  t.palette.mode === "dark" ? "rgba(255,255,255,0.02)" : "#FAFBFD",
              }}
            >
              <Typography
                variant="caption"
                fontWeight={700}
                color="primary"
                sx={{
                  display: "block",
                  mb: 1,
                  fontSize: 11.5,
                  letterSpacing: "0.03em",
                  textTransform: "uppercase",
                }}
              >
                {isZh ? section.titleZh : section.titleEn}
              </Typography>

              <Stack spacing={0.85}>
                {section.items.map((row) => (
                  <Stack
                    key={row.labelEn}
                    direction="row"
                    alignItems="center"
                    justifyContent="space-between"
                    spacing={1.5}
                  >
                    <Typography
                      variant="body2"
                      color="text.primary"
                      sx={{ fontSize: 13, lineHeight: 1.45 }}
                    >
                      {isZh ? row.labelZh : row.labelEn}
                    </Typography>

                    <Stack
                      direction="row"
                      spacing={0.5}
                      alignItems="center"
                      sx={{ flexShrink: 0 }}
                    >
                      {row.keys.map((k, idx) => (
                        <Stack
                          key={`${row.labelEn}-${k}`}
                          direction="row"
                          spacing={0.5}
                          alignItems="center"
                        >
                          {idx > 0 && (
                            <Typography
                              variant="caption"
                              color="text.disabled"
                              sx={{ fontSize: 11 }}
                            >
                              {row.keys.length === 2 && (k === "]" || k === "Shift+Enter")
                                ? "/"
                                : "+"}
                            </Typography>
                          )}
                          <KeyBadge label={k} />
                        </Stack>
                      ))}
                    </Stack>
                  </Stack>
                ))}
              </Stack>
            </Paper>
          ))}
        </Stack>
      </DialogContent>

      <DialogActions sx={{ px: 2.75, pb: 2.25, pt: 1 }}>
        <Button
          autoFocus
          variant="contained"
          size="small"
          disableElevation
          onClick={onClose}
          sx={{ borderRadius: "999px", px: 2.25 }}
        >
          {isZh ? "知道了" : "Got it"}
        </Button>
      </DialogActions>
    </Dialog>
  );
});
