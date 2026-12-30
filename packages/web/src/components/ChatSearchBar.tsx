import { memo, useEffect, useRef } from "react";
import { Box, Collapse, IconButton, InputBase, Paper, Stack, Tooltip, Typography } from "@mui/material";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import KeyboardArrowUpRoundedIcon from "@mui/icons-material/KeyboardArrowUpRounded";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import { isImeComposing } from "../utils/keyboardHelpers.js";

interface ChatSearchBarProps {
  open: boolean;
  query: string;
  activeMatchOrdinal: number; // 0-based index into matchedIndices
  totalMatches: number;
  focusSignal: number;
  isZh: boolean;
  onQueryChange: (next: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

export const ChatSearchBar = memo(function ChatSearchBar({
  open,
  query,
  activeMatchOrdinal,
  totalMatches,
  focusSignal,
  isZh,
  onQueryChange,
  onPrev,
  onNext,
  onClose,
}: ChatSearchBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [open, focusSignal]);

  const hasQuery = Boolean(query.trim());

  const countLabel = !hasQuery
    ? ""
    : totalMatches === 0
      ? "0 / 0"
      : isZh
        ? `当前第 ${activeMatchOrdinal + 1} / 共 ${totalMatches} 处`
        : `${activeMatchOrdinal + 1} of ${totalMatches}`;

  return (
    <Collapse in={open} timeout={180} unmountOnExit>
      <Box
        sx={{
          px: { xs: 2, sm: 3 },
          py: 0.85,
          borderBottom: "1px solid",
          borderColor: "divider",
          bgcolor: (t) =>
            t.palette.mode === "dark" ? "rgba(255,255,255,0.02)" : "rgba(248,250,253,0.85)",
        }}
      >
        <Paper
          variant="outlined"
          sx={{
            maxWidth: 800,
            mx: "auto",
            px: 1.35,
            py: 0.4,
            borderRadius: "11px",
            display: "flex",
            alignItems: "center",
            gap: 0.85,
            bgcolor: "background.paper",
            borderColor: (t) =>
              hasQuery && totalMatches === 0
                ? t.palette.mode === "dark"
                  ? "rgba(242, 139, 130, 0.38)"
                  : "rgba(217, 48, 37, 0.32)"
                : "primary.main",
            boxShadow: (t) =>
              t.palette.mode === "dark"
                ? "0 4px 16px rgba(0,0,0,0.28)"
                : "0 2px 10px rgba(26,115,232,0.08)",
          }}
        >
          <SearchRoundedIcon sx={{ fontSize: 17, color: "primary.main", flexShrink: 0 }} />

          <InputBase
            inputRef={inputRef}
            fullWidth
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "Enter") {
                e.preventDefault();
                if (e.shiftKey) onPrev();
                else onNext();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onClose();
              }
            }}
            placeholder={
              isZh
                ? "在当前对话中检索消息、思考过程、工具或交接包… (Enter 下一处，Shift+Enter 上一处)"
                : "Search messages, thoughts, tools, or handoff packets… (Enter next, Shift+Enter prev)"
            }
            sx={{ fontSize: 13 }}
          />

          {hasQuery && (
            <Typography
              variant="caption"
              sx={{
                flexShrink: 0,
                px: 0.75,
                fontSize: 11.5,
                fontWeight: 600,
                fontFamily: '"JetBrains Mono", monospace',
                color: totalMatches === 0 ? "text.disabled" : "primary.main",
                whiteSpace: "nowrap",
              }}
            >
              {countLabel}
            </Typography>
          )}

          <Stack direction="row" spacing={0.25} alignItems="center" sx={{ flexShrink: 0 }}>
            <Tooltip title={isZh ? "上一处匹配 (Shift+Enter)" : "Previous match (Shift+Enter)"}>
              <span>
                <IconButton
                  size="small"
                  disabled={totalMatches === 0}
                  onClick={onPrev}
                  sx={{ p: 0.4 }}
                >
                  <KeyboardArrowUpRoundedIcon sx={{ fontSize: 17 }} />
                </IconButton>
              </span>
            </Tooltip>

            <Tooltip title={isZh ? "下一处匹配 (Enter)" : "Next match (Enter)"}>
              <span>
                <IconButton
                  size="small"
                  disabled={totalMatches === 0}
                  onClick={onNext}
                  sx={{ p: 0.4 }}
                >
                  <KeyboardArrowDownRoundedIcon sx={{ fontSize: 17 }} />
                </IconButton>
              </span>
            </Tooltip>

            <Tooltip title={isZh ? "关闭搜索 (Esc)" : "Close search (Esc)"}>
              <IconButton size="small" onClick={onClose} sx={{ p: 0.4 }}>
                <CloseRoundedIcon sx={{ fontSize: 16 }} />
              </IconButton>
            </Tooltip>
          </Stack>
        </Paper>
      </Box>
    </Collapse>
  );
});
