import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PromptTemplate, PromptTemplateCategory } from "@hando/protocol";

const BUILTIN_TIMESTAMP = "2026-01-01T00:00:00.000Z";

const VALID_CATEGORIES = new Set<PromptTemplateCategory>([
  "review",
  "architecture",
  "debug",
  "test",
  "handoff",
  "custom",
]);

export class TemplateValidationError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export const BUILTIN_PROMPT_TEMPLATES: readonly PromptTemplate[] = [
  {
    id: "tpl_builtin_review",
    slash: "review",
    title: "代码审查",
    titleEn: "Code Review",
    description: "审查近期 Git 变更的正确性、边界条件、安全隐患与测试缺口",
    descriptionEn:
      "Review recent Git changes for correctness, edge cases, security risks, and test gaps",
    content: [
      "请对当前工作区近期 Git 变更执行严格的资深工程师级代码审查：",
      "1. **正确性与语义契约**：检查并发竞态、异步错误处理、空值/极值边界与接口兼容性。",
      "2. **安全性与路径/输入校验**：排查注入风险、越界访问、敏感信息泄露与权限校验。",
      "3. **可维护性与性能**：指出高耦合、资源泄漏（定时器/句柄/子进程）或不必要的复杂度。",
      "4. **测试缺口**：列出尚未覆盖的关键回归场景，并按严重级别（P0/P1/P2）输出可执行修复建议。",
    ].join("\n"),
    contentEn: [
      "Perform a staff-level code review of the recent Git changes in this workspace:",
      "1. **Correctness & Contracts**: Check race conditions, async error handling, boundary values, and API compatibility.",
      "2. **Security & Validation**: Audit input sanitization, path containment, secret exposure, and auth boundaries.",
      "3. **Maintainability & Performance**: Flag resource leaks (timers, handles, child processes) or accidental complexity.",
      "4. **Test Gaps**: List missing regression tests and report actionable findings prioritized by severity (P0/P1/P2).",
    ].join("\n"),
    category: "review",
    isBuiltin: true,
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
  {
    id: "tpl_builtin_arch",
    slash: "arch",
    title: "架构梳理",
    titleEn: "Architecture Audit",
    description: "梳理核心模块职责、数据流并给出最值得优先改进的 3 个工程点",
    descriptionEn:
      "Map core module responsibilities, data flow, and top 3 highest-leverage engineering improvements",
    content: [
      "请深入阅读并梳理当前项目的整体架构：",
      "1. **核心模块与职责边界**：列出关键目录/文件、分层关系与外部依赖。",
      "2. **端到端核心数据流**：用简洁清晰的控制流/状态流描述核心业务请求从入口到落盘的全过程。",
      "3. **Top 3 优先工程改进点**：结合现有代码事实，给出投入产出比最高的 3 项架构或稳定性优化建议（附具体文件路径）。",
    ].join("\n"),
    contentEn: [
      "Analyze and map the architecture of this codebase:",
      "1. **Core Modules & Boundaries**: Summarize key packages/files, layering, and external dependencies.",
      "2. **End-to-End Data Flow**: Trace how primary requests and state updates flow from entrypoints to persistence.",
      "3. **Top 3 High-Leverage Improvements**: Recommend the 3 most impactful architectural or reliability improvements backed by concrete file paths.",
    ].join("\n"),
    category: "architecture",
    isBuiltin: true,
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
  {
    id: "tpl_builtin_bug",
    slash: "bug",
    title: "根因诊断",
    titleEn: "Root-Cause Debug",
    description: "复现并定位问题根因，给出最小安全修复方案与防回归测试",
    descriptionEn:
      "Reproduce and isolate the root cause, propose a minimal safe fix, and add regression tests",
    content: [
      "请针对当前问题进行系统化根因诊断与修复：",
      "1. **复现与取证**：通过日志、报错堆栈或最小复现用例确认触发路径，切勿凭猜测改代码。",
      "2. **定位根因**：追踪真实代码调用链与状态变化，明确解释“为什么会发生”而非仅掩盖表象。",
      "3. **最小安全修复**：实施职责单一、无副作用的修复方案。",
      "4. **防回归验证**：补充对应自动化回归测试并运行验证，确保问题彻底闭环。",
    ].join("\n"),
    contentEn: [
      "Perform systematic root-cause debugging and resolution for the current issue:",
      "1. **Reproduce & Gather Evidence**: Confirm the exact failure path via logs, stack traces, or a minimal repro test.",
      "2. **Isolate Root Cause**: Trace the call chain and state transitions to explain why the bug occurs rather than masking symptoms.",
      "3. **Minimal Safe Fix**: Apply a focused, side-effect-free fix.",
      "4. **Regression Verification**: Add an automated regression test and run the suite to confirm closure.",
    ].join("\n"),
    category: "debug",
    isBuiltin: true,
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
  {
    id: "tpl_builtin_test",
    slash: "test",
    title: "补齐单测",
    titleEn: "Add Unit Tests",
    description: "针对近期改动与核心边界补充高覆盖率自动化单元测试并运行验证",
    descriptionEn:
      "Add high-signal automated unit tests covering recent changes and edge cases, then run verification",
    content: [
      "请针对近期代码改动及核心模块边界补齐高质量单元测试：",
      "1. 梳理正常主路径、异常输入、并发/超时边界与状态恢复逻辑。",
      "2. 遵循项目既有测试框架与目录约定编写快速、确定性、无外部脆弱依赖的单元测试。",
      "3. 立即执行测试与类型检查命令，修复所有失败项并汇报新增用例覆盖摘要。",
    ].join("\n"),
    contentEn: [
      "Add high-coverage automated unit tests for recent code changes and critical boundaries:",
      "1. Cover happy paths, malformed inputs, concurrency/timeout edges, and error recovery.",
      "2. Follow existing project test conventions with fast, deterministic, self-contained tests.",
      "3. Run typecheck and test suites immediately, fix any failures, and summarize the new test coverage.",
    ].join("\n"),
    category: "test",
    isBuiltin: true,
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
  {
    id: "tpl_builtin_refactor",
    slash: "refactor",
    title: "安全重构",
    titleEn: "Safe Refactor",
    description: "在不改变外部语义契约的前提下消除重复与复杂度，每步保持编译测试通过",
    descriptionEn:
      "Eliminate duplication and complexity while preserving external contracts, keeping build and tests green",
    content: [
      "请对目标模块执行安全、渐进式重构：",
      "1. **严守外部契约**：保持公开类型、API 入参/出参及持久化数据结构完全兼容。",
      "2. **收敛复杂度**：消除重复逻辑、拆分过长函数、收紧类型安全并清理死代码。",
      "3. **持续验证**：每步改动后执行构建、类型检查与全量单测，确保零行为退化。",
    ].join("\n"),
    contentEn: [
      "Perform a safe, incremental refactoring of the target module:",
      "1. **Preserve External Contracts**: Keep public types, API payloads, and persisted schemas strictly compatible.",
      "2. **Reduce Complexity**: Eliminate duplicated logic, decompose oversized functions, tighten types, and remove dead code.",
      "3. **Continuous Verification**: Run build, typecheck, and unit tests to guarantee zero behavioral regression.",
    ].join("\n"),
    category: "architecture",
    isBuiltin: true,
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
  {
    id: "tpl_builtin_summary",
    slash: "summary",
    title: "阶段盘点",
    titleEn: "Progress Summary",
    description: "盘点已完成工作、关键技术决策、避坑记录与剩余待办清单",
    descriptionEn:
      "Summarize completed work, confirmed decisions, dead ends ruled out, and remaining open items",
    content: [
      "请结合当前会话进展与实时 Git 工作区状态，输出一份结构化阶段盘点报告（请勿修改任何文件）：",
      "1. **已完成进展与验证结果**（精确到关键文件路径与测试状态）",
      "2. **已确认的技术决策与约束边界**",
      "3. **已排除路线与避坑记录**",
      "4. **剩余待办清单与下一步最优执行顺序**",
    ].join("\n"),
    contentEn: [
      "Compile a structured progress checkpoint from this session and the live Git workspace (read-only, do not modify files):",
      "1. **Completed Work & Verification Status** (with concrete file paths and test status)",
      "2. **Confirmed Technical Decisions & Constraints**",
      "3. **Dead Ends & Pitfalls Ruled Out**",
      "4. **Remaining Open Items & Recommended Next Steps**",
    ].join("\n"),
    category: "handoff",
    isBuiltin: true,
    createdAt: BUILTIN_TIMESTAMP,
    updatedAt: BUILTIN_TIMESTAMP,
  },
];

const BUILTIN_IDS = new Set(BUILTIN_PROMPT_TEMPLATES.map((t) => t.id));
const BUILTIN_SLASHES = new Set(BUILTIN_PROMPT_TEMPLATES.map((t) => t.slash));
export const RESERVED_ACTION_SLASHES = new Set<string>([
  "decision",
  "deadend",
  "handoff",
  "fork",
  "terminal",
]);

export function normalizeTemplateSlash(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .trim()
    .replace(/^\/+/, "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-");
  return cleaned;
}

function validateAndNormalizeSlash(raw: unknown): string {
  const slash = normalizeTemplateSlash(raw);
  if (!slash || !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(slash)) {
    throw new TemplateValidationError(
      400,
      "Valid slash command is required (alphanumeric, '-', '_')",
    );
  }
  if (RESERVED_ACTION_SLASHES.has(slash)) {
    throw new TemplateValidationError(
      400,
      `Slash command "/${slash}" is reserved for a built-in workbench action`,
    );
  }
  return slash;
}

function normalizeCategory(raw: unknown, fallback: PromptTemplateCategory = "custom"): PromptTemplateCategory {
  if (typeof raw === "string" && VALID_CATEGORIES.has(raw as PromptTemplateCategory)) {
    return raw as PromptTemplateCategory;
  }
  return fallback;
}

interface PersistedTemplatesFile {
  version: 1;
  customTemplates: PromptTemplate[];
}

export class PromptTemplateStore {
  private customTemplates: PromptTemplate[];

  constructor(readonly filePath: string) {
    this.customTemplates = this.loadCustomTemplates();
  }

  private loadCustomTemplates(): PromptTemplate[] {
    if (!existsSync(this.filePath)) {
      return [];
    }
    try {
      const raw = readFileSync(this.filePath, "utf-8");
      const parsed = JSON.parse(raw) as Partial<PersistedTemplatesFile> | PromptTemplate[];
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.customTemplates)
          ? parsed.customTemplates
          : [];
      const out: PromptTemplate[] = [];
      const seenIds = new Set<string>(BUILTIN_IDS);
      const seenSlashes = new Set<string>([...BUILTIN_SLASHES, ...RESERVED_ACTION_SLASHES]);

      for (const item of list) {
        if (!item || typeof item !== "object" || item.isBuiltin) continue;
        const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : "";
        const slash = normalizeTemplateSlash(item.slash);
        const title = typeof item.title === "string" ? item.title.trim() : "";
        const content = typeof item.content === "string" ? item.content.trim() : "";
        if (!id || !slash || !title || !content) continue;
        if (seenIds.has(id) || seenSlashes.has(slash)) continue;
        seenIds.add(id);
        seenSlashes.add(slash);
        const now = new Date().toISOString();
        out.push({
          id,
          slash,
          title,
          titleEn: typeof item.titleEn === "string" && item.titleEn.trim() ? item.titleEn.trim() : undefined,
          description:
            typeof item.description === "string" && item.description.trim()
              ? item.description.trim()
              : undefined,
          descriptionEn:
            typeof item.descriptionEn === "string" && item.descriptionEn.trim()
              ? item.descriptionEn.trim()
              : undefined,
          content,
          contentEn:
            typeof item.contentEn === "string" && item.contentEn.trim()
              ? item.contentEn.trim()
              : undefined,
          category: normalizeCategory(item.category, "custom"),
          isBuiltin: false,
          createdAt: typeof item.createdAt === "string" && item.createdAt ? item.createdAt : now,
          updatedAt: typeof item.updatedAt === "string" && item.updatedAt ? item.updatedAt : now,
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  private saveCustomTemplates(): void {
    const dir = dirname(this.filePath);
    const tmp = `${this.filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      mkdirSync(dir, { recursive: true });
      const payload: PersistedTemplatesFile = {
        version: 1,
        customTemplates: this.customTemplates,
      };
      writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf-8");
      renameSync(tmp, this.filePath);
    } catch {
      try {
        if (existsSync(tmp)) unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
    }
  }

  list(): PromptTemplate[] {
    return [
      ...BUILTIN_PROMPT_TEMPLATES.map((t) => ({ ...t })),
      ...this.customTemplates.map((t) => ({ ...t })),
    ];
  }

  create(input: {
    slash?: string;
    title?: string;
    titleEn?: string;
    description?: string;
    descriptionEn?: string;
    content?: string;
    contentEn?: string;
    category?: PromptTemplateCategory;
  }): { template: PromptTemplate; templates: PromptTemplate[] } {
    const slash = validateAndNormalizeSlash(input.slash);
    if (
      BUILTIN_SLASHES.has(slash) ||
      this.customTemplates.some((existing) => existing.slash === slash)
    ) {
      throw new TemplateValidationError(400, `Slash command "/${slash}" already exists`);
    }

    const title = (input.title?.trim() || input.titleEn?.trim() || "").trim();
    const content = (input.content?.trim() || input.contentEn?.trim() || "").trim();
    if (!title || !content) {
      throw new TemplateValidationError(400, "title and content are required");
    }

    const now = new Date().toISOString();
    const created: PromptTemplate = {
      id: `tpl_${randomUUID().slice(0, 8)}`,
      slash,
      title,
      titleEn: input.titleEn?.trim() || undefined,
      description: input.description?.trim() || undefined,
      descriptionEn: input.descriptionEn?.trim() || undefined,
      content,
      contentEn: input.contentEn?.trim() || undefined,
      category: normalizeCategory(input.category, "custom"),
      isBuiltin: false,
      createdAt: now,
      updatedAt: now,
    };

    this.customTemplates.push(created);
    this.saveCustomTemplates();
    return {
      template: { ...created },
      templates: this.list(),
    };
  }

  update(
    id: string,
    patch: {
      slash?: string;
      title?: string;
      titleEn?: string;
      description?: string;
      descriptionEn?: string;
      content?: string;
      contentEn?: string;
      category?: PromptTemplateCategory;
    },
  ): { template: PromptTemplate; templates: PromptTemplate[] } {
    if (BUILTIN_IDS.has(id)) {
      throw new TemplateValidationError(400, "Built-in prompt templates cannot be modified");
    }
    const idx = this.customTemplates.findIndex((t) => t.id === id);
    if (idx === -1) {
      throw new TemplateValidationError(404, "Prompt template not found");
    }

    const current = this.customTemplates[idx];
    let nextSlash = current.slash;
    if (patch.slash !== undefined) {
      nextSlash = validateAndNormalizeSlash(patch.slash);
      if (
        BUILTIN_SLASHES.has(nextSlash) ||
        this.customTemplates.some((t) => t.id !== id && t.slash === nextSlash)
      ) {
        throw new TemplateValidationError(400, `Slash command "/${nextSlash}" already exists`);
      }
    }

    const nextTitle = patch.title !== undefined ? patch.title.trim() : current.title;
    const nextContent = patch.content !== undefined ? patch.content.trim() : current.content;
    if (!nextTitle || !nextContent) {
      throw new TemplateValidationError(400, "title and content cannot be empty");
    }

    const updated: PromptTemplate = {
      ...current,
      slash: nextSlash,
      title: nextTitle,
      titleEn:
        patch.titleEn !== undefined ? patch.titleEn.trim() || undefined : current.titleEn,
      description:
        patch.description !== undefined
          ? patch.description.trim() || undefined
          : current.description,
      descriptionEn:
        patch.descriptionEn !== undefined
          ? patch.descriptionEn.trim() || undefined
          : current.descriptionEn,
      content: nextContent,
      contentEn:
        patch.contentEn !== undefined ? patch.contentEn.trim() || undefined : current.contentEn,
      category:
        patch.category !== undefined
          ? normalizeCategory(patch.category, current.category)
          : current.category,
      isBuiltin: false,
      updatedAt: new Date().toISOString(),
    };

    this.customTemplates[idx] = updated;
    this.saveCustomTemplates();
    return {
      template: { ...updated },
      templates: this.list(),
    };
  }

  delete(id: string): { templates: PromptTemplate[] } {
    if (BUILTIN_IDS.has(id)) {
      throw new TemplateValidationError(400, "Built-in prompt templates cannot be deleted");
    }
    const idx = this.customTemplates.findIndex((t) => t.id === id);
    if (idx === -1) {
      throw new TemplateValidationError(404, "Prompt template not found");
    }
    this.customTemplates.splice(idx, 1);
    this.saveCustomTemplates();
    return { templates: this.list() };
  }
}
