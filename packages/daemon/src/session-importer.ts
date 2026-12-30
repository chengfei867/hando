import { randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, extname, join, resolve } from "node:path";
import type {
  ChatAttachment,
  DiscoveredExternalSession,
  HarnessId,
  ImportedSessionOrigin,
  PlanStepItem,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";

export const MAX_SYNCED_EVENTS = 160;
const MAX_TRANSCRIPT_BYTES = 96 * 1024 * 1024;
const EXT_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export function stripInjectedImageNote(raw: string): {
  cleanText: string;
  attachments: ChatAttachment[];
} {
  const noteRegex = /\n*\[用户附带了本地图片[^\]]*\]/g;
  const attachments: ChatAttachment[] = [];
  const matches = raw.match(noteRegex);
  if (matches) {
    for (const block of matches) {
      for (const line of block.split(/\r?\n/)) {
        const m = line.match(/^\s*-\s+(.+\.(?:png|jpe?g|webp|gif))\s*$/i);
        if (!m) continue;
        const filePath = m[1].trim();
        if (filePath.includes("/.hando/attachments/") || filePath.includes("\\.hando\\attachments\\")) {
          const filename = basename(filePath);
          const ext = extname(filename).toLowerCase();
          attachments.push({
            id: filename.replace(/\.[^.]+$/, ""),
            kind: "image",
            name: filename,
            mimeType: EXT_TO_MIME[ext] ?? "image/png",
            filePath,
            url: `/api/attachments/${encodeURIComponent(filename)}`,
            size: existsSync(filePath) ? statSync(filePath).size : 0,
          });
        }
      }
    }
  }
  const cleanText = raw.replace(noteRegex, "").trim();
  return { cleanText, attachments };
}

export interface ParsedExternalSession {
  meta: DiscoveredExternalSession;
  events: UnifiedEvent[];
}

function unquoteJsonishString(val: unknown): string {
  if (typeof val !== "string") {
    try {
      return JSON.stringify(val);
    } catch {
      return String(val);
    }
  }
  const trimmed = val.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {
      // keep raw
    }
  }
  return trimmed;
}

function summarizeToolArgs(raw: unknown): string {
  if (raw == null) return "";
  if (typeof raw === "string") {
    const clean = unquoteJsonishString(raw).replace(/\s+/g, " ").trim();
    return clean.length > 220 ? `${clean.slice(0, 220)}…` : clean;
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const preferredKeys = [
      "toolSummary",
      "Role",
      "TypeName",
      "description",
      "subagent_type",
      "task_name",
      "Recipient",
      "Message",
      "CommandLine",
      "command",
      "Path",
      "path",
      "file_path",
      "Query",
      "query",
      "url",
      "Description",
    ];
    const parts: string[] = [];
    for (const key of preferredKeys) {
      if (obj[key] !== undefined && obj[key] !== null) {
        const val = unquoteJsonishString(obj[key]).replace(/\s+/g, " ").trim();
        if (val) {
          parts.push(`${key}: ${val.length > 140 ? `${val.slice(0, 140)}…` : val}`);
        }
      }
      if (parts.length >= 2) break;
    }
    if (parts.length > 0) return parts.join(" · ");
    try {
      const json = JSON.stringify(obj);
      return json.length > 220 ? `${json.slice(0, 220)}…` : json;
    } catch {
      return "";
    }
  }
  return String(raw).slice(0, 220);
}

function normalizePlanStatus(raw: unknown): PlanStepItem["status"] {
  const s = typeof raw === "string" ? raw.toLowerCase().trim() : "";
  if (s === "done" || s === "completed") return "done";
  if (s === "in_progress" || s === "running" || s === "active") return "in_progress";
  if (s === "skipped") return "skipped";
  if (s === "failed" || s === "error") return "failed";
  return "pending";
}

