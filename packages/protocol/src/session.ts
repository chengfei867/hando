import type { HarnessId } from "./harness.js";

export type TaskStatus =
  | "idle"
  | "running"
  | "waiting_approval"
  | "blocked"
  | "completed"
  | "failed";

export type HandoffTransferMode = "fork" | "transfer";

export interface ImportedSessionOrigin {
  harnessId: HarnessId;
  externalId: string;
  sourcePath: string;
  importedAt: string;
}

export interface DiscoveredExternalSession {
  harnessId: HarnessId;
  externalId: string;
  title: string;
  repoPath: string;
  branch?: string;
  model?: string;
  messageCount: number;
  updatedAt: string;
  sourcePath: string;
  alreadyImported: boolean;
}

export interface TaskContextSeed {
  filePath?: string;
  inlineContext?: string;
  rewoundAt: string;
  keptTurns: number;
}

export interface TaskWorkspace {
  id: string;
  title: string;
  autoTitle?: boolean;
  repoPath: string;
  worktreePath?: string;
  branch?: string;
  activeHarnessId: HarnessId;
  harnessSessions?: Partial<Record<HarnessId, string>>;
  pendingContextSeed?: TaskContextSeed;
  decisions: string[];
  deadEnds: string[];
  pinned?: boolean;
  parentTaskId?: string;
  forkGroupId?: string;
  handoffOrigin?: {
    mode: HandoffTransferMode;
    fromTaskId: string;
    fromHarnessId: HarnessId;
    packetId: string;
  };
  importedFrom?: ImportedSessionOrigin;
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
  winnerTaskId?: string;
  createdAt: string;
}

export interface PlanStepItem {
  title: string;
  status: "pending" | "in_progress" | "done" | "skipped" | "failed";
}

export interface ChatAttachment {
  id: string;
  kind: "image";
  name: string;
  mimeType: string;
  filePath: string;
  url: string;
  size: number;
}

export interface QueuedPromptItem {
  id: string;
  taskId: string;
  prompt: string;
  attachments?: ChatAttachment[];
  harnessId?: HarnessId;
  model?: string;
  additionalDirs?: string[];
  isHandoffPayload?: boolean;
  handoffPacketId?: string;
  createdAt: string;
}

export type PromptTemplateCategory = "review" | "architecture" | "debug" | "test" | "handoff" | "custom";

export interface PromptTemplate {
  id: string;
  slash: string;
  title: string;
  titleEn?: string;
  description?: string;
  descriptionEn?: string;
  content: string;
  contentEn?: string;
  category: PromptTemplateCategory;
  isBuiltin?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type SubagentStatus = "running" | "completed" | "failed" | "killed";

export interface SubagentSummary {
  id: string;
  parentTaskId: string;
  harnessId: HarnessId;
  role: string;
  typeName?: string;
  prompt?: string;
  status: SubagentStatus;
  currentActivity?: string;
  stepCount: number;
  model?: string;
  sourcePath?: string;
  startedAt?: string;
  updatedAt: string;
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
      attachments?: ChatAttachment[];
      isHandoffPayload?: boolean;
      handoffPacketId?: string;
    })
  | (BaseUnifiedEvent & {
      type: "assistant_message";
      content: string;
      thinking?: string;
      thinkingStreaming?: boolean;
      model?: string;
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
      mode?: HandoffTransferMode;
      fromHarnessId: HarnessId;
      toHarnessId: HarnessId;
      targetTaskId?: string;
      filePath?: string;
      markdown?: string;
    })
  | (BaseUnifiedEvent & {
      type: "plan_steps";
      steps: PlanStepItem[];
    })
  | (BaseUnifiedEvent & {
      type: "system_notice";
      level: "info" | "warn" | "error";
      message: string;
    });
