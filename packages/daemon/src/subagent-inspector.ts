import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  HarnessId,
  ImportedSessionOrigin,
  SubagentStatus,
  SubagentSummary,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";
import { reparseExternalSession } from "./session-importer.js";

const ACTIVE_WINDOW_MS = 15 * 60 * 1000;
const MAX_INSPECT_BYTES = 35 * 1024 * 1024;
const CODEX_INDEX_TTL_MS = 4000;

export function cleanSubagentArgString(val: unknown): string | undefined {
  if (typeof val !== "string") return undefined;
  let current = val.trim();
  for (let i = 0; i < 2; i++) {
    if (current.length >= 2 && current.startsWith('"') && current.endsWith('"')) {
      try {
        const parsed = JSON.parse(current);
        if (typeof parsed === "string") {
          current = parsed.trim();
          continue;
        }
      } catch {
        // Fall through to manual unescape below (e.g. when transcript truncated mid-JSON string)
      }
    }
    if (current.startsWith('"') && (current.includes("\\n") || current.includes('\\"'))) {
      current = current
        .replace(/^"/, "")
        .replace(/"$/, "")
        .replace(/\\r\\n/g, "\n")
        .replace(/\\n/g, "\n")
        .replace(/\\t/g, "\t")
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, "\\")
        .trim();
    }
    break;
  }
  return current || undefined;
}

function parseJsonObjectArg(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function uriToLocalPath(rawUri: string | undefined): string | undefined {
  const cleaned = cleanSubagentArgString(rawUri);
  if (!cleaned) return undefined;
  if (cleaned.startsWith("file://")) {
    try {
      return fileURLToPath(cleaned);
    } catch {
      try {
        return decodeURIComponent(cleaned.replace(/^file:\/\//, ""));
      } catch {
        return cleaned.replace(/^file:\/\//, "");
      }
    }
  }
  if (cleaned.startsWith("/")) {
    return cleaned;
  }
  return undefined;
}

function truncatePreview(raw: string, maxChars = 90): string {
  const single = raw.replace(/\s+/g, " ").trim();
  if (!single) return "";
  return single.length > maxChars ? `${single.slice(0, maxChars)}…` : single;
}

function formatToolCallActivity(toolName: string, rawArgs: unknown): string {
  const args = parseJsonObjectArg(rawArgs);
  if (!args) {
    if (typeof rawArgs === "string" && rawArgs.trim()) {
      return `${toolName}: ${truncatePreview(cleanSubagentArgString(rawArgs) ?? rawArgs, 72)}`;
    }
    return toolName;
  }

  if (toolName.toLowerCase() === "update_steps") {
    let stepsRaw: unknown = args.steps;
    if (typeof stepsRaw === "string") {
      try {
        stepsRaw = JSON.parse(stepsRaw);
      } catch {
        stepsRaw = null;
      }
    }
    if (Array.isArray(stepsRaw)) {
      const activeStep = stepsRaw.find(
        (s) =>
          s &&
          typeof s === "object" &&
          ((s as { status?: unknown }).status === "in_progress" ||
            (s as { status?: unknown }).status === "running"),
      ) as { title?: unknown } | undefined;
      if (activeStep && typeof activeStep.title === "string" && activeStep.title.trim()) {
        return `${toolName}: ${truncatePreview(activeStep.title, 72)}`;
      }
    }
  }

  const candidateKeys = [
    "toolSummary",
    "Path",
    "file_path",
    "path",
    "CommandLine",
    "command",
    "Query",
    "query",
    "url",
    "Role",
    "description",
    "task_name",
  ];

  for (const key of candidateKeys) {
    const val = cleanSubagentArgString(args[key]);
    if (val) {
      return `${toolName}: ${truncatePreview(val, 72)}`;
    }
  }

  return toolName;
}

export function getAgyBrainRoots(customRoots?: string[]): string[] {
  const home = homedir();
  const roots: string[] = [];
  if (customRoots?.length) {
    for (const r of customRoots) {
      if (r?.trim()) roots.push(resolve(r.trim()));
    }
  }
  const envDirs = process.env.HANDO_AGY_BRAIN_DIRS?.trim();
  if (envDirs) {
    for (const part of envDirs.split(new RegExp(`[${delimiter},]`))) {
      if (part.trim()) roots.push(resolve(part.trim()));
    }
  }
  roots.push(
    join(home, ".duagy", "gemini", "antigravity-cli", "brain"),
    join(home, ".gemini", "antigravity", "brain"),
  );
  return Array.from(new Set(roots));
}

function findAgyTranscriptById(conversationId: string, parentSourcePath?: string): string | undefined {
  if (!conversationId) return undefined;
  const candidates: string[] = [];

  if (parentSourcePath) {
    // Standard layout: <brainRoot>/<parentCid>/.system_generated/logs/transcript.jsonl
    const parentLogsDir = dirname(parentSourcePath);
    const maybeBrainRoot = dirname(dirname(parentLogsDir));
    candidates.push(
      join(maybeBrainRoot, conversationId, ".system_generated", "logs", "transcript.jsonl"),
      join(parentLogsDir, conversationId, ".system_generated", "logs", "transcript.jsonl"),
      join(parentLogsDir, `${conversationId}.jsonl`),
    );
  }

  for (const root of getAgyBrainRoots()) {
    candidates.push(join(root, conversationId, ".system_generated", "logs", "transcript.jsonl"));
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

// Lightweight Codex rollout header index with TTL so subagent polling never walks all of ~/.codex repeatedly
interface CodexRolloutEntry {
  filePath: string;
  mtimeMs: number;
  size: number;
  threadId: string;
  sessionId: string;
  parentThreadId?: string;
  roleHint?: string;
  startedAt?: string;
}

const codexHeaderByFile = new Map<string, CodexRolloutEntry>();
let codexCachedDirKey = "";
let codexCachedAt = 0;
let codexCachedList: CodexRolloutEntry[] = [];

function getCodexSessionsRoots(extraDir?: string): string[] {
  const roots: string[] = [];
  if (extraDir && existsSync(extraDir)) roots.push(resolve(extraDir));
  const envDir = process.env.HANDO_CODEX_SESSIONS_DIR?.trim();
  if (envDir && existsSync(envDir)) roots.push(resolve(envDir));
  const defaultDir = join(homedir(), ".codex", "sessions");
  if (existsSync(defaultDir)) roots.push(defaultDir);
  return Array.from(new Set(roots));
}

function collectRecentJsonlFiles(dir: string, maxDepth = 4, depth = 0): string[] {
  if (depth > maxDepth || !existsSync(dir)) return [];
  const results: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  // Traverse newest year/month/day folders first
  names.sort((a, b) => b.localeCompare(a));
  for (const name of names) {
    const full = join(dir, name);
    try {
      const st = statSync(full);
      if (st.isDirectory()) {
        results.push(...collectRecentJsonlFiles(full, maxDepth, depth + 1));
      } else if (name.endsWith(".jsonl")) {
        results.push(full);
      }
    } catch {
      // ignore
    }
    if (results.length >= 160) break;
  }
  return results;
}

function readHeadChunk(filePath: string, maxBytes = 8192): string {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(maxBytes);
    const read = readSync(fd, buf, 0, maxBytes, 0);
    return read > 0 ? buf.subarray(0, read).toString("utf-8") : "";
  } catch {
    return "";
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

function inspectCodexRolloutHeader(filePath: string): CodexRolloutEntry | null {
  let st;
  try {
    st = statSync(filePath);
  } catch {
    return null;
  }
  const prev = codexHeaderByFile.get(filePath);
  if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size) {
    return prev;
  }

  const head = readHeadChunk(filePath, 10240);
  if (!head) return null;

  let threadId = basename(filePath, ".jsonl");
  let sessionId = threadId;
  let parentThreadId: string | undefined;
  let roleHint: string | undefined;
  let startedAt: string | undefined;

  const lines = head.split(/\r?\n/);
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (obj.type === "session_meta" && obj.payload && typeof obj.payload === "object") {
        const p = obj.payload as Record<string, unknown>;
        if (typeof p.id === "string" && p.id.trim()) threadId = p.id.trim();
        if (typeof p.session_id === "string" && p.session_id.trim()) sessionId = p.session_id.trim();
        if (typeof p.parent_thread_id === "string" && p.parent_thread_id.trim()) {
          parentThreadId = p.parent_thread_id.trim();
        }
        if (typeof p.agent_nickname === "string" && p.agent_nickname.trim()) {
          roleHint = p.agent_nickname.trim();
        } else if (typeof p.agent_role === "string" && p.agent_role.trim()) {
          roleHint = p.agent_role.trim();
        }
        if (typeof p.timestamp === "string" && p.timestamp.trim()) {
          startedAt = p.timestamp.trim();
        } else if (typeof obj.timestamp === "string" && obj.timestamp.trim()) {
          startedAt = obj.timestamp.trim();
        }
      } else if (!roleHint && line.includes("<multi_agent_role>")) {
        const m = line.match(/<multi_agent_role>You are `([^`]+)`/);
        if (m?.[1]) roleHint = m[1].trim();
      }
    } catch {
      // ignore truncated line at boundary of head chunk
    }
  }

  const entry: CodexRolloutEntry = {
    filePath,
    mtimeMs: st.mtimeMs,
    size: st.size,
    threadId,
    sessionId,
    parentThreadId,
    roleHint,
    startedAt,
  };
  codexHeaderByFile.set(filePath, entry);
  return entry;
}

function getIndexedCodexRollouts(extraDir?: string): CodexRolloutEntry[] {
  const roots = getCodexSessionsRoots(extraDir);
  const key = roots.join(delimiter);
  const now = Date.now();
  if (key === codexCachedDirKey && now - codexCachedAt < CODEX_INDEX_TTL_MS) {
    return codexCachedList;
  }

  const files = new Set<string>();
  for (const root of roots) {
    for (const f of collectRecentJsonlFiles(root, 4)) {
      files.add(f);
    }
  }

  const entries: CodexRolloutEntry[] = [];
  for (const f of files) {
    const parsed = inspectCodexRolloutHeader(f);
    if (parsed) entries.push(parsed);
  }
  entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
  codexCachedDirKey = key;
  codexCachedAt = now;
  codexCachedList = entries;
  return entries;
}

function findClaudeSessionById(sessionId: string): string | undefined {
  if (!sessionId) return undefined;
  const roots: string[] = [];
  const envDir = process.env.HANDO_CLAUDE_PROJECTS_DIR?.trim();
  if (envDir && existsSync(envDir)) roots.push(resolve(envDir));
  const defaultDir = join(homedir(), ".claude", "projects");
  if (existsSync(defaultDir)) roots.push(defaultDir);

  for (const root of roots) {
    try {
      for (const folder of readdirSync(root)) {
        const candidate = join(root, folder, `${sessionId}.jsonl`);
        if (existsSync(candidate)) return candidate;
      }
    } catch {
      // ignore
    }
  }
  return undefined;
}

export function resolveTaskSessionOrigins(task: TaskWorkspace): ImportedSessionOrigin[] {
  const origins: ImportedSessionOrigin[] = [];
  const seenPaths = new Set<string>();

  const pushOrigin = (harnessId: HarnessId, externalId: string, sourcePath: string | undefined) => {
    if (!sourcePath || !existsSync(sourcePath)) return;
    const resolved = resolve(sourcePath);
    if (seenPaths.has(resolved)) return;
    seenPaths.add(resolved);
    origins.push({
      harnessId,
      externalId,
      sourcePath: resolved,
      importedAt: task.importedFrom?.importedAt ?? task.updatedAt,
    });
  };

  if (task.importedFrom?.sourcePath) {
    pushOrigin(
      task.importedFrom.harnessId,
      task.importedFrom.externalId,
      task.importedFrom.sourcePath,
    );
  }

  const agySid = task.harnessSessions?.agy;
  if (agySid) {
    pushOrigin("agy", agySid, findAgyTranscriptById(agySid));
  }

  const codexSid = task.harnessSessions?.codex;
  if (codexSid) {
    const found = getIndexedCodexRollouts().find(
      (e) => e.threadId === codexSid || e.sessionId === codexSid || e.filePath.includes(codexSid),
    );
    pushOrigin("codex", codexSid, found?.filePath);
  }

  const claudeSid = task.harnessSessions?.["claude-code"];
  if (claudeSid) {
    pushOrigin("claude-code", claudeSid, findClaudeSessionById(claudeSid));
  }

  return origins;
}

export function resolvePrimaryTaskTranscriptOrigin(
  task: TaskWorkspace,
): ImportedSessionOrigin | null {
  const all = resolveTaskSessionOrigins(task);
  if (all.length === 0) return null;
  const activeMatch = all.find((o) => o.harnessId === task.activeHarnessId);
  return activeMatch ?? all[0];
}

// ============================================================================
// 1. Antigravity (agy) Subagent Discovery & Inspection
// ============================================================================

interface AgyChildInspection {
  exists: boolean;
  mtimeMs: number;
  updatedAt: string;
  startedAt?: string;
  stepCount: number;
  model?: string;
  inboundCount: number;
  hasFinalPlainResponse: boolean;
  sentMessageAfterLastInbound: boolean;
  runningActivity?: string;
  completedSummary?: string;
}

function isAgyParentDispatchSystemMessage(content: string): boolean {
  const sysBlockMatch = content.match(/<SYSTEM_MESSAGE>([\s\S]*?)<\/SYSTEM_MESSAGE>/i);
  const body = (sysBlockMatch ? sysBlockMatch[1] : content).trim();
  const m = body.match(/^\[Message\]\s+(?:timestamp=\S+\s+)?sender=([^\s]+)/);
  if (!m) return false;
  const sender = m[1].trim();
  return Boolean(sender && sender !== "system" && !sender.includes("/task-"));
}

function inspectAgyChildTranscript(sourcePath: string | undefined): AgyChildInspection {
  if (!sourcePath || !existsSync(sourcePath)) {
    return {
      exists: false,
      mtimeMs: 0,
      updatedAt: new Date().toISOString(),
      stepCount: 0,
      inboundCount: 0,
      hasFinalPlainResponse: false,
      sentMessageAfterLastInbound: false,
    };
  }

  let st;
  let raw: string;
  try {
    st = statSync(sourcePath);
    if (st.size > MAX_INSPECT_BYTES) {
      return {
        exists: true,
        mtimeMs: st.mtimeMs,
        updatedAt: st.mtime.toISOString(),
        stepCount: 0,
        inboundCount: 0,
        hasFinalPlainResponse: false,
        sentMessageAfterLastInbound: false,
      };
    }
    raw = readFileSync(sourcePath, "utf-8");
  } catch {
    return {
      exists: false,
      mtimeMs: 0,
      updatedAt: new Date().toISOString(),
      stepCount: 0,
      inboundCount: 0,
      hasFinalPlainResponse: false,
      sentMessageAfterLastInbound: false,
    };
  }

  const parsedRecords: Array<Record<string, unknown>> = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      parsedRecords.push(JSON.parse(trimmed) as Record<string, unknown>);
    } catch {
      // skip malformed partial line
    }
  }

  let startedAt: string | undefined;
  let model: string | undefined;
  let inboundCount = 0;
  let lastInboundIdx = -1;

  for (let i = 0; i < parsedRecords.length; i++) {
    const rec = parsedRecords[i];
    if (!startedAt && typeof rec.created_at === "string" && rec.created_at.trim()) {
      startedAt = rec.created_at.trim();
    }
    if (typeof rec.model === "string" && rec.model.trim()) {
      model = rec.model.trim();
    }
    if (rec.type === "USER_INPUT") {
      inboundCount++;
      lastInboundIdx = i;
    } else if (
      rec.type === "SYSTEM_MESSAGE" &&
      typeof rec.content === "string" &&
      isAgyParentDispatchSystemMessage(rec.content)
    ) {
      inboundCount++;
      lastInboundIdx = i;
    }
  }

  const startIdx = lastInboundIdx >= 0 ? lastInboundIdx + 1 : 0;
  let lastPlannerAfterInbound: Record<string, unknown> | undefined;
  let sentMessageAfterLastInbound = false;
  let lastSentMessagePreview = "";

  for (let i = startIdx; i < parsedRecords.length; i++) {
    const rec = parsedRecords[i];
    if (rec.type === "PLANNER_RESPONSE") {
      lastPlannerAfterInbound = rec;
      const toolCalls = Array.isArray(rec.tool_calls) ? rec.tool_calls : [];
      for (const tcRaw of toolCalls) {
        if (!tcRaw || typeof tcRaw !== "object") continue;
        const tc = tcRaw as Record<string, unknown>;
        if (tc.name === "send_message") {
          sentMessageAfterLastInbound = true;
          const args = parseJsonObjectArg(tc.args ?? tc.arguments);
          const msgText = cleanSubagentArgString(args?.Message);
          if (msgText) lastSentMessagePreview = truncatePreview(msgText, 90);
        }
      }
    }
  }

  let hasFinalPlainResponse = false;
  let completedSummary: string | undefined;

  if (lastPlannerAfterInbound) {
    const toolCalls = Array.isArray(lastPlannerAfterInbound.tool_calls)
      ? lastPlannerAfterInbound.tool_calls
      : [];
    const responseText =
      typeof lastPlannerAfterInbound.response === "string"
        ? lastPlannerAfterInbound.response.trim()
        : typeof lastPlannerAfterInbound.content === "string"
          ? lastPlannerAfterInbound.content.trim()
          : "";

    if (toolCalls.length === 0 && responseText.length > 0) {
      hasFinalPlainResponse = true;
      completedSummary = truncatePreview(responseText, 90);
    } else if (toolCalls.length === 0 && sentMessageAfterLastInbound) {
      hasFinalPlainResponse = true;
      completedSummary = lastSentMessagePreview || "已完成并向主会话回传结果";
    }
  }

  if (!completedSummary && lastSentMessagePreview) {
    completedSummary = lastSentMessagePreview;
  }

  let runningActivity: string | undefined;
  const tailRecord = parsedRecords[parsedRecords.length - 1];
  if (tailRecord) {
    if (tailRecord.type === "PLANNER_RESPONSE") {
      const toolCalls = Array.isArray(tailRecord.tool_calls) ? tailRecord.tool_calls : [];
      if (toolCalls.length > 0) {
        // Prefer primary action tool over update_steps when batched together
        const chosen =
          (toolCalls.find(
            (tc) =>
              tc &&
              typeof tc === "object" &&
              typeof (tc as { name?: unknown }).name === "string" &&
              (tc as { name: string }).name !== "update_steps",
          ) as Record<string, unknown> | undefined) ??
          (toolCalls[toolCalls.length - 1] as Record<string, unknown>);
        const toolName =
          typeof chosen?.name === "string" && chosen.name.trim() ? chosen.name.trim() : "Tool";
        runningActivity = formatToolCallActivity(toolName, chosen?.args ?? chosen?.arguments);
      } else if (typeof tailRecord.thinking === "string" && tailRecord.thinking.trim()) {
        runningActivity = "正在思考下一步…";
      }
    } else if (
      tailRecord.type === "GENERIC" ||
      tailRecord.type === "SYSTEM_MESSAGE" ||
      tailRecord.type === "USER_INPUT"
    ) {
      runningActivity = "正在思考下一步…";
    }
  }

  return {
    exists: true,
    mtimeMs: st.mtimeMs,
    updatedAt: st.mtime.toISOString(),
    startedAt,
    stepCount: parsedRecords.length,
    model,
    inboundCount,
    hasFinalPlainResponse,
    sentMessageAfterLastInbound,
    runningActivity,
    completedSummary,
  };
}

interface TrackedAgySubagent {
  id: string;
  role: string;
  typeName?: string;
  prompt?: string;
  sourcePath?: string;
  startedAt?: string;
  dispatchCount: number;
  lastDispatchStep: number;
  lastDispatchAt?: string;
  lastReplyStep: number;
  lastReplyPreview?: string;
  lastErrorStep: number;
  killedAtStep: number;
  manageState?: string;
  manageStateDetail?: string;
  manageLastStepTime?: string;
  manageStep: number;
}

function parseCreatedSubagentBlock(content: string): {
  conversationId?: string;
  logUri?: string;
} | null {
  if (!content.includes("Created the following subagent:")) return null;
  const afterMarker = content.slice(content.indexOf("Created the following subagent:"));
  const braceMatch = afterMarker.match(/\{[\s\S]*?\}/);
  if (braceMatch) {
    try {
      const obj = JSON.parse(braceMatch[0]) as Record<string, unknown>;
      const cid =
        typeof obj.conversationId === "string"
          ? obj.conversationId.trim()
          : typeof obj.id === "string"
            ? obj.id.trim()
            : undefined;
      const uri =
        typeof obj.logAbsoluteUri === "string"
          ? obj.logAbsoluteUri.trim()
          : typeof obj.transcript === "string"
            ? obj.transcript.trim()
            : undefined;
      if (cid) return { conversationId: cid, logUri: uri };
    } catch {
      // Fall through to regex extraction for truncated content fields
    }
  }

  const cidMatch = afterMarker.match(/"(?:conversationId|id)"\s*:\s*"([^"]+)"/);
  if (!cidMatch?.[1]) return null;
  const uriMatch = afterMarker.match(/"(?:logAbsoluteUri|transcript)"\s*:\s*"([^"]+)"/);
  return {
    conversationId: cidMatch[1].trim(),
    logUri: uriMatch?.[1]?.trim(),
  };
}

function parseManageSubagentsList(content: string): Array<Record<string, unknown>> {
  const markerMatch = content.match(/You have \d+ active subagent\(s\):\s*/);
  if (!markerMatch || markerMatch.index === undefined) return [];
  const after = content.slice(markerMatch.index + markerMatch[0].length).trim();
  if (!after.startsWith("[")) return [];

  try {
    const endBracket = after.lastIndexOf("]");
    const candidate = endBracket > 0 ? after.slice(0, endBracket + 1) : after;
    const parsed = JSON.parse(candidate);
    if (Array.isArray(parsed)) {
      return parsed.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"));
    }
  } catch {
    // Fallback for truncated transcript lines: parse each intact object entry
  }

  const items: Array<Record<string, unknown>> = [];
  const objRegex = /\{[^{}]*"conversationId"\s*:\s*"[^"]+"[^{}]*\}/g;
  for (const match of after.matchAll(objRegex)) {
    try {
      const obj = JSON.parse(match[0]) as Record<string, unknown>;
      items.push(obj);
    } catch {
      // ignore partial trailing object
    }
  }
  return items;
}

function discoverAgySubagents(
  parentTaskId: string,
  parentSourcePath: string,
): SubagentSummary[] {
  let raw: string;
  let parentMtimeIso = new Date().toISOString();
  try {
    const st = statSync(parentSourcePath);
    if (st.size > MAX_INSPECT_BYTES) return [];
    parentMtimeIso = st.mtime.toISOString();
    raw = readFileSync(parentSourcePath, "utf-8");
  } catch {
    return [];
  }

  const pendingInvokes: Array<{
    role: string;
    typeName?: string;
    prompt?: string;
    stepIndex: number;
    createdAt?: string;
  }> = [];
  const pendingKillAllSteps: number[] = [];
  const pendingKillIdsByStep: Array<{ stepIndex: number; ids: string[] }> = [];
  const tracked = new Map<string, TrackedAgySubagent>();

  const lines = raw.split(/\r?\n/);
  let seqStep = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const stepIndex = typeof obj.step_index === "number" ? obj.step_index : seqStep;
    seqStep = Math.max(seqStep + 1, stepIndex + 1);
    const ts = typeof obj.created_at === "string" ? obj.created_at : undefined;
    const type = obj.type;

    if (type === "PLANNER_RESPONSE" && Array.isArray(obj.tool_calls)) {
      for (const rawTc of obj.tool_calls) {
        if (!rawTc || typeof rawTc !== "object") continue;
        const tc = rawTc as Record<string, unknown>;
        const name = typeof tc.name === "string" ? tc.name.trim() : "";
        const args = parseJsonObjectArg(tc.args ?? tc.arguments);

        if (name === "invoke_subagent") {
          const role = cleanSubagentArgString(args?.Role) ?? "Subagent";
          const typeName = cleanSubagentArgString(args?.TypeName);
          const prompt = cleanSubagentArgString(args?.Prompt);
          pendingInvokes.push({
            role,
            typeName,
            prompt,
            stepIndex,
            createdAt: ts,
          });
        } else if (name === "send_message") {
          const recipient = cleanSubagentArgString(args?.Recipient);
          if (recipient && tracked.has(recipient)) {
            const item = tracked.get(recipient)!;
            item.dispatchCount += 1;
            item.lastDispatchStep = stepIndex;
            item.lastDispatchAt = ts ?? item.lastDispatchAt;
          }
        } else if (name === "manage_subagents") {
          const action = cleanSubagentArgString(args?.Action)?.toLowerCase();
          if (action === "kill_all") {
            pendingKillAllSteps.push(stepIndex);
            for (const item of tracked.values()) {
              item.killedAtStep = stepIndex;
            }
          } else if (action === "kill") {
            let idsRaw: unknown = args?.ConversationIds;
            if (typeof idsRaw === "string") {
              try {
                idsRaw = JSON.parse(idsRaw);
              } catch {
                idsRaw = [cleanSubagentArgString(idsRaw)].filter(Boolean);
              }
            }
            if (Array.isArray(idsRaw)) {
              const ids = idsRaw
                .map((x) => cleanSubagentArgString(x) ?? (typeof x === "string" ? x.trim() : ""))
                .filter(Boolean);
              pendingKillIdsByStep.push({ stepIndex, ids });
              for (const id of ids) {
                const item = tracked.get(id);
                if (item) item.killedAtStep = stepIndex;
              }
            }
          }
        }
      }
      continue;
    }

    const content = typeof obj.content === "string" ? obj.content : "";
    if (!content) continue;

    // 1. Pair GENERIC "Created the following subagent:" with queued invoke_subagent call
    if (type === "GENERIC" && content.includes("Created the following subagent:")) {
      const created = parseCreatedSubagentBlock(content);
      if (created?.conversationId) {
        const invokeMeta = pendingInvokes.shift();
        const uriPath = uriToLocalPath(created.logUri);
        const resolvedSource =
          (uriPath && existsSync(uriPath) ? uriPath : undefined) ??
          findAgyTranscriptById(created.conversationId, parentSourcePath) ??
          uriPath;

        const existing = tracked.get(created.conversationId);
        if (existing) {
          existing.role = invokeMeta?.role ?? existing.role;
          existing.typeName = invokeMeta?.typeName ?? existing.typeName;
          existing.prompt = invokeMeta?.prompt ?? existing.prompt;
          existing.sourcePath = resolvedSource ?? existing.sourcePath;
        } else {
          tracked.set(created.conversationId, {
            id: created.conversationId,
            role: invokeMeta?.role ?? `Subagent ${created.conversationId.slice(0, 8)}`,
            typeName: invokeMeta?.typeName,
            prompt: invokeMeta?.prompt,
            sourcePath: resolvedSource,
            startedAt: invokeMeta?.createdAt ?? ts,
            dispatchCount: 1,
            lastDispatchStep: invokeMeta?.stepIndex ?? stepIndex,
            lastDispatchAt: invokeMeta?.createdAt ?? ts,
            lastReplyStep: -1,
            lastErrorStep: -1,
            killedAtStep: -1,
            manageStep: -1,
          });
        }
      }
    }

    // 2. Parse manage_subagents active snapshot
    if (type === "GENERIC" && content.includes("active subagent(s):")) {
      const snapshotList = parseManageSubagentsList(content);
      for (const snap of snapshotList) {
        const cid = typeof snap.conversationId === "string" ? snap.conversationId.trim() : "";
        if (!cid) continue;
        const role = typeof snap.role === "string" && snap.role.trim() ? snap.role.trim() : undefined;
        const typeName =
          typeof snap.type === "string" && snap.type.trim() ? snap.type.trim() : undefined;
        const snapUriPath = uriToLocalPath(
          typeof snap.transcript === "string" ? snap.transcript : undefined,
        );
        const resolvedSource =
          (snapUriPath && existsSync(snapUriPath) ? snapUriPath : undefined) ??
          findAgyTranscriptById(cid, parentSourcePath) ??
          snapUriPath;

        let item = tracked.get(cid);
        if (!item) {
          item = {
            id: cid,
            role: role ?? `Subagent ${cid.slice(0, 8)}`,
            typeName,
            sourcePath: resolvedSource,
            startedAt: typeof snap.lastStepTime === "string" ? snap.lastStepTime : ts,
            dispatchCount: 1,
            lastDispatchStep: 0,
            lastReplyStep: -1,
            lastErrorStep: -1,
            killedAtStep: -1,
            manageStep: stepIndex,
          };
          tracked.set(cid, item);
        } else {
          if (role) item.role = role;
          if (typeName) item.typeName = typeName;
          if (resolvedSource && (!item.sourcePath || !existsSync(item.sourcePath))) {
            item.sourcePath = resolvedSource;
          }
        }
        item.manageStep = stepIndex;
        item.manageState = typeof snap.state === "string" ? snap.state.trim() : item.manageState;
        item.manageStateDetail =
          typeof snap.stateDetail === "string" ? snap.stateDetail.trim() : item.manageStateDetail;
        item.manageLastStepTime =
          typeof snap.lastStepTime === "string"
            ? snap.lastStepTime.trim()
            : item.manageLastStepTime;
      }
    }

    // 3. Parse Killed roles output from manage_subagents
    if (type === "GENERIC" && content.includes("Killed roles:")) {
      const rolesLine = content.slice(content.indexOf("Killed roles:") + "Killed roles:".length);
      const killedRoles = new Set(
        rolesLine
          .split(/\r?\n/)[0]
          .split(",")
          .map((r) => r.trim())
          .filter(Boolean),
      );
      for (const item of tracked.values()) {
        if (killedRoles.has(item.role)) {
          item.killedAtStep = Math.max(item.killedAtStep, stepIndex);
        }
      }
    }

    // 4. Track subagent -> parent [Message] completions
    if (content.includes("[Message]") && content.includes("sender=")) {
      const msgMatches = content.matchAll(
        /\[Message\]\s+(?:timestamp=\S+\s+)?sender=([^\s>]+)(?:\s+priority=\S+)?\s+content=([\s\S]*?)(?=<\/SYSTEM_MESSAGE>|$)/g,
      );
      for (const m of msgMatches) {
        const senderId = m[1]?.trim();
        if (!senderId || senderId === "system" || senderId.includes("/task-")) continue;
        const item = tracked.get(senderId);
        if (item) {
          item.lastReplyStep = stepIndex;
          const preview = truncatePreview(m[2] ?? "", 90);
          if (preview) item.lastReplyPreview = preview;
        }
      }
    }

    // 5. Track subagent executor error notices
    if (content.includes("encountered an error")) {
      const errMatches = content.matchAll(
        /The subagent\s+(.+?)\s+with id\s+\\?"([^"\\]+)\\?"\s+encountered an error/g,
      );
      for (const m of errMatches) {
        const roleWithType = m[1]?.trim() ?? "Subagent";
        const cid = m[2]?.trim();
        if (!cid) continue;
        let item = tracked.get(cid);
        if (!item) {
          const roleMatch = roleWithType.match(/^(.+?)\s*\(([^)]+)\)$/);
          item = {
            id: cid,
            role: roleMatch ? roleMatch[1].trim() : roleWithType,
            typeName: roleMatch ? roleMatch[2].trim() : undefined,
            sourcePath: findAgyTranscriptById(cid, parentSourcePath),
            startedAt: ts,
            dispatchCount: 1,
            lastDispatchStep: 0,
            lastReplyStep: -1,
            lastErrorStep: stepIndex,
            killedAtStep: -1,
            manageStep: -1,
          };
          tracked.set(cid, item);
        } else {
          item.lastErrorStep = stepIndex;
        }
      }
    }
  }

  // Also include any in-flight invoke_subagent calls whose GENERIC creation output hasn't landed yet
  for (let i = 0; i < pendingInvokes.length; i++) {
    const p = pendingInvokes[i];
    const provisionalId = `pending_${p.stepIndex}_${i}`;
    tracked.set(provisionalId, {
      id: provisionalId,
      role: p.role,
      typeName: p.typeName,
      prompt: p.prompt,
      startedAt: p.createdAt ?? parentMtimeIso,
      dispatchCount: 1,
      lastDispatchStep: p.stepIndex,
      lastDispatchAt: p.createdAt ?? parentMtimeIso,
      lastReplyStep: -1,
      lastErrorStep: -1,
      killedAtStep: -1,
      manageStep: -1,
    });
  }

  const now = Date.now();
  const summaries: SubagentSummary[] = [];

  for (const item of tracked.values()) {
    const resolvedPath =
      (item.sourcePath && existsSync(item.sourcePath) ? item.sourcePath : undefined) ??
      findAgyTranscriptById(item.id, parentSourcePath) ??
      item.sourcePath;

    const child = inspectAgyChildTranscript(resolvedPath);
    const parentReceivedReplyForLatestDispatch = item.lastReplyStep > item.lastDispatchStep;
    const hasUnrecoveredError = item.lastErrorStep > item.lastDispatchStep;
    const wasKilledSinceDispatch = item.killedAtStep > item.lastDispatchStep;

    // If parent re-dispatched via send_message, make sure child transcript reflects the latest wave
    const dispatchTimeMs = item.lastDispatchAt ? Date.parse(item.lastDispatchAt) || 0 : 0;
    const childCaughtUpToDispatch =
      item.dispatchCount <= 1 ||
      child.inboundCount >= item.dispatchCount ||
      (child.mtimeMs > 0 && dispatchTimeMs > 0 && child.mtimeMs >= dispatchTimeMs);

    const childCompletedLatestTurn =
      child.exists &&
      childCaughtUpToDispatch &&
      (child.hasFinalPlainResponse ||
        (child.sentMessageAfterLastInbound && parentReceivedReplyForLatestDispatch));

    const completedWithoutChildFile = !child.exists && parentReceivedReplyForLatestDispatch;

    const manageStepTsMs = item.manageLastStepTime ? Date.parse(item.manageLastStepTime) || 0 : 0;
    const latestActivityMs =
      child.mtimeMs || manageStepTsMs || dispatchTimeMs || Date.parse(parentMtimeIso) || 0;
    const isFresh = latestActivityMs > 0 && now - latestActivityMs < ACTIVE_WINDOW_MS;
    const manageSaysRunning =
      item.manageState?.toLowerCase() === "running" &&
      item.manageStep >= item.lastDispatchStep &&
      (isFresh || manageStepTsMs === 0);

    let status: SubagentStatus;
    if (hasUnrecoveredError) {
      status = "failed";
    } else if (childCompletedLatestTurn || completedWithoutChildFile) {
      // Even if manage_subagents(kill_all) ran afterwards to clean up idle subagents,
      // an already-completed subagent MUST remain "completed"!
      status = "completed";
    } else if (wasKilledSinceDispatch) {
      status = "killed";
    } else if (isFresh || manageSaysRunning || item.id.startsWith("pending_")) {
      status = "running";
    } else {
      status = child.sentMessageAfterLastInbound ? "completed" : "failed";
    }

    let currentActivity: string | undefined;
    if (status === "completed") {
      currentActivity =
        child.completedSummary ?? item.lastReplyPreview ?? "已完成任务";
    } else if (status === "failed") {
      currentActivity = hasUnrecoveredError ? "子 Agent 执行遇到异常错误" : "子 Agent 超时未完成";
    } else if (status === "killed") {
      currentActivity = "已被主控会话终止";
    } else {
      const manageDetail =
        item.manageStateDetail === "thinking" ? "正在思考下一步…" : item.manageStateDetail;
      currentActivity =
        child.runningActivity ??
        manageDetail ??
        (item.id.startsWith("pending_") ? "正在启动子 Agent…" : "正在思考下一步…");
    }

    const updatedAt = child.exists
      ? child.updatedAt
      : item.manageLastStepTime ?? item.lastDispatchAt ?? parentMtimeIso;

    summaries.push({
      id: item.id,
      parentTaskId,
      harnessId: "agy",
      role: item.role,
      typeName: item.typeName,
      prompt: item.prompt,
      status,
      currentActivity,
      stepCount: child.stepCount,
      model: child.model,
      sourcePath: resolvedPath && existsSync(resolvedPath) ? resolvedPath : item.sourcePath,
      startedAt: item.startedAt ?? child.startedAt,
      updatedAt,
    });
  }

  return summaries;
}

// ============================================================================
// 2. Codex CLI (codex) Subagent Discovery & Inspection
// ============================================================================

interface CodexChildInspection {
  mtimeMs: number;
  updatedAt: string;
  stepCount: number;
  model?: string;
  status: SubagentStatus;
  currentActivity?: string;
}

function inspectCodexChildRollout(filePath: string): CodexChildInspection {
  let st;
  let raw: string;
  try {
    st = statSync(filePath);
    if (st.size > MAX_INSPECT_BYTES) {
      return {
        mtimeMs: st.mtimeMs,
        updatedAt: st.mtime.toISOString(),
        stepCount: 0,
        status: Date.now() - st.mtimeMs < ACTIVE_WINDOW_MS ? "running" : "completed",
      };
    }
    raw = readFileSync(filePath, "utf-8");
  } catch {
    return {
      mtimeMs: 0,
      updatedAt: new Date().toISOString(),
      stepCount: 0,
      status: "failed",
    };
  }

  let stepCount = 0;
  let model: string | undefined;
  let lastLifecycle: "started" | "completed" | "aborted" | undefined;
  let pendingToolName: string | undefined;
  let pendingToolSummary: string | undefined;
  let lastAssistantMessage = "";

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    stepCount++;

    const payload = (obj.payload && typeof obj.payload === "object"
      ? obj.payload
      : {}) as Record<string, unknown>;

    if (obj.type === "turn_context" && typeof payload.model === "string" && payload.model.trim()) {
      model = payload.model.trim();
    } else if (obj.type === "event_msg") {
      if (payload.type === "task_started") {
        lastLifecycle = "started";
      } else if (payload.type === "task_complete") {
        lastLifecycle = "completed";
        pendingToolName = undefined;
      } else if (payload.type === "turn_aborted") {
        lastLifecycle = "aborted";
      } else if (
        payload.type === "agent_message" &&
        typeof payload.message === "string" &&
        payload.message.trim()
      ) {
        lastAssistantMessage = payload.message.trim();
      }
    } else if (obj.type === "response_item") {
      if (payload.type === "function_call" && typeof payload.name === "string") {
        pendingToolName = payload.name;
        pendingToolSummary = formatToolCallActivity(payload.name, payload.arguments);
      } else if (payload.type === "function_call_output") {
        pendingToolName = undefined;
      } else if (payload.type === "message" && payload.role === "assistant") {
        const content = Array.isArray(payload.content)
          ? payload.content
              .map((b) =>
                b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string"
                  ? (b as { text: string }).text
                  : "",
              )
              .filter(Boolean)
              .join("\n")
          : typeof payload.content === "string"
            ? payload.content
            : "";
        if (content.trim()) {
          lastAssistantMessage = content.trim();
          pendingToolName = undefined;
        }
      }
    }
  }

  const isFresh = Date.now() - st.mtimeMs < ACTIVE_WINDOW_MS;
  let status: SubagentStatus;
  if (lastLifecycle === "aborted") {
    status = "failed";
  } else if (
    lastLifecycle === "completed" ||
    (!pendingToolName && lastAssistantMessage && lastLifecycle !== "started")
  ) {
    status = "completed";
  } else if (isFresh) {
    status = "running";
  } else {
    status = lastAssistantMessage ? "completed" : "failed";
  }

  const currentActivity =
    status === "completed"
      ? truncatePreview(lastAssistantMessage || "已完成子任务", 90)
      : status === "failed"
        ? "子 Agent 执行中断"
        : pendingToolSummary ?? "正在思考下一步…";

  return {
    mtimeMs: st.mtimeMs,
    updatedAt: st.mtime.toISOString(),
    stepCount,
    model,
    status,
    currentActivity,
  };
}

function discoverCodexSubagents(
  parentTaskId: string,
  parentSourcePath: string,
): SubagentSummary[] {
  let raw: string;
  let parentMtimeMs = 0;
  let parentUpdatedIso = new Date().toISOString();
  try {
    const st = statSync(parentSourcePath);
    if (st.size > MAX_INSPECT_BYTES) return [];
    parentMtimeMs = st.mtimeMs;
    parentUpdatedIso = st.mtime.toISOString();
    raw = readFileSync(parentSourcePath, "utf-8");
  } catch {
    return [];
  }

  let parentThreadId = basename(parentSourcePath, ".jsonl");
  const spawns: Array<{
    callId?: string;
    taskName: string;
    agentType?: string;
    prompt?: string;
    timestamp?: string;
    outputAgentId?: string;
    outputTaskPath?: string;
  }> = [];
  const spawnByCallId = new Map<string, (typeof spawns)[number]>();

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    const ts = typeof obj.timestamp === "string" ? obj.timestamp : undefined;
    const payload = (obj.payload && typeof obj.payload === "object"
      ? obj.payload
      : {}) as Record<string, unknown>;

    if (obj.type === "session_meta") {
      if (typeof payload.id === "string" && payload.id.trim()) {
        parentThreadId = payload.id.trim();
      } else if (typeof payload.session_id === "string" && payload.session_id.trim()) {
        parentThreadId = payload.session_id.trim();
      }
      continue;
    }

    if (obj.type === "response_item" && payload.type === "function_call" && payload.name === "spawn_agent") {
      const args = parseJsonObjectArg(payload.arguments);
      const taskName =
        cleanSubagentArgString(args?.task_name) ??
        cleanSubagentArgString(args?.role) ??
        `subagent_${spawns.length + 1}`;
      const agentType = cleanSubagentArgString(args?.agent_type);
      const rawMsg = cleanSubagentArgString(args?.message) ?? cleanSubagentArgString(args?.prompt);
      // Skip encrypted opaque blobs (gAAAAAB...) when displaying prompt preview
      const prompt = rawMsg && !rawMsg.startsWith("gAAAAAB") ? rawMsg : undefined;
      const callId =
        typeof payload.call_id === "string"
          ? payload.call_id
          : typeof payload.id === "string"
            ? payload.id
            : undefined;
      const item = { callId, taskName, agentType, prompt, timestamp: ts };
      spawns.push(item);
      if (callId) spawnByCallId.set(callId, item);
      continue;
    }

    if (obj.type === "response_item" && payload.type === "function_call_output") {
      const outObj = parseJsonObjectArg(payload.output);
      if (!outObj) continue;
      const callId = typeof payload.call_id === "string" ? payload.call_id : undefined;
      const target =
        (callId ? spawnByCallId.get(callId) : undefined) ??
        spawns.find((s) => !s.outputTaskPath && !s.outputAgentId);
      if (target) {
        if (typeof outObj.agent_id === "string") target.outputAgentId = outObj.agent_id.trim();
        if (typeof outObj.task_name === "string") target.outputTaskPath = outObj.task_name.trim();
      }
    }
  }

  const allRollouts = getIndexedCodexRollouts(dirname(parentSourcePath));
  const childRollouts = allRollouts.filter(
    (e) => e.filePath !== resolve(parentSourcePath) && e.parentThreadId === parentThreadId,
  );

  if (spawns.length === 0 && childRollouts.length === 0) {
    return [];
  }

  const usedChildFiles = new Set<string>();
  const summaries: SubagentSummary[] = [];

  for (let idx = 0; idx < spawns.length; idx++) {
    const sp = spawns[idx];
    const matchedChild =
      childRollouts.find(
        (c) =>
          !usedChildFiles.has(c.filePath) &&
          ((sp.outputAgentId && c.threadId === sp.outputAgentId) ||
            (sp.outputTaskPath && c.roleHint === sp.outputTaskPath) ||
            (c.roleHint &&
              (c.roleHint === sp.taskName || c.roleHint.endsWith(`/${sp.taskName}`)))),
      ) ?? childRollouts.find((c) => !usedChildFiles.has(c.filePath));

    if (matchedChild) {
      usedChildFiles.add(matchedChild.filePath);
      const inspected = inspectCodexChildRollout(matchedChild.filePath);
      summaries.push({
        id: matchedChild.threadId,
        parentTaskId,
        harnessId: "codex",
        role: sp.taskName,
        typeName: sp.agentType,
        prompt: sp.prompt,
        status: inspected.status,
        currentActivity: inspected.currentActivity,
        stepCount: inspected.stepCount,
        model: inspected.model,
        sourcePath: matchedChild.filePath,
        startedAt: sp.timestamp ?? matchedChild.startedAt,
        updatedAt: inspected.updatedAt,
      });
    } else {
      const isFresh = Date.now() - parentMtimeMs < ACTIVE_WINDOW_MS;
      summaries.push({
        id: sp.outputAgentId ?? `codex_sub_${idx + 1}_${sp.taskName}`,
        parentTaskId,
        harnessId: "codex",
        role: sp.taskName,
        typeName: sp.agentType,
        prompt: sp.prompt,
        status: isFresh ? "running" : "completed",
        currentActivity: isFresh ? "已派发子 Agent 任务…" : "已完成派发",
        stepCount: 1,
        startedAt: sp.timestamp,
        updatedAt: sp.timestamp ?? parentUpdatedIso,
      });
    }
  }

  // Include any remaining child rollouts linked via parent_thread_id
  for (const extra of childRollouts) {
    if (usedChildFiles.has(extra.filePath)) continue;
    const inspected = inspectCodexChildRollout(extra.filePath);
    summaries.push({
      id: extra.threadId,
      parentTaskId,
      harnessId: "codex",
      role: extra.roleHint?.replace(/^\/root\//, "") || `subagent_${extra.threadId.slice(0, 8)}`,
      status: inspected.status,
      currentActivity: inspected.currentActivity,
      stepCount: inspected.stepCount,
      model: inspected.model,
      sourcePath: extra.filePath,
      startedAt: extra.startedAt,
      updatedAt: inspected.updatedAt,
    });
  }

  return summaries;
}

// ============================================================================
// 3. Claude Code (claude-code) Subagent Discovery & Inspection
// ============================================================================

interface ClaudeChildInspection {
  mtimeMs: number;
  updatedAt: string;
  stepCount: number;
  model?: string;
  latestActivity?: string;
}

function inspectClaudeSubagentFile(filePath: string): ClaudeChildInspection | null {
  let st;
  let raw: string;
  try {
    st = statSync(filePath);
    if (st.size > MAX_INSPECT_BYTES) return null;
    raw = readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }

  let stepCount = 0;
  let model: string | undefined;
  let latestActivity: string | undefined;

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    stepCount++;
    if (obj.type === "assistant" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as { model?: unknown; content?: unknown };
      if (typeof msg.model === "string" && msg.model.trim() && !msg.model.includes("<synthetic>")) {
        model = msg.model.trim();
      }
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "tool_use" && typeof b.name === "string") {
            latestActivity = formatToolCallActivity(b.name, b.input);
          } else if (b.type === "text" && typeof b.text === "string" && b.text.trim()) {
            latestActivity = truncatePreview(b.text, 90);
          }
        }
      }
    }
  }

  return {
    mtimeMs: st.mtimeMs,
    updatedAt: st.mtime.toISOString(),
    stepCount,
    model,
    latestActivity,
  };
}

function extractClaudeToolResultText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((b) =>
      b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string"
        ? (b as { text: string }).text.trim()
        : "",
    )
    .filter(Boolean)
    .join("\n")
    .trim();
}

function discoverClaudeSubagents(
  parentTaskId: string,
  parentSourcePath: string,
): SubagentSummary[] {
  let raw: string;
  let parentMtimeMs = 0;
  let parentUpdatedIso = new Date().toISOString();
  try {
    const st = statSync(parentSourcePath);
    if (st.size > MAX_INSPECT_BYTES) return [];
    parentMtimeMs = st.mtimeMs;
    parentUpdatedIso = st.mtime.toISOString();
    raw = readFileSync(parentSourcePath, "utf-8");
  } catch {
    return [];
  }

  let sessionId = basename(parentSourcePath, ".jsonl");
  let parentModel: string | undefined;

  interface ClaudeTaskCall {
    toolUseId: string;
    role: string;
    typeName?: string;
    prompt?: string;
    model?: string;
    startedAt?: string;
    completedAt?: string;
    hasResult: boolean;
    isError: boolean;
    resultText?: string;
    agentId?: string;
  }

  const calls: ClaudeTaskCall[] = [];
  const callById = new Map<string, ClaudeTaskCall>();

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (typeof obj.sessionId === "string" && obj.sessionId.trim()) {
      sessionId = obj.sessionId.trim();
    }
    const ts = typeof obj.timestamp === "string" ? obj.timestamp : undefined;

    if (obj.type === "assistant" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as { model?: unknown; content?: unknown };
      if (typeof msg.model === "string" && msg.model.trim() && !msg.model.includes("<synthetic>")) {
        parentModel = msg.model.trim();
      }
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "tool_use" && (b.name === "Task" || b.name === "Agent")) {
            const toolUseId =
              typeof b.id === "string" && b.id.trim() ? b.id.trim() : `claude_task_${calls.length + 1}`;
            const input = parseJsonObjectArg(b.input);
            const role =
              cleanSubagentArgString(input?.description) ??
              cleanSubagentArgString(input?.name) ??
              "Claude Subagent";
            const typeName = cleanSubagentArgString(input?.subagent_type);
            const prompt = cleanSubagentArgString(input?.prompt);
            const model = cleanSubagentArgString(input?.model) ?? parentModel;
            const entry: ClaudeTaskCall = {
              toolUseId,
              role,
              typeName,
              prompt,
              model,
              startedAt: ts,
              hasResult: false,
              isError: false,
            };
            calls.push(entry);
            callById.set(toolUseId, entry);
          }
        }
      }
    } else if (obj.type === "user" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as { content?: unknown };
      const toolUseResult =
        obj.toolUseResult && typeof obj.toolUseResult === "object"
          ? (obj.toolUseResult as Record<string, unknown>)
          : undefined;
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "tool_result" && typeof b.tool_use_id === "string") {
            const target = callById.get(b.tool_use_id);
            if (target) {
              target.hasResult = true;
              target.isError = b.is_error === true;
              target.completedAt = ts;
              target.resultText = extractClaudeToolResultText(b.content);
              if (typeof toolUseResult?.agentId === "string" && toolUseResult.agentId.trim()) {
                target.agentId = toolUseResult.agentId.trim();
              }
            }
          }
        }
      }
    }
  }

  if (calls.length === 0) return [];

  // Probe <parentDir>/<sessionId>/subagents/agent-*.jsonl
  const subagentsDirCandidates = [
    join(dirname(parentSourcePath), sessionId, "subagents"),
    join(dirname(parentSourcePath), "subagents"),
  ];
  const subagentFiles: Array<{ path: string; name: string; mtimeMs: number }> = [];
  for (const dir of subagentsDirCandidates) {
    if (!existsSync(dir)) continue;
    try {
      for (const f of readdirSync(dir)) {
        if (!f.endsWith(".jsonl")) continue;
        const full = join(dir, f);
        try {
          subagentFiles.push({ path: full, name: basename(f, ".jsonl"), mtimeMs: statSync(full).mtimeMs });
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore
    }
  }
  subagentFiles.sort((a, b) => a.mtimeMs - b.mtimeMs);
  const usedFiles = new Set<string>();

  return calls.map((call) => {
    const matchedFile =
      (call.agentId
        ? subagentFiles.find(
            (f) =>
              !usedFiles.has(f.path) &&
              (f.name === call.agentId || f.name === `agent-${call.agentId}`),
          )
        : undefined) ?? subagentFiles.find((f) => !usedFiles.has(f.path));

    if (matchedFile) {
      usedFiles.add(matchedFile.path);
    }

    const child = matchedFile ? inspectClaudeSubagentFile(matchedFile.path) : null;
    const latestMs = child?.mtimeMs ?? parentMtimeMs;
    const isFresh = Date.now() - latestMs < ACTIVE_WINDOW_MS;

    let status: SubagentStatus;
    if (call.hasResult) {
      status = call.isError ? "failed" : "completed";
    } else if (isFresh) {
      status = "running";
    } else {
      status = "failed";
    }

    const currentActivity =
      status === "completed"
        ? truncatePreview(call.resultText || child?.latestActivity || "已完成子任务", 90)
        : status === "failed"
          ? truncatePreview(call.resultText || "子任务执行失败", 90)
          : child?.latestActivity ?? "正在执行子任务…";

    return {
      id: call.agentId ?? call.toolUseId,
      parentTaskId,
      harnessId: "claude-code",
      role: call.role,
      typeName: call.typeName,
      prompt: call.prompt,
      status,
      currentActivity,
      stepCount: child?.stepCount ?? (call.hasResult ? 2 : 1),
      model: child?.model ?? call.model,
      sourcePath: matchedFile?.path,
      startedAt: call.startedAt,
      updatedAt: child?.updatedAt ?? call.completedAt ?? call.startedAt ?? parentUpdatedIso,
    };
  });
}

// ============================================================================
// Public Entry Points
// ============================================================================

export function discoverTaskSubagents(task: TaskWorkspace): SubagentSummary[] {
  const origins = resolveTaskSessionOrigins(task);
  if (origins.length === 0) return [];

  const merged: SubagentSummary[] = [];
  const seenIds = new Set<string>();

  for (const origin of origins) {
    let found: SubagentSummary[] = [];
    if (origin.harnessId === "agy") {
      found = discoverAgySubagents(task.id, origin.sourcePath);
    } else if (origin.harnessId === "codex") {
      found = discoverCodexSubagents(task.id, origin.sourcePath);
    } else if (origin.harnessId === "claude-code") {
      found = discoverClaudeSubagents(task.id, origin.sourcePath);
    }

    for (const sub of found) {
      const key = `${sub.harnessId}:${sub.id}`;
      if (seenIds.has(key)) continue;
      seenIds.add(key);
      merged.push(sub);
    }
  }

  return merged;
}

export function getSubagentTimeline(
  task: TaskWorkspace,
  subagentId: string,
): { subagent?: SubagentSummary; events: UnifiedEvent[] } {
  const subagents = discoverTaskSubagents(task);
  const subagent = subagents.find((s) => s.id === subagentId);
  if (!subagent) {
    return { subagent: undefined, events: [] };
  }

  const syntheticTaskId = `sub_${subagent.id}`;

  if (subagent.sourcePath && existsSync(subagent.sourcePath)) {
    const reparsed = reparseExternalSession(
      {
        harnessId: subagent.harnessId,
        externalId: subagent.id,
        sourcePath: subagent.sourcePath,
        importedAt: subagent.updatedAt,
      },
      syntheticTaskId,
      { maxEvents: 260, isSubagent: true },
    );

    if (reparsed && reparsed.events.length > 0) {
      const events = [...reparsed.events];
      if (!events.some((e) => e.type === "user_message") && subagent.prompt) {
        events.unshift({
          id: `evt_sub_prompt_${subagent.id}`,
          taskId: syntheticTaskId,
          harnessId: subagent.harnessId,
          timestamp: subagent.startedAt ?? subagent.updatedAt,
          type: "user_message",
          content: subagent.prompt,
        });
      }
      return { subagent, events };
    }
  }

  // Fallback timeline for inline subagents without a standalone sourcePath
  const fallbackEvents: UnifiedEvent[] = [];
  if (subagent.prompt) {
    fallbackEvents.push({
      id: `evt_sub_prompt_${subagent.id}`,
      taskId: syntheticTaskId,
      harnessId: subagent.harnessId,
      timestamp: subagent.startedAt ?? subagent.updatedAt,
      type: "user_message",
      content: subagent.prompt,
    });
  }

  if (subagent.currentActivity) {
    if (subagent.status === "completed") {
      fallbackEvents.push({
        id: `evt_sub_reply_${subagent.id}`,
        taskId: syntheticTaskId,
        harnessId: subagent.harnessId,
        timestamp: subagent.updatedAt,
        type: "assistant_message",
        content: subagent.currentActivity,
        model: subagent.model,
        streaming: false,
      });
    } else if (subagent.status === "running") {
      fallbackEvents.push({
        id: `evt_sub_running_${subagent.id}`,
        taskId: syntheticTaskId,
        harnessId: subagent.harnessId,
        timestamp: subagent.updatedAt,
        type: "assistant_message",
        content: "",
        thinking: subagent.currentActivity,
        thinkingStreaming: true,
        model: subagent.model,
        streaming: true,
      });
    } else {
      fallbackEvents.push({
        id: `evt_sub_notice_${subagent.id}`,
        taskId: syntheticTaskId,
        harnessId: subagent.harnessId,
        timestamp: subagent.updatedAt,
        type: "system_notice",
        level: subagent.status === "failed" ? "error" : "warn",
        message: subagent.currentActivity,
      });
    }
  }

  return { subagent, events: fallbackEvents };
}
