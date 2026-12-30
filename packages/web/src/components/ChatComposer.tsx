import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Button,
  Chip,
  CircularProgress,
  Divider,
  IconButton,
  InputBase,
  Menu,
  MenuItem,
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
import TuneRoundedIcon from "@mui/icons-material/TuneRounded";
import KeyboardArrowDownRoundedIcon from "@mui/icons-material/KeyboardArrowDownRounded";
import CheckRoundedIcon from "@mui/icons-material/CheckRounded";
import type {
  ChatAttachment,
  PromptTemplate,
  PromptTemplateCategory,
  QueuedPromptItem,
  WorkspaceFileEntry,
} from "@hando/protocol";
import {
  AtFileMenu,
  useWorkspaceFilesSearch,
} from "./AtFileMenu.js";
import {
  BUILTIN_PROMPT_TEMPLATES,
  buildSlashMenuEntries,
  CustomTemplateManagerDialog,
  SlashTemplateMenu,
  type SlashMenuEntry,
} from "./SlashTemplateMenu.js";
import {
  applyAtFileMention,
  detectAtFileToken,
} from "../utils/workspaceFileHelpers.js";
import { isImeComposing } from "../utils/keyboardHelpers.js";
import {
  detectSlashToken,
  interpolatePromptTemplate,
} from "../utils/slashHelpers.js";

export { detectSlashToken, interpolatePromptTemplate };

export type ComposerMode = "run" | "decision" | "deadEnd";
export type DeliveryMode = "queue" | "interrupt";

interface ComposerDraft {
  text: string;
  mode: ComposerMode;
  attachments: ChatAttachment[];
}

interface ChatComposerProps {
  taskId: string;
  workspacePath?: string;
  gitBranch?: string;
  changedFiles?: string[];
  disabled: boolean;
  isTaskRunning: boolean;
  harnessLabel: string;
  modelLabel?: string;
  selectedModelValue?: string;
  defaultModel?: string;
  availableModels?: string[];
  onSelectModel?: (model: string) => void | Promise<void>;
  onOpenModelSettings?: () => void;
  queuedItems?: QueuedPromptItem[];
  promptTemplates?: PromptTemplate[];
  externalDraftSignal?: {
    seq: number;
    text: string;
    append?: boolean;
    attachments?: ChatAttachment[];
  };
  onConsumeExternalDraft?: (seq: number) => void;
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
  onOpenHandoff?: () => void;
  onOpenFork?: () => void;
  onCreatePromptTemplate?: (input: {
    slash: string;
    title: string;
    description?: string;
    content: string;
    category: PromptTemplateCategory;
  }) => Promise<void>;
  onDeletePromptTemplate?: (id: string) => Promise<void>;
  onNotify?: (message: string) => void;
}

const EMPTY_QUEUED: QueuedPromptItem[] = [];

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read image file"));
    reader.readAsDataURL(file);
  });
}