export function extractPlanStepsFromTool(
  toolName: string,
  rawArgs: unknown,
): PlanStepItem[] | null {
  const lower = toolName.toLowerCase();
  if (lower !== "update_steps" && lower !== "todowrite" && lower !== "update_plan") {
    return null;
  }

  let argsObj: Record<string, unknown> | null = null;
  if (typeof rawArgs === "string") {
    try {
      const parsed = JSON.parse(rawArgs);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        argsObj = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    argsObj = rawArgs as Record<string, unknown>;
  }
  if (!argsObj) return null;

  let rawList: unknown = argsObj.steps ?? argsObj.todos ?? argsObj.plan;
  if (typeof rawList === "string") {
    try {
      rawList = JSON.parse(rawList);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(rawList) || rawList.length === 0) return null;

  const steps: PlanStepItem[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const title =
      typeof rec.title === "string"
        ? rec.title.trim()
        : typeof rec.content === "string"
          ? rec.content.trim()
          : typeof rec.step === "string"
            ? rec.step.trim()
            : "";
    if (!title) continue;
    steps.push({
      title,
      status: normalizePlanStatus(rec.status),
    });
  }
  return steps.length > 0 ? steps : null;
}

function appendThinking(prev: string, next: string): string {
  const clean = next.trim();
  if (!clean) return prev;
  const combined = prev ? `${prev}\n\n${clean}` : clean;
  // Keep tail within reasonable size if many tool steps accumulated
  return combined.length > 8000 ? `…\n${combined.slice(-8000)}` : combined;
}

function stripPromptXmlWrappers(raw: string): string {
  const userReqMatch = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const extracted = userReqMatch ? userReqMatch[1] : raw;
  return extracted
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
    .replace(/<\/?(?:USER_REQUEST|ADDITIONAL_METADATA|SUBAGENT)[^>]*>/gi, "")
    .trim();
}

function cleanTitle(raw: string, fallback: string): string {
  const single = stripPromptXmlWrappers(raw)
    .replace(/#+\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!single) return fallback;
  return single.length > 44 ? `${single.slice(0, 44)}…` : single;
}

function collectFilesRecursive(dir: string, suffix: string, maxDepth = 5, depth = 0): string[] {
  if (depth > maxDepth || !existsSync(dir)) return [];
  const results: string[] = [];
  let entries: string[] = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  for (const name of entries) {
    const full = join(dir, name);
    try {
      const st = statSync(full);
      if (st.isDirectory()) {
        results.push(...collectFilesRecursive(full, suffix, maxDepth, depth + 1));
      } else if (name.endsWith(suffix)) {
        results.push(full);
      }
    } catch {
      // skip unreadable entries
    }
  }
  return results;
}

export function decodeClaudeProjectFolder(folderName: string): string {
  // e.g. -Users-alice-workspace-hando -> /Users/alice/workspace/hando
  if (!folderName.startsWith("-")) {
    return existsSync(folderName) ? folderName : homedir();
  }

  const tokens = folderName.slice(1).split("-");
  const failedMemo = new Set<string>();

  const isExistingDir = (dirPath: string): boolean => {
    try {
      return existsSync(dirPath) && statSync(dirPath).isDirectory();
    } catch {
      return false;
    }
  };

  const solve = (currentDir: string, idx: number): string | null => {
    if (idx >= tokens.length) return currentDir;
    const memoKey = `${currentDir}\0${idx}`;
    if (failedMemo.has(memoKey)) return null;

    // Greedy longest hyphenated segment match first (e.g. "my-cool-app" before "my/cool/app")
    for (let end = tokens.length; end > idx; end--) {
      const joined = tokens.slice(idx, end).join("-");
      const candidates: string[] = [];
      if (joined) {
        candidates.push(joined);
      }
      if (tokens[idx] === "" && end > idx + 1) {
        const dotCandidate = `.${tokens.slice(idx + 1, end).join("-")}`;
        if (dotCandidate.length > 1) candidates.push(dotCandidate);
      }

      for (const seg of candidates) {
        const nextDir = currentDir === "/" ? `/${seg}` : `${currentDir}/${seg}`;
        if (!isExistingDir(nextDir)) continue;
        if (end === tokens.length) return nextDir;
        const resolved = solve(nextDir, end);
        if (resolved) return resolved;
      }
    }

    failedMemo.add(memoKey);
    return null;
  };

  const greedyResolved = solve("/", 0);
  if (greedyResolved) return greedyResolved;

  const naive = `/${folderName.slice(1).replace(/-/g, "/")}`;
  return existsSync(naive) ? naive : homedir();
}

function extractResponseItemText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((b): b is { type?: string; text?: string } => Boolean(b && typeof b === "object"))
    .filter((b) => typeof b.text === "string")
    .map((b) => b.text!.trim())
    .filter(Boolean)
    .join("\n")
    .trim();
}

function isBoilerplateUserPrompt(text: string): boolean {
  return (
    text.startsWith("<environment_context>") ||
    text.startsWith("<permissions instructions>") ||
    text.startsWith("<collaboration_mode>") ||
    text.startsWith("# AGENTS.md instructions") ||
    text.startsWith("<INSTRUCTIONS>")
  );
}

function isCodexSubagentRolloutFast(filePath: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(8192);
    const bytesRead = readSync(fd, buf, 0, 8192, 0);
    if (bytesRead <= 0) return false;
    const head = buf.subarray(0, bytesRead).toString("utf-8");
    const firstLine = head.split(/\r?\n/)[0]?.trim();
    if (!firstLine) return false;
    const obj = JSON.parse(firstLine) as Record<string, unknown>;
    if (obj.type === "session_meta" && obj.payload && typeof obj.payload === "object") {
      const p = obj.payload as Record<string, unknown>;
      return typeof p.parent_thread_id === "string" && p.parent_thread_id.trim().length > 0;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function isClaudeSubagentPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  const parts = normalized.split("/");
  const fileName = parts[parts.length - 1] ?? "";
  const inSubagentsDir = parts.slice(0, -1).includes("subagents");
  return inSubagentsDir && (fileName.startsWith("agent-") || fileName.endsWith(".jsonl"));
}

function parseCodexCollaborationAgentMessage(payload: Record<string, unknown>): {
  direction: "inbound" | "outbound";
  msgType?: string;
  author: string;
  recipient: string;
  body: string;
  hasEncryptedContent: boolean;
} {
  const author = typeof payload.author === "string" ? payload.author.trim() : "";
  const recipient = typeof payload.recipient === "string" ? payload.recipient.trim() : "";
  const hasEncryptedContent =
    Array.isArray(payload.content) &&
    payload.content.some(
      (b) =>
        Boolean(b && typeof b === "object") &&
        ((b as Record<string, unknown>).type === "encrypted_content" ||
          typeof (b as Record<string, unknown>).encrypted_content === "string"),
    );

  const rawText =
    extractResponseItemText(payload.content) ||
    (typeof payload.message === "string" ? payload.message.trim() : "");

  const msgTypeMatch = rawText.match(/^Message Type:\s*([^\r\n]+)/m);
  const msgType =
    msgTypeMatch?.[1]?.trim() ||
    (typeof payload.message_type === "string" ? payload.message_type.trim() : undefined);

  const payloadIdx = rawText.indexOf("Payload:");
  let body = payloadIdx >= 0 ? rawText.slice(payloadIdx + "Payload:".length).trim() : rawText.trim();
  if (body.startsWith("gAAAAAB") && !body.includes(" ")) {
    body = "";
  }

  let direction: "inbound" | "outbound";
  if (msgType === "FINAL_ANSWER") {
    direction = "outbound";
  } else if (msgType === "NEW_TASK") {
    direction = "inbound";
  } else if (author === "/root" && recipient !== "/root") {
    direction = "inbound";
  } else if (author && author !== "/root") {
    direction = "outbound";
  } else if (recipient && recipient !== "/root") {
    direction = "inbound";
  } else {
    direction = "outbound";
  }

  return {
    direction,
    msgType,
    author,
    recipient,
    body,
    hasEncryptedContent,
  };
}

function summarizeCustomToolInput(toolName: string, rawInput: unknown): string {
  if (toolName.toLowerCase() === "exec" && typeof rawInput === "string") {
    const cmdMatch = rawInput.match(/cmd\s*:\s*"((?:\\.|[^"\\])+)"/);
    if (cmdMatch?.[1]) {
      const unescaped = unquoteJsonishString(`"${cmdMatch[1]}"`).replace(/\s+/g, " ").trim();
      if (unescaped) {
        return unescaped.length > 220 ? `${unescaped.slice(0, 220)}…` : unescaped;
      }
    }
  }
  return summarizeToolArgs(rawInput);
}

function parseCodexSessionFile(
  filePath: string,
  importedKeys: Set<string>,
  includeEvents: boolean,
  isSubagent = false,
): ParsedExternalSession | null {
  let raw: string;
  try {
    const st = statSync(filePath);
    if (st.size > MAX_TRANSCRIPT_BYTES) return null; // skip extreme binary/raw dumps
    raw = readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }

  const lines = raw.split(/\r?\n/);
  let externalId = basename(filePath, ".jsonl");
  let repoPath = homedir();
  let branch: string | undefined;
  let model: string | undefined;
  let updatedAt = new Date().toISOString();
  let firstEventUserText = "";
  let firstResponseUserText = "";
  let eventMsgCount = 0;
  let responseMsgCount = 0;
  let eventSeq = 0;
  let responseSeq = 0;
  const eventMsgList: UnifiedEvent[] = [];
  const responseMsgList: UnifiedEvent[] = [];
  let pendingEventReasoning = "";
  let pendingResponseReasoning = "";
  let sawSessionMeta = false;

  try {
    updatedAt = statSync(filePath).mtime.toISOString();
  } catch {
    // keep default
  }

  const flushPendingResponseReasoningBeforeTool = (ts: string) => {
    if (!isSubagent || !includeEvents || !pendingResponseReasoning) return;
    responseMsgList.push({
      id: `evt_sync_codex_r_${responseSeq++}`,
      taskId: "",
      harnessId: "codex",
      timestamp: ts,
      type: "assistant_message",
      content: "",
      thinking: pendingResponseReasoning,
      model,
      streaming: false,
    });
    pendingResponseReasoning = "";
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const ts = typeof obj.timestamp === "string" ? obj.timestamp : updatedAt;
    const type = obj.type;
    const payload = (obj.payload && typeof obj.payload === "object"
      ? obj.payload
      : {}) as Record<string, unknown>;

    if (type === "session_meta") {
      if (!sawSessionMeta) {
        sawSessionMeta = true;
        if (
          !isSubagent &&
          typeof payload.parent_thread_id === "string" &&
          payload.parent_thread_id.trim().length > 0
        ) {
          return null;
        }
        if (isSubagent) {
          if (typeof payload.id === "string" && payload.id.trim()) externalId = payload.id.trim();
          else if (typeof payload.session_id === "string" && payload.session_id.trim()) {
            externalId = payload.session_id.trim();
          }
        } else {
          if (typeof payload.session_id === "string" && payload.session_id.trim()) {
            externalId = payload.session_id.trim();
          } else if (typeof payload.id === "string" && payload.id.trim()) {
            externalId = payload.id.trim();
          }
        }
        if (typeof payload.cwd === "string" && payload.cwd.trim()) repoPath = payload.cwd.trim();
        const git = payload.git as { branch?: unknown } | undefined;
        if (git && typeof git.branch === "string") branch = git.branch;
      }
      continue;
    }

    if (type === "turn_context") {
      if (typeof payload.cwd === "string" && payload.cwd.trim()) repoPath = payload.cwd.trim();
      if (typeof payload.model === "string" && payload.model.trim()) model = payload.model.trim();
      continue;
    }

    if (type === "event_msg") {
      const pt = payload.type;
      if (pt === "thread_settings_applied") {
        const tsSettings =
          payload.thread_settings && typeof payload.thread_settings === "object"
            ? (payload.thread_settings as Record<string, unknown>)
            : undefined;
        if (typeof tsSettings?.model === "string" && tsSettings.model.trim()) {
          model = tsSettings.model.trim();
        }
      } else if (pt === "user_message" && typeof payload.message === "string" && payload.message.trim()) {
        const text = payload.message.trim();
        if (!firstEventUserText) firstEventUserText = text;
        eventMsgCount++;
        pendingEventReasoning = "";
        if (includeEvents) {
          eventMsgList.push({
            id: `evt_sync_codex_e_${eventSeq++}`,
            taskId: "",
            harnessId: "codex",
            timestamp: ts,
            type: "user_message",
            content: text,
          });
        }
      } else if (pt === "agent_reasoning" && typeof payload.text === "string" && payload.text.trim()) {
        pendingEventReasoning = appendThinking(pendingEventReasoning, payload.text);
      } else if (
        pt === "agent_message" &&
        typeof payload.message === "string" &&
        payload.message.trim()
      ) {
        const text = payload.message.trim();
        eventMsgCount++;
        if (includeEvents) {
          eventMsgList.push({
            id: `evt_sync_codex_e_${eventSeq++}`,
            taskId: "",
            harnessId: "codex",
            timestamp: ts,
            type: "assistant_message",
            content: text,
            thinking: pendingEventReasoning || undefined,
            model,
            streaming: false,
          });
        }
        pendingEventReasoning = "";
      }
      continue;
    }

    if (type === "response_item") {
      if (payload.type === "function_call" && typeof payload.name === "string") {
        const planSteps = extractPlanStepsFromTool(payload.name, payload.arguments);
        if (planSteps && includeEvents) {
          flushPendingResponseReasoningBeforeTool(ts);
          const stepEvt: UnifiedEvent = {
            id: `evt_sync_codex_p_${eventSeq++}`,
            taskId: "",
            harnessId: "codex",
            timestamp: ts,
            type: "plan_steps",
            steps: planSteps,
          };
          eventMsgList.push(stepEvt);
          responseMsgList.push({ ...stepEvt, id: `evt_sync_codex_rp_${responseSeq++}` });
        } else if (isSubagent && includeEvents) {
          flushPendingResponseReasoningBeforeTool(ts);
          const toolEvt: UnifiedEvent = {
            id: `evt_sync_codex_tc_${eventSeq++}`,
            taskId: "",
            harnessId: "codex",
            timestamp: ts,
            type: "tool_call",
            toolName: payload.name,
            inputSummary: summarizeToolArgs(payload.arguments),
          };
          eventMsgList.push(toolEvt);
          responseMsgList.push({ ...toolEvt, id: `evt_sync_codex_rtc_${responseSeq++}` });
        }
        continue;
      }

      if (payload.type === "custom_tool_call" && typeof payload.name === "string") {
        if (isSubagent && includeEvents) {
          flushPendingResponseReasoningBeforeTool(ts);
          const rawInput = payload.input ?? payload.arguments ?? payload.code;
          const toolEvt: UnifiedEvent = {
            id: `evt_sync_codex_ctc_${eventSeq++}`,
            taskId: "",
            harnessId: "codex",
            timestamp: ts,
            type: "tool_call",
            toolName: payload.name,
            inputSummary: summarizeCustomToolInput(payload.name, rawInput),
          };
          eventMsgList.push(toolEvt);
          responseMsgList.push({ ...toolEvt, id: `evt_sync_codex_rctc_${responseSeq++}` });
        }
        continue;
      }

      if (isSubagent && payload.type === "agent_message") {
        const parsedAgentMsg = parseCodexCollaborationAgentMessage(payload);
        if (parsedAgentMsg.direction === "inbound") {
          const text =
            parsedAgentMsg.body ||
            (parsedAgentMsg.hasEncryptedContent
              ? `[${parsedAgentMsg.msgType ?? "NEW_TASK"}] 父会话委派子任务 (${parsedAgentMsg.recipient || "subagent"})`
              : "");
          if (text) {
            if (!firstResponseUserText) firstResponseUserText = text;
            responseMsgCount++;
            pendingResponseReasoning = "";
            if (includeEvents) {
              responseMsgList.push({
                id: `evt_sync_codex_r_${responseSeq++}`,
                taskId: "",
                harnessId: "codex",
                timestamp: ts,
                type: "user_message",
                content: text,
              });
            }
          }
        } else if (parsedAgentMsg.body) {
          responseMsgCount++;
          if (includeEvents) {
            responseMsgList.push({
              id: `evt_sync_codex_r_${responseSeq++}`,
              taskId: "",
              harnessId: "codex",
              timestamp: ts,
              type: "assistant_message",
              content: parsedAgentMsg.body,
              thinking: pendingResponseReasoning || undefined,
              model,
              streaming: false,
            });
          }
          pendingResponseReasoning = "";
        }
        continue;
      }

      if (payload.type === "reasoning") {
        const summary = Array.isArray(payload.summary)
          ? payload.summary
              .map((s) => (s && typeof s === "object" && typeof (s as { text?: unknown }).text === "string" ? (s as { text: string }).text : ""))
              .filter(Boolean)
              .join("\n")
          : typeof payload.text === "string"
            ? payload.text.trim()
            : "";
        if (summary) {
          pendingResponseReasoning = appendThinking(pendingResponseReasoning, summary);
        }
      } else if (payload.type === "message") {
        const role = payload.role;
        const text = extractResponseItemText(payload.content);
        if (!text) continue;
        if (role === "user" && !isBoilerplateUserPrompt(text)) {
          if (!firstResponseUserText) firstResponseUserText = text;
          responseMsgCount++;
          pendingResponseReasoning = "";
          if (includeEvents) {
            responseMsgList.push({
              id: `evt_sync_codex_r_${responseSeq++}`,
              taskId: "",
              harnessId: "codex",
              timestamp: ts,
              type: "user_message",
              content: text,
            });
          }
        } else if (role === "assistant") {
          responseMsgCount++;
          if (includeEvents) {
            responseMsgList.push({
              id: `evt_sync_codex_r_${responseSeq++}`,
              taskId: "",
              harnessId: "codex",
              timestamp: ts,
              type: "assistant_message",
              content: text,
              thinking: pendingResponseReasoning || undefined,
              model,
              streaming: false,
            });
          }
          pendingResponseReasoning = "";
        }
      }
    }
  }

  // Flush any in-progress trailing reasoning (so mid-turn thinking shows up immediately)
  if (includeEvents) {
    if (pendingEventReasoning) {
      eventMsgList.push({
        id: `evt_sync_codex_e_${eventSeq++}`,
        taskId: "",
        harnessId: "codex",
        timestamp: updatedAt,
        type: "assistant_message",
        content: "",
        thinking: pendingEventReasoning,
        model,
        streaming: false,
      });
    }
    if (pendingResponseReasoning) {
      responseMsgList.push({
        id: `evt_sync_codex_r_${responseSeq++}`,
        taskId: "",
        harnessId: "codex",
        timestamp: updatedAt,
        type: "assistant_message",
        content: "",
        thinking: pendingResponseReasoning,
        model,
        streaming: false,
      });
    }
  }

  const useEventMsgs = eventMsgCount > 0;
  const messageCount = useEventMsgs ? eventMsgCount : responseMsgCount;
  const firstUserText = useEventMsgs ? firstEventUserText : firstResponseUserText;
  const events = useEventMsgs ? eventMsgList : responseMsgList;

  if (messageCount === 0 && (!isSubagent || events.length === 0)) return null;

  return {
    meta: {
      harnessId: "codex",
      externalId,
      title: cleanTitle(firstUserText, `Codex 会话 ${externalId.slice(0, 8)}`),
      repoPath,
      branch,
      model,
      messageCount,
      updatedAt,
      sourcePath: filePath,
      alreadyImported: importedKeys.has(`codex:${externalId}`),
    },
    events,
  };
}

function parseClaudeSessionFile(
  filePath: string,
  projectFolderName: string,
  importedKeys: Set<string>,
  includeEvents: boolean,
  isSubagent = false,
): ParsedExternalSession | null {
  if (!isSubagent && isClaudeSubagentPath(filePath)) {
    return null;
  }

  let raw: string;
  try {
    const st = statSync(filePath);
    if (st.size > MAX_TRANSCRIPT_BYTES) return null;
    raw = readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }

  const lines = raw.split(/\r?\n/);
  let externalId = basename(filePath, ".jsonl");
  let repoPath = decodeClaudeProjectFolder(projectFolderName);
  let branch: string | undefined;
  let model: string | undefined;
  let updatedAt = new Date().toISOString();
  let firstUserText = "";
  let messageCount = 0;
  let seq = 0;
  let pendingThinking = "";
  const events: UnifiedEvent[] = [];

  try {
    updatedAt = statSync(filePath).mtime.toISOString();
  } catch {
    // ignore
  }

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (typeof obj.sessionId === "string" && obj.sessionId.trim()) externalId = obj.sessionId.trim();
    if (typeof obj.cwd === "string" && obj.cwd.trim()) repoPath = obj.cwd.trim();
    if (typeof obj.gitBranch === "string" && obj.gitBranch.trim()) branch = obj.gitBranch.trim();

    const ts = typeof obj.timestamp === "string" ? obj.timestamp : updatedAt;
    const type = obj.type;

    if (type === "user" && !obj.isMeta && obj.message && typeof obj.message === "object") {
      const msg = obj.message as { content?: unknown };
      let text = "";
      if (typeof msg.content === "string") {
        text = msg.content.trim();
      } else if (Array.isArray(msg.content)) {
        text = msg.content
          .filter((b): b is { type?: string; text?: string } => Boolean(b && typeof b === "object"))
          .filter((b) => b.type === "text" && typeof b.text === "string")
          .map((b) => b.text!.trim())
          .join("\n")
          .trim();
      }
      if (text && !text.startsWith("<command-name>") && !text.startsWith("<local-command-")) {
        const { cleanText, attachments } = stripInjectedImageNote(text);
        const displayText =
          cleanText === "请查看我附带的图片并结合上下文回复。" && attachments.length > 0
            ? ""
            : cleanText;
        if (!firstUserText) firstUserText = displayText || text;
        messageCount++;
        pendingThinking = "";
        if (includeEvents) {
          events.push({
            id: `evt_sync_claude_${seq++}`,
            taskId: "",
            harnessId: "claude-code",
            timestamp: ts,
            type: "user_message",
            content: displayText,
            attachments: attachments.length > 0 ? attachments : undefined,
          });
        }
      }
    } else if (type === "assistant" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as { model?: unknown; content?: unknown };
      if (
        typeof msg.model === "string" &&
        msg.model.trim() &&
        !msg.model.includes("<synthetic>")
      ) {
        model = msg.model.trim();
      }
      if (Array.isArray(msg.content)) {
        let thinking = "";
        let text = "";
        const toolUses: Array<{ name: string; input: unknown }> = [];
        for (const block of msg.content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "thinking" && typeof b.thinking === "string") {
            thinking = appendThinking(thinking, b.thinking);
          } else if (b.type === "text" && typeof b.text === "string") {
            text = text ? `${text}\n${b.text}` : b.text;
          } else if (b.type === "tool_use") {
            toolUses.push({
              name: typeof b.name === "string" && b.name.trim() ? b.name.trim() : "Tool",
              input: b.input,
            });
          }
        }
        // Emit thinking immediately (even before tools or final text) so live sync shows thinking in real time!
        if (thinking.trim() && !text.trim()) {
          if (includeEvents) {
            events.push({
              id: `evt_sync_claude_${seq++}`,
              taskId: "",
              harnessId: "claude-code",
              timestamp: ts,
              type: "assistant_message",
              content: "",
              thinking: thinking.trim(),
              model,
              streaming: false,
            });
          }
          if (toolUses.length === 0) {
            messageCount++;
          }
        }
        if (toolUses.length > 0 && includeEvents) {
          for (const tu of toolUses) {
            const planSteps = extractPlanStepsFromTool(tu.name, tu.input);
            if (planSteps) {
              events.push({
                id: `evt_sync_claude_${seq++}`,
                taskId: "",
                harnessId: "claude-code",
                timestamp: ts,
                type: "plan_steps",
                steps: planSteps,
              });
            } else {
              events.push({
                id: `evt_sync_claude_${seq++}`,
                taskId: "",
                harnessId: "claude-code",
                timestamp: ts,
                type: "tool_call",
                toolName: tu.name,
                inputSummary: summarizeToolArgs(tu.input),
              });
            }
          }
        }
        if (text.trim()) {
          messageCount++;
          if (includeEvents) {
            events.push({
              id: `evt_sync_claude_${seq++}`,
              taskId: "",
              harnessId: "claude-code",
              timestamp: ts,
              type: "assistant_message",
              content: text.trim(),
              thinking: thinking.trim() || undefined,
              model,
              streaming: false,
            });
          }
        }
        pendingThinking = "";
      }
    }
  }

  if (messageCount === 0 && (!isSubagent || events.length === 0)) return null;

  return {
    meta: {
      harnessId: "claude-code",
      externalId,
      title: cleanTitle(firstUserText, `Claude 会话 ${externalId.slice(0, 8)}`),
      repoPath,
      branch,
      model,
      messageCount,
      updatedAt,
      sourcePath: filePath,
      alreadyImported: importedKeys.has(`claude-code:${externalId}`),
    },
    events,
  };
}

