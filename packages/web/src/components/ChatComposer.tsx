import { memo, useCallback, useRef, useState } from "react";
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  InputBase,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import ArrowUpwardRoundedIcon from "@mui/icons-material/ArrowUpwardRounded";
import StopRoundedIcon from "@mui/icons-material/StopRounded";
import TerminalRoundedIcon from "@mui/icons-material/TerminalRounded";
import AddPhotoAlternateOutlinedIcon from "@mui/icons-material/AddPhotoAlternateOutlined";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import BoltRoundedIcon from "@mui/icons-material/BoltRounded";
import ScheduleSendRoundedIcon from "@mui/icons-material/ScheduleSendRounded";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import ImageOutlinedIcon from "@mui/icons-material/ImageOutlined";
import type { ChatAttachment, QueuedPromptItem } from "@hando/protocol";

export type ComposerMode = "run" | "decision" | "deadEnd";
export type DeliveryMode = "queue" | "interrupt";

interface ChatComposerProps {
  disabled: boolean;
  isTaskRunning: boolean;
  harnessLabel: string;
  queuedItems?: QueuedPromptItem[];
  isZh: boolean;
  onSubmit: (
    mode: ComposerMode,
    text: string,
    attachments?: ChatAttachment[],
    deliveryMode?: DeliveryMode,
  ) => void | Promise<void>;
  onStopRun: () => void | Promise<void>;
  onRemoveQueued?: (queueId: string) => void | Promise<void>;
  onSendQueuedNow?: (queueId: string) => void | Promise<void>;
  onOpenTerminal: () => void;
  onNotify?: (message: string) => void;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read image file"));
    reader.readAsDataURL(file);
  });
}

/**
 * Isolated composer component so typing keystrokes ONLY re-render this small
 * input box and NEVER re-render the chat timeline, Markdown trees, sidebar, or stage.
 * Supports:
 * - Cmd+V clipboard image paste, drag-and-drop, and file-picker image uploads
 * - Mid-run follow-up messages: Queue (auto-send after current turn) OR Immediate Interrupt/Steer
 */
