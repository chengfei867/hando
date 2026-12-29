import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type {
  DiscoveredExternalSession,
  HarnessId,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";

export interface ParsedExternalSession {
  meta: DiscoveredExternalSession;
  events: UnifiedEvent[];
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

function decodeClaudeProjectFolder(folderName: string): string {
  // e.g. -Users-chengfei08-workspace-hando -> /Users/chengfei08/workspace/hando
  const naive = folderName.startsWith("-") ? `/${folderName.slice(1).replace(/-/g, "/")}` : folderName;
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

function parseCodexSessionFile(
  filePath: string,
  importedKeys: Set<string>,
  includeEvents: boolean,
): ParsedExternalSession | null {
  let raw: string;
  try {
    const st = statSync(filePath);
    if (st.size > 35 * 1024 * 1024) return null; // skip extreme binary/raw dumps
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
  const eventMsgList: UnifiedEvent[] = [];
  const responseMsgList: UnifiedEvent[] = [];
  let pendingReasoning = "";

  try {
    updatedAt = statSync(filePath).mtime.toISOString();
  } catch {
    // keep default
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

    const ts = typeof obj.timestamp === "string" ? obj.timestamp : updatedAt;
    const type = obj.type;
    const payload = (obj.payload && typeof obj.payload === "object"
      ? obj.payload
      : {}) as Record<string, unknown>;

    if (type === "session_meta") {
      if (typeof payload.session_id === "string") externalId = payload.session_id;
      else if (typeof payload.id === "string") externalId = payload.id;
      if (typeof payload.cwd === "string" && payload.cwd.trim()) repoPath = payload.cwd.trim();
      const git = payload.git as { branch?: unknown } | undefined;
      if (git && typeof git.branch === "string") branch = git.branch;
      continue;
    }

    if (type === "turn_context") {
      if (typeof payload.cwd === "string" && payload.cwd.trim()) repoPath = payload.cwd.trim();
      if (typeof payload.model === "string" && payload.model.trim()) model = payload.model.trim();
      continue;
    }

    if (type === "event_msg") {
      const pt = payload.type;
      if (pt === "user_message" && typeof payload.message === "string" && payload.message.trim()) {
        const text = payload.message.trim();
        if (!firstEventUserText) firstEventUserText = text;
        eventMsgCount++;
        if (includeEvents) {
          eventMsgList.push({
            id: `evt_imp_${randomUUID().slice(0, 8)}`,
            taskId: "",
            harnessId: "codex",
            timestamp: ts,
            type: "user_message",
            content: text,
          });
        }
      } else if (pt === "agent_reasoning" && typeof payload.text === "string" && payload.text.trim()) {
        pendingReasoning = pendingReasoning
          ? `${pendingReasoning}\n${payload.text.trim()}`
          : payload.text.trim();
      } else if (
        pt === "agent_message" &&
        typeof payload.message === "string" &&
        payload.message.trim()
      ) {
        const text = payload.message.trim();
        eventMsgCount++;
        if (includeEvents) {
          eventMsgList.push({
            id: `evt_imp_${randomUUID().slice(0, 8)}`,
            taskId: "",
            harnessId: "codex",
            timestamp: ts,
            type: "assistant_message",
            content: text,
            thinking: pendingReasoning || undefined,
            model,
            streaming: false,
          });
        }
        pendingReasoning = "";
      }
      continue;
    }

    if (type === "response_item") {
      if (payload.type === "reasoning") {
        const summary = Array.isArray(payload.summary)
          ? payload.summary
              .map((s) => (s && typeof s === "object" && typeof (s as { text?: unknown }).text === "string" ? (s as { text: string }).text : ""))
              .filter(Boolean)
              .join("\n")
          : "";
        if (summary) {
          pendingReasoning = pendingReasoning ? `${pendingReasoning}\n${summary}` : summary;
        }
      } else if (payload.type === "message") {
        const role = payload.role;
        const text = extractResponseItemText(payload.content);
        if (!text) continue;
        if (role === "user" && !isBoilerplateUserPrompt(text)) {
          if (!firstResponseUserText) firstResponseUserText = text;
          responseMsgCount++;
          if (includeEvents) {
            responseMsgList.push({
              id: `evt_imp_${randomUUID().slice(0, 8)}`,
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
              id: `evt_imp_${randomUUID().slice(0, 8)}`,
              taskId: "",
              harnessId: "codex",
              timestamp: ts,
              type: "assistant_message",
              content: text,
              thinking: pendingReasoning || undefined,
              model,
              streaming: false,
            });
          }
          pendingReasoning = "";
        }
      }
    }
  }

  const useEventMsgs = eventMsgCount > 0;
  const messageCount = useEventMsgs ? eventMsgCount : responseMsgCount;
  const firstUserText = useEventMsgs ? firstEventUserText : firstResponseUserText;
  const events = useEventMsgs ? eventMsgList : responseMsgList;

  if (messageCount === 0) return null;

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
): ParsedExternalSession | null {
  let raw: string;
  try {
    const st = statSync(filePath);
    if (st.size > 15 * 1024 * 1024) return null;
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
        if (!firstUserText) firstUserText = text;
        messageCount++;
        if (includeEvents) {
          events.push({
            id: `evt_imp_${randomUUID().slice(0, 8)}`,
            taskId: "",
            harnessId: "claude-code",
            timestamp: ts,
            type: "user_message",
            content: text,
          });
        }
      }
    } else if (type === "assistant" && obj.message && typeof obj.message === "object") {
      const msg = obj.message as { model?: unknown; content?: unknown };
      if (typeof msg.model === "string" && msg.model.trim()) model = msg.model.trim();
      if (Array.isArray(msg.content)) {
        let thinking = "";
        let text = "";
        for (const block of msg.content) {
          if (!block || typeof block !== "object") continue;
          const b = block as Record<string, unknown>;
          if (b.type === "thinking" && typeof b.thinking === "string") {
            thinking = thinking ? `${thinking}\n${b.thinking}` : b.thinking;
          } else if (b.type === "text" && typeof b.text === "string") {
            text = text ? `${text}\n${b.text}` : b.text;
          }
        }
        if (text.trim() || thinking.trim()) {
          messageCount++;
          if (includeEvents) {
            events.push({
              id: `evt_imp_${randomUUID().slice(0, 8)}`,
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
      }
    }
  }

  if (messageCount === 0) return null;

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

function parseAgyBrainDir(
  convDir: string,
  importedKeys: Set<string>,
  includeEvents: boolean,
): ParsedExternalSession | null {
  const transcriptPath = join(convDir, ".system_generated", "logs", "transcript.jsonl");
  if (!existsSync(transcriptPath)) return null;

  let raw: string;
  let updatedAt = new Date().toISOString();
  try {
    const st = statSync(transcriptPath);
    if (st.size > 15 * 1024 * 1024) return null;
    updatedAt = st.mtime.toISOString();
    raw = readFileSync(transcriptPath, "utf-8");
  } catch {
    return null;
  }

  const externalId = basename(convDir);
  const lines = raw.split(/\r?\n/);
  let repoPath: string | undefined;
  let model: string | undefined;
  let firstUserText = "";
  let messageCount = 0;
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

    if (!repoPath) {
      const probe = JSON.stringify(obj).slice(0, 2000);
      repoPath = inferWorkspaceFromText(probe);
    }

    if (type === "USER_INPUT" && typeof obj.content === "string" && obj.content.trim()) {
      const text = stripPromptXmlWrappers(obj.content);
      if (text) {
        if (!firstUserText) firstUserText = text;
        messageCount++;
        if (includeEvents) {
          events.push({
            id: `evt_imp_${randomUUID().slice(0, 8)}`,
            taskId: "",
            harnessId: "agy",
            timestamp: ts,
            type: "user_message",
            content: text,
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

      if (responseText || thinking) {
        messageCount++;
        if (includeEvents) {
          events.push({
            id: `evt_imp_${randomUUID().slice(0, 8)}`,
            taskId: "",
            harnessId: "agy",
            timestamp: ts,
            type: "assistant_message",
            content: responseText || "（本轮为工具调用规划步骤）",
            thinking: thinking || undefined,
            model,
            streaming: false,
          });
        }
      }
    }
  }

  if (messageCount === 0 || !firstUserText) return null;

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

export function scanExternalSessions(
  existingTasks: TaskWorkspace[],
  options?: { maxPerHarness?: number; includeEvents?: boolean },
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

  // 1. Codex CLI (~/.codex/sessions/**/*.jsonl)
  const codexDir = join(home, ".codex", "sessions");
  const codexFiles = collectFilesRecursive(codexDir, ".jsonl", 5)
    .map((path) => ({ path, mtime: safeMtime(path) }))
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, maxPerHarness * 4);

  let codexCount = 0;
  for (const entry of codexFiles) {
    if (codexCount >= maxPerHarness) break;
    const parsed = parseCodexSessionFile(entry.path, importedKeys, includeEvents);
    if (pushUnique(parsed)) {
      codexCount++;
    }
  }

  // 2. Claude Code (~/.claude/projects/*/*.jsonl)
  const claudeProjectsDir = join(home, ".claude", "projects");
  if (existsSync(claudeProjectsDir)) {
    const claudeFiles: Array<{ path: string; folder: string; mtime: number }> = [];
    try {
      for (const folder of readdirSync(claudeProjectsDir)) {
        const folderPath = join(claudeProjectsDir, folder);
        try {
          if (!statSync(folderPath).isDirectory()) continue;
          for (const file of readdirSync(folderPath)) {
            if (!file.endsWith(".jsonl")) continue;
            const full = join(folderPath, file);
            claudeFiles.push({ path: full, folder, mtime: safeMtime(full) });
          }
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
      const parsed = parseClaudeSessionFile(entry.path, entry.folder, importedKeys, includeEvents);
      if (pushUnique(parsed)) {
        claudeCount++;
      }
    }
  }

  // 3. Antigravity (agy / duagy)
  const agyRoots = [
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

  // Cap imported events to last 60 turns for crisp UI performance
  const events: UnifiedEvent[] = parsed.events.slice(-60).map((evt) => ({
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
