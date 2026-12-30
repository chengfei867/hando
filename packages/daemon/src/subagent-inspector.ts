import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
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
const PENDING_INVOKE_WINDOW_MS = 2 * 60 * 1000;
const DISCOVERY_FRESHNESS_BUCKET_MS = 15_000;
const MAX_INSPECT_BYTES = 96 * 1024 * 1024;
const CODEX_INDEX_TTL_MS = 4000;
const SUBAGENT_CACHE_MAX_ENTRIES = 384;
const CODEX_HEADER_CACHE_MAX_ENTRIES = 1024;

class BoundedLruCache<K, V> {
  private readonly map = new Map<K, V>();

  constructor(private readonly maxEntries: number) {}

  get(key: K): V | undefined {
    const val = this.map.get(key);
    if (val === undefined && !this.map.has(key)) {
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, val as V);
    return val;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    }
    this.map.set(key, value);
    while (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      this.map.delete(oldestKey);
    }
  }

  clear(): void {
    this.map.clear();
  }

  get size(): number {
    return this.map.size;
  }
}

function getQuickStatSig(filePath: string | undefined): string {
  if (!filePath) return "missing";
  try {
    const st = statSync(filePath);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "missing";
  }
}

function getQuickDirMtime(dirPath: string): number {
  try {
    return statSync(dirPath).mtimeMs;
  } catch {
    return -1;
  }
}

function cloneSubagentSummaries(items: SubagentSummary[]): SubagentSummary[] {
  return items.map((s) => ({ ...s }));
}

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
  if (toolName.toLowerCase() === "exec" && typeof rawArgs === "string") {
    const cmdMatch = rawArgs.match(/cmd\s*:\s*"((?:\\.|[^"\\])+)"/);
    if (cmdMatch?.[1]) {
      const unescaped = cleanSubagentArgString(`"${cmdMatch[1]}"`) ?? cmdMatch[1];
      return `${toolName}: ${truncatePreview(unescaped, 72)}`;
    }
  }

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
  recipient?: string;
  taskNameHint?: string;
  roleHint?: string;
  turnTrigger?: string;
  startedAt?: string;
}

const codexHeaderByFile = new BoundedLruCache<string, CodexRolloutEntry>(
  CODEX_HEADER_CACHE_MAX_ENTRIES,
);
let codexCachedDirKey = "";
let codexCachedAt = 0;
let codexCachedList: CodexRolloutEntry[] = [];

function isSameOrSubpath(rootPath: string, candidatePath: string): boolean {
  const rel = relative(rootPath, candidatePath);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function isSubdirWithinDepth(parentDir: string, candidateDir: string, maxDepth = 4): boolean {
  if (!isSameOrSubpath(parentDir, candidateDir)) return false;
  const rel = relative(parentDir, candidateDir);
  if (rel === "") return true;
  const depth = rel.split(/[\\/]/).filter(Boolean).length;
  return depth <= maxDepth;
}

function getTodayCodexDateDirsForRoot(sessionsRoot: string): string[] {
  const now = new Date();
  const candidates = [
    join(
      sessionsRoot,
      String(now.getFullYear()).padStart(4, "0"),
      String(now.getMonth() + 1).padStart(2, "0"),
      String(now.getDate()).padStart(2, "0"),
    ),
    join(
      sessionsRoot,
      String(now.getUTCFullYear()).padStart(4, "0"),
      String(now.getUTCMonth() + 1).padStart(2, "0"),
      String(now.getUTCDate()).padStart(2, "0"),
    ),
  ];
  return Array.from(new Set(candidates)).filter((d) => existsSync(d));
}

function expandCodexParentSearchDirs(extraPathOrDir?: string): string[] {
  if (!extraPathOrDir || !existsSync(extraPathOrDir)) return [];
  let baseDir: string;
  try {
    const resolved = resolve(extraPathOrDir);
    baseDir = statSync(resolved).isDirectory() ? resolved : dirname(resolved);
  } catch {
    return [];
  }

  const dirs: string[] = [baseDir];
  // If parent rollout lives inside a YYYY/MM/DD folder, include adjacent date folders
  // (cross-midnight / cross-month / cross-year), today's YYYY/MM/DD folder, and the sessions root ancestor.
  const dateMatch = baseDir.match(/^(.*)[\\/](\d{4})[\\/](\d{2})[\\/](\d{2})$/);
  if (dateMatch) {
    const sessionsRoot = dateMatch[1];
    const year = Number(dateMatch[2]);
    const month = Number(dateMatch[3]);
    const day = Number(dateMatch[4]);
    for (const offset of [-1, 0, 1, 2, 3]) {
      const dt = new Date(Date.UTC(year, month - 1, day + offset));
      const yyyy = String(dt.getUTCFullYear()).padStart(4, "0");
      const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
      const dd = String(dt.getUTCDate()).padStart(2, "0");
      const candidate = join(sessionsRoot, yyyy, mm, dd);
      if (existsSync(candidate)) {
        dirs.push(candidate);
      }
    }
    if (sessionsRoot && existsSync(sessionsRoot)) {
      for (const todayDir of getTodayCodexDateDirsForRoot(sessionsRoot)) {
        dirs.push(todayDir);
      }
      dirs.push(sessionsRoot);
    }
  }
  return Array.from(new Set(dirs));
}

function getCodexSessionsRoots(extraPathOrDir?: string): string[] {
  const rawRoots: string[] = [];
  for (const d of expandCodexParentSearchDirs(extraPathOrDir)) {
    rawRoots.push(resolve(d));
  }
  const envDir = process.env.HANDO_CODEX_SESSIONS_DIR?.trim();
  if (envDir && existsSync(envDir)) rawRoots.push(resolve(envDir));
  const defaultDir = resolve(join(homedir(), ".codex", "sessions"));
  if (existsSync(defaultDir)) rawRoots.push(defaultDir);

  const uniqueRoots = Array.from(new Set(rawRoots));
  // Dedupe any root that is already covered within maxDepth=4 of an ancestor root
  // so iterating across sessions from different YYYY/MM/DD dates doesn't self-bust the 4s TTL cache!
  return uniqueRoots.filter(
    (candidate) =>
      !uniqueRoots.some(
        (ancestor) => ancestor !== candidate && isSubdirWithinDepth(ancestor, candidate, 4),
      ),
  );
}

function collectRecentJsonlFiles(
  dir: string,
  maxDepth = 4,
  depth = 0,
  maxFiles = 450,
): string[] {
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
        const remaining = maxFiles - results.length;
        if (remaining <= 0) break;
        results.push(...collectRecentJsonlFiles(full, maxDepth, depth + 1, remaining));
      } else if (name.endsWith(".jsonl")) {
        results.push(full);
      }
    } catch {
      // ignore
    }
    if (results.length >= maxFiles) break;
  }
  return results;
}