export const ChatComposer = memo(function ChatComposer({
  disabled,
  isTaskRunning,
  harnessLabel,
  queuedItems = [],
  isZh,
  onSubmit,
  onStopRun,
  onRemoveQueued,
  onSendQueuedNow,
  onOpenTerminal,
  onNotify,
}: ChatComposerProps) {
  const [mode, setMode] = useState<ComposerMode>("run");
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const canSend =
    (Boolean(text.trim()) || (mode === "run" && attachments.length > 0)) &&
    uploadingCount === 0 &&
    !disabled;

  const uploadImageFiles = useCallback(
    async (files: File[]) => {
      const imageFiles = files.filter((f) => f.type.startsWith("image/"));
      if (imageFiles.length === 0) return;

      setMode("run");
      setUploadingCount((c) => c + imageFiles.length);

      for (const file of imageFiles) {
        try {
          if (file.size > 15 * 1024 * 1024) {
            onNotify?.(isZh ? "单张图片不能超过 15MB" : "Image exceeds 15MB limit");
            continue;
          }
          const dataBase64 = await readFileAsDataUrl(file);
          const res = await fetch("/api/attachments", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              name: file.name || `image-${Date.now()}.png`,
              mimeType: file.type || "image/png",
              dataBase64,
            }),
          });
          if (!res.ok) {
            const err = (await res.json().catch(() => ({}))) as { error?: string };
            onNotify?.(err.error || (isZh ? "图片上传失败" : "Image upload failed"));
            continue;
          }
          const data = (await res.json()) as { attachment: ChatAttachment };
          setAttachments((prev) => [...prev, data.attachment]);
        } catch {
          onNotify?.(isZh ? "读取或上传图片失败" : "Failed to upload image");
        } finally {
          setUploadingCount((c) => Math.max(0, c - 1));
        }
      }
    },
    [isZh, onNotify],
  );

  function handlePaste(e: React.ClipboardEvent) {
    const dt = e.clipboardData;
    if (!dt) return;

    const pastedImages: File[] = [];
    if (dt.items) {
      for (const item of Array.from(dt.items)) {
        if (item.kind === "file" && item.type.startsWith("image/")) {
          const f = item.getAsFile();
          if (f) pastedImages.push(f);
        }
      }
    }
    if (pastedImages.length === 0 && dt.files) {
      for (const f of Array.from(dt.files)) {
        if (f.type.startsWith("image/")) pastedImages.push(f);
      }
    }

    if (pastedImages.length > 0) {
      const hasPlainText = Boolean(dt.getData("text/plain")?.trim());
      if (!hasPlainText) {
        e.preventDefault();
      }
      void uploadImageFiles(pastedImages);
    }
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setIsDragOver(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length > 0) {
      void uploadImageFiles(files);
    }
  }

  function dispatchSubmission(deliveryMode?: DeliveryMode) {
    if (!canSend) return;
    const trimmed = text.trim();
    const outgoingAttachments = mode === "run" && attachments.length > 0 ? attachments : undefined;
    setText("");
    if (outgoingAttachments) setAttachments([]);
    void onSubmit(
      mode,
      trimmed,
      outgoingAttachments,
      isTaskRunning && mode === "run" ? (deliveryMode ?? "queue") : undefined,
    );
  }

  function submitCurrent(e?: React.FormEvent) {
    e?.preventDefault();
    dispatchSubmission(isTaskRunning && mode === "run" ? "queue" : undefined);
  }

  function handleEditQueued(item: QueuedPromptItem) {
    setMode("run");
    setText((prev) => (prev.trim() ? `${prev}\n${item.prompt}` : item.prompt));
    if (item.attachments?.length) {
      setAttachments((prev) => {
        const ids = new Set(prev.map((a) => a.id));
        return [...prev, ...item.attachments!.filter((a) => !ids.has(a.id))];
      });
    }
    void onRemoveQueued?.(item.id);
  }

  return (
    <Box sx={{ px: { xs: 2, md: 4 }, pb: 2.5, pt: 1 }}>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) void uploadImageFiles(files);
          e.target.value = "";
        }}
      />

      {/* Pending Follow-Up Queue Tray (visible whenever messages are queued while running) */}
      {queuedItems.length > 0 && (
        <Paper
          variant="outlined"
          sx={{
            maxWidth: 800,
            mx: "auto",
            mb: 1,
            px: 1.5,
            py: 1,
            borderRadius: "14px",
            borderColor: (t) =>
              t.palette.mode === "dark" ? "rgba(138,180,248,0.28)" : "rgba(26,115,232,0.22)",
            bgcolor: (t) =>
              t.palette.mode === "dark" ? "rgba(138,180,248,0.06)" : "#F4F8FF",
          }}
        >
          <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 0.6 }}>
            <Stack direction="row" spacing={0.75} alignItems="center">
              <ScheduleSendRoundedIcon sx={{ fontSize: 14, color: "primary.main" }} />
              <Typography variant="caption" fontWeight={600} color="primary.main" fontSize={12}>
                {isZh
                  ? `待发送队列 (${queuedItems.length}) · 当前轮结束后按顺序自动发送`
                  : `Queued follow-ups (${queuedItems.length}) · Auto-sends after current turn`}
              </Typography>
            </Stack>
          </Stack>

          <Stack spacing={0.5}>
            {queuedItems.map((item, idx) => (
              <Stack
                key={item.id}
                direction="row"
                alignItems="center"
                spacing={0.85}
                sx={{
                  px: 1,
                  py: 0.55,
                  borderRadius: "9px",
                  bgcolor: "background.paper",
                  border: "1px solid",
                  borderColor: "divider",
                }}
              >
                <Typography
                  variant="caption"
                  color="text.disabled"
                  sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 11, flexShrink: 0 }}
                >
                  #{idx + 1}
                </Typography>

                <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0, fontSize: 12.5 }}>
                  {item.prompt || (isZh ? "（附带图片消息）" : "(Image attachment)")}
                </Typography>

                {item.attachments && item.attachments.length > 0 && (
                  <Chip
                    size="small"
                    icon={<ImageOutlinedIcon sx={{ fontSize: "13px !important" }} />}
                    label={item.attachments.length}
                    sx={{ height: 20, fontSize: 10.5, "& .MuiChip-label": { px: 0.6 } }}
                  />
                )}

                <Tooltip title={isZh ? "立即打断当前执行并发送此条" : "Interrupt & send now"}>
                  <Button
                    size="small"
                    variant="text"
                    startIcon={<BoltRoundedIcon sx={{ fontSize: "14px !important" }} />}
                    onClick={() => void onSendQueuedNow?.(item.id)}
                    sx={{
                      minWidth: 0,
                      px: 0.85,
                      py: 0.15,
                      fontSize: 11.5,
                      fontWeight: 600,
                      borderRadius: "999px",
                      color: "primary.main",
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                    }}
                  >
                    {isZh ? "立即发送" : "Send now"}
                  </Button>
                </Tooltip>

                <Tooltip title={isZh ? "收回输入框编辑" : "Edit in composer"}>
                  <IconButton
                    size="small"
                    sx={{ p: 0.35 }}
                    onClick={() => handleEditQueued(item)}
                  >
                    <EditOutlinedIcon sx={{ fontSize: 14 }} />
                  </IconButton>
                </Tooltip>

                <Tooltip title={isZh ? "移出队列" : "Remove"}>
                  <IconButton
                    size="small"
                    sx={{ p: 0.35 }}
                    onClick={() => void onRemoveQueued?.(item.id)}
                  >
                    <CloseRoundedIcon sx={{ fontSize: 14 }} />
                  </IconButton>
                </Tooltip>
              </Stack>
            ))}
          </Stack>
        </Paper>
      )}

      <Paper
        component="form"
        onSubmit={submitCurrent}
        onPaste={handlePaste}
        onDragOver={(e) => {
          e.preventDefault();
          if (!isDragOver) setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={handleDrop}
        elevation={0}
        sx={{
          maxWidth: 800,
          mx: "auto",
          borderRadius: "18px",
          p: 1.25,
          pl: 2,
          bgcolor: (t) =>
            isDragOver
              ? t.palette.mode === "dark"
                ? "rgba(138,180,248,0.12)"
                : "#EDF4FF"
              : t.palette.mode === "dark"
                ? "#20232A"
                : "#F8FAFD",
          border: isDragOver ? "1.5px dashed" : "1px solid",
          borderColor: isDragOver || focused ? "primary.main" : "divider",
          boxShadow: focused
            ? (t) =>
                t.palette.mode === "dark"
                  ? "0 0 0 3px rgba(138,180,248,0.16)"
                  : "0 0 0 3px rgba(26,115,232,0.12), 0 6px 20px rgba(15,23,42,0.06)"
            : (t) =>
                t.palette.mode === "dark"
                  ? "0 4px 16px rgba(0,0,0,0.22)"
                  : "0 2px 12px rgba(15,23,42,0.04)",
          transition: "border-color 180ms ease, box-shadow 180ms ease, background-color 160ms ease",
        }}
      >
        {(attachments.length > 0 || uploadingCount > 0) && (
          <Stack
            direction="row"
            spacing={1}
            flexWrap="wrap"
            useFlexGap
            sx={{ pb: 1, pt: 0.25 }}
          >
            {attachments.map((att) => (
              <Box
                key={att.id}
                sx={{
                  position: "relative",
                  width: 62,
                  height: 62,
                  borderRadius: "10px",
                  overflow: "hidden",
                  border: "1px solid",
                  borderColor: "divider",
                  bgcolor: "background.paper",
                  flexShrink: 0,
                  "& .att-rm": { opacity: 0.85 },
                  "&:hover .att-rm": { opacity: 1 },
                }}
              >
                <Box
                  component="img"
                  src={att.url}
                  alt={att.name}
                  sx={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                />
                <IconButton
                  className="att-rm"
                  size="small"
                  onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                  sx={{
                    position: "absolute",
                    top: 3,
                    right: 3,
                    width: 18,
                    height: 18,
                    p: 0,
                    bgcolor: "rgba(15,23,42,0.72)",
                    color: "#fff",
                    "&:hover": { bgcolor: "rgba(15,23,42,0.92)" },
                  }}
                >
                  <CloseRoundedIcon sx={{ fontSize: 12 }} />
                </IconButton>
              </Box>
            ))}
            {uploadingCount > 0 && (
              <Box
                sx={{
                  width: 62,
                  height: 62,
                  borderRadius: "10px",
                  border: "1px dashed",
                  borderColor: "divider",
                  display: "grid",
                  placeItems: "center",
                  bgcolor: "action.hover",
                }}
              >
                <CircularProgress size={18} />
              </Box>
            )}
          </Stack>
        )}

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
              if (isTaskRunning && mode === "run" && (e.metaKey || e.ctrlKey)) {
                dispatchSubmission("interrupt");
              } else {
                dispatchSubmission(isTaskRunning && mode === "run" ? "queue" : undefined);
              }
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
                : isTaskRunning
                  ? isZh
                    ? "Agent 运行中：Enter 加入待发送队列，⌘+Enter 立即打断并补充发送…"
                    : "Agent running: Enter to queue, ⌘+Enter to interrupt & steer…"
                  : isZh
                    ? `给 ${harnessLabel} 发指令（支持粘贴/拖拽图片，Enter 发送，Shift+Enter 换行）…`
                    : `Message ${harnessLabel} (paste or drop images, Enter to send)…`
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
            <Tooltip title={isZh ? "上传图片（也可直接 Cmd+V 粘贴截图或拖拽）" : "Attach image (or paste / drop)"}>
              <IconButton
                size="small"
                onClick={() => fileInputRef.current?.click()}
                sx={{
                  color: attachments.length > 0 ? "primary.main" : "text.secondary",
                  "&:hover": { color: "primary.main", bgcolor: "action.hover" },
                }}
              >
                <AddPhotoAlternateOutlinedIcon sx={{ fontSize: 18 }} />
              </IconButton>
            </Tooltip>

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
              <>
                {canSend && mode === "run" && (
                  <>
                    <Tooltip title={isZh ? "加入待发送队列，当前轮结束后自动执行 (Enter)" : "Queue after current turn (Enter)"}>
                      <Button
                        size="small"
                        variant="outlined"
                        startIcon={<ScheduleSendRoundedIcon sx={{ fontSize: "14px !important" }} />}
                        onClick={() => dispatchSubmission("queue")}
                        sx={{
                          height: 32,
                          px: 1.25,
                          borderRadius: "999px",
                          fontSize: 12,
                          fontWeight: 600,
                          whiteSpace: "nowrap",
                          borderColor: "divider",
                          color: "text.primary",
                          bgcolor: "background.paper",
                          "&:hover": { borderColor: "primary.main", color: "primary.main" },
                        }}
                      >
                        {isZh ? "加入待发" : "Queue"}
                      </Button>
                    </Tooltip>
                    <Tooltip title={isZh ? "立即打断当前执行并发送此补充指令 (⌘+Enter)" : "Interrupt current run & send now (⌘+Enter)"}>
                      <Button
                        size="small"
                        variant="contained"
                        disableElevation
                        startIcon={<BoltRoundedIcon sx={{ fontSize: "15px !important" }} />}
                        onClick={() => dispatchSubmission("interrupt")}
                        sx={{
                          height: 32,
                          px: 1.35,
                          borderRadius: "999px",
                          fontSize: 12,
                          fontWeight: 600,
                          whiteSpace: "nowrap",
                        }}
                      >
                        {isZh ? "立即发送" : "Send now"}
                      </Button>
                    </Tooltip>
                  </>
                )}

                {canSend && mode !== "run" && (
                  <IconButton
                    type="submit"
                    size="small"
                    sx={{
                      width: 34,
                      height: 34,
                      borderRadius: "50%",
                      bgcolor: "primary.main",
                      color: "primary.contrastText",
                      "&:hover": { bgcolor: "primary.dark" },
                    }}
                  >
                    <ArrowUpwardRoundedIcon fontSize="small" />
                  </IconButton>
                )}

                <Tooltip title={isZh ? "停止当前执行" : "Stop current run"}>
                  <IconButton
                    size="small"
                    color="error"
                    onClick={() => void onStopRun()}
                    sx={{
                      width: 34,
                      height: 34,
                      bgcolor: "rgba(217,48,37,0.12)",
                      "&:hover": { bgcolor: "rgba(217,48,37,0.2)" },
                    }}
                  >
                    <StopRoundedIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </>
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