function inferWorkspaceFromText(text: string): string | undefined {
  const home = homedir();
  const escapedHome = home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(${escapedHome}/(?:workspace|projects|code|src)/[A-Za-z0-9._-]+)`, "i");
  const match = text.match(regex);
  if (match && existsSync(match[1])) {
    return match[1];
  }
  return undefined;
}

function extractAgySubagentDispatchPrompt(rawContent: string): string | null {
  const sysBlockMatch = rawContent.match(/<SYSTEM_MESSAGE>([\s\S]*?)<\/SYSTEM_MESSAGE>/i);
  const body = (sysBlockMatch ? sysBlockMatch[1] : rawContent).trim();
  const headerMatch = body.match(
    /^\[Message\]\s+(?:timestamp=\S+\s+)?sender=([^\s]+)(?:\s+priority=\S+)?\s+content=([\s\S]*)$/,
  );
  if (!headerMatch) return null;
  const sender = headerMatch[1].trim();
  if (!sender || sender === "system" || sender.includes("/task-")) {
    return null;
  }
  const content = headerMatch[2].trim();
  return content || null;
}

function parseAgyTranscriptFile(
  transcriptPath: string,
  externalId: string,
  importedKeys: Set<string>,
  includeEvents: boolean,
  isSubagent = false,
): ParsedExternalSession | null {
  if (!existsSync(transcriptPath)) return null;

  let raw: string;
  let updatedAt = new Date().toISOString();
  try {
    const st = statSync(transcriptPath);
    if (st.size > MAX_TRANSCRIPT_BYTES) return null;
    updatedAt = st.mtime.toISOString();
    raw = readFileSync(transcriptPath, "utf-8");
  } catch {
    return null;
  }

  const lines = raw.split(/\r?\n/);
  let repoPath: string | undefined;
  let model: string | undefined;
  let firstUserText = "";
  let hasUserSourceRecord = false;
  let messageCount = 0;
  let seq = 0;
  let pendingThinking = "";
  const events: UnifiedEvent[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const ts = typeof obj.created_at === "string" ? obj.created_at : updatedAt;
    const type = obj.type;
    const source = typeof obj.source === "string" ? obj.source.trim() : undefined;

    if (source !== undefined) {
      if (source === "USER" || source.startsWith("USER_")) {
        hasUserSourceRecord = true;
      }
    } else if (
      type === "USER_INPUT" &&
      typeof obj.content === "string" &&
      !extractAgySubagentDispatchPrompt(obj.content)
    ) {
      hasUserSourceRecord = true;
    }

    if (!repoPath) {
      const probe = JSON.stringify(obj).slice(0, 2000);
      repoPath = inferWorkspaceFromText(probe);
    }

    if (
      type === "USER_INPUT" &&
      typeof obj.content === "string" &&
      obj.content.trim() &&
      (isSubagent || source === undefined || source === "USER" || source.startsWith("USER_"))
    ) {
      const stripped = stripPromptXmlWrappers(obj.content);
      const { cleanText, attachments } = stripInjectedImageNote(stripped);
      const displayText =
        cleanText === "请查看我附带的图片并结合上下文回复。" && attachments.length > 0
          ? ""
          : cleanText;
      if (displayText || attachments.length > 0) {
        if (!firstUserText) firstUserText = displayText || "图片消息";
        messageCount++;
        pendingThinking = "";
        if (includeEvents) {
          events.push({
            id: `evt_sync_agy_${seq++}`,
            taskId: "",
            harnessId: "agy",
            timestamp: ts,
            type: "user_message",
            content: displayText,
            attachments: attachments.length > 0 ? attachments : undefined,
          });
        }
      }
    } else if (
      isSubagent &&
      type === "SYSTEM_MESSAGE" &&
      typeof obj.content === "string" &&
      obj.content.includes("[Message]")
    ) {
      const dispatchPrompt = extractAgySubagentDispatchPrompt(obj.content);
      if (dispatchPrompt) {
        if (!firstUserText) firstUserText = dispatchPrompt;
        messageCount++;
        pendingThinking = "";
        if (includeEvents) {
          events.push({
            id: `evt_sync_agy_${seq++}`,
            taskId: "",
            harnessId: "agy",
            timestamp: ts,
            type: "user_message",
            content: dispatchPrompt,
          });
        }
      }
    } else if (type === "PLANNER_RESPONSE") {
      if (typeof obj.model === "string" && obj.model.trim()) model = obj.model.trim();
      const thinking = typeof obj.thinking === "string" ? obj.thinking.trim() : "";
      const responseText =
        typeof obj.response === "string"
          ? obj.response.trim()
          : typeof obj.content === "string"
            ? obj.content.trim()
            : "";
      const toolCalls = Array.isArray(obj.tool_calls) ? obj.tool_calls : [];

      // Emit thinking immediately (in exact chronological order BEFORE tool calls)
      // so mid-turn live sync shows thinking in real time instead of waiting until final reply!
      if (thinking && !responseText) {
        if (includeEvents) {
          events.push({
            id: `evt_sync_agy_${seq++}`,
            taskId: "",
            harnessId: "agy",
            timestamp: ts,
            type: "assistant_message",
            content: "",
            thinking,
            model,
            streaming: false,
          });
        }
        if (toolCalls.length === 0) {
          messageCount++;
        }
      }

      if (toolCalls.length > 0 && includeEvents) {
        for (const rawTc of toolCalls) {
          if (!rawTc || typeof rawTc !== "object") continue;
          const tc = rawTc as Record<string, unknown>;
          const toolName =
            typeof tc.name === "string" && tc.name.trim()
              ? tc.name.trim()
              : typeof tc.tool === "string" && tc.tool.trim()
                ? tc.tool.trim()
                : "Tool";
          const rawArgs = tc.args ?? tc.arguments ?? tc.input;
          const planSteps = extractPlanStepsFromTool(toolName, rawArgs);
          if (planSteps) {
            events.push({
              id: `evt_sync_agy_${seq++}`,
              taskId: "",
              harnessId: "agy",
              timestamp: ts,
              type: "plan_steps",
              steps: planSteps,
            });
          } else {
            events.push({
              id: `evt_sync_agy_${seq++}`,
              taskId: "",
              harnessId: "agy",
              timestamp: ts,
              type: "tool_call",
              toolName,
              inputSummary: summarizeToolArgs(rawArgs),
            });
          }
        }
      }

      if (responseText) {
        messageCount++;
        if (includeEvents) {
          events.push({
            id: `evt_sync_agy_${seq++}`,
            taskId: "",
            harnessId: "agy",
            timestamp: ts,
            type: "assistant_message",
            content: responseText,
            thinking: thinking || undefined,
            model,
            streaming: false,
          });
        }
      }
      pendingThinking = "";
    }
  }

  if (!isSubagent && (!hasUserSourceRecord || messageCount === 0 || !firstUserText)) return null;
  if (isSubagent && messageCount === 0 && events.length === 0) return null;

  return {
    meta: {
      harnessId: "agy",
      externalId,
      title: cleanTitle(firstUserText, `Antigravity 会话 ${externalId.slice(0, 8)}`),
      repoPath: repoPath ?? homedir(),
      model,
      messageCount,
      updatedAt,
      sourcePath: transcriptPath,
      alreadyImported: importedKeys.has(`agy:${externalId}`),
    },
    events,
  };
}

function parseAgyBrainDir(
  convDir: string,
  importedKeys: Set<string>,
  includeEvents: boolean,
): ParsedExternalSession | null {
  const transcriptPath = join(convDir, ".system_generated", "logs", "transcript.jsonl");
  return parseAgyTranscriptFile(transcriptPath, basename(convDir), importedKeys, includeEvents);
}

export function reparseExternalSession(
  origin: ImportedSessionOrigin,
  taskId: string,
  options?: { maxEvents?: number; isSubagent?: boolean },
): {
  events: UnifiedEvent[];
  title?: string;
  branch?: string;
  model?: string;
  updatedAt?: string;
} | null {
  if (!origin.sourcePath || !existsSync(origin.sourcePath)) {
    return null;
  }

  const isSubagent = Boolean(options?.isSubagent);
  const emptyImported = new Set<string>();
  let parsed: ParsedExternalSession | null = null;

  if (origin.harnessId === "codex") {
    parsed = parseCodexSessionFile(origin.sourcePath, emptyImported, true, isSubagent);
  } else if (origin.harnessId === "claude-code" || origin.harnessId === "ducc") {
    parsed = parseClaudeSessionFile(
      origin.sourcePath,
      basename(dirname(origin.sourcePath)),
      emptyImported,
      true,
      isSubagent,
    );
    if (parsed && origin.harnessId === "ducc") {
      parsed.meta.harnessId = "ducc";
      parsed.events = parsed.events.map((e) => ({ ...e, harnessId: "ducc" }));
    }
  } else if (origin.harnessId === "agy") {
    parsed = parseAgyTranscriptFile(
      origin.sourcePath,
      origin.externalId,
      emptyImported,
      true,
      isSubagent,
    );
  }

  if (!parsed) return null;

  const cap = options?.maxEvents ?? MAX_SYNCED_EVENTS;
  const sliced = cap > 0 ? parsed.events.slice(-cap) : parsed.events;
  const events: UnifiedEvent[] = sliced.map((evt) => ({
    ...evt,
    taskId,
  }));

  return {
    events,
    title: parsed.meta.title,
    branch: parsed.meta.branch,
    model: parsed.meta.model,
    updatedAt: parsed.meta.updatedAt,
  };
}

function collectClaudeProjectTopLevelJsonls(
  projectDir: string,
  projectFolderName: string,
  maxDepth = 3,
  depth = 0,
): Array<{ path: string; folder: string; mtime: number }> {
  if (depth > maxDepth || !existsSync(projectDir)) return [];
  const results: Array<{ path: string; folder: string; mtime: number }> = [];
  let names: string[];
  try {
    names = readdirSync(projectDir);
  } catch {
    return [];
  }
  for (const name of names) {
    if (name === "subagents") continue;
    const full = join(projectDir, name);
    try {
      const st = statSync(full);
      if (st.isDirectory()) {
        results.push(
          ...collectClaudeProjectTopLevelJsonls(full, projectFolderName, maxDepth, depth + 1),
        );
      } else if (name.endsWith(".jsonl") && !isClaudeSubagentPath(full)) {
        results.push({ path: full, folder: projectFolderName, mtime: st.mtimeMs });
      }
    } catch {
      // ignore unreadable entry
    }
  }
  return results;
}

export function scanExternalSessions(
  existingTasks: TaskWorkspace[],
  options?: {
    maxPerHarness?: number;
    includeEvents?: boolean;
    codexSessionsDir?: string;
    claudeProjectsDir?: string;
    agyBrainDirs?: string[];
  },
): ParsedExternalSession[] {
  const maxPerHarness = options?.maxPerHarness ?? 30;
  const includeEvents = options?.includeEvents ?? false;
  const home = homedir();

  const importedKeys = new Set<string>();
  for (const task of existingTasks) {
    if (task.importedFrom) {
      importedKeys.add(`${task.importedFrom.harnessId}:${task.importedFrom.externalId}`);
    }
    if (task.harnessSessions) {
      for (const [hid, sid] of Object.entries(task.harnessSessions)) {
        if (sid) importedKeys.add(`${hid}:${sid}`);
      }
    }
  }

  const all: ParsedExternalSession[] = [];

  const seenSessionKeys = new Set<string>();
  const pushUnique = (parsed: ParsedExternalSession | null): boolean => {
    if (!parsed) return false;
    const key = `${parsed.meta.harnessId}:${parsed.meta.externalId}`;
    if (seenSessionKeys.has(key)) return false;
    seenSessionKeys.add(key);
    all.push(parsed);
    return true;
  };

  // 1. Codex CLI (~/.codex/sessions/**/*.jsonl) — skip child subagent rollouts (parent_thread_id)
  const envCodexDir = process.env.HANDO_CODEX_SESSIONS_DIR?.trim();
  const codexDir = options?.codexSessionsDir
    ? resolve(options.codexSessionsDir)
    : envCodexDir
      ? resolve(envCodexDir)
      : join(home, ".codex", "sessions");

  const codexFiles = collectFilesRecursive(codexDir, ".jsonl", 5)
    .map((path) => ({ path, mtime: safeMtime(path) }))
    .sort((a, b) => b.mtime - a.mtime);

  let codexCount = 0;
  let codexNonSubagentExamined = 0;
  for (const entry of codexFiles) {
    if (codexCount >= maxPerHarness || codexNonSubagentExamined >= maxPerHarness * 4) break;
    if (isCodexSubagentRolloutFast(entry.path)) continue;
    codexNonSubagentExamined++;
    const parsed = parseCodexSessionFile(entry.path, importedKeys, includeEvents, false);
    if (pushUnique(parsed)) {
      codexCount++;
    }
  }

  // 2. Claude Code (~/.claude/projects/*/*.jsonl) — skip subagents/agent-*.jsonl
  const envClaudeDir = process.env.HANDO_CLAUDE_PROJECTS_DIR?.trim();
  const claudeProjectsDir = options?.claudeProjectsDir
    ? resolve(options.claudeProjectsDir)
    : envClaudeDir
      ? resolve(envClaudeDir)
      : join(home, ".claude", "projects");

  if (existsSync(claudeProjectsDir)) {
    const claudeFiles: Array<{ path: string; folder: string; mtime: number }> = [];
    try {
      for (const folder of readdirSync(claudeProjectsDir)) {
        if (folder === "subagents") continue;
        const folderPath = join(claudeProjectsDir, folder);
        try {
          if (!statSync(folderPath).isDirectory()) continue;
          claudeFiles.push(...collectClaudeProjectTopLevelJsonls(folderPath, folder, 3));
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }

    claudeFiles.sort((a, b) => b.mtime - a.mtime);
    let claudeCount = 0;
    for (const entry of claudeFiles) {
      if (claudeCount >= maxPerHarness) break;
      if (isClaudeSubagentPath(entry.path)) continue;
      const parsed = parseClaudeSessionFile(
        entry.path,
        entry.folder,
        importedKeys,
        includeEvents,
        false,
      );
      if (pushUnique(parsed)) {
        claudeCount++;
      }
    }
  }

  // 3. Antigravity (agy / duagy) — parseAgyTranscriptFile skips transcripts without USER source records
  const envAgyDirs = process.env.HANDO_AGY_BRAIN_DIRS?.trim();
  const agyRoots = options?.agyBrainDirs
    ? options.agyBrainDirs.map((d) => resolve(d))
    : envAgyDirs
      ? envAgyDirs
          .split(new RegExp(`[${delimiter},]`))
          .map((d) => d.trim())
          .filter(Boolean)
          .map((d) => resolve(d))
      : [
          join(home, ".duagy", "gemini", "antigravity-cli", "brain"),
          join(home, ".gemini", "antigravity", "brain"),
        ];

  const agyDirs: Array<{ dir: string; mtime: number }> = [];
  for (const root of agyRoots) {
    if (!existsSync(root)) continue;
    try {
      for (const name of readdirSync(root)) {
        const dir = join(root, name);
        const transcript = join(dir, ".system_generated", "logs", "transcript.jsonl");
        if (existsSync(transcript)) {
          agyDirs.push({ dir, mtime: safeMtime(transcript) });
        }
      }
    } catch {
      // ignore
    }
  }

  agyDirs.sort((a, b) => b.mtime - a.mtime);
  let agyCount = 0;
  for (const entry of agyDirs) {
    if (agyCount >= maxPerHarness) break;
    const parsed = parseAgyBrainDir(entry.dir, importedKeys, includeEvents);
    if (pushUnique(parsed)) {
      agyCount++;
    }
  }

  return all.sort((a, b) => b.meta.updatedAt.localeCompare(a.meta.updatedAt));
}

function safeMtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

export function materializeImportedTask(parsed: ParsedExternalSession): {
  task: TaskWorkspace;
  events: UnifiedEvent[];
} {
  const taskId = `task_imp_${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  const { meta } = parsed;

  const task: TaskWorkspace = {
    id: taskId,
    title: meta.title,
    repoPath: meta.repoPath,
    branch: meta.branch ?? "main",
    activeHarnessId: meta.harnessId,
    harnessSessions: {
      [meta.harnessId]: meta.externalId,
    },
    decisions: [],
    deadEnds: [],
    importedFrom: {
      harnessId: meta.harnessId,
      externalId: meta.externalId,
      sourcePath: meta.sourcePath,
      importedAt: now,
    },
    status: "idle",
    createdAt: meta.updatedAt,
    updatedAt: meta.updatedAt,
  };

  // Cap imported events to last MAX_SYNCED_EVENTS turns for crisp UI performance
  const events: UnifiedEvent[] = parsed.events.slice(-MAX_SYNCED_EVENTS).map((evt) => ({
    ...evt,
    taskId,
  }));

  return { task, events };
}

export function groupDiscoveredByHarnessAndWorkspace(
  items: DiscoveredExternalSession[],
): Record<HarnessId, Record<string, DiscoveredExternalSession[]>> {
  const grouped: Record<string, Record<string, DiscoveredExternalSession[]>> = {};
  for (const item of items) {
    grouped[item.harnessId] ??= {};
    grouped[item.harnessId][item.repoPath] ??= [];
    grouped[item.harnessId][item.repoPath].push(item);
  }
  return grouped as Record<HarnessId, Record<string, DiscoveredExternalSession[]>>;
}
