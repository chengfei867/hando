import type {
  HarnessDetectionResult,
  HarnessId,
  HarnessModelConfig,
  HarnessQuotaSnapshot,
} from "./harness.js";
import type {
  ForkCompareGroup,
  PromptTemplate,
  QueuedPromptItem,
  SubagentSummary,
  TaskWorkspace,
  UnifiedEvent,
} from "./session.js";

export type StageTab = "browser" | "terminal" | "diff" | "files";

export type GitFileStatusCode = "M" | "A" | "D" | "R" | "?";

export interface GitChangedFile {
  path: string;
  oldPath?: string;
  status: GitFileStatusCode;
  staged: boolean;
}

export interface GitFileDiffResponse {
  path: string;
  oldPath?: string;
  status: GitFileStatusCode;
  isBinary: boolean;
  truncated: boolean;
  additions: number;
  deletions: number;
  diff: string;
}

export interface WorkspaceFileEntry {
  path: string;
  status?: GitFileStatusCode;
  size?: number;
}

export interface WorkspaceFileContentResponse {
  path: string;
  absPath: string;
  language: string;
  totalLines: number;
  truncated: boolean;
  isBinary: boolean;
  content: string;
}

export type BrowserTakeoverMode = "agent" | "human";

export interface BrowserConsoleEntry {
  level: string;
  text: string;
  timestamp: string;
}

export interface BrowserStageState {
  sessionId: string;
  status: "stopped" | "starting" | "running" | "error";
  currentUrl: string;
  title?: string;
  cdpEndpoint?: string;
  executablePath?: string;
  mcpConfigPath?: string;
  takeoverMode: BrowserTakeoverMode;
  attachedHarnessId?: HarnessId;
  viewportWidth: number;
  viewportHeight: number;
  lastError?: string;
  consoleLogs: BrowserConsoleEntry[];
}

export type WsServerMessage =
  | { type: "task_updated"; task: TaskWorkspace }
  | { type: "fork_group_updated"; group: ForkCompareGroup }
  | { type: "prompt_templates_updated"; templates: PromptTemplate[] }
  | { type: "models_updated"; harnessModels: HarnessModelConfig }
  | { type: "harnesses_updated"; harnesses: HarnessDetectionResult[] }
  | {
      type: "harness_upgrade_progress";
      harnessId: HarnessId;
      chunk: string;
      done?: boolean;
    }
  | { type: "quotas_updated"; quotas: Record<string, HarnessQuotaSnapshot> }
  | { type: "task_event"; taskId: string; event: UnifiedEvent }
  | {
      type: "task_events_synced";
      taskId: string;
      events: UnifiedEvent[];
      syncedAt: string;
      watching: boolean;
    }
  | {
      type: "task_subagents_updated";
      taskId: string;
      subagents: SubagentSummary[];
    }
  | {
      type: "subagent_events_synced";
      taskId: string;
      subagentId: string;
      subagent: SubagentSummary;
      events: UnifiedEvent[];
      syncedAt: string;
      watching: boolean;
    }
  | {
      type: "task_queue_updated";
      taskId: string;
      queue: QueuedPromptItem[];
    }
  | {
      type: "task_event_patch";
      taskId: string;
      eventId: string;
      content: string;
      thinking?: string;
      thinkingStreaming?: boolean;
      model?: string;
      streaming: boolean;
    }
  | { type: "browser_state"; browser: BrowserStageState }
  | { type: "browser_frame"; data: string; width: number; height: number }
  | { type: "pty_opened"; sessionId: string; command: string; cwd: string }
  | { type: "pty_data"; sessionId: string; data: string }
  | { type: "pty_exit"; sessionId: string; exitCode: number | null }
  | { type: "error"; message: string };

export type WsClientMessage =
  | {
      type: "pty_open";
      sessionId: string;
      taskId?: string;
      harnessId?: HarnessId | "shell";
      model?: string;
      cwd?: string;
      cols: number;
      rows: number;
    }
  | { type: "pty_input"; sessionId: string; data: string }
  | { type: "pty_resize"; sessionId: string; cols: number; rows: number }
  | { type: "pty_close"; sessionId: string }
  | {
      type: "browser_mouse";
      action: "mousePressed" | "mouseReleased" | "mouseMoved" | "mouseWheel";
      x: number;
      y: number;
      button?: "left" | "right" | "middle";
      clickCount?: number;
      deltaX?: number;
      deltaY?: number;
    }
  | {
      type: "browser_key";
      action: "keyDown" | "keyUp" | "char";
      key?: string;
      code?: string;
      text?: string;
    }
  | {
      type: "browser_resize";
      width: number;
      height: number;
    }
  | {
      type: "session_watch";
      taskId: string;
    }
  | {
      type: "session_unwatch";
      taskId?: string;
    }
  | {
      type: "subagent_watch";
      taskId: string;
      subagentId: string;
    }
  | {
      type: "subagent_unwatch";
      taskId?: string;
      subagentId?: string;
    };