export const ChatComposer = memo(function ChatComposer({
  taskId,
  workspacePath,
  gitBranch,
  changedFiles,
  disabled,
  isTaskRunning,
  harnessLabel,
  modelLabel,
  selectedModelValue = "",
  defaultModel,
  availableModels = [],
  onSelectModel,
  onOpenModelSettings,
  queuedItems = EMPTY_QUEUED,
  promptTemplates = BUILTIN_PROMPT_TEMPLATES,
  externalDraftSignal,
  onConsumeExternalDraft,
  isZh,
  onSubmit,
  onStopRun,
  onRemoveQueued,
  onSendQueuedNow,
  onOpenTerminal,
  onOpenHandoff,
  onOpenFork,
  onCreatePromptTemplate,
  onDeletePromptTemplate,
  onNotify,
}: ChatComposerProps) {
  const [mode, setMode] = useState<ComposerMode>("run");
  const [text, setText] = useState("");
  const [caretPos, setCaretPos] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [uploadingByTask, setUploadingByTask] = useState<Record<string, number>>({});
  const [isDragOver, setIsDragOver] = useState(false);

  // Slash prompt template menu & custom manager state
  const [manualSlashOpen, setManualSlashOpen] = useState(false);
  const [dismissedSlashText, setDismissedSlashText] = useState<string | null>(null);
  const [slashActiveIdx, setSlashActiveIdx] = useState(0);
  const [customManagerOpen, setCustomManagerOpen] = useState(false);

  // @file workspace file mention menu state
  const [manualAtOpen, setManualAtOpen] = useState(false);
  const [dismissedAtKey, setDismissedAtKey] = useState<string | null>(null);
  const [atActiveIdx, setAtActiveIdx] = useState(0);
  const [modelMenuAnchor, setModelMenuAnchor] = useState<HTMLElement | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const composerRootRef = useRef<HTMLDivElement | null>(null);

  const draftsByTaskRef = useRef<Map<string, ComposerDraft>>(new Map());
  const activeTaskIdRef = useRef<string>(taskId);
  activeTaskIdRef.current = taskId;
  const prevTaskIdRef = useRef<string>(taskId);
  const liveDraftRef = useRef<ComposerDraft>({ text: "", mode: "run", attachments: [] });
  liveDraftRef.current = { text, mode, attachments };

  // Isolate drafts per session
  useEffect(() => {
    const prevId = prevTaskIdRef.current;
    if (prevId === taskId) return;

    if (prevId) {
      const cur = liveDraftRef.current;
      if (cur.text || cur.mode !== "run" || cur.attachments.length > 0) {
        draftsByTaskRef.current.set(prevId, cur);
      } else {
        draftsByTaskRef.current.delete(prevId);
      }
    }
    prevTaskIdRef.current = taskId;

    const saved = taskId ? draftsByTaskRef.current.get(taskId) : undefined;
    const restoredText = saved?.text ?? "";
    const restoredMode = saved?.mode ?? "run";
    const restoredAttachments = saved?.attachments ?? [];
    liveDraftRef.current = {
      text: restoredText,
      mode: restoredMode,
      attachments: restoredAttachments,
    };
    setText(restoredText);
    setCaretPos(restoredText.length);
    setMode(restoredMode);
    setAttachments(restoredAttachments);
    setManualSlashOpen(false);
    setDismissedSlashText(null);
    setManualAtOpen(false);
    setDismissedAtKey(null);
  }, [taskId]);

  const detectedAt = useMemo(() => detectAtFileToken(text, caretPos), [text, caretPos]);
  const currentAtKey = detectedAt ? `${detectedAt.start}:${text}` : null;
  const autoAtOpen =
    !disabled &&
    focused &&
    detectedAt !== null &&
    dismissedAtKey !== currentAtKey;
  const atMenuOpen = !disabled && (manualAtOpen || autoAtOpen);
  const atFilterQuery = detectedAt ? detectedAt.query : "";

  const { files: atFiles, loading: atFilesLoading } = useWorkspaceFilesSearch(
    atMenuOpen,
    workspacePath,
    atFilterQuery,
    70,
    120,
  );

  useEffect(() => {
    setAtActiveIdx(0);
  }, [atFilterQuery, atMenuOpen]);

  const detectedSlash = useMemo(() => detectSlashToken(text, caretPos), [text, caretPos]);
  const autoSlashOpen =
    !disabled &&
    !atMenuOpen &&
    focused &&
    detectedSlash !== null &&
    dismissedSlashText !== text;
  const slashCandidateOpen = !disabled && !atMenuOpen && (manualSlashOpen || autoSlashOpen);
  const slashFilterQuery = detectedSlash ? detectedSlash.token : "";

  const slashEntries = useMemo(
    () =>
      slashCandidateOpen
        ? buildSlashMenuEntries(promptTemplates, slashFilterQuery, isZh)
        : [],
    [slashCandidateOpen, promptTemplates, slashFilterQuery, isZh],
  );

  // Never pop open an empty floating box automatically when typing an unmatched `/token`!
  const slashMenuOpen =
    slashCandidateOpen && (manualSlashOpen || slashEntries.length > 0);

  useEffect(() => {
    setSlashActiveIdx(0);
  }, [slashFilterQuery, slashMenuOpen]);

  // Click outside closes manually toggled slash or @file menu
  useEffect(() => {
    if (!manualSlashOpen && !manualAtOpen) return;
    function onDocMouseDown(e: MouseEvent) {
      const root = composerRootRef.current;
      if (root && e.target instanceof Node && !root.contains(e.target)) {
        setManualSlashOpen(false);
        setManualAtOpen(false);
      }
    }
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [manualSlashOpen, manualAtOpen]);

  const focusInputAtEnd = useCallback(() => {
    window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      const len = el.value.length;
      try {
        el.setSelectionRange(len, len);
      } catch {
        // ignore
      }
    });
  }, []);

  const onConsumeExternalDraftRef = useRef(onConsumeExternalDraft);
  onConsumeExternalDraftRef.current = onConsumeExternalDraft;

  const lastHandledExternalSeqRef = useRef(0);
  useEffect(() => {
    if (!externalDraftSignal || externalDraftSignal.seq <= 0) return;
    if (externalDraftSignal.seq === lastHandledExternalSeqRef.current) return;
    lastHandledExternalSeqRef.current = externalDraftSignal.seq;

    setMode("run");
    setManualSlashOpen(false);
    setDismissedSlashText(null);
    setManualAtOpen(false);
    setDismissedAtKey(null);
    const nextText = externalDraftSignal.append
      ? liveDraftRef.current.text.trim()
        ? `${liveDraftRef.current.text.replace(/\s+$/, "")} ${externalDraftSignal.text} `
        : `${externalDraftSignal.text} `
      : externalDraftSignal.text;
    const nextAttachments =
      externalDraftSignal.attachments !== undefined
        ? externalDraftSignal.attachments
        : liveDraftRef.current.attachments;
    setText(nextText);
    setCaretPos(nextText.length);
    if (externalDraftSignal.attachments !== undefined) {
      setAttachments(nextAttachments);
    }
    if (taskId) {
      draftsByTaskRef.current.set(taskId, {
        text: nextText,
        mode: "run",
        attachments: nextAttachments,
      });
    }
    onConsumeExternalDraftRef.current?.(externalDraftSignal.seq);
    if (!disabled) {
      focusInputAtEnd();
    }
  }, [externalDraftSignal, disabled, taskId, focusInputAtEnd]);

  const handleApplyAtFile = useCallback(
    (entry: WorkspaceFileEntry) => {
      const result = applyAtFileMention(text, detectedAt, entry.path, caretPos);
      setManualAtOpen(false);
      setDismissedAtKey(null);
      setText(result.text);
      setCaretPos(result.caretPos);
      window.requestAnimationFrame(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        try {
          el.setSelectionRange(result.caretPos, result.caretPos);
        } catch {
          // ignore
        }
      });
    },
    [text, detectedAt, caretPos],
  );

  const handleToggleAtMenuButton = useCallback(() => {
    setManualSlashOpen(false);
    if (atMenuOpen) {
      setManualAtOpen(false);
      if (detectedAt) {
        setDismissedAtKey(`${detectedAt.start}:${text}`);
      }
      inputRef.current?.focus();
      return;
    }

    setDismissedAtKey(null);
    if (detectedAt) {
      setManualAtOpen(true);
      inputRef.current?.focus();
      return;
    }

    const pos = Math.max(0, Math.min(text.length, caretPos ?? text.length));
    const insertStr = pos > 0 && !/\s/.test(text[pos - 1]) ? " @" : "@";
    const nextText = `${text.slice(0, pos)}${insertStr}${text.slice(pos)}`;
    const nextCaret = pos + insertStr.length;
    setText(nextText);
    setCaretPos(nextCaret);
    setManualAtOpen(true);
    window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      try {
        el.setSelectionRange(nextCaret, nextCaret);
      } catch {
        // ignore
      }
    });
  }, [atMenuOpen, detectedAt, text, caretPos]);

  const handleApplySlashEntry = useCallback(
    (entry: SlashMenuEntry) => {
      const remainder = detectedSlash?.remainder.trim() ?? "";
      setManualSlashOpen(false);
      setDismissedSlashText(null);

      if (entry.kind === "action") {
        // Strip leading /command while preserving any trailing text (or non-slash text if opened via button)
        const nextText = detectedSlash ? remainder : text;
        if (entry.slash === "decision") {
          setMode("decision");
          setText(nextText);
          setCaretPos(nextText.length);
          focusInputAtEnd();
          return;
        }
        if (entry.slash === "deadend") {
          setMode("deadEnd");
          setText(nextText);
          setCaretPos(nextText.length);
          focusInputAtEnd();
          return;
        }
        if (detectedSlash) {
          setText(remainder);
          setCaretPos(remainder.length);
        }
        if (entry.slash === "handoff") {
          onOpenHandoff?.();
        } else if (entry.slash === "fork") {
          onOpenFork?.();
        } else if (entry.slash === "terminal") {
          onOpenTerminal();
        }
        return;
      }

      // Prompt Template selected: interpolate dynamic placeholders, fill composer & switch to "run" mode
      const interpolated = interpolatePromptTemplate(entry.content, {
        branch: gitBranch,
        workspace: workspacePath,
        changedFiles,
        isZh,
      });
      setMode("run");
      if (detectedSlash) {
        const nextVal = remainder ? `${interpolated}\n${remainder}` : interpolated;
        setText(nextVal);
        setCaretPos(nextVal.length);
      } else {
        const trimmedCurr = text.trim();
        const nextVal = trimmedCurr ? `${trimmedCurr}\n\n${interpolated}` : interpolated;
        setText(nextVal);
        setCaretPos(nextVal.length);
      }
      focusInputAtEnd();
    },
    [
      detectedSlash,
      text,
      gitBranch,
      workspacePath,
      changedFiles,
      isZh,
      focusInputAtEnd,
      onOpenHandoff,
      onOpenFork,
      onOpenTerminal,
    ],
  );

  const uploadingCount = taskId ? (uploadingByTask[taskId] ?? 0) : 0;

  const canSend =
    (Boolean(text.trim()) || (mode === "run" && attachments.length > 0)) &&
    uploadingCount === 0 &&
    !disabled;

  const uploadImageFiles = useCallback(
    async (files: File[]) => {
      const imageFiles = files.filter((f) => f.type.startsWith("image/"));
      const targetTaskId = activeTaskIdRef.current;
      if (imageFiles.length === 0 || !targetTaskId) return;

      setMode("run");
      setUploadingByTask((prev) => ({
        ...prev,
        [targetTaskId]: (prev[targetTaskId] ?? 0) + imageFiles.length,
      }));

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
          if (activeTaskIdRef.current === targetTaskId) {
            setAttachments((prev) => [...prev, data.attachment]);
          } else {
            const existing = draftsByTaskRef.current.get(targetTaskId) ?? {
              text: "",
              mode: "run" as ComposerMode,
              attachments: [],
            };
            draftsByTaskRef.current.set(targetTaskId, {
              ...existing,
              mode: "run",
              attachments: [...existing.attachments, data.attachment],
            });
          }
        } catch {
          onNotify?.(isZh ? "读取或上传图片失败" : "Failed to upload image");
        } finally {
          setUploadingByTask((prev) => {
            const nextCount = Math.max(0, (prev[targetTaskId] ?? 0) - 1);
            if (nextCount === 0) {
              const next = { ...prev };
              delete next[targetTaskId];
              return next;
            }
            return { ...prev, [targetTaskId]: nextCount };
          });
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
    if (taskId) {
      draftsByTaskRef.current.delete(taskId);
    }
    setManualSlashOpen(false);
    setDismissedSlashText(null);
    setManualAtOpen(false);
    setDismissedAtKey(null);
    setText("");
    setCaretPos(0);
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
    const curr = liveDraftRef.current.text;
    const nextVal = curr.trim() ? `${curr}\n${item.prompt}` : item.prompt;
    setText(nextVal);
    setCaretPos(nextVal.length);
    if (item.attachments?.length) {
      setAttachments((prev) => {
        const ids = new Set(prev.map((a) => a.id));
        return [...prev, ...item.attachments!.filter((a) => !ids.has(a.id))];
      });
    }
    void onRemoveQueued?.(item.id);
    focusInputAtEnd();
  }

  return (
    <Box sx={{ containerType: "inline-size", width: "100%" }}>
    <Box
      sx={{
        px: { xs: 1.5, sm: 2.5, lg: 4 },
        pb: 2.25,
        pt: 0.75,
        "@container (max-width: 420px)": {
          px: 1.5,
        },
      }}
    >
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

      {/* Pending Follow-Up Queue Tray */}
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

      {/* Anchor wrapper so SlashTemplateMenu & AtFileMenu float smoothly directly above the composer */}
      <Box ref={composerRootRef} sx={{ maxWidth: 800, mx: "auto", position: "relative" }}>
        <AtFileMenu
          open={atMenuOpen}
          workspacePath={workspacePath}
          query={atFilterQuery}
          files={atFiles}
          loading={atFilesLoading}
          activeIndex={Math.min(atActiveIdx, Math.max(0, atFiles.length - 1))}
          isZh={isZh}
          onHoverIndex={setAtActiveIdx}
          onSelectFile={handleApplyAtFile}
        />

        <SlashTemplateMenu
          open={slashMenuOpen}
          entries={slashEntries}
          activeIndex={Math.min(slashActiveIdx, Math.max(0, slashEntries.length - 1))}
          isZh={isZh}
          onHoverIndex={setSlashActiveIdx}
          onSelectEntry={handleApplySlashEntry}
          onOpenCustomManager={() => {
            setManualSlashOpen(false);
            setCustomManagerOpen(true);
          }}
          onDeleteCustomTemplate={
            onDeletePromptTemplate ? (id) => void onDeletePromptTemplate(id) : undefined
          }
        />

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
            borderRadius: "18px",
            p: 1.25,
            pl: 1.75,
            "@container (max-width: 420px)": {
              px: 1.25,
              py: 1.1,
            },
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
            inputRef={inputRef}
            fullWidth
            multiline
            maxRows={6}
            disabled={disabled}
            value={text}
            onFocus={(e) => {
              setFocused(true);
              setCaretPos(e.currentTarget.selectionStart);
            }}
            onBlur={() => setFocused(false)}
            onClick={(e) => {
              const target = e.target as HTMLTextAreaElement;
              setCaretPos(target.selectionStart);
            }}
            onSelect={(e) => {
              const target = e.target as HTMLTextAreaElement;
              if (typeof target.selectionStart === "number") {
                setCaretPos(target.selectionStart);
              }
            }}
            onKeyUp={(e) => {
              const target = e.target as HTMLTextAreaElement;
              setCaretPos(target.selectionStart);
            }}
            onChange={(e) => {
              const val = e.target.value;
              const nextPos = e.target.selectionStart;
              setText(val);
              setCaretPos(nextPos);
              if (dismissedSlashText && val !== dismissedSlashText) {
                setDismissedSlashText(null);
              }
              if (dismissedAtKey) {
                setDismissedAtKey(null);
              }
              if (manualAtOpen && !detectAtFileToken(val, nextPos)) {
                setManualAtOpen(false);
              }
            }}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;

              if (atMenuOpen) {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setManualAtOpen(false);
                  if (detectedAt) {
                    setDismissedAtKey(`${detectedAt.start}:${text}`);
                  }
                  return;
                }
                if (atFiles.length > 0) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setAtActiveIdx((prev) => (prev + 1) % atFiles.length);
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setAtActiveIdx((prev) => (prev - 1 + atFiles.length) % atFiles.length);
                    return;
                  }
                  if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                    e.preventDefault();
                    const picked = atFiles[Math.min(atActiveIdx, atFiles.length - 1)];
                    if (picked) {
                      handleApplyAtFile(picked);
                    }
                    return;
                  }
                } else if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                  e.preventDefault();
                  if (!atFilesLoading) {
                    setManualAtOpen(false);
                    if (detectedAt) {
                      setDismissedAtKey(`${detectedAt.start}:${text}`);
                    }
                  }
                  return;
                }
              }

              if (slashMenuOpen) {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setManualSlashOpen(false);
                  if (detectedSlash) {
                    setDismissedSlashText(text);
                  }
                  return;
                }
                if (slashEntries.length > 0) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSlashActiveIdx((prev) => (prev + 1) % slashEntries.length);
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSlashActiveIdx((prev) => (prev - 1 + slashEntries.length) % slashEntries.length);
                    return;
                  }
                  if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                    e.preventDefault();
                    const picked =
                      slashEntries[Math.min(slashActiveIdx, slashEntries.length - 1)];
                    if (picked) {
                      handleApplySlashEntry(picked);
                    }
                    return;
                  }
                } else if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
                  e.preventDefault();
                  setManualSlashOpen(false);
                  if (detectedSlash) {
                    setDismissedSlashText(text);
                  }
                  return;
                }
              }

              if (e.key === "Enter" && !e.shiftKey) {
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
                      ? "Agent 运行中：输入 @ 引用文件、/ 唤起模板，Enter 加入待发队列，⌘+Enter 打断发送…"
                      : "Agent running: @ to mention files, / for templates, Enter to queue, ⌘+Enter to interrupt…"
                    : isZh
                      ? `给 ${harnessLabel} 发指令（输入 @ 引用文件、/ 唤起模板，支持粘贴图片，Enter 发送）…`
                      : `Message ${harnessLabel} (@ to mention files, / for templates, paste images, Enter to send)…`
            }
            sx={{ fontSize: 14, py: 0.75 }}
          />

          {/* Responsive action row: collapses terminal label <=485px, tightens pills <=420px, wraps cleanly <340px */}
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
            useFlexGap
            sx={{
              mt: 0.75,
              minWidth: 0,
              columnGap: 0.75,
              rowGap: 0.6,
              flexWrap: "wrap",
              "@container (max-width: 420px)": {
                columnGap: 0.5,
              },
            }}
          >
            <Stack
              direction="row"
              useFlexGap
              alignItems="center"
              sx={{
                minWidth: 0,
                columnGap: 0.35,
                rowGap: 0.45,
                flexWrap: "nowrap",
                "@container (max-width: 420px)": {
                  columnGap: 0.25,
                },
                "@container (max-width: 340px)": {
                  flexWrap: "wrap",
                },
              }}
            >
              <Tooltip title={isZh ? "上传图片（也可直接 Cmd+V 粘贴截图或拖拽）" : "Attach image (or paste / drop)"}>
                <Box component="span" sx={{ display: "inline-flex", flexShrink: 0 }}>
                  <IconButton
                    size="small"
                    disabled={disabled}
                    onClick={() => fileInputRef.current?.click()}
                    sx={{
                      width: 28,
                      height: 28,
                      flexShrink: 0,
                      color: attachments.length > 0 ? "primary.main" : "text.secondary",
                      "&:hover": { color: "primary.main", bgcolor: "action.hover" },
                      "@container (max-width: 420px)": {
                        width: 26,
                        height: 26,
                      },
                    }}
                  >
                    <AddPhotoAlternateOutlinedIcon sx={{ fontSize: 18 }} />
                  </IconButton>
                </Box>
              </Tooltip>

              <Tooltip title={isZh ? "快捷指令模板 (输入 / 唤起)" : "Prompt Templates (type /)"}>
                <Box component="span" sx={{ display: "inline-flex", flexShrink: 0 }}>
                  <IconButton
                    size="small"
                    disabled={disabled}
                    onClick={() => {
                      setManualAtOpen(false);
                      setManualSlashOpen((prev) => {
                        const next = !prev;
                        if (next) {
                          setDismissedSlashText(null);
                          inputRef.current?.focus();
                        }
                        return next;
                      });
                    }}
                    sx={{
                      width: 28,
                      height: 28,
                      flexShrink: 0,
                      borderRadius: "8px",
                      fontFamily: '"JetBrains Mono", monospace',
                      fontWeight: 700,
                      fontSize: 13.5,
                      color: slashMenuOpen ? "primary.main" : "text.secondary",
                      bgcolor: slashMenuOpen
                        ? (t) =>
                            t.palette.mode === "dark"
                              ? "rgba(138,180,248,0.16)"
                              : "rgba(26,115,232,0.10)"
                        : "transparent",
                      border: "1px solid",
                      borderColor: slashMenuOpen ? "primary.main" : "divider",
                      "&:hover": {
                        color: "primary.main",
                        borderColor: "primary.main",
                        bgcolor: "action.hover",
                      },
                      "@container (max-width: 420px)": {
                        width: 26,
                        height: 26,
                        fontSize: 13,
                      },
                    }}
                  >
                    /
                  </IconButton>
                </Box>
              </Tooltip>

              <Tooltip
                title={
                  isZh
                    ? "引用工作区文件 (输入 @ 唤起)"
                    : "Mention workspace file (type @)"
                }
              >
                <Box component="span" sx={{ display: "inline-flex", flexShrink: 0 }}>
                  <IconButton
                    size="small"
                    disabled={disabled}
                    onClick={handleToggleAtMenuButton}
                    sx={{
                      width: 28,
                      height: 28,
                      flexShrink: 0,
                      borderRadius: "8px",
                      fontFamily: '"JetBrains Mono", monospace',
                      fontWeight: 700,
                      fontSize: 13,
                      color: atMenuOpen ? "primary.main" : "text.secondary",
                      bgcolor: atMenuOpen
                        ? (t) =>
                            t.palette.mode === "dark"
                              ? "rgba(138,180,248,0.16)"
                              : "rgba(26,115,232,0.10)"
                        : "transparent",
                      border: "1px solid",
                      borderColor: atMenuOpen ? "primary.main" : "divider",
                      "&:hover": {
                        color: "primary.main",
                        borderColor: "primary.main",
                        bgcolor: "action.hover",
                      },
                      "@container (max-width: 420px)": {
                        width: 26,
                        height: 26,
                        fontSize: 12.5,
                      },
                    }}
                  >
                    @
                  </IconButton>
                </Box>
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
                    disabled={disabled}
                    onClick={() => setMode(m.id)}
                    sx={{
                      minWidth: 0,
                      px: 1.05,
                      py: 0.3,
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
                      "@container (max-width: 420px)": {
                        px: 0.9,
                        py: 0.25,
                        fontSize: 11.5,
                      },
                    }}
                  >
                    {m.label}
                  </Button>
                );
              })}
            </Stack>

            <Stack
              direction="row"
              useFlexGap
              alignItems="center"
              sx={{
                ml: "auto",
                flexShrink: 0,
                columnGap: 0.65,
                "@container (max-width: 420px)": {
                  columnGap: 0.45,
                },
              }}
            >
              {modelLabel && (
                <>
                  <Tooltip title={isZh ? "点击切换或配置当前模型" : "Switch or configure model"}>
                    <Box component="span" sx={{ display: "inline-flex", flexShrink: 0 }}>
                      <Button
                        size="small"
                        color="inherit"
                        disabled={disabled}
                        data-hando-composer-model="true"
                        onClick={(e) => {
                          if (onSelectModel && (availableModels.length > 0 || defaultModel)) {
                            setModelMenuAnchor(e.currentTarget);
                          } else {
                            onOpenModelSettings?.();
                          }
                        }}
                        sx={{
                          minWidth: 0,
                          height: 28,
                          px: 1,
                          gap: 0.5,
                          borderRadius: "999px",
                          border: "1px solid",
                          borderColor: "divider",
                          bgcolor: (t) =>
                            t.palette.mode === "dark"
                              ? "rgba(255,255,255,0.03)"
                              : "rgba(15,23,42,0.025)",
                          color: "text.secondary",
                          fontFamily: '"JetBrains Mono", monospace',
                          fontSize: 11.5,
                          fontWeight: 500,
                          textTransform: "none",
                          "&:hover": {
                            borderColor: "primary.main",
                            color: "primary.main",
                            bgcolor: "background.paper",
                          },
                          "@container (max-width: 520px)": {
                            px: 0.75,
                            fontSize: 11,
                          },
                        }}
                      >
                        <TuneRoundedIcon sx={{ fontSize: 13.5, flexShrink: 0 }} />
                        <Box
                          component="span"
                          sx={{
                            maxWidth: 180,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                            "@container (max-width: 560px)": {
                              maxWidth: 112,
                            },
                            "@container (max-width: 430px)": {
                              maxWidth: 78,
                            },
                          }}
                        >
                          {modelLabel}
                        </Box>
                        <KeyboardArrowDownRoundedIcon
                          sx={{ fontSize: 14, opacity: 0.75, flexShrink: 0 }}
                        />
                      </Button>
                    </Box>
                  </Tooltip>

                  <Menu
                    anchorEl={modelMenuAnchor}
                    open={Boolean(modelMenuAnchor)}
                    onClose={() => setModelMenuAnchor(null)}
                    anchorOrigin={{ vertical: "top", horizontal: "right" }}
                    transformOrigin={{ vertical: "bottom", horizontal: "right" }}
                    slotProps={{
                      paper: {
                        sx: {
                          borderRadius: "14px",
                          mb: 0.75,
                          minWidth: 220,
                          maxHeight: 320,
                        },
                      },
                    }}
                  >
                    <MenuItem
                      selected={!selectedModelValue}
                      onClick={() => {
                        setModelMenuAnchor(null);
                        void onSelectModel?.("");
                      }}
                      sx={{ fontSize: 12.5, py: 0.85 }}
                    >
                      <Stack
                        direction="row"
                        alignItems="center"
                        justifyContent="space-between"
                        spacing={1.5}
                        sx={{ width: "100%" }}
                      >
                        <Box sx={{ minWidth: 0 }}>
                          <Typography variant="body2" fontSize={12.5} fontWeight={!selectedModelValue ? 600 : 400}>
                            {isZh ? "默认模型" : "Default Model"}
                          </Typography>
                          {defaultModel && (
                            <Typography
                              variant="caption"
                              color="text.secondary"
                              sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 11 }}
                            >
                              {defaultModel}
                            </Typography>
                          )}
                        </Box>
                        {!selectedModelValue && (
                          <CheckRoundedIcon sx={{ fontSize: 15, color: "primary.main", flexShrink: 0 }} />
                        )}
                      </Stack>
                    </MenuItem>

                    {availableModels
                      .filter((m) => Boolean(m && m.trim()))
                      .map((m) => {
                        const isSelected = selectedModelValue === m;
                        return (
                          <MenuItem
                            key={m}
                            selected={isSelected}
                            onClick={() => {
                              setModelMenuAnchor(null);
                              void onSelectModel?.(m);
                            }}
                            sx={{
                              fontFamily: '"JetBrains Mono", monospace',
                              fontSize: 12,
                              py: 0.75,
                            }}
                          >
                            <Stack
                              direction="row"
                              alignItems="center"
                              justifyContent="space-between"
                              spacing={1.5}
                              sx={{ width: "100%" }}
                            >
                              <Box
                                component="span"
                                sx={{
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  fontWeight: isSelected ? 600 : 400,
                                }}
                              >
                                {m}
                              </Box>
                              {isSelected && (
                                <CheckRoundedIcon
                                  sx={{ fontSize: 15, color: "primary.main", flexShrink: 0 }}
                                />
                              )}
                            </Stack>
                          </MenuItem>
                        );
                      })}

                    {onOpenModelSettings && <Divider sx={{ my: 0.5 }} />}
                    {onOpenModelSettings && (
                      <MenuItem
                        onClick={() => {
                          setModelMenuAnchor(null);
                          onOpenModelSettings();
                        }}
                        sx={{ fontSize: 12.5, color: "primary.main", fontWeight: 500, py: 0.8 }}
                      >
                        {isZh ? "自定义 / 管理全部模型…" : "Custom / Manage All Models…"}
                      </MenuItem>
                    )}
                  </Menu>
                </>
              )}

              <Tooltip title={isZh ? "展开右侧交互终端" : "Open interactive terminal"}>
                <Box component="span" sx={{ display: "inline-flex", flexShrink: 0 }}>
                  <IconButton
                    size="small"
                    disabled={disabled}
                    aria-label={isZh ? "展开右侧交互终端" : "Open interactive terminal"}
                    onClick={onOpenTerminal}
                    sx={{
                      width: 28,
                      height: 28,
                      color: "text.secondary",
                      flexShrink: 0,
                      borderRadius: "8px",
                      "&:hover": { color: "primary.main", bgcolor: "action.hover" },
                    }}
                  >
                    <TerminalRoundedIcon sx={{ fontSize: 16 }} />
                  </IconButton>
                </Box>
              </Tooltip>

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
                            px: 1.1,
                            borderRadius: "999px",
                            fontSize: 12,
                            fontWeight: 600,
                            whiteSpace: "nowrap",
                            flexShrink: 0,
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
                            px: 1.2,
                            borderRadius: "999px",
                            fontSize: 12,
                            fontWeight: 600,
                            whiteSpace: "nowrap",
                            flexShrink: 0,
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
                        flexShrink: 0,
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
                        flexShrink: 0,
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
                    flexShrink: 0,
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

      <CustomTemplateManagerDialog
        open={customManagerOpen}
        onClose={() => setCustomManagerOpen(false)}
        templates={promptTemplates}
        currentDraftText={text}
        initialSlash={detectedSlash?.token}
        isZh={isZh}
        onCreateTemplate={async (input) => {
          if (onCreatePromptTemplate) {
            await onCreatePromptTemplate(input);
          }
        }}
        onDeleteTemplate={async (id) => {
          if (onDeletePromptTemplate) {
            await onDeletePromptTemplate(id);
          }
        }}
        onInsertTemplateContent={(content) => {
          const nextVal = interpolatePromptTemplate(content, {
            branch: gitBranch,
            workspace: workspacePath,
            changedFiles,
            isZh,
          });
          setMode("run");
          setText(nextVal);
          setCaretPos(nextVal.length);
          focusInputAtEnd();
        }}
      />
    </Box>
    </Box>
  );
});
