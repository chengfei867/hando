import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type {
  ImportedSessionOrigin,
  SubagentSummary,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";
import { MAX_SYNCED_EVENTS, reparseExternalSession } from "./session-importer.js";
import {
  discoverTaskSubagents,
  resolvePrimaryTaskTranscriptOrigin,
} from "./subagent-inspector.js";

export type TaskSearchMatchKind =
  | "user_message"
  | "assistant_message"
  | "thinking"
  | "tool_call"
  | "handoff"
  | "decision"
  | "dead_end"
  | "subagent"
  | "error";

export interface TaskSearchResultItem {
  taskId: string;
  taskTitle: string;
  harnessId: string;
  repoPath: string;
  branch?: string;
  pinned?: boolean;
  updatedAt: string;
  matchKind: TaskSearchMatchKind;
  eventId?: string;
  subagentId?: string;
  snippet: string;
  matchIndex: number;
  matchLength: number;
}

export interface TaskSearchResponse {
  query: string;
  results: TaskSearchResultItem[];
}

export interface TaskSearchStore {
  getTasks(): TaskWorkspace[];
  getEvents(taskId: string): UnifiedEvent[];
}

export interface SearchTasksOptions {
  query: string;
  limit?: number;
  discoverSubagents?: (task: TaskWorkspace) => SubagentSummary[];
}

const DEFAULT_SEARCH_LIMIT = 15;
const MIN_SEARCH_LIMIT = 1;
const MAX_SEARCH_LIMIT = 40;
const MAX_QUERY_TOKENS = 6;
const MAX_PER_TASK_RESULTS = 2;
const SNIPPET_TARGET_CHARS = 120;
const MAX_CANDIDATE_SCAN_CHARS = 131_072;
const PRE_CLEAN_WINDOW_RADIUS = 540;
const EXTERNAL_SESSION_LRU_MAX = 64;
const HANDOFF_FILE_LRU_MAX = 64;
const SUBAGENT_MEMO_LRU_MAX = 256;
const SUBAGENT_MEMO_TTL_MS = 10_000;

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

interface CachedExternalTranscript {
  sourcePath: string;
  mtimeMs: number;
  size: number;
  events: UnifiedEvent[];
}

interface CachedHandoffFile {
  filePath: string;
  mtimeMs: number;
  size: number;
  markdown: string;
}

interface CachedTaskSubagents {
  parentSig: string;
  childSigs: Array<{ path: string; sig: string }>;
  cachedAt: number;
  subagents: SubagentSummary[];
}

const externalSessionEventsCache = new BoundedLruCache<string, CachedExternalTranscript>(
  EXTERNAL_SESSION_LRU_MAX,
);
const handoffFileCache = new BoundedLruCache<string, CachedHandoffFile>(HANDOFF_FILE_LRU_MAX);
const subagentMemoCache = new BoundedLruCache<string, CachedTaskSubagents>(SUBAGENT_MEMO_LRU_MAX);

export function clearTaskSearchCaches(): void {
  externalSessionEventsCache.clear();
  handoffFileCache.clear();
  subagentMemoCache.clear();
}

export function getExternalSessionSearchCacheSize(): number {
  return externalSessionEventsCache.size;
}

const MATCH_KIND_WEIGHT: Record<TaskSearchMatchKind, number> = {
  decision: 130,
  dead_end: 125,
  handoff: 115,
  user_message: 110,
  assistant_message: 105,
  subagent: 105,
  error: 95,
  tool_call: 45,
  thinking: 35,
};

function safeLowerPreserveLength(str: string): string {
  const lower = str.toLowerCase();
  if (lower.length === str.length) {
    return lower;
  }
  let out = "";
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    const cl = ch.toLowerCase();
    out += cl.length === 1 ? cl : ch;
  }
  return out;
}

function getStatSig(filePath: string | undefined): string {
  if (!filePath) return "missing";
  try {
    const st = statSync(resolve(filePath));
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "missing";
  }
}

