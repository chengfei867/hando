import type { GitFileStatusCode } from "@hando/protocol";

export type DiffInspectorMode = "working" | "commits";

export interface GitCommitSummary {
  sha: string;
  shortSha: string;
  subject: string;
  authorName: string;
  authoredAt: string;
}

export interface GitCommitLogResponse {
  available: boolean;
  branch?: string;
  commits: GitCommitSummary[];
}

export interface GitCommitChangedFile {
  path: string;
  oldPath?: string;
  status: GitFileStatusCode;
}

export interface GitCommitDetailResponse {
  sha: string;
  shortSha: string;
  subject: string;
  body?: string;
  authorName: string;
  authoredAt: string;
  diffStat: string;
  changedFiles: GitCommitChangedFile[];
}

export interface GitCommitFileDiffResponse {
  sha: string;
  file: string;
  oldPath?: string;
  status: GitFileStatusCode;
  isBinary: boolean;
  truncated: boolean;
  diff: string;
  additions?: number;
  deletions?: number;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val !== null && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

const INLINE_COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/;
const HAS_ASCII_DIGIT_RE = /[0-9]/;
const HAS_HEX_LETTER_RE = /[a-f]/;

/**
 * Parses a backticked inline-code token into a Git commit SHA reference if and only if
 * it is strictly 7..40 lowercase hex chars containing BOTH at least one ASCII digit (`0-9`)
 * and at least one lowercase hex letter (`a-f`) — preventing false positives on pure numbers
 * (`12345678`) and English words composed of letters a–f (`deadbeef`, `feedback`, `facade`).
 */
export function parseInlineCommitShaReference(
  rawText: string | null | undefined,
): string | null {
  if (!rawText) return null;
  const trimmed = rawText.trim();
  if (!INLINE_COMMIT_SHA_RE.test(trimmed)) return null;
  if (!HAS_ASCII_DIGIT_RE.test(trimmed) || !HAS_HEX_LETTER_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function normalizeGitStatusCode(raw: unknown): GitFileStatusCode {
  if (typeof raw !== "string" || !raw.trim()) return "M";
  const upper = raw.trim().toUpperCase();
  if (upper.startsWith("A")) return "A";
  if (upper.startsWith("D")) return "D";
  if (upper.startsWith("R")) return "R";
  if (upper.startsWith("?")) return "?";
  if (upper.startsWith("C")) return "A";
  return "M";
}

export function normalizeGitLogResponse(raw: unknown): GitCommitLogResponse {
  const root = asRecord(raw);
  if (!root) {
    return { available: false, commits: [] };
  }
  const target =
    !Array.isArray(root.commits) && asRecord(root.log)
      ? (asRecord(root.log) as Record<string, unknown>)
      : root;

  const rawCommits = Array.isArray(target.commits) ? target.commits : [];
  const commits: GitCommitSummary[] = [];

  for (const item of rawCommits) {
    const rec = asRecord(item);
    if (!rec) continue;
    const sha = typeof rec.sha === "string" ? rec.sha.trim() : "";
    if (!sha) continue;
    const shortSha =
      typeof rec.shortSha === "string" && rec.shortSha.trim()
        ? rec.shortSha.trim()
        : sha.slice(0, 7);
    const subject = typeof rec.subject === "string" ? rec.subject.trim() : "";
    const authorName =
      typeof rec.authorName === "string"
        ? rec.authorName.trim()
        : typeof rec.author === "string"
          ? rec.author.trim()
          : "";
    const authoredAt =
      typeof rec.authoredAt === "string"
        ? rec.authoredAt.trim()
        : typeof rec.date === "string"
          ? rec.date.trim()
          : "";

    commits.push({
      sha,
      shortSha,
      subject,
      authorName,
      authoredAt,
    });
  }

  const available =
    typeof target.available === "boolean" ? target.available : Array.isArray(target.commits);
  const branch =
    typeof target.branch === "string" && target.branch.trim()
      ? target.branch.trim()
      : undefined;

  return {
    available,
    ...(branch ? { branch } : {}),
    commits,
  };
}

export function normalizeGitCommitDetailResponse(
  raw: unknown,
  fallbackSha = "",
): GitCommitDetailResponse {
  const root = asRecord(raw);
  const target =
    root && typeof root.sha !== "string" && asRecord(root.commit)
      ? (asRecord(root.commit) as Record<string, unknown>)
      : root ?? {};

  const sha =
    typeof target.sha === "string" && target.sha.trim() ? target.sha.trim() : fallbackSha;
  const shortSha =
    typeof target.shortSha === "string" && target.shortSha.trim()
      ? target.shortSha.trim()
      : sha.slice(0, 7);
  const subject = typeof target.subject === "string" ? target.subject.trim() : "";
  const rawBody = typeof target.body === "string" ? target.body.replace(/\s+$/, "") : "";
  const body = rawBody.trim() ? rawBody : undefined;
  const authorName =
    typeof target.authorName === "string"
      ? target.authorName.trim()
      : typeof target.author === "string"
        ? target.author.trim()
        : "";
  const authoredAt =
    typeof target.authoredAt === "string"
      ? target.authoredAt.trim()
      : typeof target.date === "string"
        ? target.date.trim()
        : "";
  const diffStat = typeof target.diffStat === "string" ? target.diffStat : "";

  const rawFiles = Array.isArray(target.changedFiles) ? target.changedFiles : [];
  const changedFiles: GitCommitChangedFile[] = [];
  for (const item of rawFiles) {
    const rec = asRecord(item);
    if (!rec) continue;
    const path = typeof rec.path === "string" ? rec.path : "";
    if (!path) continue;
    const oldPath =
      typeof rec.oldPath === "string" && rec.oldPath ? rec.oldPath : undefined;
    changedFiles.push({
      path,
      ...(oldPath ? { oldPath } : {}),
      status: normalizeGitStatusCode(rec.status),
    });
  }

  return {
    sha,
    shortSha,
    subject,
    ...(body ? { body } : {}),
    authorName,
    authoredAt,
    diffStat,
    changedFiles,
  };
}

export function normalizeGitCommitFileDiffResponse(
  raw: unknown,
  fallbackSha: string,
  fallbackFile: string,
): GitCommitFileDiffResponse {
  const root = asRecord(raw);
  const target =
    root && typeof root.diff !== "string" && asRecord(root.fileDiff)
      ? (asRecord(root.fileDiff) as Record<string, unknown>)
      : root ?? {};

  const sha =
    typeof target.sha === "string" && target.sha.trim() ? target.sha.trim() : fallbackSha;
  const file =
    typeof target.file === "string" && target.file
      ? target.file
      : typeof target.path === "string" && target.path
        ? target.path
        : fallbackFile;
  const oldPath =
    typeof target.oldPath === "string" && target.oldPath ? target.oldPath : undefined;
  const status = normalizeGitStatusCode(target.status);
  const isBinary = Boolean(target.isBinary);
  const truncated = Boolean(target.truncated);
  const diff = typeof target.diff === "string" ? target.diff : "";
  const additions = typeof target.additions === "number" ? target.additions : undefined;
  const deletions = typeof target.deletions === "number" ? target.deletions : undefined;

  return {
    sha,
    file,
    ...(oldPath ? { oldPath } : {}),
    status,
    isBinary,
    truncated,
    diff,
    ...(additions !== undefined ? { additions } : {}),
    ...(deletions !== undefined ? { deletions } : {}),
  };
}

export interface FormatCommitTimestampOptions {
  nowYear?: number;
  utcOffsetMinutes?: number;
}

/**
 * Formats an ISO-8601 or Git commit timestamp into a concise human-readable label:
 * - Same calendar year as `nowYear`: `MM-DD HH:mm` (e.g. `12-30 14:40`)
 * - Different calendar year: `YYYY-MM-DD HH:mm` (e.g. `2025-12-30 14:40`)
 */
export function formatConciseCommitTimestamp(
  authoredAt: string | null | undefined,
  options?: FormatCommitTimestampOptions,
): string {
  if (!authoredAt) return "";
  const trimmed = authoredAt.trim();
  if (!trimmed) return "";

  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    return trimmed;
  }

  let year: number;
  let month: number;
  let day: number;
  let hours: number;
  let minutes: number;

  if (options?.utcOffsetMinutes !== undefined) {
    const shifted = new Date(ms + options.utcOffsetMinutes * 60_000);
    year = shifted.getUTCFullYear();
    month = shifted.getUTCMonth() + 1;
    day = shifted.getUTCDate();
    hours = shifted.getUTCHours();
    minutes = shifted.getUTCMinutes();
  } else {
    const local = new Date(ms);
    year = local.getFullYear();
    month = local.getMonth() + 1;
    day = local.getDate();
    hours = local.getHours();
    minutes = local.getMinutes();
  }

  const refYear =
    options?.nowYear ??
    (options?.utcOffsetMinutes !== undefined
      ? new Date(Date.now() + options.utcOffsetMinutes * 60_000).getUTCFullYear()
      : new Date().getFullYear());

  const mdhm = `${pad2(month)}-${pad2(day)} ${pad2(hours)}:${pad2(minutes)}`;
  return year === refYear ? mdhm : `${year}-${mdhm}`;
}

/**
 * Inserts or refreshes an entry in a bounded Map cache, evicting oldest entries past `maxEntries`.
 */
export function setBoundedCacheEntry<K, V>(
  cache: Map<K, V>,
  key: K,
  value: V,
  maxEntries = 40,
): void {
  const limit = Math.max(1, Math.floor(maxEntries));
  if (cache.has(key)) {
    cache.delete(key);
  }
  while (cache.size >= limit) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
  cache.set(key, value);
}

export interface BuildCommitReviewPromptParams {
  shortSha: string;
  sha?: string;
  subject: string;
  authorName?: string;
  changedFiles?: readonly GitCommitChangedFile[];
  selectedFile?: string | null;
  selectedFileOldPath?: string;
  selectedFileStatus?: GitFileStatusCode;
  additions?: number;
  deletions?: number;
  rawDiff?: string;
  isBinary?: boolean;
  isZh: boolean;
}

/**
 * Builds a structured bilingual review prompt for ChatComposer citing a specific Git commit
 * (`shortSha` + `subject`) and either its full changed-file list or the currently open `selectedFile`.
 */
export function buildCommitReviewPrompt({
  shortSha,
  subject,
  changedFiles = [],
  selectedFile,
  selectedFileOldPath,
  selectedFileStatus = "M",
  additions = 0,
  deletions = 0,
  rawDiff = "",
  isBinary = false,
  isZh,
}: BuildCommitReviewPromptParams): string {
  const cleanShortSha = shortSha.trim() || "HEAD";
  const cleanSubject =
    subject.trim() || (isZh ? "无提交说明" : "no commit subject");

  if (selectedFile) {
    const renameNote = selectedFileOldPath
      ? ` (${selectedFileOldPath} -> ${selectedFile})`
      : "";
    const trimmedDiff = rawDiff.trim();
    const includeSnippet =
      !isBinary && trimmedDiff.length > 0 && trimmedDiff.length <= 2200;

    return isZh
      ? `请审查 Git 提交 \`${cleanShortSha}\`（${cleanSubject}）中文件 \`${selectedFile}\`${renameNote} 的代码变更（状态 \`${selectedFileStatus}\`，+${additions} / -${deletions}）：${
          includeSnippet ? `\n\n\`\`\`diff\n${trimmedDiff}\n\`\`\`` : ""
        }\n\n请重点检查该文件在此提交中的实现正确性、边界条件与潜在回归风险，如有问题请给出具体的优化建议。`
      : `Please review the changes to \`${selectedFile}\`${renameNote} in Git commit \`${cleanShortSha}\` (${cleanSubject}) (status \`${selectedFileStatus}\`, +${additions} / -${deletions}):${
          includeSnippet ? `\n\n\`\`\`diff\n${trimmedDiff}\n\`\`\`` : ""
        }\n\nInspect correctness, edge cases, and potential regressions in this commit, with concise actionable suggestions.`;
  }

  const previewList = changedFiles
    .slice(0, 20)
    .map((f) => {
      const renamePrefix = f.oldPath ? `${f.oldPath} -> ` : "";
      return `- [${f.status}] \`${renamePrefix}${f.path}\``;
    })
    .join("\n");
  const overflow =
    changedFiles.length > 20
      ? isZh
        ? `\n- …以及另外 ${changedFiles.length - 20} 个变更文件`
        : `\n- …and ${changedFiles.length - 20} more changed files`
      : "";
  const filesSection = previewList ? `\n${previewList}${overflow}` : "";

  return isZh
    ? `请审查 Git 提交 \`${cleanShortSha}\`（${cleanSubject}）${
        changedFiles.length > 0 ? `涉及的 ${changedFiles.length} 个变更文件：` : "："
      }${filesSection}\n\n请重点排查潜在逻辑缺陷、边界条件、契约一致性与测试覆盖缺口，并给出精炼具体的修改建议。`
    : `Please review Git commit \`${cleanShortSha}\` (${cleanSubject})${
        changedFiles.length > 0
          ? ` across ${changedFiles.length} changed files:`
          : ":"
      }${filesSection}\n\nFocus on correctness, edge cases, contract safety, and missing test coverage, with concise actionable suggestions.`;
}
