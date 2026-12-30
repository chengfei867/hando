import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from "@mui/material";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded";
import RateReviewOutlinedIcon from "@mui/icons-material/RateReviewOutlined";
import ArchitectureRoundedIcon from "@mui/icons-material/ArchitectureRounded";
import BugReportOutlinedIcon from "@mui/icons-material/BugReportOutlined";
import ScienceOutlinedIcon from "@mui/icons-material/ScienceOutlined";
import AutoFixHighRoundedIcon from "@mui/icons-material/AutoFixHighRounded";
import SummarizeOutlinedIcon from "@mui/icons-material/SummarizeOutlined";
import CheckCircleOutlineRoundedIcon from "@mui/icons-material/CheckCircleOutlineRounded";
import ReportProblemOutlinedIcon from "@mui/icons-material/ReportProblemOutlined";
import SwapHorizRoundedIcon from "@mui/icons-material/SwapHorizRounded";
import CallSplitRoundedIcon from "@mui/icons-material/CallSplitRounded";
import TerminalRoundedIcon from "@mui/icons-material/TerminalRounded";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import ContentPasteGoRoundedIcon from "@mui/icons-material/ContentPasteGoRounded";
import type { PromptTemplate, PromptTemplateCategory } from "@hando/protocol";
export {
  detectSlashToken,
  interpolatePromptTemplate,
  type PromptTemplateVariables,
} from "../utils/slashHelpers.js";

export type QuickSlashActionId = "decision" | "deadend" | "handoff" | "fork" | "terminal";

export type SlashMenuEntry =
  | {
      kind: "template";
      id: string;
      slash: string; // without leading "/"
      title: string;
      description: string;
      content: string;
      category: PromptTemplateCategory;
      isBuiltin: boolean;
      template: PromptTemplate;
    }
  | {
      kind: "action";
      id: string;
      slash: QuickSlashActionId;
      title: string;
      description: string;
    };

