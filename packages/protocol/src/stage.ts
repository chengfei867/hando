import type { HarnessId } from "./harness.js";

export type StageTab = "browser" | "diff" | "preview" | "terminal";

export type BrowserTakeoverMode = "agent" | "human";

export interface BrowserStageState {
  sessionId: string;
  status: "stopped" | "running";
  currentUrl?: string;
  cdpEndpoint?: string;
  takeoverMode: BrowserTakeoverMode;
  attachedHarnessId?: HarnessId;
}