function getCachedTaskSubagents(
  task: TaskWorkspace,
  nowMs: number,
): SubagentSummary[] {
  const hasOriginHint =
    Boolean(task.importedFrom?.sourcePath) ||
    Boolean(task.harnessSessions && Object.keys(task.harnessSessions).length > 0);
  if (!hasOriginHint) {
    return [];
  }

  // Only memoize tasks with a concrete parent sourcePath that are not actively running
  const parentPath = task.importedFrom?.sourcePath;
  if (!parentPath || task.status === "running") {
    return discoverTaskSubagents(task);
  }

  const parentSig = getStatSig(parentPath);
  if (parentSig === "missing") {
    return discoverTaskSubagents(task);
  }

  const cacheKey = `${task.id}::${resolve(parentPath)}`;
  const cached = subagentMemoCache.get(cacheKey);
  if (
    cached &&
    cached.parentSig === parentSig &&
    nowMs - cached.cachedAt < SUBAGENT_MEMO_TTL_MS &&
    cached.subagents.every((s) => Boolean(s.sourcePath)) &&
    cached.childSigs.every((c) => getStatSig(c.path) === c.sig)
  ) {
    return cached.subagents;
  }

  const fresh = discoverTaskSubagents(task);
  const canCache = fresh.every((s) => Boolean(s.sourcePath));
  if (canCache) {
    subagentMemoCache.set(cacheKey, {
      parentSig,
      childSigs: fresh.map((s) => ({
        path: s.sourcePath as string,
        sig: getStatSig(s.sourcePath),
      })),
      cachedAt: nowMs,
      subagents: fresh,
    });
  }
  return fresh;
}

function getCachedReparsedEvents(
  origin: ImportedSessionOrigin,
  taskId: string,
): UnifiedEvent[] {
  if (!origin.sourcePath) return [];
  const resolvedPath = resolve(origin.sourcePath);
  let mtimeMs: number;
  let size: number;
  try {
    const st = statSync(resolvedPath);
    if (!st.isFile()) return [];
    mtimeMs = st.mtimeMs;
    size = st.size;
  } catch {
    return [];
  }

  const cached = externalSessionEventsCache.get(resolvedPath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    return cached.events.map((evt) => (evt.taskId === taskId ? evt : { ...evt, taskId }));
  }

  const reparsed = reparseExternalSession(
    { ...origin, sourcePath: resolvedPath },
    taskId,
    { maxEvents: MAX_SYNCED_EVENTS },
  );
  const events = reparsed?.events ?? [];
  externalSessionEventsCache.set(resolvedPath, {
    sourcePath: resolvedPath,
    mtimeMs,
    size,
    events,
  });
  return events;
}

function readCachedHandoffFile(filePath: string | undefined): string {
  if (!filePath) return "";
  const resolvedPath = resolve(filePath);
  let mtimeMs: number;
  let size: number;
  try {
    if (!existsSync(resolvedPath)) return "";
    const st = statSync(resolvedPath);
    if (!st.isFile() || st.size > 512 * 1024) return "";
    mtimeMs = st.mtimeMs;
    size = st.size;
  } catch {
    return "";
  }

  const cached = handoffFileCache.get(resolvedPath);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) {
    return cached.markdown;
  }

  try {
    const markdown = readFileSync(resolvedPath, "utf-8");
    handoffFileCache.set(resolvedPath, {
      filePath: resolvedPath,
      mtimeMs,
      size,
      markdown,
    });
    return markdown;
  } catch {
    return "";
  }
}

export function cleanSnippetText(raw: string): string {
  return raw
    .replace(/<\/?(?:details|summary)\b[^>]*>/gi, " ")
    .replace(/```[a-zA-Z0-9_+-]*(?=\s|$)/g, " ")
    .replace(/`{3,}/g, " ")
    .replace(/^\s*#{1,6}\s+/gm, " ")
    .replace(/^\s*>\s?/gm, " ")
    .replace(/^\s*[-*+]\s+(?:\[[ xX]\]\s+)?/gm, " ")
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, "$1 $2")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label: string, url: string) =>
      label.trim() === url.trim() ? label : `${label} (${url})`,
    )
    .replace(
      /(^|[^/a-zA-Z0-9*])\*\*(?=\S)([^*\r\n]+?)(?<=\S)\*\*(?=$|[^/a-zA-Z0-9*])/g,
      "$1$2",
    )
    .replace(/(^|[^~a-zA-Z0-9])~~(?=\S)([^~\r\n]+?)(?<=\S)~~(?=$|[^~a-zA-Z0-9])/g, "$1$2")
    .replace(/(`{1,2})(?=\S)([^`\r\n]{1,180}?)(?<=\S)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

