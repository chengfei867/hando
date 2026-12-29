import { memo, useState } from "react";
import { Box, Button, IconButton, InputBase, Paper, Stack, Tooltip } from "@mui/material";
import ArrowUpwardRoundedIcon from "@mui/icons-material/ArrowUpwardRounded";
import StopRoundedIcon from "@mui/icons-material/StopRounded";
import TerminalRoundedIcon from "@mui/icons-material/TerminalRounded";

export type ComposerMode = "run" | "decision" | "deadEnd";

interface ChatComposerProps {
  disabled: boolean;
  isTaskRunning: boolean;
  harnessLabel: string;
  isZh: boolean;
  onSubmit: (mode: ComposerMode, text: string) => void | Promise<void>;
  onStopRun: () => void | Promise<void>;
  onOpenTerminal: () => void;
}

/**
 * Isolated composer component so typing keystrokes ONLY re-render this small
 * input box and NEVER re-render the chat timeline, Markdown trees, sidebar, or stage.
 */
export const ChatComposer = memo(function ChatComposer({
  disabled,
  isTaskRunning,
  harnessLabel,
  isZh,
  onSubmit,
  onStopRun,
  onOpenTerminal,
}: ChatComposerProps) {
  const [mode, setMode] = useState<ComposerMode>("run");
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);

  const canSend = Boolean(text.trim()) && !disabled;

  function submitCurrent(e?: React.FormEvent) {
    e?.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || disabled) return;
    setText("");
    void onSubmit(mode, trimmed);
  }

  return (
    <Box sx={{ px: { xs: 2, md: 4 }, pb: 2.5, pt: 1 }}>
      <Paper
        component="form"
        onSubmit={submitCurrent}
        elevation={0}
        sx={{
          maxWidth: 800,
          mx: "auto",
          borderRadius: "18px",
          p: 1.25,
          pl: 2,
          bgcolor: (t) => (t.palette.mode === "dark" ? "#20232A" : "#F8FAFD"),
          border: "1px solid",
          borderColor: focused ? "primary.main" : "divider",
          boxShadow: focused
            ? (t) =>
                t.palette.mode === "dark"
                  ? "0 0 0 3px rgba(138,180,248,0.16)"
                  : "0 0 0 3px rgba(26,115,232,0.12), 0 6px 20px rgba(15,23,42,0.06)"
            : (t) =>
                t.palette.mode === "dark"
                  ? "0 4px 16px rgba(0,0,0,0.22)"
                  : "0 2px 12px rgba(15,23,42,0.04)",
          transition: "border-color 180ms ease, box-shadow 180ms ease",
        }}
      >
        <InputBase
          fullWidth
          multiline
          maxRows={6}
          value={text}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submitCurrent();
            }
          }}
          placeholder={
            mode === "decision"
              ? isZh
                ? "记录一条已确认的设计决策，交接时自动打包…"
                : "Record a confirmed decision…"
              : mode === "deadEnd"
                ? isZh
                  ? "记录一条已排除的踩坑路线，避免下一棒重复试错…"
                  : "Record a dead end to avoid…"
                : isZh
                  ? `给 ${harnessLabel} 发指令（Enter 发送，Shift+Enter 换行）…`
                  : `Message ${harnessLabel}…`
          }
          sx={{ fontSize: 14, py: 0.75 }}
        />

        <Stack
          direction="row"
          alignItems="center"
          justifyContent="space-between"
          flexWrap="wrap"
          useFlexGap
          spacing={0.75}
          sx={{ mt: 0.75 }}
        >
          <Stack direction="row" spacing={0.5} alignItems="center" flexWrap="wrap" useFlexGap>
            {(
              [
                { id: "run", label: isZh ? "执行指令" : "Run" },
                { id: "decision", label: isZh ? "+ 决策" : "+ Decision" },
                { id: "deadEnd", label: isZh ? "+ 避坑" : "+ Dead End" },
              ] as const
            ).map((m) => {
              const active = mode === m.id;
              return (
                <Button
                  key={m.id}
                  size="small"
                  onClick={() => setMode(m.id)}
                  sx={{
                    minWidth: 0,
                    px: 1.2,
                    py: 0.35,
                    fontSize: 12,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                    borderRadius: "999px",
                    color: active ? "primary.main" : "text.secondary",
                    bgcolor: active
                      ? (t) =>
                          t.palette.mode === "dark" ? "rgba(138,180,248,0.16)" : "#E4EEFF"
                      : "transparent",
                    "&:hover": {
                      bgcolor: active
                        ? (t) =>
                            t.palette.mode === "dark" ? "rgba(138,180,248,0.22)" : "#D6E6FF"
                        : "action.hover",
                    },
                  }}
                >
                  {m.label}
                </Button>
              );
            })}
          </Stack>

          <Stack direction="row" spacing={0.75} alignItems="center" flexShrink={0}>
            <Button
              size="small"
              color="inherit"
              startIcon={<TerminalRoundedIcon sx={{ fontSize: 15 }} />}
              onClick={onOpenTerminal}
              sx={{
                fontSize: 12,
                color: "text.secondary",
                px: 1.1,
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              {isZh ? "展开终端" : "Terminal"}
            </Button>

            {isTaskRunning ? (
              <Tooltip title={isZh ? "停止执行" : "Stop"}>
                <IconButton
                  size="small"
                  color="error"
                  onClick={() => void onStopRun()}
                  sx={{
                    width: 34,
                    height: 34,
                    bgcolor: "rgba(217,48,37,0.12)",
                  }}
                >
                  <StopRoundedIcon fontSize="small" />
                </IconButton>
              </Tooltip>
            ) : (
              <IconButton
                type="submit"
                size="small"
                disabled={!canSend}
                sx={{
                  width: 34,
                  height: 34,
                  borderRadius: "50%",
                  bgcolor: canSend ? "primary.main" : "action.disabledBackground",
                  color: canSend ? "primary.contrastText" : "text.disabled",
                  transition: "background-color 150ms ease, transform 120ms ease",
                  "&:hover": {
                    bgcolor: canSend ? "primary.dark" : "action.disabledBackground",
                  },
                  "&:active": {
                    transform: canSend ? "scale(0.92)" : "none",
                  },
                }}
              >
                <ArrowUpwardRoundedIcon fontSize="small" />
              </IconButton>
            )}
          </Stack>
        </Stack>
      </Paper>
    </Box>
  );
});
