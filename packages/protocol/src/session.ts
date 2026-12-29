import type { HarnessId } from "./harness.js";

export type TaskStatus =
  | "idle"
  | "running"
  | "waiting_approval"
  | "blocked"
  | "completed"
  | "failed";

export interface TaskWorkspace {
  id: string;
  title: string;
  repoPath: string;
  worktreePath?: string;
  branch?: string;
  activeHarnessId: HarnessId;
  harnessSessions?: Partial<Record<HarnessId, string>>;
  decisions: string[];
  deadEnds: string[];
  parentTaskId?: string;
  forkGroupId?: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
}

export interface ForkCompareGroup {
  id: string;
  sourceTaskId?: string;
  prompt: string;
  leftTaskId: string;
  rightTaskId: string;
  createdAt: string;
}

export interface BaseUnifiedEvent {
  id: string;
  taskId: string;
  harnessId: HarnessId;
  timestamp: string;
}

export type UnifiedEvent =
  | (BaseUnifiedEvent & {
      type: "user_message";
      content: string;
    })
  | (BaseUnifiedEvent & {
      type: "assistant_message";
      content: string;
      streaming?: boolean;
    })
  | (BaseUnifiedEvent & {
      type: "tool_call";
      toolName: string;
      inputSummary: string;
    })
  | (BaseUnifiedEvent & {
      type: "tool_result";
      toolName: string;
      ok: boolean;
      outputSummary: string;
    })
  | (BaseUnifiedEvent & {
      type: "approval_request";
      approvalId: string;
      action: string;
      detail: string;
      resolved?: "approved" | "denied";
    })
  | (BaseUnifiedEvent & {
      type: "handoff_created";
      packetId: string;
      fromHarnessId: HarnessId;
      toHarnessId: HarnessId;
      filePath?: string;
      markdown?: string;
    })
  | (BaseUnifiedEvent & {
      type: "system_notice";
      level: "info" | "warn" | "error";
      message: string;
    });