export function normalizeSlashCommand(raw: string): string {
  return raw
    .trim()
    .replace(/^\/+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
}

const BUILTIN_TIMESTAMP = "2026-01-01T00:00:00.000Z";

export const BUILTIN_PROMPT_TEMPLATES: PromptTemplate[] = [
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

export function mergeWithBuiltinTemplates(incoming: PromptTemplate[]): PromptTemplate[] {
  const bySlash = new Map<string, PromptTemplate>();
  for (const b of BUILTIN_PROMPT_TEMPLATES) {
    bySlash.set(normalizeSlashCommand(b.slash), b);
  }
  for (const item of incoming) {
    const key = normalizeSlashCommand(item.slash);
    if (!key) continue;
    bySlash.set(key, item);
  }
  // Put custom templates right after builtins or keep deterministic order: builtins first, customs next
  const list = Array.from(bySlash.values());
  return list.sort((a, b) => {
    if (Boolean(a.isBuiltin) !== Boolean(b.isBuiltin)) {
      return a.isBuiltin ? -1 : 1;
    }
    return 0;
  });
}

const RESERVED_ACTION_SLASHES = new Set<string>([
  "decision",
  "deadend",
  "handoff",
  "fork",
  "terminal",
]);

export function buildSlashMenuEntries(
  templates: PromptTemplate[],
  filterQuery: string,
  isZh: boolean,
): SlashMenuEntry[] {
  const q = normalizeSlashCommand(filterQuery);
  const rawLower = filterQuery.trim().replace(/^\/+/, "").toLowerCase();

  const templateEntries: SlashMenuEntry[] = templates.map((tpl) => {
    const slash = normalizeSlashCommand(tpl.slash);
    return {
      kind: "template",
      id: `tpl:${tpl.id}`,
      slash,
      title: isZh ? tpl.title : tpl.titleEn || tpl.title,
      description: isZh
        ? tpl.description || tpl.content.slice(0, 64)
        : tpl.descriptionEn || tpl.description || (tpl.contentEn || tpl.content).slice(0, 64),
      content: isZh ? tpl.content : tpl.contentEn || tpl.content,
      category: tpl.category,
      isBuiltin: Boolean(tpl.isBuiltin),
      template: tpl,
    };
  });

  const actionEntries: SlashMenuEntry[] = [
    {
      kind: "action",
      id: "act:decision",
      slash: "decision",
      title: isZh ? "记录任务决策 (+ 决策)" : "Record Decision (+ Decision)",
      description: isZh ? "切换输入框为「+ 决策」模式，交接时自动打包" : "Switch composer to + Decision mode",
    },
    {
      kind: "action",
      id: "act:deadend",
      slash: "deadend",
      title: isZh ? "记录避坑路线 (+ 避坑)" : "Record Dead End (+ Dead End)",
      description: isZh ? "切换输入框为「+ 避坑」模式，避免下一棒重复试错" : "Switch composer to + Dead End mode",
    },
    {
      kind: "action",
      id: "act:handoff",
      slash: "handoff",
      title: isZh ? "发起跨 Agent 交接" : "Cross-Agent Handoff",
      description: isZh ? "打开跨 Agent 交接面板，支持深度总结或快速快照" : "Open Cross-Agent Handoff dialog",
    },
    {
      kind: "action",
      id: "act:fork",
      slash: "fork",
      title: isZh ? "启动分叉对比 (Fork & Compare)" : "Fork & Compare",
      description: isZh ? "双 Agent 在独立 Worktree 并行解题对比" : "Compare two agents side-by-side",
    },
    {
      kind: "action",
      id: "act:terminal",
      slash: "terminal",
      title: isZh ? "展开宽屏交互终端" : "Open Interactive Terminal",
      description: isZh ? "展开右侧交互终端面板" : "Expand the right-side PTY terminal",
    },
  ];

  const all = [...templateEntries, ...actionEntries];
  if (!rawLower && !q) return all;

  const needle = rawLower || q;
  return all
    .filter((entry) => {
      if (entry.slash.includes(needle)) return true;
      if (entry.title.toLowerCase().includes(needle)) return true;
      if (entry.description.toLowerCase().includes(needle)) return true;
      return false;
    })
    .sort((a, b) => {
      const aStarts = a.slash.startsWith(needle) ? 0 : 1;
      const bStarts = b.slash.startsWith(needle) ? 0 : 1;
      return aStarts - bStarts;
    });
}

function getEntryIcon(entry: SlashMenuEntry) {
  if (entry.kind === "action") {
    switch (entry.slash) {
      case "decision":
        return <CheckCircleOutlineRoundedIcon sx={{ fontSize: 16, color: "success.main" }} />;
      case "deadend":
        return <ReportProblemOutlinedIcon sx={{ fontSize: 16, color: "warning.main" }} />;
      case "handoff":
        return <SwapHorizRoundedIcon sx={{ fontSize: 16, color: "primary.main" }} />;
      case "fork":
        return <CallSplitRoundedIcon sx={{ fontSize: 16, color: "primary.main" }} />;
      case "terminal":
        return <TerminalRoundedIcon sx={{ fontSize: 16, color: "text.secondary" }} />;
    }
  }

  if (entry.slash === "refactor") {
    return <AutoFixHighRoundedIcon sx={{ fontSize: 16, color: "primary.main" }} />;
  }
  switch (entry.category) {
    case "review":
      return <RateReviewOutlinedIcon sx={{ fontSize: 16, color: "primary.main" }} />;
    case "architecture":
      return <ArchitectureRoundedIcon sx={{ fontSize: 16, color: "primary.main" }} />;
    case "debug":
      return <BugReportOutlinedIcon sx={{ fontSize: 16, color: "error.main" }} />;
    case "test":
      return <ScienceOutlinedIcon sx={{ fontSize: 16, color: "success.main" }} />;
    case "handoff":
      return <SummarizeOutlinedIcon sx={{ fontSize: 16, color: "secondary.main" }} />;
    default:
      return <AutoAwesomeOutlinedIcon sx={{ fontSize: 16, color: "primary.main" }} />;
  }
}

interface SlashTemplateMenuProps {
  open: boolean;
  entries: SlashMenuEntry[];
  activeIndex: number;
  isZh: boolean;
  onHoverIndex: (idx: number) => void;
  onSelectEntry: (entry: SlashMenuEntry) => void;
  onOpenCustomManager: () => void;
  onDeleteCustomTemplate?: (id: string) => void;
}

export const SlashTemplateMenu = memo(function SlashTemplateMenu({
  open,
  entries,
  activeIndex,
  isZh,
  onHoverIndex,
  onSelectEntry,
  onOpenCustomManager,
  onDeleteCustomTemplate,
}: SlashTemplateMenuProps) {
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const container = listRef.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(`[data-slash-idx="${activeIndex}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  if (!open) return null;

  const templateCount = entries.filter((e) => e.kind === "template").length;
  const firstActionIdx = entries.findIndex((e) => e.kind === "action");

  return (
    <Paper
      elevation={0}
      onMouseDown={(e) => {
        // Prevent blurring the composer textarea when clicking inside the floating menu
        e.preventDefault();
      }}
      sx={{
        position: "absolute",
        bottom: "calc(100% + 8px)",
        left: 0,
        right: 0,
        zIndex: 35,
        borderRadius: "16px",
        border: "1px solid",
        borderColor: (t) =>
          t.palette.mode === "dark" ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.10)",
        bgcolor: (t) =>
          t.palette.mode === "dark" ? "rgba(24, 27, 34, 0.98)" : "rgba(255, 255, 255, 0.98)",
        backdropFilter: "blur(14px)",
        boxShadow: (t) =>
          t.palette.mode === "dark"
            ? "0 18px 48px rgba(0, 0, 0, 0.65)"
            : "0 14px 40px rgba(15, 23, 42, 0.14)",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        maxHeight: "min(360px, 48vh)",
      }}
    >
      {/* Header Bar */}
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        sx={{
          px: 1.75,
          py: 0.9,
          borderBottom: "1px solid",
          borderColor: "divider",
          bgcolor: (t) =>
            t.palette.mode === "dark" ? "rgba(255,255,255,0.02)" : "rgba(248,250,253,0.9)",
        }}
      >
        <Stack direction="row" spacing={1} alignItems="center">
          <Typography variant="caption" fontWeight={700} color="text.secondary" fontSize={11.5}>
            {isZh ? "快捷 / 指令模板与动作" : "Slash Prompt Templates & Actions"}
          </Typography>
          <Typography variant="caption" color="text.disabled" fontSize={11}>
            {isZh ? "↑↓ 选择 · Enter / Tab 应用" : "↑↓ Select · Enter / Tab Apply"}
          </Typography>
        </Stack>

        <Button
          size="small"
          startIcon={<AddRoundedIcon sx={{ fontSize: "15px !important" }} />}
          onClick={(e) => {
            e.stopPropagation();
            onOpenCustomManager();
          }}
          sx={{
            height: 24,
            px: 1,
            borderRadius: "999px",
            fontSize: 11.5,
            fontWeight: 600,
            color: "primary.main",
            bgcolor: (t) =>
              t.palette.mode === "dark" ? "rgba(138,180,248,0.12)" : "rgba(26,115,232,0.08)",
            "&:hover": {
              bgcolor: (t) =>
                t.palette.mode === "dark" ? "rgba(138,180,248,0.22)" : "rgba(26,115,232,0.15)",
            },
          }}
        >
          {isZh ? "自定义模板" : "Custom"}
        </Button>
      </Stack>

      {/* Scrollable Entries */}
      <Box ref={listRef} sx={{ overflowY: "auto", p: 0.75 }}>
        {entries.length === 0 ? (
          <Stack
            direction="row"
            alignItems="center"
            justifyContent="space-between"
            sx={{ px: 1.5, py: 2 }}
          >
            <Typography variant="caption" color="text.secondary">
              {isZh ? "没有匹配的 / 指令，可点击右上角新增自定义模板" : "No matching / command. Click + Custom to create one."}
            </Typography>
          </Stack>
        ) : (
          <Stack spacing={0.25}>
            {entries.map((entry, idx) => {
              const selected = idx === activeIndex;
              const showSectionDivider = templateCount > 0 && idx === firstActionIdx;
              const isCustomTpl = entry.kind === "template" && !entry.isBuiltin;

              return (
                <Box key={entry.id}>
                  {showSectionDivider && (
                    <Box sx={{ pt: 0.65, pb: 0.35, px: 1 }}>
                      <Divider sx={{ mb: 0.6, opacity: 0.6 }} />
                      <Typography
                        variant="caption"
                        fontWeight={700}
                        color="text.disabled"
                        sx={{ fontSize: 10.5, textTransform: "uppercase", letterSpacing: "0.03em" }}
                      >
                        {isZh ? "工作台快捷动作" : "Workbench Quick Actions"}
                      </Typography>
                    </Box>
                  )}

                  <Stack
                    data-slash-idx={idx}
                    direction="row"
                    alignItems="center"
                    spacing={1.15}
                    onMouseEnter={() => onHoverIndex(idx)}
                    onClick={() => onSelectEntry(entry)}
                    sx={{
                      px: 1.15,
                      py: 0.7,
                      borderRadius: "10px",
                      cursor: "pointer",
                      userSelect: "none",
                      bgcolor: selected
                        ? (t) =>
                            t.palette.mode === "dark"
                              ? "rgba(138, 180, 248, 0.14)"
                              : "rgba(26, 115, 232, 0.08)"
                        : "transparent",
                      "& .tpl-del-btn": { opacity: 0, transition: "opacity 140ms ease" },
                      "&:hover .tpl-del-btn": { opacity: 0.85 },
                    }}
                  >
                    <Box
                      sx={{
                        width: 26,
                        height: 26,
                        borderRadius: "7px",
                        display: "grid",
                        placeItems: "center",
                        flexShrink: 0,
                        bgcolor: (t) =>
                          t.palette.mode === "dark"
                            ? "rgba(255,255,255,0.045)"
                            : "rgba(15,23,42,0.04)",
                      }}
                    >
                      {getEntryIcon(entry)}
                    </Box>

                    <Chip
                      size="small"
                      label={`/${entry.slash}`}
                      sx={{
                        height: 21,
                        flexShrink: 0,
                        fontFamily: '"JetBrains Mono", monospace',
                        fontSize: 11.5,
                        fontWeight: 600,
                        color: selected ? "primary.main" : "text.primary",
                        bgcolor: (t) =>
                          t.palette.mode === "dark"
                            ? "rgba(255,255,255,0.07)"
                            : "rgba(15,23,42,0.055)",
                        "& .MuiChip-label": { px: 0.8 },
                      }}
                    />

                    <Box sx={{ flex: 1, minWidth: 0 }}>
                      <Stack direction="row" spacing={0.75} alignItems="center">
                        <Typography
                          variant="body2"
                          fontWeight={selected ? 600 : 500}
                          fontSize={12.8}
                          noWrap
                        >
                          {entry.title}
                        </Typography>
                        {isCustomTpl && (
                          <Chip
                            size="small"
                            variant="outlined"
                            color="primary"
                            label={isZh ? "自定义" : "Custom"}
                            sx={{ height: 17, fontSize: 9.5, "& .MuiChip-label": { px: 0.55 } }}
                          />
                        )}
                      </Stack>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        noWrap
                        sx={{ display: "block", fontSize: 11.2, lineHeight: 1.3 }}
                      >
                        {entry.description}
                      </Typography>
                    </Box>

                    {isCustomTpl && onDeleteCustomTemplate && (
                      <Tooltip title={isZh ? "删除该自定义模板" : "Delete custom template"}>
                        <IconButton
                          className="tpl-del-btn"
                          size="small"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteCustomTemplate(entry.template.id);
                          }}
                          sx={{ p: 0.35, color: "text.secondary", "&:hover": { color: "error.main" } }}
                        >
                          <DeleteOutlineRoundedIcon sx={{ fontSize: 15 }} />
                        </IconButton>
                      </Tooltip>
                    )}
                  </Stack>
                </Box>
              );
            })}
          </Stack>
        )}
      </Box>
    </Paper>
  );
});

interface CustomTemplateManagerDialogProps {
  open: boolean;
  onClose: () => void;
  templates: PromptTemplate[];
  currentDraftText: string;
  initialSlash?: string;
  isZh: boolean;
  onCreateTemplate: (input: {
    slash: string;
    title: string;
    description?: string;
    content: string;
    category: PromptTemplateCategory;
  }) => Promise<void>;
  onDeleteTemplate: (id: string) => Promise<void>;
  onInsertTemplateContent: (content: string) => void;
}

export const CustomTemplateManagerDialog = memo(function CustomTemplateManagerDialog({
  open,
  onClose,
  templates,
  currentDraftText,
  initialSlash,
  isZh,
  onCreateTemplate,
  onDeleteTemplate,
  onInsertTemplateContent,
}: CustomTemplateManagerDialogProps) {
  const [slash, setSlash] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState<PromptTemplateCategory>("custom");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  const usableDraft = useMemo(() => {
    const trimmed = currentDraftText.trim();
    if (!trimmed || /^\/[^\s]+$/.test(trimmed)) return "";
    return trimmed;
  }, [currentDraftText]);

  const prefilledSlash = useMemo(() => {
    const rawCandidate =
      initialSlash ||
      currentDraftText.trim().match(/^\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,47})(?:\s|$)/)?.[1] ||
      "";
    const clean = normalizeSlashCommand(rawCandidate);
    if (!clean || RESERVED_ACTION_SLASHES.has(clean)) return "";
    return clean;
  }, [initialSlash, currentDraftText]);

  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setSlash(prefilledSlash);
      setTitle("");
      setDescription("");
      setCategory("custom");
      setContent(usableDraft);
      setError(null);
    }
    wasOpenRef.current = open;
  }, [open, usableDraft, prefilledSlash]);

  const customTemplates = useMemo(
    () => templates.filter((t) => !t.isBuiltin),
    [templates],
  );

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    const cleanSlash = normalizeSlashCommand(slash);
    if (!cleanSlash || !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(cleanSlash)) {
      setError(
        isZh
          ? "请输入以字母或数字开头的快捷指令名（例如 perf 或 sql-audit，仅限字母/数字/-/_）"
          : "Slash command must start with a letter/digit (e.g. perf or sql-audit, up to 48 chars)",
      );
      return;
    }
    if (RESERVED_ACTION_SLASHES.has(cleanSlash)) {
      setError(
        isZh
          ? `/${cleanSlash} 是工作台保留快捷动作，请换一个指令名`
          : `/${cleanSlash} is reserved for a workbench quick action`,
      );
      return;
    }
    if (!title.trim() || !content.trim()) {
      setError(isZh ? "请填写模板标题与 Prompt 内容" : "Title and prompt content are required");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await onCreateTemplate({
        slash: `/${cleanSlash}`,
        title: title.trim(),
        description: description.trim() || undefined,
        content: content.trim(),
        category,
      });
      setSlash("");
      setTitle("");
      setDescription("");
      setContent("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isZh
            ? "保存自定义模板失败"
            : "Failed to save custom template",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle component="div" sx={{ pb: 0.75 }}>
        <Typography variant="h6" fontWeight={700} fontSize={17.5}>
          {isZh ? "自定义 / 快捷指令模板" : "Custom Slash Prompt Templates"}
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
          {isZh
            ? "将高频长 Prompt 沉淀为专属 /指令，在任意 Agent 会话中输入 / 即可一键唤起。"
            : "Save reusable prompts as /commands available across all agent sessions."}
        </Typography>
      </DialogTitle>

      <DialogContent sx={{ pt: 1.5 }}>
        <Stack spacing={2.25}>
          <Paper
            component="form"
            onSubmit={handleSave}
            variant="outlined"
            sx={{
              p: 2,
              borderRadius: "14px",
              bgcolor: (t) =>
                t.palette.mode === "dark" ? "rgba(255,255,255,0.02)" : "#FAFBFD",
            }}
          >
            <Stack spacing={1.5}>
              {error && (
                <Alert severity="error" variant="outlined" sx={{ borderRadius: "10px", fontSize: 12.5 }}>
                  {error}
                </Alert>
              )}

              <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", sm: "1fr 1.2fr 0.9fr" }, gap: 1.25 }}>
                <TextField
                  size="small"
                  label={isZh ? "快捷指令 (/...)" : "Slash Command"}
                  placeholder={isZh ? "如 perf" : "e.g. perf"}
                  value={slash}
                  onChange={(e) => setSlash(e.target.value)}
                  required
                  slotProps={{
                    input: {
                      startAdornment: (
                        <Typography
                          component="span"
                          color="primary"
                          fontWeight={700}
                          sx={{ mr: 0.35, fontFamily: '"JetBrains Mono", monospace' }}
                        >
                          /
                        </Typography>
                      ),
                      sx: { fontFamily: '"JetBrains Mono", monospace', fontSize: 13 },
                    },
                  }}
                />

                <TextField
                  size="small"
                  label={isZh ? "模板名称" : "Template Title"}
                  placeholder={isZh ? "例如：前端性能与重渲染排查" : "e.g. React Render Audit"}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                />

                <FormControl size="small">
                  <InputLabel>{isZh ? "分类" : "Category"}</InputLabel>
                  <Select
                    value={category}
                    label={isZh ? "分类" : "Category"}
                    onChange={(e) => setCategory(e.target.value as PromptTemplateCategory)}
                  >
                    <MenuItem value="custom">{isZh ? "通用自定义" : "Custom"}</MenuItem>
                    <MenuItem value="review">{isZh ? "代码审查" : "Review"}</MenuItem>
                    <MenuItem value="architecture">{isZh ? "架构重构" : "Architecture"}</MenuItem>
                    <MenuItem value="debug">{isZh ? "排障调试" : "Debug"}</MenuItem>
                    <MenuItem value="test">{isZh ? "测试验证" : "Testing"}</MenuItem>
                    <MenuItem value="handoff">{isZh ? "总结交接" : "Handoff"}</MenuItem>
                  </Select>
                </FormControl>
              </Box>

              <TextField
                size="small"
                fullWidth
                label={isZh ? "简短说明（可选）" : "Short Description (optional)"}
                placeholder={isZh ? "在 / 菜单中展示的一句话提示" : "One-line summary shown in the / menu"}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />

              <Box>
                <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 0.5 }}>
                  <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                    <Typography variant="caption" fontWeight={600} color="text.secondary">
                      {isZh ? "模板 Prompt 正文" : "Prompt Content"}
                    </Typography>
                    <Typography
                      variant="caption"
                      color="text.disabled"
                      sx={{ fontFamily: '"JetBrains Mono", monospace', fontSize: 10.5 }}
                    >
                      {isZh
                        ? "支持 {{branch}} · {{workspace}} · {{changed_files}}"
                        : "Vars: {{branch}} · {{workspace}} · {{changed_files}}"}
                    </Typography>
                  </Stack>
                  {usableDraft && content.trim() !== usableDraft && (
                    <Button
                      size="small"
                      startIcon={<ContentPasteGoRoundedIcon sx={{ fontSize: "14px !important" }} />}
                      onClick={() => setContent(usableDraft)}
                      sx={{ height: 22, fontSize: 11.5, px: 0.85 }}
                    >
                      {isZh ? "填入当前输入框草稿" : "Use current composer draft"}
                    </Button>
                  )}
                </Stack>
                <TextField
                  fullWidth
                  multiline
                  minRows={4}
                  maxRows={8}
                  placeholder={
                    isZh
                      ? "输入完整的指令模板内容…"
                      : "Write the reusable prompt content…"
                  }
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  required
                  slotProps={{
                    input: { sx: { fontSize: 13, lineHeight: 1.55 } },
                  }}
                />
              </Box>

              <Stack direction="row" justifyContent="flex-end">
                <Button
                  type="submit"
                  variant="contained"
                  size="small"
                  disableElevation
                  disabled={saving || !slash.trim() || !title.trim() || !content.trim()}
                  startIcon={<AddRoundedIcon />}
                  sx={{ px: 2, borderRadius: "999px" }}
                >
                  {saving
                    ? isZh
                      ? "保存中…"
                      : "Saving…"
                    : isZh
                      ? "保存为 / 指令模板"
                      : "Save / Template"}
                </Button>
              </Stack>
            </Stack>
          </Paper>

          {/* Existing Custom Templates List */}
          <Box>
            <Typography variant="caption" fontWeight={700} color="text.secondary" sx={{ mb: 1, display: "block" }}>
              {isZh
                ? `已保存的自定义模板 (${customTemplates.length})`
                : `Saved Custom Templates (${customTemplates.length})`}
            </Typography>

            {customTemplates.length === 0 ? (
              <Typography variant="caption" color="text.disabled">
                {isZh
                  ? "暂无自定义模板。在上方新建后，会持久化到守护进程并实时同步。"
                  : "No custom templates saved yet."}
              </Typography>
            ) : (
              <Stack spacing={1}>
                {customTemplates.map((tpl) => {
                  const cmd = normalizeSlashCommand(tpl.slash);
                  return (
                    <Paper
                      key={tpl.id}
                      variant="outlined"
                      sx={{ px: 1.5, py: 1.1, borderRadius: "12px" }}
                    >
                      <Stack direction="row" alignItems="center" justifyContent="space-between" spacing={1}>
                        <Stack direction="row" spacing={1} alignItems="center" minWidth={0}>
                          <Chip
                            size="small"
                            color="primary"
                            variant="outlined"
                            label={`/${cmd}`}
                            sx={{
                              height: 21,
                              fontFamily: '"JetBrains Mono", monospace',
                              fontSize: 11.5,
                              fontWeight: 600,
                            }}
                          />
                          <Typography variant="body2" fontWeight={600} noWrap>
                            {tpl.title}
                          </Typography>
                        </Stack>

                        <Stack direction="row" spacing={0.5} alignItems="center" flexShrink={0}>
                          <Button
                            size="small"
                            onClick={() => {
                              onInsertTemplateContent(tpl.content);
                              onClose();
                            }}
                            sx={{ fontSize: 11.5, minWidth: 0, px: 1 }}
                          >
                            {isZh ? "填入输入框" : "Insert"}
                          </Button>
                          <Tooltip title={isZh ? "删除模板" : "Delete"}>
                            <IconButton
                              size="small"
                              color="error"
                              onClick={() => void onDeleteTemplate(tpl.id)}
                              sx={{ p: 0.4 }}
                            >
                              <DeleteOutlineRoundedIcon sx={{ fontSize: 16 }} />
                            </IconButton>
                          </Tooltip>
                        </Stack>
                      </Stack>
                      <Typography
                        variant="caption"
                        color="text.secondary"
                        noWrap
                        sx={{ display: "block", mt: 0.45 }}
                      >
                        {tpl.description || tpl.content}
                      </Typography>
                    </Paper>
                  );
                })}
              </Stack>
            )}
          </Box>
        </Stack>
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onClose} color="inherit">
          {isZh ? "完成" : "Done"}
        </Button>
      </DialogActions>
    </Dialog>
  );
});
