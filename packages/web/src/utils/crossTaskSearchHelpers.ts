import { localizeDelegationPrefix, localizeSystemNotice } from "../i18n.js";

export type CrossTaskSearchMatchKind =
  | "user_message"
  | "assistant_message"
  | "thinking"
  | "tool_call"
  | "handoff"
  | "decision"
  | "dead_end"
  | "subagent"
  | "error";

export interface CrossTaskSearchHit {
  taskId: string;
  taskTitle: string;
  harnessId: string;
  repoPath: string;
  branch?: string;
  pinned?: boolean;
  updatedAt: string;
  matchKind: CrossTaskSearchMatchKind;
  eventId?: string;
  subagentId?: string;
  snippet: string;
  matchIndex: number;
  matchLength: number;
}

export interface SearchSnippetSegment {
  text: string;
  matched: boolean;
}

const VALID_MATCH_KINDS = new Set<CrossTaskSearchMatchKind>([
  "user_message",
  "assistant_message",
  "thinking",
  "tool_call",
  "handoff",
  "decision",
  "dead_end",
  "subagent",
  "error",
]);

function normalizeMatchKind(raw: unknown): CrossTaskSearchMatchKind {
  if (typeof raw === "string" && VALID_MATCH_KINDS.has(raw as CrossTaskSearchMatchKind)) {
    return raw as CrossTaskSearchMatchKind;
  }
  return "assistant_message";
}

/**
 * Safely parses `/api/tasks/search` JSON responses regardless of whether
 * the daemon returns `{ hits: [...] }`, `{ results: [...] }`, `{ items: [...] }`, or `[...]`.
 */
export function parseCrossTaskSearchResponse(raw: unknown): CrossTaskSearchHit[] {
  let list: unknown[] | null = null;
  if (Array.isArray(raw)) {
    list = raw;
  } else if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.hits)) list = obj.hits;
    else if (Array.isArray(obj.results)) list = obj.results;
    else if (Array.isArray(obj.items)) list = obj.items;
  }
  if (!list) return [];

  const out: CrossTaskSearchHit[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const rec = entry as Record<string, unknown>;
    if (typeof rec.taskId !== "string" || !rec.taskId.trim()) continue;
    if (typeof rec.snippet !== "string") continue;

    out.push({
      taskId: rec.taskId,
      taskTitle:
        typeof rec.taskTitle === "string" && rec.taskTitle.trim()
          ? rec.taskTitle
          : rec.taskId,
      harnessId:
        typeof rec.harnessId === "string" && rec.harnessId.trim()
          ? rec.harnessId
          : "custom",
      repoPath: typeof rec.repoPath === "string" ? rec.repoPath : "",
      branch: typeof rec.branch === "string" && rec.branch ? rec.branch : undefined,
      pinned: typeof rec.pinned === "boolean" ? rec.pinned : undefined,
      updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : "",
      matchKind: normalizeMatchKind(rec.matchKind),
      eventId: typeof rec.eventId === "string" && rec.eventId ? rec.eventId : undefined,
      subagentId:
        typeof rec.subagentId === "string" && rec.subagentId ? rec.subagentId : undefined,
      snippet: rec.snippet,
      matchIndex:
        typeof rec.matchIndex === "number" && Number.isFinite(rec.matchIndex)
          ? rec.matchIndex
          : -1,
      matchLength:
        typeof rec.matchLength === "number" && Number.isFinite(rec.matchLength)
          ? rec.matchLength
          : 0,
    });
  }
  return out;
}

/**
 * Formats sleek bilingual micro-badge labels for `CrossTaskSearchHit.matchKind`.
 */
export function formatSearchMatchKindLabel(
  matchKind: CrossTaskSearchMatchKind,
  isZh: boolean,
): string {
  switch (matchKind) {
    case "user_message":
    case "assistant_message":
      return isZh ? "对话" : "Chat";
    case "thinking":
      return isZh ? "思考" : "Thought";
    case "tool_call":
      return isZh ? "工具" : "Tool";
    case "decision":
      return isZh ? "决策" : "Decision";
    case "dead_end":
      return isZh ? "避坑" : "Dead End";
    case "handoff":
      return isZh ? "交接" : "Handoff";
    case "subagent":
      return isZh ? "子 Agent" : "Subagent";
    case "error":
      return isZh ? "报错" : "Error";
    default:
      return isZh ? "对话" : "Chat";
  }
}

/**
 * Splits a single-line snippet into plain + highlighted `[matchIndex, matchIndex + matchLength]`
 * segments, with automatic fallback query lookup if indices were shifted by localization or omitted.
 */
export function splitSearchSnippetHighlight(
  rawSnippet: string,
  matchIndex: number,
  matchLength: number,
  options?: { fallbackQuery?: string; isZh?: boolean },
): SearchSnippetSegment[] {
  const isZh = options?.isZh ?? true;
  const localized = isZh
    ? rawSnippet
    : localizeDelegationPrefix(localizeSystemNotice(rawSnippet, false), false);
  const singleLine = localized.replace(/\s+/g, " ");
  if (!singleLine) return [];

  let start = -1;
  let end = -1;

  // Use exact `[matchIndex, matchIndex + matchLength]` when snippet text was unchanged
  if (
    singleLine === rawSnippet &&
    Number.isFinite(matchIndex) &&
    Number.isFinite(matchLength) &&
    matchIndex >= 0 &&
    matchLength > 0 &&
    matchIndex < singleLine.length
  ) {
    start = matchIndex;
    end = Math.min(singleLine.length, matchIndex + matchLength);
  }

  // Fallback to case-insensitive query lookup (or matched substring lookup if rawSnippet collapsed whitespace)
  if (start < 0) {
    const rawTarget =
      Number.isFinite(matchIndex) &&
      Number.isFinite(matchLength) &&
      matchIndex >= 0 &&
      matchLength > 0 &&
      matchIndex < rawSnippet.length
        ? rawSnippet
            .slice(matchIndex, Math.min(rawSnippet.length, matchIndex + matchLength))
            .replace(/\s+/g, " ")
            .trim()
        : "";
    const needle = (rawTarget || options?.fallbackQuery?.trim() || "").toLowerCase();
    if (needle) {
      const idx = singleLine.toLowerCase().indexOf(needle);
      if (idx >= 0) {
        start = idx;
        end = idx + needle.length;
      } else if (options?.fallbackQuery?.trim()) {
        const firstToken = options.fallbackQuery.trim().toLowerCase().split(/\s+/)[0] ?? "";
        if (firstToken) {
          const tkIdx = singleLine.toLowerCase().indexOf(firstToken);
          if (tkIdx >= 0) {
            start = tkIdx;
            end = tkIdx + firstToken.length;
          }
        }
      }
    }
  }

  if (start < 0 || end <= start) {
    return [{ text: singleLine, matched: false }];
  }

  const segments: SearchSnippetSegment[] = [];
  if (start > 0) {
    segments.push({ text: singleLine.slice(0, start), matched: false });
  }
  segments.push({ text: singleLine.slice(start, end), matched: true });
  if (end < singleLine.length) {
    segments.push({ text: singleLine.slice(end), matched: false });
  }
  return segments;
}
