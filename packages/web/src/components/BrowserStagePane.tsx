import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  IconButton,
  InputBase,
  LinearProgress,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import ArrowBackRoundedIcon from "@mui/icons-material/ArrowBackRounded";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import RefreshRoundedIcon from "@mui/icons-material/RefreshRounded";
import PanToolAltRoundedIcon from "@mui/icons-material/PanToolAltRounded";
import SmartToyRoundedIcon from "@mui/icons-material/SmartToyRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import StopRoundedIcon from "@mui/icons-material/StopRounded";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import PublicRoundedIcon from "@mui/icons-material/PublicRounded";
import KeyboardReturnRoundedIcon from "@mui/icons-material/KeyboardReturnRounded";
import type { BrowserStageState, WsClientMessage } from "@hando/protocol";

export interface BrowserFramePayload {
  data: string;
  width: number;
  height: number;
}

interface BrowserStagePaneProps {
  browser: BrowserStageState | null;
  subscribeBrowserFrame: (listener: (frame: BrowserFramePayload | null) => void) => () => void;
  stageSize: string;
  sendWs: (msg: WsClientMessage) => void;
  onStart: (url?: string) => Promise<void>;
  onStop: () => Promise<void>;
  onNavigate: (url: string) => Promise<void>;
  onPageAction: (action: "back" | "forward" | "reload") => Promise<void>;
  onToggleTakeover: () => Promise<void>;
  onCopy: (text: string) => void;
  getHarnessLabel: (id: string) => string;
  isZh: boolean;
}

