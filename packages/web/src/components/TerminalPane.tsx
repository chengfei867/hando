import { useCallback, useEffect, useRef, useState } from "react";
import {
  Avatar,
  Box,
  Button,
  FormControl,
  IconButton,
  MenuItem,
  Select,
  Stack,
  Tooltip,
  Typography,
} from "@mui/material";
import TerminalRoundedIcon from "@mui/icons-material/TerminalRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import RestartAltRoundedIcon from "@mui/icons-material/RestartAltRounded";
import VerticalAlignBottomRoundedIcon from "@mui/icons-material/VerticalAlignBottomRounded";
import CleaningServicesRoundedIcon from "@mui/icons-material/CleaningServicesRounded";
import TextIncreaseRoundedIcon from "@mui/icons-material/TextIncreaseRounded";
import TextDecreaseRoundedIcon from "@mui/icons-material/TextDecreaseRounded";
import PowerSettingsNewRoundedIcon from "@mui/icons-material/PowerSettingsNewRounded";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { HarnessDetectionResult, HarnessId, WsClientMessage } from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";
import {
  MOUSE_TRACKING_ONLY_RESET,
  sanitizeNormalBufferPtyInput,
  TERMINAL_MODES_RESET,
} from "../utils/terminalHelpers.js";

export type StageSizeMode = "side" | "wide" | "fullscreen";

interface TerminalPaneProps {
  taskId: string;
  cwd: string;
  activeHarnessId: HarnessId;
  harnesses: HarnessDetectionResult[];
  stageSize: StageSizeMode;
  active?: boolean;
  autoLaunchSignal: number;
  sendWs: (msg: WsClientMessage) => void;
  subscribePty: (
    sessionId: string,
    handlers: {
      onData: (data: string) => void;
      onOpened?: (info: { command: string; cwd: string }) => void;
      onExit?: (code: number | null) => void;
    },
  ) => () => void;
  isZh: boolean;
}