interface SnippetMatchSpan {
  snippet: string;
  matchIndex: number;
  matchLength: number;
  isPhraseMatch: boolean;
}

function findBestHitInLine(
  lineLower: string,
  rawQueryLower: string,
  normalizedPhraseLower: string,
  matchedTokens: string[],
): { start: number; length: number; isPhrase: boolean } | null {
  if (rawQueryLower.length > 0) {
    const rawIdx = lineLower.indexOf(rawQueryLower);
    if (rawIdx >= 0) {
      return { start: rawIdx, length: rawQueryLower.length, isPhrase: true };
    }
  }
  if (normalizedPhraseLower.length > 0 && normalizedPhraseLower !== rawQueryLower) {
    const phraseIdx = lineLower.indexOf(normalizedPhraseLower);
    if (phraseIdx >= 0) {
      return { start: phraseIdx, length: normalizedPhraseLower.length, isPhrase: true };
    }
  }

  let earliestStart = -1;
  let bestLen = 0;
  for (const tok of matchedTokens) {
    const idx = lineLower.indexOf(tok);
    if (idx < 0) continue;
    if (earliestStart === -1 || idx < earliestStart || (idx === earliestStart && tok.length > bestLen)) {
      earliestStart = idx;
      bestLen = tok.length;
    }
  }

  if (earliestStart >= 0 && bestLen > 0) {
    return {
      start: earliestStart,
      length: bestLen,
      isPhrase: matchedTokens.length === 1 && normalizedPhraseLower === matchedTokens[0],
    };
  }
  return null;
}

function buildCenteredSnippet(
  line: string,
  hitStart: number,
  hitLength: number,
  clippedBefore: boolean,
  clippedAfter: boolean,
): { snippet: string; matchIndex: number; matchLength: number } {
  const maxChars = SNIPPET_TARGET_CHARS;
  const effectiveHitLen = Math.max(1, Math.min(hitLength, maxChars - 2, line.length - hitStart));

  if (line.length <= maxChars && !clippedBefore && !clippedAfter) {
    return {
      snippet: line,
      matchIndex: hitStart,
      matchLength: effectiveHitLen,
    };
  }

  const hitCenter = hitStart + Math.floor(effectiveHitLen / 2);
  let winStart = Math.max(0, hitCenter - Math.floor(maxChars / 2));
  let winEnd = winStart + maxChars;

  if (winEnd > line.length) {
    winEnd = line.length;
    winStart = Math.max(0, winEnd - maxChars);
  }
  if (winStart > hitStart) {
    winStart = hitStart;
    winEnd = Math.min(line.length, winStart + maxChars);
  }
  if (winEnd < hitStart + effectiveHitLen) {
    winEnd = Math.min(line.length, hitStart + effectiveHitLen);
    winStart = Math.max(0, winEnd - maxChars);
  }

  // Nudge to nearby word boundaries without encroaching on the highlighted match
  if (winStart > 0 && line[winStart - 1] !== " " && line[winStart] !== " ") {
    const maxNudge = Math.min(hitStart, winStart + 12);
    const sp = line.indexOf(" ", winStart);
    if (sp >= winStart && sp < maxNudge) {
      winStart = sp + 1;
    }
  }
  if (winEnd < line.length && line[winEnd] !== " " && line[winEnd - 1] !== " ") {
    const minNudge = Math.max(hitStart + effectiveHitLen, winEnd - 12);
    const sp = line.lastIndexOf(" ", winEnd - 1);
    if (sp >= minNudge) {
      winEnd = sp;
    }
  }

  while (winStart < hitStart && line[winStart] === " ") {
    winStart++;
  }
  while (winEnd > hitStart + effectiveHitLen && line[winEnd - 1] === " ") {
    winEnd--;
  }

  const prefix = winStart > 0 || clippedBefore ? "…" : "";
  const suffix = winEnd < line.length || clippedAfter ? "…" : "";
  const slice = line.slice(winStart, winEnd);

  return {
    snippet: `${prefix}${slice}${suffix}`,
    matchIndex: prefix.length + (hitStart - winStart),
    matchLength: Math.min(effectiveHitLen, slice.length - (hitStart - winStart)),
  };
}

