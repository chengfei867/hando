// Disable all xterm mouse-tracking (X10/VT200/Button/Any-Event/SGR/URXVT), focus reporting,
// bracketed paste, and alt-screen modes whenever a TUI exits or restarts so mouse moves never
// leak `35;col;rowM` escape sequences into a subsequent shell prompt.
export const TERMINAL_MODES_RESET =
  "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1005l\x1b[?1006l\x1b[?1015l\x1b[?2004l\x1b[?1049l\x1b[?25h";

export const MOUSE_TRACKING_ONLY_RESET =
  "\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1004l\x1b[?1005l\x1b[?1006l\x1b[?1015l";

// eslint-disable-next-line no-control-regex
const SGR_OR_URXVT_MOUSE_SEQ_RE = /\x1b\[<?\d+;\d+;\d+[Mm]/g;
// eslint-disable-next-line no-control-regex
const FOCUS_REPORT_SEQ_RE = /\x1b\[[IO]/g;

/**
 * Strip SGR/URXVT mouse-tracking and focus-reporting sequences whenever xterm is on the
 * `normal` shell buffer (e.g. after a child TUI inside zsh crashed or exited via SIGINT
 * without resetting `?1003h` / `?1006h`), preventing `35;88;1M...` from flooding the shell prompt.
 * Full-screen TUIs (`alternate` buffer) receive 100% of mouse events untouched.
 */
export function sanitizeNormalBufferPtyInput(
  data: string,
  bufferType: "normal" | "alternate" | string,
): string {
  if (bufferType === "alternate" || !data.includes("\x1b[")) {
    return data;
  }
  return data.replace(SGR_OR_URXVT_MOUSE_SEQ_RE, "").replace(FOCUS_REPORT_SEQ_RE, "");
}
