import { useEffect, useRef, useState } from "react";
import {
  Box,
  Button,
  FormControl,
  MenuItem,
  Select,
  Stack,
  Typography,
} from "@mui/material";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import RestartAltRoundedIcon from "@mui/icons-material/RestartAltRounded";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { HarnessDetectionResult, HarnessId, WsClientMessage } from "@hando/protocol";

interface TerminalPaneProps {
  taskId: string;
  cwd: string;
  activeHarnessId: HarnessId;
  harnesses: HarnessDetectionResult[];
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
  sendWs,
  subscribePty,
  isZh,
}: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const sessionId = `pty_${taskId}`;

  const [selectedTarget, setSelectedTarget] = useState<HarnessId | "shell">(activeHarnessId);
  const [runningCmd, setRunningCmd] = useState<string>("");
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    setSelectedTarget(activeHarnessId);
  }, [activeHarnessId]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      lineHeight: 1.35,
      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Monaco, monospace',
      theme: {
        background: "#111318",
        foreground: "#E8EAED",
        cursor: "#A8C7FA",
        selectionBackground: "rgba(168, 199, 250, 0.28)",
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);
    fitAddon.fit();

    term.writeln(
      isZh
        ? "\x1b[90m点击上方「启动终端」即可直接运行 Codex / Claude / agy(duagy) / dsh / OpenCode 或本机 Shell。\x1b[0m"
        : "\x1b[90mClick Launch to open an interactive PTY for any installed harness or shell.\x1b[0m",
    );

    const dataDispose = term.onData((data) => {
      sendWs({ type: "pty_input", sessionId, data });
    });

    const resizeObserver = new ResizeObserver(() => {
      try {
        fitAddon.fit();
        sendWs({ type: "pty_resize", sessionId, cols: term.cols, rows: term.rows });
      } catch {
        // ignore layout glitches during pane collapse
      }
    });
    resizeObserver.observe(el);

    termRef.current = term;
    fitRef.current = fitAddon;

    const unsubscribe = subscribePty(sessionId, {
      onOpened: (info) => {
        setRunningCmd(info.command);
        setConnected(true);
      },
      onData: (data) => {
        term.write(data);
      },
      onExit: (code) => {
        setConnected(false);
        term.writeln(`\r\n\x1b[90m[进程已结束，退出码 ${code ?? 0}]\x1b[0m`);
      },
    });

    return () => {
      unsubscribe();
      resizeObserver.disconnect();
      dataDispose.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [sessionId, sendWs, subscribePty, isZh]);

  function launchTerminal() {
    const term = termRef.current;
    const fit = fitRef.current;
    if (term && fit) {
      term.clear();
      fit.fit();
    }
    sendWs({
      type: "pty_open",
      sessionId,
      taskId,
      harnessId: selectedTarget,
      cwd,
      cols: term?.cols ?? 100,
      rows: term?.rows ?? 28,
    });
    term?.focus();
  }

  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", gap: 1.5 }}>
      <Stack direction="row" spacing={1} alignItems="center">
        <FormControl size="small" sx={{ flex: 1 }}>
          <Select
            value={selectedTarget}
            onChange={(e) => setSelectedTarget(e.target.value as HarnessId | "shell")}
            sx={{ borderRadius: 3, fontSize: 13 }}
          >
            {harnesses.map((h) => (
              <MenuItem key={h.id} value={h.id}>
                {h.descriptor.displayName} {h.installed ? (isZh ? "（已就绪）" : "(Ready)") : (isZh ? "（未安装）" : "(Not found)")}
              </MenuItem>
            ))}
            <MenuItem value="shell">{isZh ? "本机 Shell (zsh)" : "Local Shell (zsh)"}</MenuItem>
          </Select>
        </FormControl>

        <Button
          variant="contained"
          size="small"
          startIcon={connected ? <RestartAltRoundedIcon /> : <PlayArrowRoundedIcon />}
          onClick={launchTerminal}
          sx={{ px: 2, height: 38 }}
        >
          {connected ? (isZh ? "重启终端" : "Restart") : isZh ? "启动终端" : "Launch"}
        </Button>
      </Stack>

      {runningCmd && (
        <Typography
          variant="caption"
          color="text.secondary"
          sx={{ fontFamily: '"JetBrains Mono", monospace', px: 0.5 }}
          noWrap
        >
          $ {runningCmd} · {cwd}
        </Typography>
      )}

      <Box
        ref={containerRef}
        sx={{
          flex: 1,
          minHeight: 300,
          borderRadius: 3,
          overflow: "hidden",
          bgcolor: "#111318",
          p: 1,
        }}
      />
    </Box>
  );
}