function extractSnippetAndHighlight(
  rawText: string,
  rawLower: string,
  rawQueryLower: string,
  normalizedPhraseLower: string,
  matchedTokens: string[],
): SnippetMatchSpan {
  // Pre-window very large texts around the first raw match before running markdown cleanup regexes
  let anchorIdx = rawLower.indexOf(rawQueryLower);
  if (anchorIdx < 0 && normalizedPhraseLower !== rawQueryLower) {
    anchorIdx = rawLower.indexOf(normalizedPhraseLower);
  }
  if (anchorIdx < 0) {
    for (const tok of matchedTokens) {
      const idx = rawLower.indexOf(tok);
      if (idx >= 0 && (anchorIdx < 0 || idx < anchorIdx)) {
        anchorIdx = idx;
      }
    }
  }
  if (anchorIdx < 0) anchorIdx = 0;

  let workingText = rawText;
  let clippedBefore = false;
  let clippedAfter = false;
  if (rawText.length > PRE_CLEAN_WINDOW_RADIUS * 3) {
    const rawStart = Math.max(0, anchorIdx - PRE_CLEAN_WINDOW_RADIUS);
    const rawEnd = Math.min(
      rawText.length,
      anchorIdx + Math.max(normalizedPhraseLower.length, 64) + PRE_CLEAN_WINDOW_RADIUS,
    );
    workingText = rawText.slice(rawStart, rawEnd);
    clippedBefore = rawStart > 0;
    clippedAfter = rawEnd < rawText.length;
  }

  const cleaned = cleanSnippetText(workingText);
  if (cleaned) {
    const cleanedLower = safeLowerPreserveLength(cleaned);
    const hit = findBestHitInLine(
      cleanedLower,
      rawQueryLower,
      normalizedPhraseLower,
      matchedTokens,
    );
    if (hit) {
      const centered = buildCenteredSnippet(
        cleaned,
        hit.start,
        hit.length,
        clippedBefore,
        clippedAfter,
      );
      return {
        ...centered,
        isPhraseMatch: hit.isPhrase,
      };
    }
  }

  // Fallback when query explicitly targeted stripped markdown symbols (e.g. ``` or **)
  const rawSingle = workingText.replace(/\s+/g, " ").trim();
  const rawSingleLower = safeLowerPreserveLength(rawSingle);
  const fallbackHit = findBestHitInLine(
    rawSingleLower,
    rawQueryLower,
    normalizedPhraseLower,
    matchedTokens,
  ) ?? {
    start: 0,
    length: Math.min(Math.max(1, rawQueryLower.length), Math.max(1, rawSingle.length)),
    isPhrase: false,
  };

  const centered = buildCenteredSnippet(
    rawSingle,
    fallbackHit.start,
    fallbackHit.length,
    clippedBefore,
    clippedAfter,
  );
  return {
    ...centered,
    isPhraseMatch: fallbackHit.isPhrase,
  };
}

interface RawSearchCandidate {
  matchKind: TaskSearchMatchKind;
  harnessId: string;
  text: string;
  eventId?: string;
  subagentId?: string;
  timestampMs: number;
}

interface ScoredTaskCandidate {
  item: TaskSearchResultItem;
  score: number;
  pinned: boolean;
  taskUpdatedMs: number;
  candidateTsMs: number;
}

function parseTimestampMs(iso: string | undefined, fallbackMs: number): number {
  if (!iso) return fallbackMs;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}