export function BrowserStagePane({
  browser,
  subscribeBrowserFrame,
  stageSize,
  sendWs,
  onStart,
  onStop,
  onNavigate,
  onPageAction,
  onToggleTakeover,
  onCopy,
  getHarnessLabel,
  isZh,
}: BrowserStagePaneProps) {
  const viewportBoxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [urlDraft, setUrlDraft] = useState(browser?.currentUrl ?? "https://example.com");
  const [editingUrl, setEditingUrl] = useState(false);
  const [navigating, setNavigating] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!editingUrl && browser?.currentUrl) {
      setUrlDraft(browser.currentUrl);
    }
  }, [browser?.currentUrl, editingUrl]);

  const isRunning = browser?.status === "running";
  const isStarting = browser?.status === "starting" || busy;
  const isHuman = browser?.takeoverMode === "human";

  // Dynamically sync real Chromium viewport to fill 100% of the canvas area cleanly.
  // Guard against recursive webdriver pages (e.g. if shared browser ever opens Hando itself).
  const syncViewportSize = useCallback(() => {
    if ((window as unknown as Record<string, unknown>).__HANDO_MANAGED_BROWSER__) return;
    const box = viewportBoxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    if (rect.width < 200 || rect.height < 280) return;
    const targetW = Math.round(rect.width);
    const targetH = Math.round(rect.height);
    sendWs({ type: "browser_resize", width: targetW, height: targetH });
  }, [sendWs]);

  useEffect(() => {
    const box = viewportBoxRef.current;
    if (!box) return;
    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(syncViewportSize, 180);
    });
    observer.observe(box);
    if (isRunning) {
      timer = window.setTimeout(syncViewportSize, 140);
    }
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [isRunning, stageSize, syncViewportSize]);

  // Direct pub/sub frame rendering onto Canvas (zero root App re-renders at 15fps)
  // with cancelled + sequence guards against out-of-order async image decoding.
  useEffect(() => {
    if (!isRunning) return;
    let cancelled = false;
    let latestSeq = 0;

    const unsubscribe = subscribeBrowserFrame((frame) => {
      const seq = ++latestSeq;
      if (!frame) {
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (canvas && ctx) {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
        return;
      }

      const img = new Image();
      img.onload = () => {
        if (cancelled || seq !== latestSeq) return;
        const canvas = canvasRef.current;
        const ctx = canvas?.getContext("2d");
        if (!canvas || !ctx) return;
        const targetW = img.naturalWidth || frame.width;
        const targetH = img.naturalHeight || frame.height;
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      };
      img.src = `data:image/jpeg;base64,${frame.data}`;
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [isRunning, subscribeBrowserFrame]);

  function toViewportCoords(e: React.MouseEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const viewW = browser?.viewportWidth ?? canvas.width ?? 960;
    const viewH = browser?.viewportHeight ?? canvas.height ?? 760;

    // Account for object-fit: contain letterboxing if any
    const scale = Math.min(rect.width / viewW, rect.height / viewH);
    const renderedW = viewW * scale;
    const renderedH = viewH * scale;
    const offsetX = (rect.width - renderedW) / 2;
    const offsetY = (rect.height - renderedH) / 2;

    const relX = (e.clientX - rect.left - offsetX) / scale;
    const relY = (e.clientY - rect.top - offsetY) / scale;

    return {
      x: Math.max(0, Math.min(viewW, relX)),
      y: Math.max(0, Math.min(viewH, relY)),
    };
  }

  function handleCanvasMouse(
    action: "mousePressed" | "mouseReleased" | "mouseMoved",
    e: React.MouseEvent<HTMLCanvasElement>,
  ) {
    if (!isHuman || !isRunning) return;
    if (action === "mousePressed") {
      canvasRef.current?.focus();
    }
    const { x, y } = toViewportCoords(e);
    const button = e.button === 2 ? "right" : e.button === 1 ? "middle" : "left";
    sendWs({ type: "browser_mouse", action, x, y, button, clickCount: 1 });
  }

  function handleCanvasWheel(e: React.WheelEvent<HTMLCanvasElement>) {
    if (!isHuman || !isRunning) return;
    const { x, y } = toViewportCoords(e);
    sendWs({
      type: "browser_mouse",
      action: "mouseWheel",
      x,
      y,
      deltaX: e.deltaX,
      deltaY: e.deltaY,
    });
  }

  function handleCanvasKeyDown(e: React.KeyboardEvent<HTMLCanvasElement>) {
    if (!isHuman || !isRunning) return;
    e.preventDefault();
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      sendWs({ type: "browser_key", action: "char", key: e.key, code: e.code, text: e.key });
    } else {
      sendWs({ type: "browser_key", action: "keyDown", key: e.key, code: e.code });
      sendWs({ type: "browser_key", action: "keyUp", key: e.key, code: e.code });
    }
  }

  async function handleStartClick() {
    setBusy(true);
    try {
      await onStart(urlDraft);
      window.setTimeout(syncViewportSize, 220);
    } finally {
      setBusy(false);
    }
  }

  async function submitNavigate(e?: React.FormEvent) {
    e?.preventDefault();
    const target = urlDraft.trim();
    if (!target) return;
    setEditingUrl(false);
    setNavigating(true);
    try {
      await onNavigate(target);
      window.setTimeout(syncViewportSize, 200);
    } finally {
      setNavigating(false);
    }
  }

  const attachedLabel = browser?.attachedHarnessId
    ? getHarnessLabel(browser.attachedHarnessId)
    : "-";

  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, gap: 1.25 }}>
      <Paper
        variant="outlined"
        component="form"
        onSubmit={submitNavigate}
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 0.5,
          px: 0.75,
          py: 0.4,
          borderRadius: "12px",
          bgcolor: "action.hover",
          borderColor: editingUrl ? "primary.main" : "divider",
          transition: "border-color 160ms ease",
        }}
      >
        <Tooltip title={isZh ? "后退" : "Back"}>
          <span>
            <IconButton size="small" disabled={!isRunning} onClick={() => void onPageAction("back")}>
              <ArrowBackRoundedIcon sx={{ fontSize: 17 }} />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={isZh ? "前进" : "Forward"}>
          <span>
            <IconButton size="small" disabled={!isRunning} onClick={() => void onPageAction("forward")}>
              <ArrowForwardRoundedIcon sx={{ fontSize: 17 }} />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={isZh ? "刷新页面" : "Reload"}>
          <span>
            <IconButton size="small" disabled={!isRunning} onClick={() => void onPageAction("reload")}>
              <RefreshRoundedIcon sx={{ fontSize: 17 }} />
            </IconButton>
          </span>
        </Tooltip>

        <InputBase
          value={urlDraft}
          onFocus={() => setEditingUrl(true)}
          onBlur={() => setEditingUrl(false)}
          onChange={(e) => setUrlDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submitNavigate();
            }
          }}
          placeholder={isZh ? "输入网址并按 Enter 访问…" : "Enter URL and press Enter…"}
          sx={{
            flex: 1,
            fontSize: 12.5,
            fontFamily: '"JetBrains Mono", monospace',
            px: 0.75,
          }}
        />

        <Tooltip title={isZh ? "访问该网址 (Enter)" : "Go (Enter)"}>
          <span>
            <IconButton
              type="submit"
              size="small"
              color="primary"
              disabled={navigating || !urlDraft.trim()}
            >
              {navigating ? (
                <CircularProgress size={14} />
              ) : (
                <KeyboardReturnRoundedIcon sx={{ fontSize: 17 }} />
              )}
            </IconButton>
          </span>
        </Tooltip>

        {isRunning ? (
          <Tooltip title={isZh ? "关闭共享浏览器" : "Stop browser"}>
            <IconButton size="small" color="error" onClick={() => void onStop()}>
              <StopRoundedIcon sx={{ fontSize: 17 }} />
            </IconButton>
          </Tooltip>
        ) : (
          <Button
            size="small"
            variant="contained"
            disabled={isStarting}
            startIcon={
              isStarting ? <CircularProgress size={14} color="inherit" /> : <PlayArrowRoundedIcon />
            }
            onClick={() => void handleStartClick()}
            sx={{ px: 1.5, height: 30 }}
          >
            {isStarting ? (isZh ? "启动中…" : "Starting…") : isZh ? "启动" : "Start"}
          </Button>
        )}
      </Paper>

      <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1}>
        <Chip
          size="small"
          icon={isHuman ? <PanToolAltRoundedIcon /> : <SmartToyRoundedIcon />}
          label={
            isHuman
              ? isZh
                ? "人工接管中（可直接点击/输入）"
                : "Human Takeover Active"
              : isZh
                ? `Agent 共享托管 · ${attachedLabel}`
                : `Agent Shared · ${attachedLabel}`
          }
          color={isHuman ? "warning" : isRunning ? "success" : "default"}
          variant={isHuman ? "filled" : "outlined"}
        />

        <Button
          size="small"
          variant={isHuman ? "contained" : "outlined"}
          color={isHuman ? "warning" : "primary"}
          disabled={!isRunning}
          startIcon={isHuman ? <SmartToyRoundedIcon /> : <PanToolAltRoundedIcon />}
          onClick={() => void onToggleTakeover()}
        >
          {isHuman ? (isZh ? "交还给 Agent" : "Hand Back") : isZh ? "人工接管" : "Take Over"}
        </Button>
      </Stack>

      {isHuman && isRunning && (
        <Alert severity="warning" sx={{ py: 0.25, borderRadius: "10px", fontSize: 12 }}>
          {isZh
            ? "点击下方画面即可操作网页、登录或输入；提示：点右上角「宽屏」或「全屏展开」可获得完整大屏浏览体验。"
            : "Click the live canvas to interact directly. Use Wide or Fullscreen for full desktop browsing."}
        </Alert>
      )}

      {browser?.lastError && (
        <Alert severity="error" sx={{ py: 0.25, borderRadius: "10px", fontSize: 12 }}>
          {browser.lastError}
        </Alert>
      )}

      <Box
        ref={viewportBoxRef}
        sx={{
          flex: 1,
          minHeight: 0,
          borderRadius: "12px",
          overflow: "hidden",
          border: "1px solid",
          borderColor: isHuman && isRunning ? "warning.main" : "divider",
          bgcolor: (theme) => (theme.palette.mode === "dark" ? "#0E0F11" : "#F8FAFD"),
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          position: "relative",
        }}
      >
        {(navigating || isStarting) && (
          <LinearProgress
            sx={{ position: "absolute", top: 0, left: 0, right: 0, height: 2.5, zIndex: 2 }}
          />
        )}

        {isRunning ? (
          <canvas
            ref={canvasRef}
            tabIndex={0}
            onMouseDown={(e) => handleCanvasMouse("mousePressed", e)}
            onMouseUp={(e) => handleCanvasMouse("mouseReleased", e)}
            onMouseMove={(e) => {
              if (e.buttons > 0) handleCanvasMouse("mouseMoved", e);
            }}
            onWheel={handleCanvasWheel}
            onKeyDown={handleCanvasKeyDown}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "contain",
              cursor: isHuman ? "pointer" : "default",
              outline: "none",
              display: "block",
            }}
          />
        ) : (
          <Stack spacing={2} alignItems="center" sx={{ p: 4, textAlign: "center", maxWidth: 340 }}>
            <PublicRoundedIcon sx={{ fontSize: 44, color: "text.secondary", opacity: 0.6 }} />
            <Box>
              <Typography variant="subtitle1" fontWeight={600} gutterBottom>
                {isZh ? "共享托管浏览器尚未启动" : "Shared Browser Stopped"}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {isZh
                  ? "点击启动后将拉起自适应分辨率的持久化 Chromium（CDP + Browser MCP），换 Agent 不丢登录态，支持随时人工接管。"
                  : "Launch a responsive persistent Chromium instance exposed via CDP & Browser MCP."}
              </Typography>
            </Box>
            <Button
              variant="contained"
              disabled={isStarting}
              startIcon={
                isStarting ? <CircularProgress size={16} color="inherit" /> : <PlayArrowRoundedIcon />
              }
              onClick={() => void handleStartClick()}
            >
              {isStarting
                ? isZh
                  ? "正在启动 Chromium…"
                  : "Launching Chromium…"
                : isZh
                  ? "启动共享浏览器"
                  : "Launch Shared Browser"}
            </Button>
          </Stack>
        )}
      </Box>

      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ px: 0.5 }}>
        <Tooltip
          title={
            isZh
              ? "点击复制当前共享浏览器 CDP 调试地址"
              : "Click to copy active shared browser CDP endpoint"
          }
        >
          <Typography
            variant="caption"
            color="text.secondary"
            noWrap
            onClick={() => browser?.cdpEndpoint && onCopy(browser.cdpEndpoint)}
            sx={{
              cursor: browser?.cdpEndpoint ? "pointer" : "default",
              "&:hover": browser?.cdpEndpoint ? { color: "primary.main" } : undefined,
            }}
          >
            {browser?.viewportWidth}×{browser?.viewportHeight} · CDP{" "}
            <code>{browser?.cdpEndpoint ?? "http://127.0.0.1:9222"}</code>
          </Typography>
        </Tooltip>
        {browser?.mcpConfigPath && (
          <Button
            size="small"
            variant="text"
            endIcon={<ContentCopyRoundedIcon sx={{ fontSize: 13 }} />}
            onClick={() => onCopy(browser.mcpConfigPath!)}
            sx={{ fontSize: 11.5 }}
          >
            {isZh ? "复制 MCP 路径" : "Copy MCP"}
          </Button>
        )}
      </Stack>
    </Box>
  );
}
