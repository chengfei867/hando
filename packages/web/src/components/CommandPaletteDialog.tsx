import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  Avatar,
  Box,
  Chip,
  CircularProgress,
  Dialog,
  Divider,
  IconButton,
  InputBase,
  Stack,
  Typography,
  type PaletteMode,
} from "@mui/material";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import CloudDownloadOutlinedIcon from "@mui/icons-material/CloudDownloadOutlined";
import SwapHorizRoundedIcon from "@mui/icons-material/SwapHorizRounded";
import CallSplitRoundedIcon from "@mui/icons-material/CallSplitRounded";
import TuneRoundedIcon from "@mui/icons-material/TuneRounded";
import SpeedRoundedIcon from "@mui/icons-material/SpeedRounded";
import FileDownloadOutlinedIcon from "@mui/icons-material/FileDownloadOutlined";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import ViewSidebarOutlinedIcon from "@mui/icons-material/ViewSidebarOutlined";
import PublicRoundedIcon from "@mui/icons-material/PublicRounded";
import TerminalRoundedIcon from "@mui/icons-material/TerminalRounded";
import DifferenceOutlinedIcon from "@mui/icons-material/DifferenceOutlined";
import DarkModeOutlinedIcon from "@mui/icons-material/DarkModeOutlined";
import LightModeOutlinedIcon from "@mui/icons-material/LightModeOutlined";
import TranslateRoundedIcon from "@mui/icons-material/TranslateRounded";
import HelpOutlineRoundedIcon from "@mui/icons-material/HelpOutlineRounded";
import KeyboardReturnRoundedIcon from "@mui/icons-material/KeyboardReturnRounded";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import EmojiEventsRoundedIcon from "@mui/icons-material/EmojiEventsRounded";
import PushPinRoundedIcon from "@mui/icons-material/PushPinRounded";
import PushPinOutlinedIcon from "@mui/icons-material/PushPinOutlined";
import CodeRoundedIcon from "@mui/icons-material/CodeRounded";
import DataObjectRoundedIcon from "@mui/icons-material/DataObjectRounded";
import KeyboardRoundedIcon from "@mui/icons-material/KeyboardRounded";
import AutoAwesomeOutlinedIcon from "@mui/icons-material/AutoAwesomeOutlined";
import DashboardCustomizeOutlinedIcon from "@mui/icons-material/DashboardCustomizeOutlined";
import type {
  ForkCompareGroup,
  HarnessDetectionResult,
  HarnessId,
  PromptTemplate,
  StageTab,
  TaskWorkspace,
} from "@hando/protocol";
import { HARNESS_ACCENTS } from "../theme.js";
import type { EffectiveTaskStatus } from "./AgentWorkspaceTree.js";
import { normalizeSlashCommand } from "./SlashTemplateMenu.js";
import { isImeComposing } from "../utils/keyboardHelpers.js";
import { sortWorkspaceTasks } from "../utils/workspaceFileHelpers.js";
import {
  formatSearchMatchKindLabel,
  parseCrossTaskSearchResponse,
  splitSearchSnippetHighlight,
  type CrossTaskSearchHit,
  type CrossTaskSearchMatchKind,
} from "../utils/crossTaskSearchHelpers.js";

export type { CrossTaskSearchHit, CrossTaskSearchMatchKind };

type CommandGroupKey = "sessions" | "content" | "agent" | "conversation" | "workbench";

interface CommandItem {
  id: string;
  group: CommandGroupKey;
  title: string;
  titleNode?: React.ReactNode;
  subtitle?: string;
  subtitleNode?: React.ReactNode;
  searchText: string;
  icon: React.ReactNode;
  badge?: React.ReactNode;
  shortcut?: string;
  onExecute: () => void;
}

interface CommandPaletteDialogProps {
  open: boolean;
  onClose: () => void;
  tasks: TaskWorkspace[];
  forkGroups?: ForkCompareGroup[];
  activeArenaGroupId?: string | null;
  selectedTask: TaskWorkspace | null;
  taskStatusMap: Record<string, EffectiveTaskStatus>;
  latestTimestampByTask: Record<string, string>;
  harnesses: HarnessDetectionResult[];
  hasConversation: boolean;
  stageOpen: boolean;
  themeMode: PaletteMode;
  isZh: boolean;
  getHarnessLabel: (id: string) => string;
  onSelectTask: (taskId: string) => void;
  onTogglePinTask?: (taskId: string) => void;
  onNewTask: () => void;
  onImportSessions: () => void;
  onOpenHandoff: () => void;
  onOpenFork: () => void;
  onOpenForkGroup?: (groupId: string) => void;
  onExitArena?: () => void;
  onSwitchHarness: (harnessId: HarnessId) => void;
  onOpenModelSettings: () => void;
  onRefreshQuotas: () => void;
  onOpenChatSearch: () => void;
  onExportMarkdown: () => void;
  onCopyMarkdown: () => void;
  onExportJson?: () => void;
  promptTemplates?: PromptTemplate[];
  onApplyPromptTemplate?: (content: string) => void;
  onToggleStage: () => void;
  onOpenStageTab: (tab: StageTab, wide?: boolean) => void;
  onToggleTheme: () => void;
  onToggleLocale: () => void;
  onOpenGuide: () => void;
  onOpenShortcuts?: () => void;
  onOpenOverview?: () => void;
  focusSignal?: number;
  onJumpToSearchHit?: (hit: CrossTaskSearchHit, query: string) => void;
}

function repoBaseName(repoPath: string): string {
  const trimmed = repoPath.replace(/\/+$/, "");
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || trimmed;
}

function Keycap({ children }: { children: React.ReactNode }) {
  return (
    <Box
      component="kbd"
      sx={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        px: 0.7,
        minWidth: 20,
        height: 20,
        borderRadius: "6px",
        fontSize: 10.5,
        fontWeight: 600,
        fontFamily: '"JetBrains Mono", monospace',
        color: "text.secondary",
        bgcolor: (t) =>
          t.palette.mode === "dark" ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.06)",
        border: "1px solid",
        borderColor: "divider",
        lineHeight: 1,
      }}
    >
      {children}
    </Box>
  );
}