function collectTaskCandidates(
  task: TaskWorkspace,
  events: UnifiedEvent[],
  subagents: SubagentSummary[],
  taskUpdatedMs: number,
): RawSearchCandidate[] {
  const candidates: RawSearchCandidate[] = [];

  for (const decision of task.decisions ?? []) {
    if (typeof decision === "string" && decision.trim()) {
      candidates.push({
        matchKind: "decision",
        harnessId: task.activeHarnessId,
        text: decision,
        timestampMs: taskUpdatedMs,
      });
    }
  }

  for (const deadEnd of task.deadEnds ?? []) {
    if (typeof deadEnd === "string" && deadEnd.trim()) {
      candidates.push({
        matchKind: "dead_end",
        harnessId: task.activeHarnessId,
        text: deadEnd,
        timestampMs: taskUpdatedMs,
      });
    }
  }

  const handoffPacketIdsWithCreatedEvent = new Set<string>();
  for (const evt of events) {
    if (evt.type === "handoff_created" && evt.packetId) {
      handoffPacketIdsWithCreatedEvent.add(evt.packetId);
    }
  }

  for (const evt of events) {
    const evtTsMs = parseTimestampMs(evt.timestamp, taskUpdatedMs);
    const evtHarness = evt.harnessId || task.activeHarnessId;

    switch (evt.type) {
      case "user_message": {
        if (evt.isHandoffPayload) {
          if (evt.handoffPacketId && handoffPacketIdsWithCreatedEvent.has(evt.handoffPacketId)) {
            break;
          }
          if (evt.content?.trim()) {
            candidates.push({
              matchKind: "handoff",
              harnessId: evtHarness,
              text: evt.content,
              eventId: evt.id,
              timestampMs: evtTsMs,
            });
          }
          break;
        }
        const attachmentNames = (evt.attachments ?? [])
          .map((a) => a.name)
          .filter(Boolean)
          .join(" ");
        const userText = [evt.content, attachmentNames].filter(Boolean).join(" ").trim();
        if (userText) {
          candidates.push({
            matchKind: "user_message",
            harnessId: evtHarness,
            text: userText,
            eventId: evt.id,
            timestampMs: evtTsMs,
          });
        }
        break;
      }

      case "assistant_message": {
        if (evt.content?.trim()) {
          candidates.push({
            matchKind: "assistant_message",
            harnessId: evtHarness,
            text: evt.content,
            eventId: evt.id,
            timestampMs: evtTsMs,
          });
        }
        if (evt.thinking?.trim()) {
          candidates.push({
            matchKind: "thinking",
            harnessId: evtHarness,
            text: evt.thinking,
            eventId: evt.id,
            timestampMs: evtTsMs,
          });
        }
        break;
      }

      case "tool_call": {
        const extra = evt as unknown as Record<string, unknown>;
        const detailParts = [
          evt.toolName,
          evt.inputSummary,
          typeof extra.title === "string" ? extra.title : "",
          typeof extra.command === "string" ? extra.command : "",
          typeof extra.detail === "string" ? extra.detail : "",
        ]
          .map((s) => (typeof s === "string" ? s.trim() : ""))
          .filter(Boolean);
        if (detailParts.length > 0) {
          candidates.push({
            matchKind: "tool_call",
            harnessId: evtHarness,
            text: detailParts.join(" — "),
            eventId: evt.id,
            timestampMs: evtTsMs,
          });
        }
        break;
      }

      case "tool_result": {
        const text = [evt.toolName, evt.outputSummary]
          .map((s) => (typeof s === "string" ? s.trim() : ""))
          .filter(Boolean)
          .join(" — ");
        if (text) {
          candidates.push({
            matchKind: evt.ok === false ? "error" : "tool_call",
            harnessId: evtHarness,
            text,
            eventId: evt.id,
            timestampMs: evtTsMs,
          });
        }
        break;
      }

      case "plan_steps": {
        const stepsText = (evt.steps ?? [])
          .map((s) => s.title?.trim())
          .filter(Boolean)
          .join(" · ");
        if (stepsText) {
          candidates.push({
            matchKind: "tool_call",
            harnessId: evtHarness,
            text: stepsText,
            eventId: evt.id,
            timestampMs: evtTsMs,
          });
        }
        break;
      }

      case "approval_request": {
        const approvalText = [evt.action, evt.detail]
          .map((s) => (typeof s === "string" ? s.trim() : ""))
          .filter(Boolean)
          .join(" — ");
        if (approvalText) {
          candidates.push({
            matchKind: "tool_call",
            harnessId: evtHarness,
            text: approvalText,
            eventId: evt.id,
            timestampMs: evtTsMs,
          });
        }
        break;
      }

      case "handoff_created": {
        const inlineMd = evt.markdown?.trim() || readCachedHandoffFile(evt.filePath).trim();
        const header = `Handoff ${evt.packetId} (${evt.fromHarnessId} → ${evt.toHarnessId})`;
        const text = inlineMd ? `${header} — ${inlineMd}` : header;
        candidates.push({
          matchKind: "handoff",
          harnessId: evtHarness,
          text,
          eventId: evt.id,
          timestampMs: evtTsMs,
        });
        break;
      }

      case "system_notice": {
        if ((evt.level === "error" || evt.level === "warn") && evt.message?.trim()) {
          candidates.push({
            matchKind: "error",
            harnessId: evtHarness,
            text: evt.message,
            eventId: evt.id,
            timestampMs: evtTsMs,
          });
        }
        break;
      }

      default: {
        // Defensive fallback for any custom/future runtime JSON event fixtures
        const rawEvt = evt as unknown as Record<string, unknown>;
        const rawType = typeof rawEvt.type === "string" ? rawEvt.type : "";
        if (rawType === "handoff") {
          const openQ = Array.isArray(rawEvt.openQuestions)
            ? rawEvt.openQuestions.filter((x): x is string => typeof x === "string").join(" · ")
            : typeof rawEvt.openQuestions === "string"
              ? rawEvt.openQuestions
              : "";
          const handoffText = [
            typeof rawEvt.summary === "string" ? rawEvt.summary : "",
            openQ,
            typeof rawEvt.markdown === "string" ? rawEvt.markdown : "",
          ]
            .filter(Boolean)
            .join(" — ");
          if (handoffText.trim()) {
            candidates.push({
              matchKind: "handoff",
              harnessId: evtHarness,
              text: handoffText,
              eventId: typeof rawEvt.id === "string" ? rawEvt.id : undefined,
              timestampMs: evtTsMs,
            });
          }
        } else if (rawType === "thinking" || rawType === "error") {
          const body = [rawEvt.content, rawEvt.thinking, rawEvt.message, rawEvt.error]
            .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
            .join(" — ");
          if (body) {
            candidates.push({
              matchKind: rawType,
              harnessId: evtHarness,
              text: body,
              eventId: typeof rawEvt.id === "string" ? rawEvt.id : undefined,
              timestampMs: evtTsMs,
            });
          }
        }
        break;
      }
    }
  }

  for (const sub of subagents) {
    const extra = sub as unknown as Record<string, unknown>;
    const typeLabel =
      sub.typeName?.trim() ||
      (typeof extra.subagentType === "string" ? extra.subagentType.trim() : "");
    const taskPrompt =
      sub.prompt?.trim() ||
      (typeof extra.taskPrompt === "string" ? extra.taskPrompt.trim() : "");
    const resultSummary =
      typeof extra.resultSummary === "string" ? extra.resultSummary.trim() : "";
    const activity = sub.currentActivity?.trim() || "";

    const parts = [
      sub.role?.trim(),
      typeLabel ? `[${typeLabel}]` : "",
      activity,
      resultSummary && resultSummary !== activity ? resultSummary : "",
      taskPrompt,
    ].filter(Boolean);

    if (parts.length > 0) {
      candidates.push({
        matchKind: "subagent",
        harnessId: sub.harnessId || task.activeHarnessId,
        text: parts.join(" — "),
        subagentId: sub.id,
        timestampMs: parseTimestampMs(sub.updatedAt, taskUpdatedMs),
      });
    }
  }

  return candidates;
}

