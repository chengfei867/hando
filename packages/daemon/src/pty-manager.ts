import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { buildEnrichedPath } from "@hando/adapters";

const PYTHON_PTY_SHIM = `
import base64, errno, fcntl, json, os, pty, select, signal, struct, sys, termios

cmd = json.loads(sys.argv[1])
cols = int(sys.argv[2])
rows = int(sys.argv[3])

pid, master_fd = pty.fork()
if pid == 0:
    os.environ["TERM"] = "xterm-256color"
    os.environ["COLORTERM"] = "truecolor"
    os.execvp(cmd[0], cmd)

signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))

def set_size(fd, r, c):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", r, c, 0, 0))
    except OSError:
        pass

set_size(master_fd, rows, cols)
stdin_fd = sys.stdin.fileno()
stdout_buf = sys.stdout.buffer
buf = b""

def emit(obj):
    stdout_buf.write((json.dumps(obj) + "\\n").encode("utf-8"))
    stdout_buf.flush()

try:
    while True:
        rlist, _, _ = select.select([master_fd, stdin_fd], [], [], 0.25)
        if master_fd in rlist:
            try:
                data = os.read(master_fd, 4096)
                if not data:
                    break
                emit({"t": "o", "d": base64.b64encode(data).decode("ascii")})
            except OSError as e:
                if e.errno == errno.EIO:
                    break
                raise
        if stdin_fd in rlist:
            chunk = os.read(stdin_fd, 4096)
            if not chunk:
                break
            buf += chunk
            while b"\\n" in buf:
                line, buf = buf.split(b"\\n", 1)
                if not line.strip():
                    continue
                try:
                    msg = json.loads(line.decode("utf-8"))
                    if msg.get("t") == "i":
                        os.write(master_fd, base64.b64decode(msg["d"]))
                    elif msg.get("t") == "r":
                        set_size(master_fd, int(msg["r"]), int(msg["c"]))
                except Exception:
                    pass
        wpid, status = os.waitpid(pid, os.WNOHANG)
        if wpid == pid:
            code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (status >> 8)
            emit({"t": "x", "c": code})
            sys.exit(0)
finally:
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        pass
    try:
        os.close(master_fd)
    except OSError:
        pass
`;

export interface PtyCallbacks {
  onData: (sessionId: string, data: string) => void;
  onExit: (sessionId: string, exitCode: number | null) => void;
}

interface PtyEntry {
  sessionId: string;
  proc: ChildProcessWithoutNullStreams;
  command: string;
  cwd: string;
}

export class PtyManager {
  private readonly sessions = new Map<string, PtyEntry>();
  private readonly callbacks: PtyCallbacks;
  private readonly killGraceMs: number;

  constructor(callbacks: PtyCallbacks, options?: { killGraceMs?: number }) {
    this.callbacks = callbacks;
    this.killGraceMs = options?.killGraceMs ?? 1500;
  }

  open(options: {
    sessionId: string;
    command: string;
    args: string[];
    cwd: string;
    cols?: number;
    rows?: number;
    env?: Record<string, string>;
  }): { command: string; cwd: string } {
    this.close(options.sessionId);

    const cols = Math.max(20, Math.min(300, options.cols ?? 100));
    const rows = Math.max(8, Math.min(120, options.rows ?? 30));
    const cmdArray = [options.command, ...options.args];

    const cleanEnv: Record<string, string | undefined> = {
      ...process.env,
      PATH: buildEnrichedPath(process.env.PATH),
    };
    // Strip pnpm-injected npm_config_* variables so shells / npm / codex inside the embedded
    // terminal don't spam `npm warn Unknown env config "workspace-concurrency" / "stream"`.
    for (const key of Object.keys(cleanEnv)) {
      if (
        /^npm_config_(?:workspace_concurrency|recursive|verify_deps_before_run|stream|npm_globalconfig|_jsr_registry|_baidu_registry)$/i.test(
          key,
        ) ||
        /^npm_(?:lifecycle|package|execpath|node_execpath|command)/i.test(key)
      ) {
        delete cleanEnv[key];
      }
    }

    const proc = spawn("python3", ["-u", "-c", PYTHON_PTY_SHIM, JSON.stringify(cmdArray), String(cols), String(rows)], {
      cwd: options.cwd,
      env: { ...cleanEnv, ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdoutRemainder = "";
    let exited = false;

    const handleExit = (code: number | null) => {
      if (exited) return;
      exited = true;
      this.sessions.delete(options.sessionId);
      this.callbacks.onExit(options.sessionId, code);
    };

    proc.stdout.on("data", (chunk: Buffer) => {
      stdoutRemainder += chunk.toString("utf-8");
      let idx = stdoutRemainder.indexOf("\n");
      while (idx !== -1) {
        const line = stdoutRemainder.slice(0, idx).trim();
        stdoutRemainder = stdoutRemainder.slice(idx + 1);
        if (line) {
          try {
            const msg = JSON.parse(line) as { t: string; d?: string; c?: number };
            if (msg.t === "o" && msg.d) {
              const decoded = Buffer.from(msg.d, "base64").toString("utf-8");
              this.callbacks.onData(options.sessionId, decoded);
            } else if (msg.t === "x") {
              handleExit(typeof msg.c === "number" ? msg.c : 0);
            }
          } catch {
            // ignore non-json noise
          }
        }
        idx = stdoutRemainder.indexOf("\n");
      }
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf-8");
      if (text.trim()) {
        this.callbacks.onData(options.sessionId, `\r\n[pty stderr] ${text}`);
      }
    });

    proc.on("close", (code) => handleExit(code));
    proc.on("error", (err) => {
      this.callbacks.onData(options.sessionId, `\r\n[pty error] ${err.message}\r\n`);
      handleExit(1);
    });

    this.sessions.set(options.sessionId, {
      sessionId: options.sessionId,
      proc,
      command: cmdArray.join(" "),
      cwd: options.cwd,
    });

    return { command: cmdArray.join(" "), cwd: options.cwd };
  }

  write(sessionId: string, data: string): void {
    const entry = this.sessions.get(sessionId);
    if (!entry || entry.proc.exitCode !== null || entry.proc.signalCode !== null) return;
    const payload = JSON.stringify({ t: "i", d: Buffer.from(data, "utf-8").toString("base64") });
    entry.proc.stdin.write(`${payload}\n`);
  }

  resize(sessionId: string, cols: number, rows: number): void {
    const entry = this.sessions.get(sessionId);
    if (!entry || entry.proc.exitCode !== null || entry.proc.signalCode !== null) return;
    const payload = JSON.stringify({
      t: "r",
      c: Math.max(20, Math.min(300, Math.floor(cols))),
      r: Math.max(8, Math.min(120, Math.floor(rows))),
    });
    entry.proc.stdin.write(`${payload}\n`);
  }

  close(sessionId: string): void {
    const entry = this.sessions.get(sessionId);
    if (!entry) return;
    this.sessions.delete(sessionId);
    const { proc } = entry;
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    try {
      proc.kill("SIGTERM");
    } catch {
      // ignore
    }
    const timer = setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill("SIGKILL");
        } catch {
          // ignore
        }
      }
    }, this.killGraceMs);
    timer.unref?.();
    proc.once("close", () => clearTimeout(timer));
  }

  closeAll(): void {
    for (const sessionId of Array.from(this.sessions.keys())) {
      this.close(sessionId);
    }
  }
}