export const CommandPaletteDialog = memo(function CommandPaletteDialog({
  open,
  onClose,
  tasks,
  forkGroups = [],
  activeArenaGroupId = null,
  selectedTask,
  taskStatusMap,
  latestTimestampByTask,
  harnesses,
  hasConversation,
  stageOpen,
  themeMode,
  isZh,
  getHarnessLabel,
  onSelectTask,
  onTogglePinTask,
  onNewTask,
  onImportSessions,
  onOpenHandoff,
  onOpenFork,
  onOpenForkGroup,
  onExitArena,
  onSwitchHarness,
  onOpenModelSettings,
  onRefreshQuotas,
  onOpenChatSearch,
  onExportMarkdown,
  onCopyMarkdown,
  onExportJson,
  promptTemplates = [],
  onApplyPromptTemplate,
  onToggleStage,
  onOpenStageTab,
  onToggleTheme,
  onToggleLocale,
  onOpenGuide,
  onOpenShortcuts,
  onOpenOverview,
  focusSignal = 0,
  onJumpToSearchHit,
}: CommandPaletteDialogProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [searchResult, setSearchResult] = useState<{
    forQuery: string;
    hits: CrossTaskSearchHit[];
  }>({ forQuery: "", hits: [] });
  const [searchingContent, setSearchingContent] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const keyboardNavRef = useRef(false);
  const selectedItemIdRef = useRef<{
    rawQuery: string;
    trimmedQuery: string;
    itemId: string | null;
    isNonContent: boolean;
  }>({ rawQuery: "", trimmedQuery: "", itemId: null, isNonContent: false });

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      setSearchResult({ forQuery: "", hits: [] });
      setSearchingContent(false);
      selectedItemIdRef.current = {
        rawQuery: "",
        trimmedQuery: "",
        itemId: null,
        isNonContent: false,
      };
      const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
      return () => window.clearTimeout(timer);
    }
  }, [open]);

  useEffect(() => {
    if (!open || focusSignal <= 0) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [open, focusSignal]);

  // Debounced (120ms + AbortController) cross-session full-text search via GET /api/tasks/search
  useEffect(() => {
    const cleanQuery = query.trim();
    if (!open || cleanQuery.length < 2) {
      setSearchResult({ forQuery: "", hits: [] });
      setSearchingContent(false);
      return;
    }

    const controller = new AbortController();
    let started = false;
    setSearchingContent(true);

    const timer = window.setTimeout(() => {
      started = true;
      fetch(`/api/tasks/search?q=${encodeURIComponent(cleanQuery)}&limit=15`, {
        signal: controller.signal,
      })
        .then(async (res) => {
          if (!res.ok) return [];
          const data = (await res.json()) as unknown;
          return parseCrossTaskSearchResponse(data);
        })
        .then((parsed) => {
          if (!controller.signal.aborted) {
            setSearchResult({ forQuery: cleanQuery, hits: parsed });
            setSearchingContent(false);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setSearchResult({ forQuery: cleanQuery, hits: [] });
            setSearchingContent(false);
          }
        });
    }, 120);

    return () => {
      window.clearTimeout(timer);
      if (started) {
        controller.abort();
      }
    };
  }, [open, query]);

  const sortedTasks = useMemo(
    () => sortWorkspaceTasks(tasks, latestTimestampByTask),
    [tasks, latestTimestampByTask],
  );

  const installedHarnesses = useMemo(
    () => harnesses.filter((h) => h.installed),
    [harnesses],
  );

  const tokens = useMemo(
    () =>
      query
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
    [query],
  );

  const allItems = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [];

    // 1. Sessions (show top 8 when query empty; search all when typing)
    const sessionPool = tokens.length > 0 ? sortedTasks : sortedTasks.slice(0, 8);
    for (const task of sessionPool) {
      const acc = HARNESS_ACCENTS[task.activeHarnessId] ?? HARNESS_ACCENTS.custom;
      const harnessName = getHarnessLabel(task.activeHarnessId);
      const dirName = repoBaseName(task.repoPath);
      const effStatus = taskStatusMap[task.id] ?? "idle";
      const isCurrent = selectedTask?.id === task.id;

      items.push({
        id: `session:${task.id}`,
        group: "sessions",
        title: task.title,
        subtitle: `${harnessName} · ${dirName}${task.branch ? ` (${task.branch})` : ""}`,
        searchText: `session 会话 跳转 ${task.title} ${harnessName} ${task.activeHarnessId} ${dirName} ${task.repoPath} ${task.branch ?? ""}`.toLowerCase(),
        icon: (
          <Avatar
            sx={{
              width: 24,
              height: 24,
              bgcolor: acc.bg,
              color: acc.fg,
              fontSize: 10,
              fontWeight: 700,
            }}
          >
            {acc.short}
          </Avatar>
        ),
        badge: (
          <Stack direction="row" spacing={0.75} alignItems="center">
            {task.pinned && (
              <PushPinRoundedIcon
                sx={{
                  fontSize: 13,
                  color: "primary.main",
                  transform: "rotate(32deg)",
                }}
              />
            )}
            {effStatus === "running" && <CircularProgress size={11} thickness={5} />}
            {effStatus === "unread_completed" && (
              <Box
                sx={{
                  width: 7,
                  height: 7,
                  borderRadius: "50%",
                  bgcolor: "success.main",
                  boxShadow: "0 0 0 2.5px rgba(30, 142, 62, 0.22)",
                }}
              />
            )}
            {effStatus === "failed" && (
              <Box sx={{ width: 7, height: 7, borderRadius: "50%", bgcolor: "error.main" }} />
            )}
            <Chip
              size="small"
              icon={<FolderOutlinedIcon sx={{ fontSize: "12px !important" }} />}
              label={dirName}
              variant="outlined"
              sx={{
                height: 20,
                fontSize: 10.5,
                maxWidth: 120,
                "& .MuiChip-label": { px: 0.65 },
              }}
            />
            {isCurrent && (
              <Chip
                size="small"
                color="primary"
                label={isZh ? "当前" : "Current"}
                sx={{ height: 19, fontSize: 10, "& .MuiChip-label": { px: 0.65 } }}
              />
            )}
          </Stack>
        ),
        onExecute: () => onSelectTask(task.id),
      });
    }

    // 1b. Fork Arena Groups (keep immediately after sessions so `sessions` group order is contiguous!)
    if (onOpenForkGroup && forkGroups.length > 0) {
      for (const group of forkGroups) {
        const leftT = tasks.find((t) => t.id === group.leftTaskId);
        const rightT = tasks.find((t) => t.id === group.rightTaskId);
        const leftLabel = leftT ? getHarnessLabel(leftT.activeHarnessId) : "Branch A";
        const rightLabel = rightT ? getHarnessLabel(rightT.activeHarnessId) : "Branch B";
        const isCurrentArena = activeArenaGroupId === group.id;

        items.push({
          id: `arena:${group.id}`,
          group: "sessions",
          title: isZh
            ? `分叉对比竞技场：${group.prompt}`
            : `Fork Arena: ${group.prompt}`,
          subtitle: `${leftLabel} vs ${rightLabel}`,
          searchText: `fork arena compare ab 分叉 对比 竞技场 并排 ${group.prompt} ${leftLabel} ${rightLabel}`.toLowerCase(),
          icon: <CallSplitRoundedIcon fontSize="small" color="primary" />,
          badge: (
            <Stack direction="row" spacing={0.5} alignItems="center">
              {group.winnerTaskId && (
                <EmojiEventsRoundedIcon sx={{ fontSize: 15, color: "#F59E0B" }} />
              )}
              <Chip
                size="small"
                variant={isCurrentArena ? "filled" : "outlined"}
                color={isCurrentArena ? "primary" : "default"}
                label={isCurrentArena ? (isZh ? "当前竞技场" : "Active Arena") : "A vs B"}
                sx={{ height: 19, fontSize: 10, "& .MuiChip-label": { px: 0.65 } }}
              />
            </Stack>
          ),
          onExecute: () => onOpenForkGroup(group.id),
        });
      }
    }

    // 2. Agent & Handoff
    items.push({
      id: "act:new-session",
      group: "agent",
      title: isZh ? "新建 Agent 会话" : "New Agent Session",
      subtitle: isZh ? "选择工作区目录与 Harness 创建新对话" : "Create a new session in a workspace",
      searchText: "new session create task 新建 会话 任务 创建 worktree",
      icon: <AddRoundedIcon fontSize="small" color="primary" />,
      onExecute: onNewTask,
    });

    items.push({
      id: "act:import-sessions",
      group: "agent",
      title: isZh ? "一键导入本机历史会话" : "Import Local Agent Sessions",
      subtitle: isZh
        ? "自动扫描 Codex CLI / Claude Code / Antigravity 本地会话"
        : "Scan and import existing local transcripts",
      searchText: "import history scan sessions 一键导入 历史 会话 扫描",
      icon: <CloudDownloadOutlinedIcon fontSize="small" color="primary" />,
      onExecute: onImportSessions,
    });

    if (selectedTask) {
      if (onTogglePinTask) {
        items.push({
          id: "act:toggle-pin",
          group: "agent",
          title: selectedTask.pinned
            ? isZh
              ? "取消置顶当前会话"
              : "Unpin Current Session"
            : isZh
              ? "置顶当前会话"
              : "Pin Current Session",
          subtitle: selectedTask.pinned
            ? isZh
              ? `取消「${selectedTask.title}」在工作区目录顶部的固定`
              : `Unpin "${selectedTask.title}" from the top of its folder`
            : isZh
              ? `将「${selectedTask.title}」固定在工作区目录最上方`
              : `Keep "${selectedTask.title}" pinned at the top of its folder`,
          searchText: "pin unpin top star stick 置顶 取消置顶 固定 会话 顶部",
          icon: selectedTask.pinned ? (
            <PushPinOutlinedIcon fontSize="small" />
          ) : (
            <PushPinRoundedIcon
              fontSize="small"
              color="primary"
              sx={{ transform: "rotate(32deg)" }}
            />
          ),
          onExecute: () => onTogglePinTask(selectedTask.id),
        });
      }

      if (!activeArenaGroupId) {
        items.push({
          id: "act:handoff",
          group: "agent",
          title: isZh ? "发起跨 Agent 交接" : "Cross-Agent Handoff",
          subtitle: isZh
            ? `将「${selectedTask.title}」的上下文与 Git 快照交接给下一位 Agent`
            : `Hand off "${selectedTask.title}" with context & live Git snapshot`,
          searchText: "handoff transfer fork context 跨 agent 交接 转移 接力",
          icon: <SwapHorizRoundedIcon fontSize="small" color="primary" />,
          onExecute: onOpenHandoff,
        });
      }
    }

    items.push({
      id: "act:fork-compare",
      group: "agent",
      title: isZh ? "启动分叉对比 (Fork & Compare)" : "Start Fork & Compare",
      subtitle: isZh
        ? "让两个 Agent 在独立 Git Worktree 并行解题对比"
        : "Run two agents side-by-side in isolated Git worktrees",
      searchText: "fork compare ab parallel worktree arena 分叉 对比 并行 双分支 竞技场",
      icon: <CallSplitRoundedIcon fontSize="small" color="primary" />,
      onExecute: onOpenFork,
    });

    if (activeArenaGroupId && onExitArena) {
      items.push({
        id: "act:exit-fork-arena",
        group: "agent",
        title: isZh ? "退出并排分叉对比竞技场" : "Exit Fork Compare Arena",
        subtitle: isZh ? "返回单栏 Agent 会话视图" : "Return to single-column session view",
        searchText: "exit close fork arena single view 退出 关闭 并排 分叉 对比 竞技场 单栏",
        icon: <CloseRoundedIcon fontSize="small" />,
        onExecute: onExitArena,
      });
    }

    if (selectedTask) {
      for (const h of installedHarnesses) {
        const acc = HARNESS_ACCENTS[h.id] ?? HARNESS_ACCENTS.custom;
        const isActive = selectedTask.activeHarnessId === h.id;
        items.push({
          id: `act:switch-harness:${h.id}`,
          group: "agent",
          title: isZh
            ? `切换当前会话至 ${h.descriptor.displayName}`
            : `Switch session to ${h.descriptor.displayName}`,
          subtitle: isActive
            ? isZh
              ? "当前正在使用该 Harness"
              : "Currently active on this session"
            : h.defaultModel || h.descriptor.vendor,
          searchText: `switch harness agent 切换 ${h.descriptor.displayName} ${h.id} ${h.descriptor.vendor}`.toLowerCase(),
          icon: (
            <Avatar
              sx={{
                width: 22,
                height: 22,
                bgcolor: acc.bg,
                color: acc.fg,
                fontSize: 9.5,
                fontWeight: 700,
              }}
            >
              {acc.short}
            </Avatar>
          ),
          badge: isActive ? (
            <Chip
              size="small"
              variant="outlined"
              color="success"
              label={isZh ? "使用中" : "Active"}
              sx={{ height: 19, fontSize: 10, "& .MuiChip-label": { px: 0.65 } }}
            />
          ) : undefined,
          onExecute: () => onSwitchHarness(h.id),
        });
      }
    }

    items.push({
      id: "act:models",
      group: "agent",
      title: isZh ? "配置各 Agent 模型型号" : "Configure Agent Models",
      subtitle: isZh ? "查看本机探测到的真实模型并设置默认型号" : "Select discovered models per harness",
      searchText: "model settings config 模型 配置 型号 设置",
      icon: <TuneRoundedIcon fontSize="small" />,
      onExecute: onOpenModelSettings,
    });

    items.push({
      id: "act:quotas",
      group: "agent",
      title: isZh ? "刷新各 Agent 实时剩余额度" : "Refresh Live Agent Quotas",
      subtitle: isZh ? "立即重新拉取本机所有已安装 Harness 的实时配额与用量" : "Fetch latest live quota & token usage",
      searchText: "quota usage limit token refresh 额度 配额 用量 刷新",
      icon: <SpeedRoundedIcon fontSize="small" />,
      onExecute: onRefreshQuotas,
    });

    // 3. Conversation Tools
    if (selectedTask && hasConversation) {
      items.push({
        id: "conv:search",
        group: "conversation",
        title: isZh ? "在当前对话内搜索" : "Search in Current Conversation",
        subtitle: isZh ? "检索用户消息、助手回复、思考过程与工具调用" : "Find text across messages, thoughts, and tools",
        searchText: "find search chat conversation 搜索 检索 查找 对话 消息",
        icon: <SearchRoundedIcon fontSize="small" />,
        shortcut: "⌘F",
        onExecute: onOpenChatSearch,
      });

      items.push({
        id: "conv:export-md",
        group: "conversation",
        title: isZh ? "导出当前对话为 Markdown 文件 (.md)" : "Export Conversation as Markdown (.md)",
        subtitle: isZh
          ? "包含元信息、决策/避坑清单、折叠思考轨迹与完整对话"
          : "Download structured .md with decisions, collapsible trace & replies",
        searchText: "export download markdown md save 导出 下载 保存 对话 文档",
        icon: <FileDownloadOutlinedIcon fontSize="small" />,
        onExecute: onExportMarkdown,
      });

      items.push({
        id: "conv:copy-md",
        group: "conversation",
        title: isZh ? "复制当前对话完整 Markdown" : "Copy Full Conversation Markdown",
        subtitle: isZh ? "一键将结构化对话全文复制到剪贴板" : "Copy formatted session transcript to clipboard",
        searchText: "copy clipboard markdown transcript 复制 剪贴板 全文 对话",
        icon: <ContentCopyRoundedIcon fontSize="small" />,
        onExecute: onCopyMarkdown,
      });
    }

    if (selectedTask && onExportJson) {
      items.push({
        id: "conv:export-json",
        group: "conversation",
        title: isZh ? "下载完整 JSON 归档 (.json)" : "Download Full JSON Archive (.json)",
        subtitle: isZh
          ? "导出包含会话元数据、完整事件流与分叉对比组的结构化 JSON"
          : "Download structured JSON archive with task metadata, events, and fork group",
        searchText: "export download json archive backup 下载 完整 json 归档 导出 备份",
        icon: <DataObjectRoundedIcon fontSize="small" />,
        onExecute: onExportJson,
      });
    }

    if (selectedTask && onApplyPromptTemplate && promptTemplates.length > 0) {
      for (const tpl of promptTemplates) {
        const slash = normalizeSlashCommand(tpl.slash);
        if (!slash) continue;
        const localizedTitle = isZh ? tpl.title : tpl.titleEn || tpl.title;
        const localizedDesc = isZh
          ? tpl.description || tpl.content.slice(0, 72)
          : tpl.descriptionEn || tpl.description || (tpl.contentEn || tpl.content).slice(0, 72);
        const localizedContent = isZh ? tpl.content : tpl.contentEn || tpl.content;
        items.push({
          id: `tpl:${tpl.id}`,
          group: "conversation",
          title: isZh
            ? `应用指令模板 /${slash}：${localizedTitle}`
            : `Apply /${slash}: ${localizedTitle}`,
          subtitle: localizedDesc,
          searchText: `/${slash} ${slash} prompt-templates template prompt slash 模板 指令 ${tpl.title} ${tpl.titleEn ?? ""} ${tpl.description ?? ""} ${tpl.descriptionEn ?? ""}`.toLowerCase(),
          icon: <AutoAwesomeOutlinedIcon fontSize="small" color="primary" />,
          shortcut: `/${slash}`,
          onExecute: () => onApplyPromptTemplate(localizedContent),
        });
      }
    }

    // 4. Stage & View
    if (onOpenOverview) {
      items.push({
        id: "view:overview",
        group: "workbench",
        title: isZh ? "工作台总览" : "Workbench Overview",
        subtitle: isZh
          ? "查看本机 Agent 状态、实时配额、会话统计与最近工作区"
          : "View detected harnesses, live quotas, session stats, and recent workspaces",
        searchText: "overview dashboard home workbench 工作台总览 概览 首页 仪表盘 总览",
        icon: <DashboardCustomizeOutlinedIcon fontSize="small" color="primary" />,
        onExecute: onOpenOverview,
      });
    }
    items.push({
      id: "view:toggle-stage",
      group: "workbench",
      title: stageOpen
        ? isZh
          ? "收起右侧舞台面板"
          : "Hide Right Stage Panel"
        : isZh
          ? "展开右侧舞台面板"
          : "Show Right Stage Panel",
      subtitle: isZh ? "浏览器 / 交互终端 / Git 代码变更面板" : "Shared browser, PTY terminal, and Git diff stage",
      searchText: "stage sidebar panel toggle 舞台 右侧栏 面板 展开 收起",
      icon: <ViewSidebarOutlinedIcon fontSize="small" />,
      onExecute: onToggleStage,
    });

    items.push({
      id: "view:browser",
      group: "workbench",
      title: isZh ? "打开共享浏览器舞台" : "Open Shared Browser Stage",
      subtitle: isZh ? "持久化 Chromium + 实时人工接管" : "Persistent Chromium with live human takeover",
      searchText: "browser chromium stage mcp takeover 共享浏览器 网页 接管",
      icon: <PublicRoundedIcon fontSize="small" />,
      onExecute: () => onOpenStageTab("browser"),
    });

    items.push({
      id: "view:terminal",
      group: "workbench",
      title: isZh ? "打开宽屏交互终端" : "Open Wide Interactive Terminal",
      subtitle: isZh ? "原生运行各 Agent TUI 或本机 zsh Shell" : "Run full native agent TUI or local zsh shell",
      searchText: "terminal pty shell zsh wide 交互终端 宽屏 命令行",
      icon: <TerminalRoundedIcon fontSize="small" />,
      onExecute: () => onOpenStageTab("terminal", true),
    });

    items.push({
      id: "view:diff",
      group: "workbench",
      title: isZh ? "查看代码变更 (Git Diff)" : "Inspect Git Changes (Diff)",
      subtitle: isZh ? "查看当前工作区未提交变更文件与差异详情" : "View uncommitted files and unified diff",
      searchText: "git diff changes status 代码变更 差异 修改",
      icon: <DifferenceOutlinedIcon fontSize="small" />,
      onExecute: () => onOpenStageTab("diff"),
    });

    items.push({
      id: "view:files",
      group: "workbench",
      title: isZh ? "打开代码浏览舞台 (Files)" : "Open Code Browser (Files)",
      subtitle: isZh
        ? "模糊搜索工作区文件、高亮行区间并一键引用到对话"
        : "Fuzzy search workspace files, inspect code lines, and cite in chat",
      searchText: "files code browser explorer source 代码浏览 源码 文件 检索 查看",
      icon: <CodeRoundedIcon fontSize="small" />,
      onExecute: () => onOpenStageTab("files"),
    });

    items.push({
      id: "view:theme",
      group: "workbench",
      title:
        themeMode === "light"
          ? isZh
            ? "切换为深色主题"
            : "Switch to Dark Theme"
          : isZh
            ? "切换为浅色主题"
            : "Switch to Light Theme",
      subtitle: isZh ? "自动记忆主题偏好且刷新不闪屏" : "Persisted across sessions with zero flash",
      searchText:
        "theme dark light mode appearance dark mode light mode 切换深色 切换浅色 暗色 亮色 深色模式 浅色模式 主题 深色 浅色 外观",
      icon:
        themeMode === "light" ? (
          <DarkModeOutlinedIcon fontSize="small" />
        ) : (
          <LightModeOutlinedIcon fontSize="small" />
        ),
      onExecute: onToggleTheme,
    });

    items.push({
      id: "view:locale",
      group: "workbench",
      title: isZh ? "切换界面语言为 English" : "Switch Language to 中文",
      subtitle: isZh ? "中 / 英双语工作台即时切换" : "Toggle bilingual Chinese / English interface",
      searchText: "language locale english chinese 语言 中文 英文 双语 切换",
      icon: <TranslateRoundedIcon fontSize="small" />,
      onExecute: onToggleLocale,
    });

    if (onOpenShortcuts) {
      items.push({
        id: "view:shortcuts",
        group: "workbench",
        title: isZh ? "键盘快捷键一览 (?)" : "Keyboard Shortcuts (?)",
        subtitle: isZh
          ? "查看 ⌘K、⌘⇧F、⌘F、@file、/template、[ / ] 等全部快捷键"
          : "View all keyboard shortcuts (⌘K, ⌘⇧F, ⌘F, @file, /template, [ / ], ?)",
        searchText: "shortcuts hotkeys keybindings keyboard 键盘 快捷键 一览 热键 ?",
        icon: <KeyboardRoundedIcon fontSize="small" />,
        shortcut: "?",
        onExecute: onOpenShortcuts,
      });
    }

    items.push({
      id: "view:guide",
      group: "workbench",
      title: isZh ? "打开 Hando 使用指南" : "Open Quick Guide",
      subtitle: isZh ? "了解多 Agent 调度、无损交接与共享浏览器工作流" : "Learn multi-agent orchestration & handoff workflows",
      searchText: "help guide docs manual 使用指南 帮助 说明 教程",
      icon: <HelpOutlineRoundedIcon fontSize="small" />,
      onExecute: onOpenGuide,
    });

    return items;
  }, [
    tokens.length,
    sortedTasks,
    tasks,
    forkGroups,
    activeArenaGroupId,
    taskStatusMap,
    selectedTask,
    installedHarnesses,
    hasConversation,
    stageOpen,
    themeMode,
    isZh,
    getHarnessLabel,
    onSelectTask,
    onTogglePinTask,
    onNewTask,
    onImportSessions,
    onOpenHandoff,
    onOpenFork,
    onOpenForkGroup,
    onExitArena,
    onSwitchHarness,
    onOpenModelSettings,
    onRefreshQuotas,
    onOpenChatSearch,
    onExportMarkdown,
    onCopyMarkdown,
    onExportJson,
    promptTemplates,
    onApplyPromptTemplate,
    onToggleStage,
    onOpenStageTab,
    onToggleTheme,
    onToggleLocale,
    onOpenGuide,
    onOpenShortcuts,
    onOpenOverview,
  ]);

  const filteredItems = useMemo(() => {
    if (tokens.length === 0) return allItems;
    return allItems.filter((item) => {
      const hay = `${item.title} ${item.subtitle ?? ""} ${item.searchText}`.toLowerCase();
      return tokens.every((tk) => hay.includes(tk));
    });
  }, [allItems, tokens]);

  const trimmedQuery = query.trim();

  const groupMeta: Record<CommandGroupKey, string> = {
    sessions: isZh ? "会话跳转" : "Sessions",
    content: isZh ? "跨会话内容命中" : "Message & Trace Matches",
    agent: isZh ? "Agent 与协同" : "Agent & Handoff",
    conversation: isZh ? "对话工具与模板" : "Conversation & Templates",
    workbench: isZh ? "工作台与视图" : "Stage & View",
  };

  const contentCommandItems = useMemo<CommandItem[]>(() => {
    if (
      trimmedQuery.length < 2 ||
      searchResult.forQuery !== trimmedQuery ||
      searchResult.hits.length === 0
    ) {
      return [];
    }

    return searchResult.hits.map((hit, idx) => {
      const acc = HARNESS_ACCENTS[hit.harnessId as HarnessId] ?? HARNESS_ACCENTS.custom;
      const dirName = hit.repoPath ? repoBaseName(hit.repoPath) : "";
      const kindLabel = formatSearchMatchKindLabel(hit.matchKind, isZh);
      const isErrorKind = hit.matchKind === "error";
      const isSubagentKind = hit.matchKind === "subagent";
      const segments = splitSearchSnippetHighlight(
        hit.snippet,
        hit.matchIndex,
        hit.matchLength,
        { fallbackQuery: trimmedQuery, isZh },
      );

      return {
        id: `content:${hit.taskId}:${hit.subagentId ?? ""}:${hit.eventId ?? idx}:${hit.matchKind}`,
        group: "content",
        title: hit.taskTitle,
        titleNode: (
          <Stack direction="row" spacing={0.75} alignItems="center" sx={{ minWidth: 0 }}>
            <Typography
              component="span"
              variant="body2"
              fontWeight="inherit"
              fontSize={13.5}
              color="inherit"
              noWrap
              sx={{ minWidth: 0, flexShrink: 1 }}
            >
              {hit.taskTitle}
            </Typography>
            <Chip
              size="small"
              label={kindLabel}
              sx={{
                height: 18,
                fontSize: 10,
                fontWeight: 600,
                borderRadius: "6px",
                flexShrink: 0,
                color: isErrorKind
                  ? "error.main"
                  : isSubagentKind
                    ? "primary.main"
                    : "text.secondary",
                bgcolor: (t) =>
                  isErrorKind
                    ? t.palette.mode === "dark"
                      ? "rgba(242, 139, 130, 0.16)"
                      : "rgba(217, 48, 37, 0.09)"
                    : isSubagentKind
                      ? t.palette.mode === "dark"
                        ? "rgba(138, 180, 248, 0.16)"
                        : "rgba(26, 115, 232, 0.09)"
                      : t.palette.mode === "dark"
                        ? "rgba(255, 255, 255, 0.08)"
                        : "rgba(15, 23, 42, 0.06)",
                "& .MuiChip-label": { px: 0.65 },
              }}
            />
          </Stack>
        ),
        subtitle: hit.snippet,
        subtitleNode: (
          <Typography
            variant="caption"
            color="text.secondary"
            noWrap
            sx={{ display: "block", fontSize: 11.5, lineHeight: 1.4, mt: 0.15 }}
          >
            {segments.map((seg, sIdx) =>
              seg.matched ? (
                <Box
                  key={sIdx}
                  component="mark"
                  sx={{
                    px: 0.35,
                    py: 0.05,
                    borderRadius: "4px",
                    fontWeight: 700,
                    color: (t) => (t.palette.mode === "dark" ? "#A8C7FA" : "#0B57D0"),
                    bgcolor: (t) =>
                      t.palette.mode === "dark"
                        ? "rgba(138, 180, 248, 0.22)"
                        : "rgba(26, 115, 232, 0.14)",
                  }}
                >
                  {seg.text}
                </Box>
              ) : (
                <span key={sIdx}>{seg.text}</span>
              ),
            )}
          </Typography>
        ),
        searchText: `${hit.taskTitle} ${hit.snippet}`,
        icon: (
          <Avatar
            sx={{
              width: 24,
              height: 24,
              bgcolor: acc.bg,
              color: acc.fg,
              fontSize: 10,
              fontWeight: 700,
            }}
          >
            {acc.short}
          </Avatar>
        ),
        badge:
          hit.pinned || dirName ? (
            <Stack direction="row" spacing={0.6} alignItems="center">
              {hit.pinned && (
                <PushPinRoundedIcon
                  sx={{
                    fontSize: 12.5,
                    color: "primary.main",
                    transform: "rotate(32deg)",
                  }}
                />
              )}
              {dirName && (
                <Chip
                  size="small"
                  icon={<FolderOutlinedIcon sx={{ fontSize: "11.5px !important" }} />}
                  label={dirName}
                  variant="outlined"
                  sx={{
                    height: 19,
                    fontSize: 10,
                    maxWidth: 112,
                    "& .MuiChip-label": { px: 0.6 },
                  }}
                />
              )}
            </Stack>
          ) : undefined,
        onExecute: () => {
          if (onJumpToSearchHit) {
            onJumpToSearchHit(hit, trimmedQuery);
          } else {
            onSelectTask(hit.taskId);
          }
        },
      };
    });
  }, [trimmedQuery, searchResult, isZh, onJumpToSearchHit, onSelectTask]);

  // Group items preserving flat index mapping
  const groupedSections = useMemo(() => {
    const order: CommandGroupKey[] = ["sessions", "content", "agent", "conversation", "workbench"];
    const sections: Array<{
      key: CommandGroupKey;
      label: string;
      items: Array<{ item: CommandItem; flatIdx: number }>;
    }> = [];
    let cursor = 0;
    for (const gk of order) {
      const groupItems =
        gk === "content" ? contentCommandItems : filteredItems.filter((i) => i.group === gk);
      if (groupItems.length === 0) continue;
      sections.push({
        key: gk,
        label: groupMeta[gk],
        items: groupItems.map((item) => ({ item, flatIdx: cursor++ })),
      });
    }
    return sections;
  }, [
    filteredItems,
    contentCommandItems,
    groupMeta.sessions,
    groupMeta.content,
    groupMeta.agent,
    groupMeta.conversation,
    groupMeta.workbench,
  ]);

  // Single source of truth for rendered order -> guarantees ArrowUp / ArrowDown / Enter always match visual flatIdx!
  const visualItems = useMemo(
    () => groupedSections.flatMap((s) => s.items.map((x) => x.item)),
    [groupedSections],
  );

  // Reset to 0 when `query` changes; preserve highlighted non-content action when async `searchResult` arrives for the same `trimmedQuery`
  const effectiveActiveIndex = useMemo(() => {
    if (visualItems.length === 0) return 0;
    const tracked = selectedItemIdRef.current;
    if (tracked.rawQuery !== query) {
      return 0;
    }
    if (
      trimmedQuery.length >= 2 &&
      tracked.trimmedQuery === trimmedQuery &&
      tracked.isNonContent &&
      tracked.itemId
    ) {
      const newIdx = visualItems.findIndex((it) => it.id === tracked.itemId);
      if (newIdx >= 0) {
        return newIdx;
      }
    }
    return activeIndex < visualItems.length ? activeIndex : 0;
  }, [visualItems, query, trimmedQuery, activeIndex]);

  useEffect(() => {
    const shiftedByPreservedSelection =
      activeIndex !== effectiveActiveIndex &&
      selectedItemIdRef.current.rawQuery === query &&
      selectedItemIdRef.current.isNonContent &&
      Boolean(selectedItemIdRef.current.itemId);

    if (activeIndex !== effectiveActiveIndex) {
      setActiveIndex(effectiveActiveIndex);
    }
    const currentItem = visualItems[effectiveActiveIndex];
    selectedItemIdRef.current = {
      rawQuery: query,
      trimmedQuery,
      itemId: currentItem?.id ?? null,
      isNonContent: Boolean(currentItem && currentItem.group !== "content"),
    };

    if (keyboardNavRef.current || shiftedByPreservedSelection) {
      keyboardNavRef.current = false;
      const container = listRef.current;
      if (!container) return;
      const el = container.querySelector<HTMLElement>(
        `[data-palette-idx="${effectiveActiveIndex}"]`,
      );
      el?.scrollIntoView({ block: "nearest" });
    }
  }, [query, trimmedQuery, visualItems, activeIndex, effectiveActiveIndex]);

  function selectIndexManually(nextIdx: number) {
    const nextItem = visualItems[nextIdx];
    selectedItemIdRef.current = {
      rawQuery: query,
      trimmedQuery,
      itemId: nextItem?.id ?? null,
      isNonContent: Boolean(nextItem && nextItem.group !== "content"),
    };
    setActiveIndex(nextIdx);
  }

  function executeItem(item: CommandItem | undefined) {
    if (!item) return;
    onClose();
    window.setTimeout(() => item.onExecute(), 0);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (isImeComposing(e)) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (visualItems.length === 0) return;
      keyboardNavRef.current = true;
      selectIndexManually((effectiveActiveIndex + 1) % visualItems.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (visualItems.length === 0) return;
      keyboardNavRef.current = true;
      selectIndexManually(
        (effectiveActiveIndex - 1 + visualItems.length) % visualItems.length,
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      executeItem(visualItems[effectiveActiveIndex]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth="sm"
      onKeyDown={handleKeyDown}
      sx={{
        "& .MuiDialog-container": {
          alignItems: "flex-start",
          pt: { xs: "5vh", sm: "10vh" },
        },
      }}
      slotProps={{
        backdrop: {
          sx: {
            backdropFilter: "blur(5px)",
            bgcolor: (t) =>
              t.palette.mode === "dark" ? "rgba(6, 8, 12, 0.62)" : "rgba(15, 23, 42, 0.28)",
          },
        },
        paper: {
          elevation: 0,
          sx: {
            maxWidth: 600,
            width: "100%",
            borderRadius: "18px",
            border: "1px solid",
            borderColor: (t) =>
              t.palette.mode === "dark" ? "rgba(255,255,255,0.12)" : "rgba(15,23,42,0.10)",
            bgcolor: (t) =>
              t.palette.mode === "dark" ? "rgba(23, 26, 33, 0.98)" : "rgba(255, 255, 255, 0.98)",
            boxShadow: (t) =>
              t.palette.mode === "dark"
                ? "0 28px 80px rgba(0, 0, 0, 0.72)"
                : "0 24px 70px rgba(15, 23, 42, 0.18)",
            overflow: "hidden",
          },
        },
      }}
    >
      {/* Top Borderless Raycast-style Search Bar */}
      <Stack
        direction="row"
        alignItems="center"
        spacing={1.25}
        sx={{ px: 2.25, py: 1.6, borderBottom: "1px solid", borderColor: "divider" }}
      >
        <SearchRoundedIcon sx={{ fontSize: 21, color: "primary.main", flexShrink: 0 }} />
        <InputBase
          inputRef={inputRef}
          autoFocus
          fullWidth
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
          }}
          placeholder={
            isZh
              ? "跨会话检索消息/思考/工具，或跳转会话与执行工作台动作…"
              : "Search messages, traces & subagents across sessions, or run action…"
          }
          sx={{
            fontSize: 15,
            fontWeight: 500,
            "& input::placeholder": {
              opacity: 0.65,
              fontWeight: 400,
            },
          }}
        />
        {searchingContent && (
          <CircularProgress size={14} thickness={5} sx={{ flexShrink: 0 }} />
        )}
        {query && (
          <IconButton
            size="small"
            onClick={() => {
              setQuery("");
              setActiveIndex(0);
              inputRef.current?.focus();
            }}
            sx={{ p: 0.4 }}
          >
            <CloseRoundedIcon sx={{ fontSize: 16 }} />
          </IconButton>
        )}
        <Keycap>ESC</Keycap>
      </Stack>

      {/* Categorized Results List */}
      <Box
        ref={listRef}
        sx={{
          maxHeight: "min(440px, 56vh)",
          overflowY: "auto",
          py: 1,
          px: 1,
        }}
      >
        {groupedSections.length === 0 ? (
          <Box sx={{ py: 6, px: 3, textAlign: "center" }}>
            {searchingContent ? (
              <Stack spacing={1.25} alignItems="center">
                <CircularProgress size={20} />
                <Typography variant="body2" color="text.secondary" fontWeight={500}>
                  {isZh ? "正在跨所有会话检索全文内容…" : "Searching across all session transcripts…"}
                </Typography>
              </Stack>
            ) : (
              <>
                <Typography variant="body2" color="text.secondary" fontWeight={500}>
                  {isZh
                    ? `未找到与「${query}」匹配的会话、内容或动作`
                    : `No sessions, messages, or commands matching "${query}"`}
                </Typography>
                <Typography
                  variant="caption"
                  color="text.disabled"
                  sx={{ mt: 0.5, display: "block" }}
                >
                  {isZh
                    ? "试试输入对话关键词、工具名、仓库目录名或动作指令"
                    : "Try searching by message keyword, tool name, workspace folder, or command"}
                </Typography>
              </>
            )}
          </Box>
        ) : (
          <Stack spacing={1}>
            {groupedSections.map((section, sIdx) => (
              <Box key={section.key}>
                {sIdx > 0 && <Divider sx={{ mb: 1, mx: 1, opacity: 0.6 }} />}
                <Typography
                  variant="caption"
                  fontWeight={700}
                  color="text.secondary"
                  sx={{
                    display: "block",
                    px: 1.25,
                    pb: 0.45,
                    fontSize: 11,
                    letterSpacing: "0.03em",
                    textTransform: "uppercase",
                  }}
                >
                  {section.label}
                </Typography>

                <Stack spacing={0.25}>
                  {section.items.map(({ item, flatIdx }) => {
                    const selected = flatIdx === effectiveActiveIndex;
                    return (
                      <Stack
                        key={item.id}
                        data-palette-idx={flatIdx}
                        data-cmd-idx={flatIdx}
                        direction="row"
                        alignItems="center"
                        spacing={1.35}
                        onMouseEnter={() => selectIndexManually(flatIdx)}
                        onClick={() => executeItem(item)}
                        sx={{
                          px: 1.35,
                          py: 0.9,
                          borderRadius: "11px",
                          cursor: "pointer",
                          userSelect: "none",
                          bgcolor: selected
                            ? (t) =>
                                t.palette.mode === "dark"
                                  ? "rgba(138, 180, 248, 0.14)"
                                  : "rgba(26, 115, 232, 0.08)"
                            : "transparent",
                          transition: "background-color 90ms ease",
                        }}
                      >
                        <Box
                          sx={{
                            width: 28,
                            height: 28,
                            borderRadius: "8px",
                            display: "grid",
                            placeItems: "center",
                            flexShrink: 0,
                            color: selected ? "primary.main" : "text.secondary",
                            bgcolor: (t) =>
                              t.palette.mode === "dark"
                                ? "rgba(255,255,255,0.045)"
                                : "rgba(15,23,42,0.04)",
                          }}
                        >
                          {item.icon}
                        </Box>

                        <Box sx={{ flex: 1, minWidth: 0 }}>
                          {item.titleNode ? (
                            <Box
                              sx={{
                                fontWeight: selected ? 600 : 500,
                                color: selected ? "primary.main" : "text.primary",
                                minWidth: 0,
                              }}
                            >
                              {item.titleNode}
                            </Box>
                          ) : (
                            <Typography
                              variant="body2"
                              fontWeight={selected ? 600 : 500}
                              fontSize={13.5}
                              noWrap
                              color={selected ? "primary.main" : "text.primary"}
                            >
                              {item.title}
                            </Typography>
                          )}
                          {item.subtitleNode ? (
                            item.subtitleNode
                          ) : item.subtitle ? (
                            <Typography
                              variant="caption"
                              color="text.secondary"
                              noWrap
                              sx={{ display: "block", fontSize: 11.5, lineHeight: 1.35 }}
                            >
                              {item.subtitle}
                            </Typography>
                          ) : null}
                        </Box>

                        {item.badge && <Box sx={{ flexShrink: 0 }}>{item.badge}</Box>}

                        {item.shortcut && (
                          <Box sx={{ flexShrink: 0 }}>
                            <Keycap>{item.shortcut}</Keycap>
                          </Box>
                        )}

                        {selected && (
                          <KeyboardReturnRoundedIcon
                            sx={{ fontSize: 15, color: "primary.main", opacity: 0.8, flexShrink: 0 }}
                          />
                        )}
                      </Stack>
                    );
                  })}
                </Stack>
              </Box>
            ))}
          </Stack>
        )}
      </Box>

      {/* Bottom Keyboard Shortcut Hint Bar */}
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        sx={{
          px: 2.25,
          py: 1,
          borderTop: "1px solid",
          borderColor: "divider",
          bgcolor: (t) =>
            t.palette.mode === "dark" ? "rgba(255,255,255,0.02)" : "rgba(248,250,253,0.9)",
        }}
      >
        <Stack direction="row" spacing={1.75} alignItems="center">
          <Stack direction="row" spacing={0.5} alignItems="center">
            <Keycap>↑↓</Keycap>
            <Typography variant="caption" color="text.secondary" fontSize={11.5}>
              {isZh ? "选择" : "Select"}
            </Typography>
          </Stack>
          <Stack direction="row" spacing={0.5} alignItems="center">
            <Keycap>Enter</Keycap>
            <Typography variant="caption" color="text.secondary" fontSize={11.5}>
              {isZh ? "执行" : "Run"}
            </Typography>
          </Stack>
          <Stack direction="row" spacing={0.5} alignItems="center">
            <Keycap>Esc</Keycap>
            <Typography variant="caption" color="text.secondary" fontSize={11.5}>
              {isZh ? "关闭" : "Close"}
            </Typography>
          </Stack>
        </Stack>

        <Typography variant="caption" color="text.disabled" fontSize={11}>
          {isZh
            ? `共 ${visualItems.length} 项可用指令`
            : `${visualItems.length} commands`}
        </Typography>
      </Stack>
    </Dialog>
  );
});