function readHeadChunk(filePath: string, maxBytes = 24576): string {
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

function extractRecipientFromAgentMessagePayload(
  payload: Record<string, unknown>,
): string | undefined {
  if (typeof payload.recipient === "string" && payload.recipient.trim()) {
    const rec = payload.recipient.trim();
    if (rec !== "/root") return rec;
  }
  if (Array.isArray(payload.content)) {
    for (const block of payload.content) {
      if (!block || typeof block !== "object") continue;
      const text = (block as { text?: unknown }).text;
      if (typeof text === "string") {
        const m = text.match(/^Task name:\s*(\S+)/m);
        if (m?.[1] && m[1].trim() !== "/root") {
          return m[1].trim();
        }
      }
    }
  }
  return undefined;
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

  const INITIAL_HEAD_BYTES = 24 * 1024;
  const CHILD_EXTENDED_HEAD_BYTES = 384 * 1024;
  let head = readHeadChunk(filePath, Math.min(st.size || INITIAL_HEAD_BYTES, INITIAL_HEAD_BYTES));
  if (!head) return null;

  let threadId = basename(filePath, ".jsonl");
  let sessionId = threadId;
  let parentThreadId: string | undefined;
  let recipient: string | undefined;
  let taskNameHint: string | undefined;
  let roleHint: string | undefined;
  let turnTrigger: string | undefined;
  let startedAt: string | undefined;

  let sawSessionMeta = false;
  const parseHeadLines = (chunk: string, maxLines: number) => {
    const lines = chunk.split(/\r?\n/);
    for (let i = 0; i < Math.min(lines.length, maxLines); i++) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        const p =
          obj.payload && typeof obj.payload === "object"
            ? (obj.payload as Record<string, unknown>)
            : undefined;
        if (obj.type === "session_meta" && p) {
          // Forked Codex subagent rollouts place the child's own session_meta on line 0
          // followed by the inherited parent's session_meta on line 1 — never let line 1 overwrite line 0!
          if (!sawSessionMeta) {
            sawSessionMeta = true;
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
          }
        } else if (obj.type === "event_msg" && p && p.type === "task_started") {
          const attr =
            p.turn_attribution && typeof p.turn_attribution === "object"
              ? (p.turn_attribution as Record<string, unknown>)
              : undefined;
          if (!turnTrigger && typeof attr?.turn_trigger === "string" && attr.turn_trigger.trim()) {
            turnTrigger = attr.turn_trigger.trim();
          }
        } else if (obj.type === "response_item" && p && p.type === "agent_message") {
          if (!recipient) {
            const extracted = extractRecipientFromAgentMessagePayload(p);
            if (extracted) {
              recipient = extracted;
              taskNameHint = extracted.replace(/^\/root\//, "");
              if (!roleHint) roleHint = extracted;
            }
          }
        } else if (!roleHint && line.includes("<multi_agent_role>")) {
          const m = line.match(/<multi_agent_role>You are `([^`]+)`/);
          if (m?.[1]) roleHint = m[1].trim();
        }
      } catch {
        // ignore truncated line at boundary of head chunk
      }
    }
  };

  parseHeadLines(head, 30);

  // Real Codex collaboration child rollouts carry ~100KB-280KB of developer preamble / tool definitions
  // in lines 2-10 before the first `agent_message` (line ~12-30). Expand head scan ONLY for child files
  // with parent_thread_id that haven't resolved their recipient yet; result is cached by (mtimeMs, size).
  if (parentThreadId && !recipient && st.size > INITIAL_HEAD_BYTES) {
    sawSessionMeta = false;
    head = readHeadChunk(filePath, Math.min(st.size, CHILD_EXTENDED_HEAD_BYTES));
    if (head) {
      parseHeadLines(head, 65);
    }
  }

  if (!taskNameHint && roleHint) {
    taskNameHint = roleHint.replace(/^\/root\//, "");
  }
  if (!roleHint && turnTrigger) {
    roleHint = turnTrigger;
  }

  const entry: CodexRolloutEntry = {
    filePath,
    mtimeMs: st.mtimeMs,
    size: st.size,
    threadId,
    sessionId,
    parentThreadId,
    recipient,
    taskNameHint,
    roleHint,
    turnTrigger,
    startedAt,
  };
  codexHeaderByFile.set(filePath, entry);
  return entry;
}

function sortCodexRolloutEntries(entries: CodexRolloutEntry[]): void {
  entries.sort((a, b) => {
    const ta = a.startedAt ? Date.parse(a.startedAt) || a.mtimeMs : a.mtimeMs;
    const tb = b.startedAt ? Date.parse(b.startedAt) || b.mtimeMs : b.mtimeMs;
    return ta - tb;
  });
}

function supplementOlderCodexDirsIfCapped(
  entries: CodexRolloutEntry[],
  extraPathOrDir?: string,
): CodexRolloutEntry[] {
  if (!extraPathOrDir) return entries;
  const expanded = expandCodexParentSearchDirs(extraPathOrDir);
  if (expanded.length === 0) return entries;
  const leafDirs = expanded.filter(
    (d) => !expanded.some((other) => other !== d && isSubdirWithinDepth(d, other, 4)),
  );
  if (leafDirs.length === 0) return entries;

  const knownFiles = new Set(entries.map((e) => e.filePath));
  let added = false;
  for (const dir of leafDirs) {
    for (const f of collectRecentJsonlFiles(dir, 1, 0, 120)) {
      const resolvedFile = resolve(f);
      if (knownFiles.has(resolvedFile)) continue;
      const parsed = inspectCodexRolloutHeader(resolvedFile);
      if (parsed) {
        knownFiles.add(resolvedFile);
        entries.push(parsed);
        added = true;
      }
    }
  }
  if (added) {
    sortCodexRolloutEntries(entries);
  }
  return entries;
}

function getIndexedCodexRollouts(
  extraPathOrDir?: string,
  forceRefresh = false,
): CodexRolloutEntry[] {
  const roots = getCodexSessionsRoots(extraPathOrDir);
  const key = [...roots].sort().join(delimiter);
  const now = Date.now();
  if (!forceRefresh && key === codexCachedDirKey && now - codexCachedAt < CODEX_INDEX_TTL_MS) {
    // Re-check cached entries still missing parentThreadId or recipient (fast O(1) statSync when unchanged)
    let refreshedAny = false;
    for (let i = 0; i < codexCachedList.length; i++) {
      const item = codexCachedList[i];
      if (!item.parentThreadId || !item.recipient) {
        const refreshed = inspectCodexRolloutHeader(item.filePath);
        if (
          refreshed &&
          (refreshed.mtimeMs !== item.mtimeMs ||
            refreshed.size !== item.size ||
            refreshed.parentThreadId !== item.parentThreadId ||
            refreshed.recipient !== item.recipient)
        ) {
          codexCachedList[i] = refreshed;
          refreshedAny = true;
        }
      }
    }
    if (refreshedAny) {
      sortCodexRolloutEntries(codexCachedList);
    }
    return supplementOlderCodexDirsIfCapped(codexCachedList, extraPathOrDir);
  }

  const files = new Set<string>();
  for (const root of roots) {
    for (const f of collectRecentJsonlFiles(root, 4)) {
      files.add(resolve(f));
    }
  }

  const entries: CodexRolloutEntry[] = [];
  for (const f of files) {
    const parsed = inspectCodexRolloutHeader(f);
    if (parsed) entries.push(parsed);
  }
  sortCodexRolloutEntries(entries);
  supplementOlderCodexDirsIfCapped(entries, extraPathOrDir);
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

function findCodexRolloutBySid(
  rollouts: CodexRolloutEntry[],
  codexSid: string,
): CodexRolloutEntry | undefined {
  return (
    rollouts.find(
      (e) =>
        !e.parentThreadId &&
        (e.threadId === codexSid || e.sessionId === codexSid || e.filePath.includes(codexSid)),
    ) ?? rollouts.find((e) => e.threadId === codexSid || e.filePath.includes(codexSid))
  );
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

  const codexSid =
    task.harnessSessions?.codex ??
    (task.importedFrom?.harnessId === "codex" &&
    (!task.importedFrom.sourcePath || !existsSync(task.importedFrom.sourcePath))
      ? task.importedFrom.externalId
      : undefined);
  if (codexSid) {
    let rollouts = getIndexedCodexRollouts();
    let found = findCodexRolloutBySid(rollouts, codexSid);
    if (!found) {
      // Bypass the 4s index TTL once when a known codexSid is missing so newly spawned
      // native Codex sessions are immediately visible to SessionWatcher.watch()!
      rollouts = getIndexedCodexRollouts(undefined, true);
      found = findCodexRolloutBySid(rollouts, codexSid);
    }
    pushOrigin("codex", codexSid, found?.filePath);
  }

  const claudeSid = task.harnessSessions?.["claude-code"];
  if (claudeSid) {
    pushOrigin("claude-code", claudeSid, findClaudeSessionById(claudeSid));
  }

  const duccSid = task.harnessSessions?.ducc;
  if (duccSid) {
    pushOrigin("ducc", duccSid, findClaudeSessionById(duccSid));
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

const agyChildCache = new BoundedLruCache<
  string,
  { mtimeMs: number; size: number; value: AgyChildInspection }
>(SUBAGENT_CACHE_MAX_ENTRIES);

interface AgyDiscoveryCacheEntry {
  parentMtimeMs: number;
  parentSize: number;
  freshnessBucket: number;
  childTargets: Array<{ cid: string; candidatePath?: string; lastSig: string }>;
  summaries: SubagentSummary[];
}

const agyDiscoveryCache = new BoundedLruCache<string, AgyDiscoveryCacheEntry>(
  SUBAGENT_CACHE_MAX_ENTRIES,
);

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

  const resolvedPath = resolve(sourcePath);
  let st;
  let raw: string;
  try {
    st = statSync(resolvedPath);
    const cached = agyChildCache.get(resolvedPath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.value;
    }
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
    raw = readFileSync(resolvedPath, "utf-8");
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
  const grandchildIds = new Set<string>();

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
    } else if (
      rec.type === "GENERIC" &&
      typeof rec.content === "string" &&
      rec.content.includes("Created the following subagent:")
    ) {
      const createdGrandchild = parseCreatedSubagentBlock(rec.content);
      if (createdGrandchild?.conversationId) {
        grandchildIds.add(createdGrandchild.conversationId);
      }
    }
  }

  const startIdx = lastInboundIdx >= 0 ? lastInboundIdx + 1 : 0;
  let lastPlannerAfterInbound: Record<string, unknown> | undefined;
  let lastPlannerIdx = -1;
  let sentMessageAfterLastInbound = false;
  let lastSentMessagePreview = "";

  for (let i = startIdx; i < parsedRecords.length; i++) {
    const rec = parsedRecords[i];
    if (rec.type === "PLANNER_RESPONSE") {
      lastPlannerAfterInbound = rec;
      lastPlannerIdx = i;
      const toolCalls = Array.isArray(rec.tool_calls) ? rec.tool_calls : [];
      for (const tcRaw of toolCalls) {
        if (!tcRaw || typeof tcRaw !== "object") continue;
        const tc = tcRaw as Record<string, unknown>;
        if (tc.name === "send_message") {
          const args = parseJsonObjectArg(tc.args ?? tc.arguments);
          const recipient = cleanSubagentArgString(args?.Recipient);
          if (!recipient || !grandchildIds.has(recipient)) {
            sentMessageAfterLastInbound = true;
            const msgText = cleanSubagentArgString(args?.Message);
            if (msgText) lastSentMessagePreview = truncatePreview(msgText, 90);
          }
        }
      }
    } else if (
      rec.type === "GENERIC" &&
      typeof rec.content === "string" &&
      rec.content.includes("Messaged Parent Agent")
    ) {
      sentMessageAfterLastInbound = true;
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

    const lastPlannerOnlySentParentReport =
      sentMessageAfterLastInbound &&
      toolCalls.length > 0 &&
      toolCalls.every((tcRaw) => {
        if (!tcRaw || typeof tcRaw !== "object") return false;
        const n = (tcRaw as { name?: unknown }).name;
        return n === "send_message" || n === "update_steps";
      }) &&
      parsedRecords
        .slice(lastPlannerIdx + 1)
        .some(
          (r) =>
            r.type === "GENERIC" &&
            typeof r.content === "string" &&
            r.content.includes("Messaged Parent Agent"),
        );

    if (toolCalls.length === 0 && responseText.length > 0) {
      hasFinalPlainResponse = true;
      completedSummary = truncatePreview(responseText, 90);
    } else if ((toolCalls.length === 0 && sentMessageAfterLastInbound) || lastPlannerOnlySentParentReport) {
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

  const result: AgyChildInspection = {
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
  agyChildCache.set(resolvedPath, {
    mtimeMs: st.mtimeMs,
    size: st.size,
    value: result,
  });
  return result;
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
  currentTurnOnly = false,
): SubagentSummary[] {
  const resolvedParentPath = resolve(parentSourcePath);
  const now = Date.now();
  const freshnessBucket = Math.floor(now / DISCOVERY_FRESHNESS_BUCKET_MS);
  const cacheKey = `${parentTaskId}::${resolvedParentPath}::ct=${currentTurnOnly ? 1 : 0}`;

  let raw: string;
  let parentMtimeMs = 0;
  let parentSize = 0;
  let parentMtimeIso = new Date(now).toISOString();
  try {
    const st = statSync(resolvedParentPath);
    if (st.size > MAX_INSPECT_BYTES) return [];
    parentMtimeMs = st.mtimeMs;
    parentSize = st.size;
    parentMtimeIso = st.mtime.toISOString();

    const cached = agyDiscoveryCache.get(cacheKey);
    if (
      cached &&
      cached.parentMtimeMs === parentMtimeMs &&
      cached.parentSize === parentSize &&
      cached.freshnessBucket === freshnessBucket
    ) {
      let childrenMatch = true;
      for (const target of cached.childTargets) {
        const livePath =
          (target.candidatePath && existsSync(target.candidatePath)
            ? target.candidatePath
            : undefined) ??
          (!target.cid.startsWith("pending_")
            ? findAgyTranscriptById(target.cid, resolvedParentPath)
            : undefined);
        if (getQuickStatSig(livePath) !== target.lastSig) {
          childrenMatch = false;
          break;
        }
      }
      if (childrenMatch) {
        return cloneSubagentSummaries(cached.summaries);
      }
    }

    raw = readFileSync(resolvedParentPath, "utf-8");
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
  let lastRealUserStep = -1;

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

    if (
      type === "USER_INPUT" ||
      (obj.source === "USER" &&
        typeof obj.content === "string" &&
        obj.content.includes("<USER_REQUEST>"))
    ) {
      lastRealUserStep = Math.max(lastRealUserStep, stepIndex);
    }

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
    let pendingKilledStep = -1;
    for (const killStep of pendingKillAllSteps) {
      if (killStep > p.stepIndex) {
        pendingKilledStep = Math.max(pendingKilledStep, killStep);
      }
    }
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
      killedAtStep: pendingKilledStep,
      manageStep: -1,
    });
  }

  // Reconcile any recorded kill / kill_all step indices against items materialized from snapshots
  for (const item of tracked.values()) {
    for (const killStep of pendingKillAllSteps) {
      if (killStep > item.lastDispatchStep) {
        item.killedAtStep = Math.max(item.killedAtStep, killStep);
      }
    }
    for (const killEntry of pendingKillIdsByStep) {
      if (killEntry.stepIndex > item.lastDispatchStep && killEntry.ids.includes(item.id)) {
        item.killedAtStep = Math.max(item.killedAtStep, killEntry.stepIndex);
      }
    }
  }

  const summaries: SubagentSummary[] = [];
  const childTargets: Array<{ cid: string; candidatePath?: string; lastSig: string }> = [];

  for (const item of tracked.values()) {
    const isPendingInvoke = item.id.startsWith("pending_");
    const resolvedPath =
      (item.sourcePath && existsSync(item.sourcePath) ? item.sourcePath : undefined) ??
      (!isPendingInvoke ? findAgyTranscriptById(item.id, resolvedParentPath) : undefined) ??
      item.sourcePath;

    childTargets.push({
      cid: item.id,
      candidatePath: resolvedPath,
      lastSig: getQuickStatSig(resolvedPath),
    });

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
    const hasSentMessageToParent =
      (child.exists && childCaughtUpToDispatch && child.sentMessageAfterLastInbound) ||
      parentReceivedReplyForLatestDispatch;
    const manageReportedIdle = Boolean(
      item.manageState &&
        ["idle", "waiting", "completed", "done"].includes(item.manageState.toLowerCase()) &&
        item.manageStep >= item.lastDispatchStep,
    );
    const completedBeforeKill =
      wasKilledSinceDispatch &&
      (hasSentMessageToParent ||
        (manageReportedIdle && child.exists && childCaughtUpToDispatch && child.stepCount > 0));

    const manageStepTsMs = item.manageLastStepTime ? Date.parse(item.manageLastStepTime) || 0 : 0;
    const latestActivityMs =
      child.mtimeMs || manageStepTsMs || dispatchTimeMs || parentMtimeMs || 0;
    const isFresh = latestActivityMs > 0 && now - latestActivityMs < ACTIVE_WINDOW_MS;
    const isPendingFresh =
      item.lastDispatchStep >= lastRealUserStep &&
      parentMtimeMs > 0 &&
      now - parentMtimeMs < PENDING_INVOKE_WINDOW_MS;
    const manageSaysRunning =
      item.manageState?.toLowerCase() === "running" &&
      item.manageStep >= item.lastDispatchStep &&
      (isFresh || manageStepTsMs === 0);

    let status: SubagentStatus;
    if (hasUnrecoveredError) {
      status = "failed";
    } else if (
      childCompletedLatestTurn ||
      completedWithoutChildFile ||
      completedBeforeKill ||
      (manageReportedIdle && hasSentMessageToParent)
    ) {
      // Even if manage_subagents(kill / kill_all) ran afterwards to clean up idle handles,
      // an already-completed subagent (or one that already sent its final report) MUST remain "completed"!
      status = "completed";
    } else if (wasKilledSinceDispatch) {
      status = "killed";
    } else if (isPendingInvoke) {
      status = isPendingFresh ? "running" : "failed";
    } else if (isFresh || manageSaysRunning) {
      status = "running";
    } else {
      status = child.sentMessageAfterLastInbound ? "completed" : "failed";
    }

    let currentActivity: string | undefined;
    if (status === "completed") {
      currentActivity =
        child.completedSummary ?? item.lastReplyPreview ?? "已完成任务";
    } else if (status === "failed") {
      currentActivity = hasUnrecoveredError
        ? "子 Agent 执行遇到异常错误"
        : isPendingInvoke
          ? "子 Agent 启动超时未响应"
          : "子 Agent 超时未完成";
    } else if (status === "killed") {
      currentActivity = "已被主控会话终止";
    } else {
      const manageDetail =
        item.manageStateDetail === "thinking" ? "正在思考下一步…" : item.manageStateDetail;
      currentActivity =
        child.runningActivity ??
        manageDetail ??
        (isPendingInvoke ? "正在启动子 Agent…" : "正在思考下一步…");
    }

    const updatedAt = child.exists
      ? child.updatedAt
      : item.manageLastStepTime ?? item.lastDispatchAt ?? item.startedAt ?? parentMtimeIso;

    if (
      currentTurnOnly &&
      lastRealUserStep >= 0 &&
      item.lastDispatchStep < lastRealUserStep &&
      status !== "running"
    ) {
      continue;
    }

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

  agyDiscoveryCache.set(cacheKey, {
    parentMtimeMs,
    parentSize,
    freshnessBucket,
    childTargets,
    summaries: cloneSubagentSummaries(summaries),
  });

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

function extractPlainAgentMessagePayloadText(payload: Record<string, unknown>): {
  isInbound: boolean;
  body: string;
} {
  const author = typeof payload.author === "string" ? payload.author.trim() : "";
  const recipient = typeof payload.recipient === "string" ? payload.recipient.trim() : "";
  let rawText = "";
  if (typeof payload.message === "string") {
    rawText = payload.message.trim();
  } else if (Array.isArray(payload.content)) {
    rawText = payload.content
      .map((b) =>
        b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string"
          ? (b as { text: string }).text.trim()
          : "",
      )
      .filter(Boolean)
      .join("\n")
      .trim();
  } else if (typeof payload.content === "string") {
    rawText = payload.content.trim();
  }

  const msgTypeMatch = rawText.match(/^Message Type:\s*([^\r\n]+)/m);
  const msgType =
    msgTypeMatch?.[1]?.trim() ||
    (typeof payload.message_type === "string" ? payload.message_type.trim() : "");
  const payloadIdx = rawText.indexOf("Payload:");
  let body = payloadIdx >= 0 ? rawText.slice(payloadIdx + "Payload:".length).trim() : rawText;
  if (body.startsWith("gAAAAAB") && !body.includes(" ")) {
    body = "";
  }

  const isInbound =
    msgType === "NEW_TASK" ||
    (msgType !== "FINAL_ANSWER" &&
      ((author === "/root" && recipient !== "/root") || (!author && Boolean(recipient) && recipient !== "/root")));

  return { isInbound, body };
}

interface CodexParsedChildRollout {
  mtimeMs: number;
  size: number;
  updatedAt: string;
  stepCount: number;
  model?: string;
  lastLifecycle?: "started" | "completed" | "aborted";
  pendingToolName?: string;
  pendingToolSummary?: string;
  lastAssistantMessage: string;
}

const codexChildCache = new BoundedLruCache<string, CodexParsedChildRollout>(
  SUBAGENT_CACHE_MAX_ENTRIES,
);

interface CodexDiscoveryCacheEntry {
  parentMtimeMs: number;
  parentSize: number;
  freshnessBucket: number;
  parentDirPath: string;
  watchDirsSig: string;
  parentThreadIds: Set<string>;
  childFileSigs: Array<{ filePath: string; sig: string }>;
  summaries: SubagentSummary[];
}

const codexDiscoveryCache = new BoundedLruCache<string, CodexDiscoveryCacheEntry>(
  SUBAGENT_CACHE_MAX_ENTRIES,
);

function computeCodexDiscoveryDirsSig(parentDirPath: string): string {
  const dirSet = new Set<string>([resolve(parentDirPath)]);
  for (const expanded of expandCodexParentSearchDirs(parentDirPath)) {
    dirSet.add(resolve(expanded));
  }
  for (const root of getCodexSessionsRoots(parentDirPath)) {
    for (const todayDir of getTodayCodexDateDirsForRoot(root)) {
      dirSet.add(resolve(todayDir));
    }
  }
  return Array.from(dirSet)
    .sort()
    .map((dir) => `${dir}=${getQuickDirMtime(dir)}`)
    .join("|");
}

function materializeCodexChildInspection(parsed: CodexParsedChildRollout): CodexChildInspection {
  const isFresh = Date.now() - parsed.mtimeMs < ACTIVE_WINDOW_MS;
  let status: SubagentStatus;
  if (parsed.lastLifecycle === "aborted") {
    status = "failed";
  } else if (
    parsed.lastLifecycle === "completed" ||
    (!parsed.pendingToolName && parsed.lastAssistantMessage && parsed.lastLifecycle !== "started")
  ) {
    status = "completed";
  } else if (isFresh) {
    status = "running";
  } else {
    status = parsed.lastAssistantMessage ? "completed" : "failed";
  }

  const currentActivity =
    status === "completed"
      ? truncatePreview(parsed.lastAssistantMessage || "已完成子任务", 90)
      : status === "failed"
        ? "子 Agent 执行中断"
        : parsed.pendingToolSummary ?? "正在思考下一步…";

  return {
    mtimeMs: parsed.mtimeMs,
    updatedAt: parsed.updatedAt,
    stepCount: parsed.stepCount,
    model: parsed.model,
    status,
    currentActivity,
  };
}

function inspectCodexChildRollout(filePath: string): CodexChildInspection {
  const resolvedPath = resolve(filePath);
  let st;
  let raw: string;
  try {
    st = statSync(resolvedPath);
    const cached = codexChildCache.get(resolvedPath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return materializeCodexChildInspection(cached);
    }
    if (st.size > MAX_INSPECT_BYTES) {
      return {
        mtimeMs: st.mtimeMs,
        updatedAt: st.mtime.toISOString(),
        stepCount: 0,
        status: Date.now() - st.mtimeMs < ACTIVE_WINDOW_MS ? "running" : "completed",
      };
    }
    raw = readFileSync(resolvedPath, "utf-8");
  } catch {
    return {
      mtimeMs: 0,
      updatedAt: new Date().toISOString(),
      stepCount: 0,
      status: "failed",
    };
  }

  let parsedLineCount = 0;
  let eventTurnSteps = 0;
  let responseTurnSteps = 0;
  let toolAndReasoningSteps = 0;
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
    parsedLineCount++;

    const payload = (obj.payload && typeof obj.payload === "object"
      ? obj.payload
      : {}) as Record<string, unknown>;

    if (obj.type === "turn_context" && typeof payload.model === "string" && payload.model.trim()) {
      model = payload.model.trim();
    } else if (obj.type === "event_msg") {
      if (payload.type === "thread_settings_applied") {
        const ts =
          payload.thread_settings && typeof payload.thread_settings === "object"
            ? (payload.thread_settings as Record<string, unknown>)
            : undefined;
        if (typeof ts?.model === "string" && ts.model.trim()) {
          model = ts.model.trim();
        }
      } else if (payload.type === "task_started") {
        lastLifecycle = "started";
      } else if (payload.type === "task_complete") {
        lastLifecycle = "completed";
        pendingToolName = undefined;
        if (typeof payload.last_agent_message === "string" && payload.last_agent_message.trim()) {
          lastAssistantMessage = payload.last_agent_message.trim();
        }
      } else if (payload.type === "turn_aborted") {
        lastLifecycle = "aborted";
      } else if (
        payload.type === "user_message" &&
        typeof payload.message === "string" &&
        payload.message.trim()
      ) {
        eventTurnSteps++;
      } else if (
        payload.type === "agent_reasoning" &&
        typeof payload.text === "string" &&
        payload.text.trim()
      ) {
        toolAndReasoningSteps++;
      } else if (
        payload.type === "agent_message" &&
        typeof payload.message === "string" &&
        payload.message.trim()
      ) {
        eventTurnSteps++;
        lastAssistantMessage = payload.message.trim();
      }
    } else if (obj.type === "response_item") {
      if (payload.type === "function_call" && typeof payload.name === "string") {
        toolAndReasoningSteps++;
        pendingToolName = payload.name;
        pendingToolSummary = formatToolCallActivity(payload.name, payload.arguments);
      } else if (payload.type === "function_call_output") {
        pendingToolName = undefined;
      } else if (payload.type === "custom_tool_call" && typeof payload.name === "string") {
        toolAndReasoningSteps++;
        pendingToolName = payload.name;
        pendingToolSummary = formatToolCallActivity(
          payload.name,
          payload.input ?? payload.arguments,
        );
      } else if (payload.type === "custom_tool_call_output") {
        pendingToolName = undefined;
      } else if (payload.type === "reasoning") {
        toolAndReasoningSteps++;
      } else if (payload.type === "agent_message") {
        const extracted = extractPlainAgentMessagePayloadText(payload);
        responseTurnSteps++;
        if (!extracted.isInbound && extracted.body) {
          lastAssistantMessage = extracted.body;
          pendingToolName = undefined;
        }
      } else if (payload.type === "message") {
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
        const trimmedContent = content.trim();
        if (payload.role === "assistant" && trimmedContent) {
          responseTurnSteps++;
          lastAssistantMessage = trimmedContent;
          pendingToolName = undefined;
        } else if (
          payload.role === "user" &&
          trimmedContent &&
          !trimmedContent.startsWith("<environment_context>") &&
          !trimmedContent.startsWith("<permissions instructions>") &&
          !trimmedContent.startsWith("<collaboration_mode>") &&
          !trimmedContent.startsWith("# AGENTS.md instructions") &&
          !trimmedContent.startsWith("<INSTRUCTIONS>")
        ) {
          responseTurnSteps++;
        }
      }
    }
  }

  const meaningfulStepCount =
    (eventTurnSteps > 0 ? eventTurnSteps : responseTurnSteps) + toolAndReasoningSteps;
  const stepCount = meaningfulStepCount > 0 ? meaningfulStepCount : parsedLineCount;

  const parsedEntry: CodexParsedChildRollout = {
    mtimeMs: st.mtimeMs,
    size: st.size,
    updatedAt: st.mtime.toISOString(),
    stepCount,
    model,
    lastLifecycle,
    pendingToolName,
    pendingToolSummary,
    lastAssistantMessage,
  };
  codexChildCache.set(resolvedPath, parsedEntry);
  return materializeCodexChildInspection(parsedEntry);
}

function discoverCodexSubagents(
  parentTaskId: string,
  parentSourcePath: string,
  currentTurnOnly = false,
): SubagentSummary[] {
  const resolvedParentPath = resolve(parentSourcePath);
  const parentDirPath = dirname(resolvedParentPath);
  const now = Date.now();
  const freshnessBucket = Math.floor(now / DISCOVERY_FRESHNESS_BUCKET_MS);
  const cacheKey = `${parentTaskId}::${resolvedParentPath}::ct=${currentTurnOnly ? 1 : 0}`;

  let raw: string;
  let parentMtimeMs = 0;
  let parentSize = 0;
  let parentUpdatedIso = new Date(now).toISOString();
  try {
    const st = statSync(resolvedParentPath);
    if (st.size > MAX_INSPECT_BYTES) return [];
    parentMtimeMs = st.mtimeMs;
    parentSize = st.size;
    parentUpdatedIso = st.mtime.toISOString();

    const cached = codexDiscoveryCache.get(cacheKey);
    const liveWatchDirsSig = computeCodexDiscoveryDirsSig(parentDirPath);
    if (
      cached &&
      cached.parentMtimeMs === parentMtimeMs &&
      cached.parentSize === parentSize &&
      cached.freshnessBucket === freshnessBucket
    ) {
      const allRollouts = getIndexedCodexRollouts(
        resolvedParentPath,
        liveWatchDirsSig !== cached.watchDirsSig,
      );
      const currentChildren = allRollouts.filter(
        (e) =>
          resolve(e.filePath) !== resolvedParentPath &&
          Boolean(e.parentThreadId && cached.parentThreadIds.has(e.parentThreadId)),
      );
      if (currentChildren.length === cached.childFileSigs.length) {
        let childrenMatch = true;
        for (let i = 0; i < currentChildren.length; i++) {
          const expected = cached.childFileSigs[i];
          if (
            currentChildren[i].filePath !== expected.filePath ||
            getQuickStatSig(expected.filePath) !== expected.sig
          ) {
            childrenMatch = false;
            break;
          }
        }
        if (childrenMatch) {
          if (liveWatchDirsSig !== cached.watchDirsSig) {
            cached.watchDirsSig = liveWatchDirsSig;
          }
          return cloneSubagentSummaries(cached.summaries);
        }
      }
    }

    raw = readFileSync(resolvedParentPath, "utf-8");
  } catch {
    return [];
  }

  const parentBaseName = basename(parentSourcePath, ".jsonl");
  const parentThreadIds = new Set<string>([parentBaseName]);
  const trailingUuidMatch = parentBaseName.match(
    /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i,
  );
  if (trailingUuidMatch?.[1]) {
    parentThreadIds.add(trailingUuidMatch[1]);
  }

  const spawns: Array<{
    callId?: string;
    itemId?: string;
    taskName: string;
    shortTaskName: string;
    agentType?: string;
    prompt?: string;
    timestamp?: string;
    lineIdx: number;
    outputAgentId?: string;
    outputTaskPath?: string;
  }> = [];
  const spawnByCallId = new Map<string, (typeof spawns)[number]>();

  let sawParentSessionMeta = false;
  let lineIdx = 0;
  let lastUserTurnLineIdx = -1;
  let lastUserTurnTsMs = 0;
  for (const line of raw.split(/\r?\n/)) {
    lineIdx += 1;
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

    if (
      obj.type === "event_msg" &&
      payload.type === "user_message" &&
      typeof payload.message === "string" &&
      payload.message.trim()
    ) {
      lastUserTurnLineIdx = lineIdx;
      if (ts) lastUserTurnTsMs = Date.parse(ts) || lastUserTurnTsMs;
    } else if (
      obj.type === "response_item" &&
      payload.type === "message" &&
      payload.role === "user"
    ) {
      const userContent = Array.isArray(payload.content)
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
      const tc = userContent.trim();
      if (
        tc &&
        !tc.startsWith("<environment_context>") &&
        !tc.startsWith("<permissions instructions>") &&
        !tc.startsWith("<collaboration_mode>") &&
        !tc.startsWith("# AGENTS.md instructions") &&
        !tc.startsWith("<INSTRUCTIONS>")
      ) {
        lastUserTurnLineIdx = lineIdx;
        if (ts) lastUserTurnTsMs = Date.parse(ts) || lastUserTurnTsMs;
      }
    }

    if (obj.type === "session_meta") {
      if (!sawParentSessionMeta) {
        sawParentSessionMeta = true;
        if (typeof payload.id === "string" && payload.id.trim()) {
          parentThreadIds.add(payload.id.trim());
        }
        if (typeof payload.session_id === "string" && payload.session_id.trim()) {
          parentThreadIds.add(payload.session_id.trim());
        }
      }
      continue;
    }

    const fnName = typeof payload.name === "string" ? payload.name.trim() : "";
    const isSpawnAgent =
      fnName === "spawn_agent" || fnName === "collaboration.spawn_agent" || fnName.endsWith(".spawn_agent");

    if (obj.type === "response_item" && payload.type === "function_call" && isSpawnAgent) {
      const args = parseJsonObjectArg(payload.arguments);
      const taskName =
        cleanSubagentArgString(args?.task_name) ??
        cleanSubagentArgString(args?.role) ??
        `subagent_${spawns.length + 1}`;
      const shortTaskName = taskName.replace(/^\/root\//, "");
      const agentType = cleanSubagentArgString(args?.agent_type);
      const rawMsg = cleanSubagentArgString(args?.message) ?? cleanSubagentArgString(args?.prompt);
      // Skip encrypted opaque blobs (gAAAAAB...) when displaying prompt preview
      const prompt = rawMsg && !rawMsg.startsWith("gAAAAAB") ? rawMsg : undefined;
      const callId = typeof payload.call_id === "string" ? payload.call_id : undefined;
      const itemId = typeof payload.id === "string" ? payload.id : undefined;
      const item = {
        callId,
        itemId,
        taskName,
        shortTaskName,
        agentType,
        prompt,
        timestamp: ts,
        lineIdx,
      };
      spawns.push(item);
      if (callId) spawnByCallId.set(callId, item);
      if (itemId) spawnByCallId.set(itemId, item);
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
        if (typeof outObj.agent_id === "string" && outObj.agent_id.trim()) {
          target.outputAgentId = outObj.agent_id.trim();
        }
        if (typeof outObj.task_name === "string" && outObj.task_name.trim()) {
          target.outputTaskPath = outObj.task_name.trim();
        }
      }
    }
  }

  const prevCached = codexDiscoveryCache.get(cacheKey);
  const currentWatchDirsSig = computeCodexDiscoveryDirsSig(parentDirPath);
  const forceIndexRefresh = prevCached ? prevCached.watchDirsSig !== currentWatchDirsSig : false;
  const allRollouts = getIndexedCodexRollouts(resolvedParentPath, forceIndexRefresh);
  const childRollouts = allRollouts.filter(
    (e) =>
      resolve(e.filePath) !== resolvedParentPath &&
      Boolean(e.parentThreadId && parentThreadIds.has(e.parentThreadId)),
  );

  if (spawns.length === 0 && childRollouts.length === 0) {
    codexDiscoveryCache.set(cacheKey, {
      parentMtimeMs,
      parentSize,
      freshnessBucket,
      parentDirPath,
      watchDirsSig: currentWatchDirsSig,
      parentThreadIds: new Set(parentThreadIds),
      childFileSigs: [],
      summaries: [],
    });
    return [];
  }

  const usedChildFiles = new Set<string>();
  const matchedChildBySpawnIdx = new Map<number, CodexRolloutEntry>();
  const allSpawnShortNames = new Set(spawns.map((s) => s.shortTaskName));

  // Pass 1: Exact matching via outputAgentId or recipient / task_name (chronological 1-to-1)
  for (let idx = 0; idx < spawns.length; idx++) {
    const sp = spawns[idx];
    const outputShort = sp.outputTaskPath?.replace(/^\/root\//, "");
    const exactMatch = childRollouts.find((c) => {
      if (usedChildFiles.has(c.filePath)) return false;
      if (sp.outputAgentId && (c.threadId === sp.outputAgentId || c.filePath.includes(sp.outputAgentId))) {
        return true;
      }
      if (sp.outputTaskPath && (c.recipient === sp.outputTaskPath || c.roleHint === sp.outputTaskPath)) {
        return true;
      }
      if (
        c.recipient &&
        (c.recipient === `/root/${sp.shortTaskName}` ||
          c.recipient === sp.taskName ||
          c.recipient.endsWith(`/${sp.shortTaskName}`))
      ) {
        return true;
      }
      if (
        c.taskNameHint &&
        (c.taskNameHint === sp.shortTaskName || (outputShort && c.taskNameHint === outputShort))
      ) {
        return true;
      }
      if (
        c.roleHint &&
        (c.roleHint === sp.shortTaskName ||
          c.roleHint === sp.taskName ||
          c.roleHint.endsWith(`/${sp.shortTaskName}`))
      ) {
        return true;
      }
      return false;
    });

    if (exactMatch) {
      usedChildFiles.add(exactMatch.filePath);
      matchedChildBySpawnIdx.set(idx, exactMatch);
    }
  }

  // Pass 2: Positional fallback only for spawns without exact match, skipping internal guardian_review
  // or child files explicitly named for a different spawn.
  for (let idx = 0; idx < spawns.length; idx++) {
    if (matchedChildBySpawnIdx.has(idx)) continue;
    const sp = spawns[idx];
    const fallbackMatch = childRollouts.find((c) => {
      if (usedChildFiles.has(c.filePath)) return false;
      if (c.turnTrigger === "guardian_review" && !c.recipient) return false;
      if (c.taskNameHint && c.taskNameHint !== sp.shortTaskName && allSpawnShortNames.has(c.taskNameHint)) {
        return false;
      }
      return true;
    });
    if (fallbackMatch) {
      usedChildFiles.add(fallbackMatch.filePath);
      matchedChildBySpawnIdx.set(idx, fallbackMatch);
    }
  }

  const summaries: SubagentSummary[] = [];

  for (let idx = 0; idx < spawns.length; idx++) {
    const sp = spawns[idx];
    const matchedChild = matchedChildBySpawnIdx.get(idx);

    if (matchedChild) {
      const inspected = inspectCodexChildRollout(matchedChild.filePath);
      if (
        currentTurnOnly &&
        lastUserTurnLineIdx >= 0 &&
        sp.lineIdx < lastUserTurnLineIdx &&
        inspected.status !== "running"
      ) {
        continue;
      }
      summaries.push({
        id: matchedChild.threadId,
        parentTaskId,
        harnessId: "codex",
        role: sp.shortTaskName || sp.taskName,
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
      const status = isFresh ? "running" : "completed";
      if (
        currentTurnOnly &&
        lastUserTurnLineIdx >= 0 &&
        sp.lineIdx < lastUserTurnLineIdx &&
        status !== "running"
      ) {
        continue;
      }
      summaries.push({
        id: sp.outputAgentId ?? `codex_sub_${idx + 1}_${sp.shortTaskName || sp.taskName}`,
        parentTaskId,
        harnessId: "codex",
        role: sp.shortTaskName || sp.taskName,
        typeName: sp.agentType,
        prompt: sp.prompt,
        status,
        currentActivity: isFresh ? "已派发子 Agent 任务…" : "已完成派发",
        stepCount: 1,
        startedAt: sp.timestamp,
        updatedAt: sp.timestamp ?? parentUpdatedIso,
      });
    }
  }

  // Include any remaining child rollouts linked via parent_thread_id (even if not explicitly matched above)
  for (const extra of childRollouts) {
    if (usedChildFiles.has(extra.filePath)) continue;
    const inspected = inspectCodexChildRollout(extra.filePath);
    if (currentTurnOnly && lastUserTurnLineIdx >= 0 && inspected.status !== "running") {
      const extraStartMs = extra.startedAt ? Date.parse(extra.startedAt) || 0 : 0;
      const effectiveExtraMs = Math.max(extraStartMs, extra.mtimeMs || 0);
      if (lastUserTurnTsMs <= 0 || effectiveExtraMs < lastUserTurnTsMs - 2000) {
        continue;
      }
    }
    summaries.push({
      id: extra.threadId,
      parentTaskId,
      harnessId: "codex",
      role:
        extra.taskNameHint ||
        extra.roleHint?.replace(/^\/root\//, "") ||
        `subagent_${extra.threadId.slice(0, 8)}`,
      status: inspected.status,
      currentActivity: inspected.currentActivity,
      stepCount: inspected.stepCount,
      model: inspected.model,
      sourcePath: extra.filePath,
      startedAt: extra.startedAt,
      updatedAt: inspected.updatedAt,
    });
  }

  codexDiscoveryCache.set(cacheKey, {
    parentMtimeMs,
    parentSize,
    freshnessBucket,
    parentDirPath,
    watchDirsSig: currentWatchDirsSig,
    parentThreadIds: new Set(parentThreadIds),
    childFileSigs: childRollouts.map((c) => ({
      filePath: c.filePath,
      sig: getQuickStatSig(c.filePath),
    })),
    summaries: cloneSubagentSummaries(summaries),
  });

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

const claudeChildCache = new BoundedLruCache<
  string,
  { mtimeMs: number; size: number; value: ClaudeChildInspection }
>(SUBAGENT_CACHE_MAX_ENTRIES);

interface ClaudeDiscoveryCacheEntry {
  parentMtimeMs: number;
  parentSize: number;
  freshnessBucket: number;
  subagentsDirCandidates: string[];
  subagentsDirsSig: string;
  summaries: SubagentSummary[];
}

const claudeDiscoveryCache = new BoundedLruCache<string, ClaudeDiscoveryCacheEntry>(
  SUBAGENT_CACHE_MAX_ENTRIES,
);
const claudeAgentIdByToolUseKey = new BoundedLruCache<string, string>(
  SUBAGENT_CACHE_MAX_ENTRIES * 4,
);

function computeClaudeSubagentDirsSig(dirs: string[]): string {
  const parts: string[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) {
      parts.push(`${dir}=missing`);
      continue;
    }
    try {
      const dirMtime = statSync(dir).mtimeMs;
      const files = readdirSync(dir)
        .filter((f) => f.endsWith(".jsonl"))
        .sort();
      const fileSigs = files.map((f) => `${f}:${getQuickStatSig(join(dir, f))}`).join(",");
      parts.push(`${dir}=${dirMtime}[${fileSigs}]`);
    } catch {
      parts.push(`${dir}=err`);
    }
  }
  return parts.join("|");
}

function inspectClaudeSubagentFile(filePath: string): ClaudeChildInspection | null {
  const resolvedPath = resolve(filePath);
  let st;
  let raw: string;
  try {
    st = statSync(resolvedPath);
    const cached = claudeChildCache.get(resolvedPath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.value;
    }
    if (st.size > MAX_INSPECT_BYTES) return null;
    raw = readFileSync(resolvedPath, "utf-8");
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

  const result: ClaudeChildInspection = {
    mtimeMs: st.mtimeMs,
    updatedAt: st.mtime.toISOString(),
    stepCount,
    model,
    latestActivity,
  };
  claudeChildCache.set(resolvedPath, {
    mtimeMs: st.mtimeMs,
    size: st.size,
    value: result,
  });
  return result;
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
  currentTurnOnly = false,
): SubagentSummary[] {
  const resolvedParentPath = resolve(parentSourcePath);
  const now = Date.now();
  const freshnessBucket = Math.floor(now / DISCOVERY_FRESHNESS_BUCKET_MS);
  const cacheKey = `${parentTaskId}::${resolvedParentPath}::ct=${currentTurnOnly ? 1 : 0}`;

  let raw: string;
  let parentMtimeMs = 0;
  let parentSize = 0;
  let parentUpdatedIso = new Date(now).toISOString();
  try {
    const st = statSync(resolvedParentPath);
    if (st.size > MAX_INSPECT_BYTES) return [];
    parentMtimeMs = st.mtimeMs;
    parentSize = st.size;
    parentUpdatedIso = st.mtime.toISOString();

    const cached = claudeDiscoveryCache.get(cacheKey);
    if (
      cached &&
      cached.parentMtimeMs === parentMtimeMs &&
      cached.parentSize === parentSize &&
      cached.freshnessBucket === freshnessBucket &&
      computeClaudeSubagentDirsSig(cached.subagentsDirCandidates) === cached.subagentsDirsSig
    ) {
      return cloneSubagentSummaries(cached.summaries);
    }

    raw = readFileSync(resolvedParentPath, "utf-8");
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
    lineIdx: number;
  }

  const calls: ClaudeTaskCall[] = [];
  const callById = new Map<string, ClaudeTaskCall>();
  let lineIdx = 0;
  let lastUserPromptLineIdx = -1;

  for (const line of raw.split(/\r?\n/)) {
    lineIdx += 1;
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
              lineIdx,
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
      if (typeof msg.content === "string") {
        const txt = msg.content.trim();
        if (txt && !txt.startsWith("<command-name>") && !txt.startsWith("<local-command-")) {
          lastUserPromptLineIdx = lineIdx;
        }
      } else if (Array.isArray(msg.content)) {
        const hasRealUserBlock = msg.content.some(
          (b) =>
            b &&
            typeof b === "object" &&
            (b as { type?: unknown }).type !== "tool_result",
        );
        if (hasRealUserBlock) {
          lastUserPromptLineIdx = lineIdx;
        }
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

  // Probe <parentDir>/<sessionId>/subagents/agent-*.jsonl
  const subagentsDirCandidates = [
    join(dirname(resolvedParentPath), sessionId, "subagents"),
    join(dirname(resolvedParentPath), "subagents"),
  ];
  if (calls.length === 0) {
    claudeDiscoveryCache.set(cacheKey, {
      parentMtimeMs,
      parentSize,
      freshnessBucket,
      subagentsDirCandidates,
      subagentsDirsSig: computeClaudeSubagentDirsSig(subagentsDirCandidates),
      summaries: [],
    });
    return [];
  }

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

  const summaries = calls
    .map((call) => {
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
      const isFresh = now - latestMs < ACTIVE_WINDOW_MS;

      let status: SubagentStatus;
      if (call.hasResult) {
        status = call.isError ? "failed" : "completed";
      } else if (isFresh) {
        status = "running";
      } else {
        status = "failed";
      }

      if (
        currentTurnOnly &&
        lastUserPromptLineIdx >= 0 &&
        call.lineIdx < lastUserPromptLineIdx &&
        status !== "running"
      ) {
        return null;
      }

      const currentActivity =
        status === "completed"
          ? truncatePreview(call.resultText || child?.latestActivity || "已完成子任务", 90)
          : status === "failed"
            ? truncatePreview(call.resultText || "子任务执行失败", 90)
            : child?.latestActivity ?? "正在执行子任务…";

      if (call.agentId) {
        claudeAgentIdByToolUseKey.set(`${parentTaskId}::${call.toolUseId}`, call.agentId);
      }

      return {
        id: call.toolUseId,
        parentTaskId,
        harnessId: "claude-code" as const,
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
    })
    .filter((s): s is NonNullable<typeof s> => s !== null);

  claudeDiscoveryCache.set(cacheKey, {
    parentMtimeMs,
    parentSize,
    freshnessBucket,
    subagentsDirCandidates,
    subagentsDirsSig: computeClaudeSubagentDirsSig(subagentsDirCandidates),
    summaries: cloneSubagentSummaries(summaries),
  });

  return summaries;
}

// ============================================================================
// Public Entry Points
// ============================================================================

export function discoverTaskSubagents(
  task: TaskWorkspace,
  options?: { currentTurnOnly?: boolean },
): SubagentSummary[] {
  const origins = resolveTaskSessionOrigins(task);
  if (origins.length === 0) return [];
  const currentTurnOnly = Boolean(options?.currentTurnOnly);

  const merged: SubagentSummary[] = [];
  const seenIds = new Set<string>();

  for (const origin of origins) {
    let found: SubagentSummary[] = [];
    if (origin.harnessId === "agy") {
      found = discoverAgySubagents(task.id, origin.sourcePath, currentTurnOnly);
    } else if (origin.harnessId === "codex") {
      found = discoverCodexSubagents(task.id, origin.sourcePath, currentTurnOnly);
    } else if (origin.harnessId === "claude-code" || origin.harnessId === "ducc") {
      found = discoverClaudeSubagents(task.id, origin.sourcePath, currentTurnOnly).map((sub) =>
        origin.harnessId === "ducc" ? { ...sub, harnessId: "ducc" as const } : sub,
      );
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
  precomputedSubagents?: SubagentSummary[],
): { subagent?: SubagentSummary; events: UnifiedEvent[] } {
  const findMatchingSubagent = (list: SubagentSummary[]): SubagentSummary | undefined =>
    list.find((s) => s.id === subagentId) ??
    list.find((s) => {
      if (s.harnessId !== "claude-code" && s.harnessId !== "ducc") return false;
      const mappedAgentId = claudeAgentIdByToolUseKey.get(`${task.id}::${s.id}`);
      if (
        mappedAgentId &&
        (mappedAgentId === subagentId || `agent-${mappedAgentId}` === subagentId)
      ) {
        return true;
      }
      if (s.sourcePath) {
        const base = basename(s.sourcePath, ".jsonl");
        if (base === subagentId || base === `agent-${subagentId}`) {
          return true;
        }
      }
      return false;
    });

  const subagents = precomputedSubagents ?? discoverTaskSubagents(task);
  let subagent = findMatchingSubagent(subagents);
  if (!subagent && precomputedSubagents) {
    subagent = findMatchingSubagent(discoverTaskSubagents(task));
  }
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
      } else if (
        subagent.prompt &&
        events[0]?.type === "user_message" &&
        events[0].content.startsWith("[") &&
        events[0].content.includes("父会话委派子任务")
      ) {
        events[0] = { ...events[0], content: subagent.prompt };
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