function normalizeSnippetForDedup(snippet: string): string {
  return snippet.replace(/\s+/g, " ").trim().toLowerCase();
}

function selectTopPerTaskCandidates(
  scored: ScoredTaskCandidate[],
  maxPerTask: number,
): ScoredTaskCandidate[] {
  if (scored.length <= 1 || maxPerTask <= 1) {
    return scored.slice(0, Math.max(1, maxPerTask));
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return b.candidateTsMs - a.candidateTsMs;
  });

  const first = scored[0];
  const emittedSnippets = new Set<string>([normalizeSnippetForDedup(first.item.snippet)]);
  let bestSecond: ScoredTaskCandidate | undefined;
  let bestSecondSelectionScore = -Infinity;

  for (let i = 1; i < scored.length; i++) {
    const cand = scored[i];
    if (emittedSnippets.has(normalizeSnippetForDedup(cand.item.snippet))) {
      continue;
    }

    let selScore = cand.score;
    if (first.item.eventId && cand.item.eventId === first.item.eventId) {
      selScore -= 200;
    }
    if (cand.item.matchKind !== first.item.matchKind) {
      selScore += 25;
    }

    if (selScore > bestSecondSelectionScore) {
      bestSecondSelectionScore = selScore;
      bestSecond = cand;
    }
  }

  return bestSecond ? [first, bestSecond] : [first];
}