export function TerminalPane({
  taskId,
  cwd,
  activeHarnessId,
  harnesses,
  stageSize,
  active = true,
  autoLaunchSignal,
  sendWs,
  subscribePty,
  isZh,
}: TerminalPaneProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const isZhRef = useRef(isZh);
  isZhRef.current = isZh;
  const lastLaunchSignalRef = useRef(autoLaunchSignal);
  const sessionId = `pty_${taskId}`;

  const [selectedTarget, setSelectedTarget] = useState<HarnessId | "shell">(activeHarnessId);
  const [fontSize, setFontSize] = useState<number>(13);
  const [runningLabel, setRunningLabel] = useState<string>("");
  const [connected, setConnected] = useState(false);

  // Defer xterm DOM mount until the terminal tab has been visible at least once for this session,
  // avoiding 0-dimension xterm initialization inside display:none while staying alive across tab switches.
  const [mountedSessionId, setMountedSessionId] = useState<string>(active ? sessionId : "");
  useEffect(() => {
    if (active || autoLaunchSignal > lastLaunchSignalRef.current) {
      setMountedSessionId(sessionId);
    }
  }, [active, autoLaunchSignal, sessionId]);
  const shouldInitTerm =
    active || autoLaunchSignal > lastLaunchSignalRef.current || mountedSessionId === sessionId;

  useEffect(() => {
    setSelectedTarget(activeHarnessId);
  }, [activeHarnessId]);

  const refitAndSync = useCallback(() => {
    const term = termRef.current;
    const fit = fitRef.current;
    const el = hostRef.current;
    if (!term || !fit || !el || !el.isConnected || el.offsetWidth < 180 || el.offsetHeight < 60) {
      return;
    }
    try {
      const dims = fit.proposeDimensions();
      if (dims && dims.cols >= 20 && dims.rows >= 6) {
        const safeCols = dims.cols > 26 ? dims.cols - 3 : dims.cols;
        if (term.cols !== safeCols || term.rows !== dims.rows) {
          term.resize(safeCols, dims.rows);
        }
        sendWs({ type: "pty_resize", sessionId, cols: safeCols, rows: dims.rows });
      }
    } catch {
      // ignore transient layout transitions
    }
  }, [sendWs, sessionId]);

  useEffect(() => {
    if (!shouldInitTerm) return;
    const el = hostRef.current;
    if (!el) return;

    setConnected(false);
    setRunningLabel("");

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: "bar",
      scrollback: 5000,
      fontSize: 13,
      lineHeight: 1.32,
      letterSpacing: 0,
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, "PingFang SC", monospace',
      theme: {
        background: "#101218",
        foreground: "#E6E9F0",
        cursor: "#8AB4F8",
        cursorAccent: "#101218",
        selectionBackground: "rgba(138, 180, 248, 0.28)",
        black: "#181B23",
        brightBlack: "#646D82",
        red: "#F28B82",
        green: "#81C995",
        yellow: "#FDD663",
        blue: "#8AB4F8",
        magenta: "#C58AF9",
        cyan: "#78D9EC",
        white: "#E6E9F0",
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);

    let disposed = false;
    let bannerPrinted = false;
    let ptyActive = false;
    let settleTimer: number | undefined;
    let animDoneTimer: number | undefined;
    let rafId = 0;

    const fitAndMaybePrintBanner = () => {
      if (disposed || !el.isConnected || el.offsetWidth < 220 || el.offsetHeight < 60) {
        return;
      }
      try {
        const dims = fitAddon.proposeDimensions();
        if (dims && dims.cols >= 20 && dims.rows >= 6) {
          const safeCols = dims.cols > 26 ? dims.cols - 3 : dims.cols;
          if (term.cols !== safeCols || term.rows !== dims.rows) {
            term.resize(safeCols, dims.rows);
          }
          sendWs({ type: "pty_resize", sessionId, cols: safeCols, rows: dims.rows });
        }
      } catch {
        // ignore
      }

      if (!bannerPrinted && !ptyActive && term.cols >= 36) {
        bannerPrinted = true;
        term.writeln(
          isZhRef.current
            ? "\x1b[90m点击上方「启动终端」即可运行 Codex CLI / Claude Code / Antigravity / DeepSeek Harness / OpenCode 或本机 Shell。\x1b[0m"
            : "\x1b[90mClick Launch above to run Codex CLI / Claude Code / Antigravity / DeepSeek Harness / OpenCode or a local shell.\x1b[0m",
        );
        term.writeln(
          isZhRef.current
            ? "\x1b[90m提示：点击右上角舞台标签栏的「宽屏」或「全屏展开」可获得完整宽阔视野，底部状态栏与长输出不再被遮挡。\x1b[0m"
            : "\x1b[90mTip: Use the Wide or Fullscreen buttons in the stage header for full TUI visibility.\x1b[0m",
        );
      }
    };

    const scheduleSettledFit = (delayMs = 120) => {
      if (settleTimer) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(fitAndMaybePrintBanner);
      }, delayMs);
    };

    // Wait for stage expand CSS animation (300ms) or layout width stabilization before initial fit & welcome print
    scheduleSettledFit(140);
    animDoneTimer = window.setTimeout(fitAndMaybePrintBanner, 340);

    const bufferChangeDispose = term.buffer.onBufferChange((buf) => {
      if (!disposed && buf.type === "normal") {
        // Automatically turn off mouse-tracking modes when returning from an alternate-screen TUI back to zsh
        term.write(MOUSE_TRACKING_ONLY_RESET);
      }
    });

    const dataDispose = term.onData((data) => {
      const cleaned = sanitizeNormalBufferPtyInput(data, term.buffer.active.type);
      if (!cleaned) return;
      sendWs({ type: "pty_input", sessionId, data: cleaned });
    });

    const resizeObserver = new ResizeObserver(() => {
      if (disposed || !el.isConnected || el.offsetWidth < 180 || el.offsetHeight < 60) return;
      scheduleSettledFit(90);
    });
    resizeObserver.observe(el);

    termRef.current = term;
    fitRef.current = fitAddon;

    let openTimer: number | undefined;
    const unsubscribe = subscribePty(sessionId, {
      onOpened: (info) => {
        ptyActive = true;
        const shortCmd = info.command.split(" ")[0].split("/").pop() ?? info.command;
        setRunningLabel(shortCmd);
        setConnected(true);
        openTimer = window.setTimeout(() => {
          if (!disposed) {
            refitAndSync();
            term.focus();
          }
        }, 80);
      },
      onData: (data) => {
        ptyActive = true;
        if (!disposed) term.write(data);
      },
      onExit: (code) => {
        setConnected(false);
        setRunningLabel("");
        if (!disposed) {
          term.write(TERMINAL_MODES_RESET);
          const exitText = isZhRef.current
            ? `[进程已结束，退出码 ${code ?? 0}]`
            : `[Process exited with code ${code ?? 0}]`;
          term.writeln(`\r\n\x1b[90m${exitText}\x1b[0m`);
        }
      },
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      if (settleTimer) window.clearTimeout(settleTimer);
      if (animDoneTimer) window.clearTimeout(animDoneTimer);
      if (openTimer) window.clearTimeout(openTimer);
      unsubscribe();
      resizeObserver.disconnect();
      bufferChangeDispose.dispose();
      dataDispose.dispose();
      try {
        term.dispose();
      } catch {
        // Guard against xterm viewport disposal race
      }
      termRef.current = null;
      fitRef.current = null;
    };
  }, [shouldInitTerm, sessionId, sendWs, subscribePty, refitAndSync]);

  // Refit smoothly whenever tab becomes active, stageSize changes, or fontSize changes
  useEffect(() => {
    const term = termRef.current;
    if (term) {
      term.options.fontSize = fontSize;
    }
    if (!active) return;
    const raf = requestAnimationFrame(refitAndSync);
    const t1 = window.setTimeout(refitAndSync, 160);
    const t2 = window.setTimeout(refitAndSync, 340);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [active, stageSize, fontSize, refitAndSync]);

  const launchTerminal = useCallback(
    (targetOverride?: HarnessId | "shell") => {
      const target = targetOverride ?? selectedTarget;
      const term = termRef.current;
      const fit = fitRef.current;
      const el = hostRef.current;
      if (term && fit && el && el.offsetWidth >= 180 && el.offsetHeight >= 60) {
        term.reset();
        term.write(TERMINAL_MODES_RESET);
        try {
          fit.fit();
        } catch {
          // ignore
        }
      } else if (term) {
        term.reset();
        term.write(TERMINAL_MODES_RESET);
      }
      sendWs({
        type: "pty_open",
        sessionId,
        taskId,
        harnessId: target,
        cwd,
        cols: term && term.cols >= 20 ? term.cols : 110,
        rows: term && term.rows >= 6 ? term.rows : 32,
      });
      term?.focus();
    },
    [selectedTarget, sendWs, sessionId, taskId, cwd],
  );

  const disconnectTerminal = useCallback(() => {
    sendWs({ type: "pty_close", sessionId });
    termRef.current?.write(TERMINAL_MODES_RESET);
    setConnected(false);
    setRunningLabel("");
  }, [sendWs, sessionId]);

  useEffect(() => {
    if (autoLaunchSignal > lastLaunchSignalRef.current) {
      lastLaunchSignalRef.current = autoLaunchSignal;
      // Wait for stage 300ms width transition to settle before opening PTY so cols are wide
      const timer = window.setTimeout(() => launchTerminal(activeHarnessId), 330);
      return () => window.clearTimeout(timer);
    }
  }, [autoLaunchSignal, activeHarnessId, launchTerminal]);

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        gap: 1.25,
      }}
    >
      <Stack direction="row" spacing={1} alignItems="center">
        <FormControl size="small" sx={{ flex: 1, minWidth: 0 }}>
          <Select
            value={selectedTarget}
            onChange={(e) => setSelectedTarget(e.target.value as HarnessId | "shell")}
            sx={{ borderRadius: "10px", fontSize: 13 }}
            renderValue={(val) => {
              if (val === "shell") {
                return (
                  <Stack direction="row" spacing={1} alignItems="center">
                    <TerminalRoundedIcon sx={{ fontSize: 18, color: "text.secondary" }} />
                    <Typography variant="body2" fontSize={13}>
                      {isZh ? "本机 Shell (zsh)" : "Local Shell (zsh)"}
                    </Typography>
                  </Stack>
                );
              }
              const acc = HARNESS_ACCENTS[val as HarnessId] ?? HARNESS_ACCENTS.custom;
              const match = harnesses.find((h) => h.id === val);
              return (
                <Stack direction="row" spacing={1} alignItems="center">
                  <Avatar
                    sx={{
                      width: 20,
                      height: 20,
                      bgcolor: acc.bg,
                      color: acc.fg,
                      fontSize: 9.5,
                      fontWeight: 700,
                    }}
                  >
                    {acc.short}
                  </Avatar>
                  <Typography variant="body2" fontSize={13}>
                    {match?.descriptor.displayName ?? val}
                  </Typography>
                </Stack>
              );
            }}
          >
            {harnesses
              .filter((h) => h.installed)
              .map((h) => {
                const acc = HARNESS_ACCENTS[h.id] ?? HARNESS_ACCENTS.custom;
                return (
                  <MenuItem key={h.id} value={h.id}>
                    <Stack direction="row" spacing={1} alignItems="center">
                      <Avatar
                        sx={{
                          width: 20,
                          height: 20,
                          bgcolor: acc.bg,
                          color: acc.fg,
                          fontSize: 9.5,
                          fontWeight: 700,
                        }}
                      >
                        {acc.short}
                      </Avatar>
                      <Typography variant="body2">{h.descriptor.displayName}</Typography>
                    </Stack>
                  </MenuItem>
                );
              })}
            <MenuItem value="shell">
              <Stack direction="row" spacing={1} alignItems="center">
                <TerminalRoundedIcon sx={{ fontSize: 18, color: "text.secondary" }} />
                <Typography variant="body2">
                  {isZh ? "本机 Shell (zsh)" : "Local Shell (zsh)"}
                </Typography>
              </Stack>
            </MenuItem>
          </Select>
        </FormControl>

        <Button
          variant="outlined"
          color="primary"
          size="small"
          startIcon={connected ? <RestartAltRoundedIcon /> : <PlayArrowRoundedIcon />}
          onClick={() => launchTerminal()}
          sx={{
            px: 1.75,
            height: 36,
            whiteSpace: "nowrap",
            bgcolor: (t) => (t.palette.mode === "dark" ? "rgba(138,180,248,0.12)" : "#E8F0FE"),
            borderColor: "transparent",
            "&:hover": {
              bgcolor: (t) => (t.palette.mode === "dark" ? "rgba(138,180,248,0.22)" : "#D2E3FC"),
              borderColor: "transparent",
            },
          }}
        >
          {connected ? (isZh ? "重启" : "Restart") : isZh ? "启动终端" : "Launch"}
        </Button>
      </Stack>

      {/* Crisp zero-clipping macOS-inspired terminal frame */}
      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          borderRadius: "12px",
          overflow: "hidden",
          bgcolor: "#101218",
          border: "1px solid rgba(255,255,255,0.09)",
          boxShadow: "0 8px 28px rgba(0,0,0,0.22)",
        }}
      >
        <Box
          sx={{
            height: 36,
            px: 1.5,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            bgcolor: "#181B23",
            borderBottom: "1px solid rgba(255,255,255,0.07)",
          }}
        >
          <Stack direction="row" spacing={1} alignItems="center" minWidth={0}>
            <Stack direction="row" spacing={0.6}>
              <Box sx={{ width: 9, height: 9, borderRadius: "50%", bgcolor: "#FF5F56" }} />
              <Box sx={{ width: 9, height: 9, borderRadius: "50%", bgcolor: "#FFBD2E" }} />
              <Box sx={{ width: 9, height: 9, borderRadius: "50%", bgcolor: "#27C93F" }} />
            </Stack>
            <Typography
              variant="caption"
              noWrap
              sx={{
                fontFamily: '"JetBrains Mono", monospace',
                fontSize: 11.5,
                color: "rgba(230,233,240,0.72)",
                ml: 0.5,
              }}
            >
              {connected ? `${runningLabel} · ${cwd.split("/").pop() || cwd}` : "PTY"}
            </Typography>
          </Stack>

          <Stack direction="row" spacing={0.25} alignItems="center">
            <Tooltip title={isZh ? "减小字号" : "Smaller font"}>
              <IconButton
                size="small"
                onClick={() => setFontSize((v) => Math.max(11, v - 1))}
                sx={{ color: "rgba(230,233,240,0.68)", p: 0.5 }}
              >
                <TextDecreaseRoundedIcon sx={{ fontSize: 15 }} />
              </IconButton>
            </Tooltip>
            <Tooltip title={isZh ? "增大字号" : "Larger font"}>
              <IconButton
                size="small"
                onClick={() => setFontSize((v) => Math.min(18, v + 1))}
                sx={{ color: "rgba(230,233,240,0.68)", p: 0.5 }}
              >
                <TextIncreaseRoundedIcon sx={{ fontSize: 15 }} />
              </IconButton>
            </Tooltip>
            <Tooltip title={isZh ? "滚动到底部最新输出" : "Scroll to bottom"}>
              <IconButton
                size="small"
                onClick={() => termRef.current?.scrollToBottom()}
                sx={{ color: "rgba(230,233,240,0.68)", p: 0.5 }}
              >
                <VerticalAlignBottomRoundedIcon sx={{ fontSize: 15 }} />
              </IconButton>
            </Tooltip>
            <Tooltip title={isZh ? "清屏" : "Clear"}>
              <IconButton
                size="small"
                onClick={() => termRef.current?.clear()}
                sx={{ color: "rgba(230,233,240,0.68)", p: 0.5 }}
              >
                <CleaningServicesRoundedIcon sx={{ fontSize: 14 }} />
              </IconButton>
            </Tooltip>
            {connected && (
              <Tooltip title={isZh ? "断开终端" : "Disconnect terminal"}>
                <IconButton
                  size="small"
                  onClick={disconnectTerminal}
                  sx={{
                    color: "#F28B82",
                    p: 0.5,
                    "&:hover": { bgcolor: "rgba(242,139,130,0.14)" },
                  }}
                >
                  <PowerSettingsNewRoundedIcon sx={{ fontSize: 15 }} />
                </IconButton>
              </Tooltip>
            )}
          </Stack>
        </Box>

        {/* Zero-padding inner absolute mount ensures FitAddon calculates exact rows/cols with zero bottom clipping */}
        <Box sx={{ position: "relative", flex: 1, minHeight: 0, width: "100%" }}>
          <Box
            ref={hostRef}
            sx={{
              position: "absolute",
              inset: "8px 10px 10px 12px",
              "& .xterm": { height: "100%" },
              "& .xterm-viewport": { overflowY: "auto !important" },
            }}
          />
        </Box>
      </Box>
    </Box>
  );
}