export function searchTasks(
  store: TaskSearchStore,
  options: SearchTasksOptions,
): TaskSearchResponse {
  const trimmedQuery = (options.query ?? "").trim();
  const limit =
    options.limit !== undefined && Number.isFinite(options.limit)
      ? Math.min(MAX_SEARCH_LIMIT, Math.max(MIN_SEARCH_LIMIT, Math.floor(options.limit)))
      : DEFAULT_SEARCH_LIMIT;

  if (trimmedQuery.length < 2) {
    return {
      query: trimmedQuery,
      results: [],
    };
  }

  const rawQueryLower = safeLowerPreserveLength(trimmedQuery);
  const tokens = rawQueryLower.split(/\s+/).filter(Boolean).slice(0, MAX_QUERY_TOKENS);
  if (tokens.length === 0) {
    return {
      query: trimmedQuery,
      results: [],
    };
  }
  const normalizedPhraseLower = tokens.join(" ");
  const customDiscoverSubs = options.discoverSubagents;
  const nowMs = Date.now();

  const selectedAcrossTasks: ScoredTaskCandidate[] = [];
  let unhydratedReparseCount = 0;

  for (const task of store.getTasks()) {
    const taskUpdatedMs = parseTimestampMs(task.updatedAt, 0);
    const pinnedBoost = task.pinned ? 20 : 0;
    const ageDays = Math.max(0, (nowMs - taskUpdatedMs) / 86_400_000);
    const recencyBoost = 15 / (1 + ageDays);

    const persistedEvents = store.getEvents(task.id);
    const hasHydratedTranscript = persistedEvents.some(
      (e) => e.type !== "system_notice" && e.type !== "handoff_created",
    );

    let effectiveEvents = persistedEvents;
    if (!hasHydratedTranscript && unhydratedReparseCount < EXTERNAL_SESSION_LRU_MAX) {
      const origin = task.importedFrom?.sourcePath
        ? task.importedFrom
        : task.harnessSessions && Object.keys(task.harnessSessions).length > 0
          ? resolvePrimaryTaskTranscriptOrigin(task)
          : null;
      if (origin?.sourcePath) {
        unhydratedReparseCount++;
        const lazyEvents = getCachedReparsedEvents(origin, task.id);
        if (lazyEvents.length > 0) {
          effectiveEvents =
            persistedEvents.length > 0 ? [...persistedEvents, ...lazyEvents] : lazyEvents;
        }
      }
    }

    const subagents = customDiscoverSubs
      ? customDiscoverSubs(task)
      : getCachedTaskSubagents(task, nowMs);
    const rawCandidates = collectTaskCandidates(task, effectiveEvents, subagents, taskUpdatedMs);

    const taskTitleLower = safeLowerPreserveLength(task.title ?? "");
    const taskContextLower = safeLowerPreserveLength(
      `${task.title ?? ""}\n${task.repoPath ?? ""}\n${task.branch ?? ""}`,
    );

    const titlePhraseHit =
      normalizedPhraseLower.length > 0 && taskTitleLower.includes(normalizedPhraseLower);
    const titleAnyTokenHit = titlePhraseHit || tokens.some((tok) => taskTitleLower.includes(tok));
    const titleBonus = titlePhraseHit ? 35 : titleAnyTokenHit ? 15 : 0;

    const taskMatches: ScoredTaskCandidate[] = [];

    for (const cand of rawCandidates) {
      const scanText =
        cand.text.length > MAX_CANDIDATE_SCAN_CHARS
          ? cand.text.slice(0, MAX_CANDIDATE_SCAN_CHARS)
          : cand.text;
      const candLower = safeLowerPreserveLength(scanText);

      const directMatchedTokens: string[] = [];
      let missingTokenFailed = false;
      for (const tok of tokens) {
        if (candLower.includes(tok)) {
          directMatchedTokens.push(tok);
        } else if (!taskContextLower.includes(tok)) {
          missingTokenFailed = true;
          break;
        }
      }

      if (missingTokenFailed || directMatchedTokens.length === 0) {
        continue;
      }

      const snippetSpan = extractSnippetAndHighlight(
        scanText,
        candLower,
        rawQueryLower,
        normalizedPhraseLower,
        directMatchedTokens,
      );

      const allTokensInCandidate = directMatchedTokens.length === tokens.length;
      const isExactPhrase =
        allTokensInCandidate &&
        (snippetSpan.isPhraseMatch ||
          candLower.includes(rawQueryLower) ||
          candLower.includes(normalizedPhraseLower));

      let tierScore: number;
      if (isExactPhrase) {
        const earlyPosBonus = Math.max(0, 20 - Math.floor(snippetSpan.matchIndex / 6));
        tierScore = 1000 + earlyPosBonus;
      } else if (allTokensInCandidate) {
        let minPos = Infinity;
        let maxPos = -1;
        for (const tok of directMatchedTokens) {
          const p = candLower.indexOf(tok);
          if (p >= 0) {
            if (p < minPos) minPos = p;
            if (p + tok.length > maxPos) maxPos = p + tok.length;
          }
        }
        const span = maxPos > minPos ? maxPos - minPos : 100;
        const proximityBonus = Math.max(0, Math.min(35, Math.round(700 / Math.max(20, span))));
        tierScore = 700 + proximityBonus;
      } else {
        tierScore = 450 + Math.round((directMatchedTokens.length / tokens.length) * 100);
      }

      const kindWeight = MATCH_KIND_WEIGHT[cand.matchKind];
      const totalScore = tierScore + kindWeight + titleBonus + pinnedBoost + recencyBoost;

      const item: TaskSearchResultItem = {
        taskId: task.id,
        taskTitle: task.title,
        harnessId: cand.harnessId,
        repoPath: task.repoPath,
        ...(task.branch !== undefined ? { branch: task.branch } : {}),
        ...(task.pinned !== undefined ? { pinned: task.pinned } : {}),
        updatedAt: task.updatedAt,
        matchKind: cand.matchKind,
        ...(cand.eventId ? { eventId: cand.eventId } : {}),
        ...(cand.subagentId ? { subagentId: cand.subagentId } : {}),
        snippet: snippetSpan.snippet,
        matchIndex: snippetSpan.matchIndex,
        matchLength: snippetSpan.matchLength,
      };

      taskMatches.push({
        item,
        score: totalScore,
        pinned: Boolean(task.pinned),
        taskUpdatedMs,
        candidateTsMs: cand.timestampMs,
      });
    }

    // Fallback: task metadata (title / branch / repoPath) matched directly even if 0 content items matched
    if (taskMatches.length === 0 && tokens.every((tok) => taskContextLower.includes(tok))) {
      const metaText = [
        task.title,
        task.branch ? `[${task.branch}]` : "",
        task.repoPath,
      ]
        .filter(Boolean)
        .join(" · ");
      const metaLower = safeLowerPreserveLength(metaText);
      const snippetSpan = extractSnippetAndHighlight(
        metaText,
        metaLower,
        rawQueryLower,
        normalizedPhraseLower,
        tokens,
      );
      const isMetaPhrase =
        snippetSpan.isPhraseMatch ||
        metaLower.includes(rawQueryLower) ||
        metaLower.includes(normalizedPhraseLower);
      const score =
        (isMetaPhrase ? 950 : 680) +
        MATCH_KIND_WEIGHT.user_message +
        pinnedBoost +
        recencyBoost;

      taskMatches.push({
        item: {
          taskId: task.id,
          taskTitle: task.title,
          harnessId: task.activeHarnessId,
          repoPath: task.repoPath,
          ...(task.branch !== undefined ? { branch: task.branch } : {}),
          ...(task.pinned !== undefined ? { pinned: task.pinned } : {}),
          updatedAt: task.updatedAt,
          matchKind: "user_message",
          snippet: snippetSpan.snippet,
          matchIndex: snippetSpan.matchIndex,
          matchLength: snippetSpan.matchLength,
        },
        score,
        pinned: Boolean(task.pinned),
        taskUpdatedMs,
        candidateTsMs: taskUpdatedMs,
      });
    }

    if (taskMatches.length > 0) {
      selectedAcrossTasks.push(...selectTopPerTaskCandidates(taskMatches, MAX_PER_TASK_RESULTS));
    }
  }

  selectedAcrossTasks.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (b.taskUpdatedMs !== a.taskUpdatedMs) return b.taskUpdatedMs - a.taskUpdatedMs;
    return b.candidateTsMs - a.candidateTsMs;
  });

  return {
    query: trimmedQuery,
    results: selectedAcrossTasks.slice(0, limit).map((entry) => entry.item),
  };
}
