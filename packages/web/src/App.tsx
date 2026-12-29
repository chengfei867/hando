import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BrowserStageState,
  HandoffPacket,
  HarnessDetectionResult,
  HarnessId,
  HarnessLaunchPlan,
  HarnessTransport,
  TaskWorkspace,
  UnifiedEvent,
} from "@hando/protocol";
import { COPY, type Locale } from "./i18n.js";
import {
  BatonIcon,
  BranchIcon,
  BrowserIcon,
  CopyIcon,
  DiffIcon,
  EyeIcon,
  HandIcon,
  HelpIcon,
  MoonIcon,
  PlusIcon,
  RefreshIcon,
  SunIcon,
  TerminalIcon,
} from "./icons.js";

type Theme = "dark" | "light";
type CenterMode = "timeline" | "handoff";
type StagePanel = "browser" | "diff" | "launch" | "preview";
type ComposerMode = "prompt" | "decision" | "deadEnd";

interface GitSnapshot {
  repoPath: string;
  branch?: string;
  headCommit?: string;
  changedFiles: string[];
  diffStat?: string;
  diffPreview?: string;
}

interface ToastItem {
  id: number;
  message: string;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function App() {
  const [locale, setLocale] = useState<Locale>("zh");
  const [theme, setTheme] = useState<Theme>("dark");
  const t = COPY[locale];

  const [harnesses, setHarnesses] = useState<HarnessDetectionResult[]>([]);
  const [tasks, setTasks] = useState<TaskWorkspace[]>([]);
  const [eventsByTask, setEventsByTask] = useState<Record<string, UnifiedEvent[]>>({});
  const [selectedTaskId, setSelectedTaskId] = useState<string>("");
  const [browser, setBrowser] = useState<BrowserStageState | null>(null);
  const [gitSnapshot, setGitSnapshot] = useState<GitSnapshot | null>(null);
  const [daemonError, setDaemonError] = useState<string | null>(null);
  const [loadingHarnesses, setLoadingHarnesses] = useState(false);

  const [centerMode, setCenterMode] = useState<CenterMode>("timeline");
  const [stagePanel, setStagePanel] = useState<StagePanel>("browser");
  const [showGuide, setShowGuide] = useState(false);

  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [composerMode, setComposerMode] = useState<ComposerMode>("prompt");
  const [composerText, setComposerText] = useState("");

  const [decisionsByTask, setDecisionsByTask] = useState<Record<string, string[]>>({
    task_welcome: [
      "采用本地 Daemon + Web 架构，页面刷新不中断运行中的 Agent",
      "所有 Harness 共享同一个托管 Chromium 实例，交接不丢登录态",
    ],
  });
  const [deadEndsByTask, setDeadEndsByTask] = useState<Record<string, string[]>>({
    task_welcome: ["避免直接把原始完整聊天记录无压缩塞给下一棒 Agent"],
  });

  const [targetHarness, setTargetHarness] = useState<HarnessId>("codex");
  const [handoffNote, setHandoffNote] = useState("");
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffResult, setHandoffResult] = useState<{
    packet: HandoffPacket;
    markdown: string;
  } | null>(null);

  const [browserUrlDraft, setBrowserUrlDraft] = useState("http://127.0.0.1:4311");
  const [previewUrlDraft, setPreviewUrlDraft] = useState("http://127.0.0.1:4311");
  const [activePreviewUrl, setActivePreviewUrl] = useState("");

  const [launchHarnessId, setLaunchHarnessId] = useState<HarnessId>("codex");
  const [launchTransport, setLaunchTransport] = useState<HarnessTransport>("stream-json");
  const [launchPrompt, setLaunchPrompt] = useState("检查当前仓库改动并补齐单元测试");
  const [launchPlan, setLaunchPlan] = useState<HarnessLaunchPlan | null>(null);

  const [leftWidth, setLeftWidth] = useState(296);
  const [rightWidth, setRightWidth] = useState(430);
  const dragStateRef = useRef<{ side: "left" | "right"; startX: number; startW: number } | null>(
    null,
  );

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(1);
  const localeRef = useRef<Locale>(locale);
  localeRef.current = locale;

  const pushToast = useCallback((message: string) => {
    const id = toastIdRef.current++;
    setToasts((prev) => [...prev.slice(-2), { id, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 2600);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }, [locale]);

  const selectedTask = useMemo(
    () => tasks.find((item) => item.id === selectedTaskId) ?? tasks[0] ?? null,
    [tasks, selectedTaskId],
  );

  const currentEvents = useMemo(
    () => (selectedTask ? (eventsByTask[selectedTask.id] ?? []) : []),
    [eventsByTask, selectedTask],
  );

  const currentDecisions = useMemo(
    () => (selectedTask ? (decisionsByTask[selectedTask.id] ?? []) : []),
    [decisionsByTask, selectedTask],
  );

  const currentDeadEnds = useMemo(
    () => (selectedTask ? (deadEndsByTask[selectedTask.id] ?? []) : []),
    [deadEndsByTask, selectedTask],
  );

  const harnessNameMap = useMemo(() => {
    const map = new Map<HarnessId, string>();
    for (const h of harnesses) {
      map.set(h.id, h.descriptor.displayName);
    }
    return map;
  }, [harnesses]);

  const getHarnessLabel = useCallback(
    (id: HarnessId) => harnessNameMap.get(id) ?? id,
    [harnessNameMap],
  );

  const loadGitSnapshot = useCallback(async (repoPath?: string) => {
    try {
      const qs = repoPath ? `?path=${encodeURIComponent(repoPath)}` : "";
      const res = await fetch(`/api/workspace/git${qs}`);
      if (res.ok) {
        const data = (await res.json()) as { git: GitSnapshot };
        setGitSnapshot(data.git);
      }
    } catch {
      // handled by daemon connectivity banner
    }
  }, []);

  const loadInitialState = useCallback(
    async (refreshHarnesses = false) => {
      setLoadingHarnesses(true);
      try {
        const [hRes, tRes, bRes] = await Promise.all([
          fetch(`/api/harnesses${refreshHarnesses ? "?refresh=1" : ""}`),
          fetch("/api/tasks"),
          fetch("/api/stage/browser"),
        ]);
        if (!hRes.ok || !tRes.ok || !bRes.ok) {
          throw new Error("HTTP Error");
        }
        const hData = (await hRes.json()) as { harnesses: HarnessDetectionResult[] };
        const tData = (await tRes.json()) as {
          tasks: TaskWorkspace[];
          eventsByTask?: Record<string, UnifiedEvent[]>;
        };
        const bData = (await bRes.json()) as { browser: BrowserStageState };

        setHarnesses(hData.harnesses);
        setTasks(tData.tasks);
        setEventsByTask(tData.eventsByTask ?? {});
        setSelectedTaskId((prev) => prev || tData.tasks[0]?.id || "");
        setBrowser(bData.browser);
        if (bData.browser.currentUrl) {
          setBrowserUrlDraft(bData.browser.currentUrl);
        }
        setDaemonError(null);
        await loadGitSnapshot(tData.tasks[0]?.repoPath);

        if (refreshHarnesses) {
          const installedCount = hData.harnesses.filter((h) => h.installed).length;
          pushToast(COPY[localeRef.current].harnessRefreshedToast(installedCount));
        }
      } catch (err) {
        setDaemonError(err instanceof Error ? err.message : "Daemon unreachable");
      } finally {
        setLoadingHarnesses(false);
      }
    },
    [loadGitSnapshot, pushToast],
  );

  useEffect(() => {
    void loadInitialState();
  }, [loadInitialState]);

  useEffect(() => {
    if (selectedTask?.repoPath) {
      void loadGitSnapshot(selectedTask.repoPath);
    }
  }, [selectedTask?.repoPath, loadGitSnapshot]);

  useEffect(() => {
    let active = true;
    async function fetchPlan() {
      try {
        const res = await fetch("/api/harnesses/launch-plan", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            harnessId: launchHarnessId,
            transport: launchTransport,
            prompt: launchPrompt,
            cwd: selectedTask?.repoPath,
          }),
        });
        if (res.ok && active) {
          const data = (await res.json()) as { plan: HarnessLaunchPlan };
          setLaunchPlan(data.plan);
        }
      } catch {
        // ignore when daemon offline
      }
    }
    void fetchPlan();
    return () => {
      active = false;
    };
  }, [launchHarnessId, launchTransport, launchPrompt, selectedTask?.repoPath]);

  useEffect(() => {
    function onPointerMove(e: PointerEvent) {
      const drag = dragStateRef.current;
      if (!drag) return;
      const delta = e.clientX - drag.startX;
      if (drag.side === "left") {
        setLeftWidth(Math.min(400, Math.max(240, drag.startW + delta)));
      } else {
        setRightWidth(Math.min(620, Math.max(320, drag.startW - delta)));
      }
    }
    function onPointerUp() {
      if (dragStateRef.current) {
        dragStateRef.current = null;
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      }
    }
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, []);

  function startResize(side: "left" | "right", e: React.PointerEvent) {
    dragStateRef.current = {
      side,
      startX: e.clientX,
      startW: side === "left" ? leftWidth : rightWidth,
    };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }

  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault();
    const title = newTaskTitle.trim();
    if (!title) return;
    const res = await fetch("/api/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title,
        activeHarnessId: targetHarness,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { task: TaskWorkspace; events: UnifiedEvent[] };
      setTasks((prev) => [data.task, ...prev]);
      setEventsByTask((prev) => ({ ...prev, [data.task.id]: data.events }));
      setSelectedTaskId(data.task.id);
      setNewTaskTitle("");
      pushToast(t.taskCreatedToast(data.task.title));
    }
  }

  async function handleComposerSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTask || !composerText.trim()) return;
    const content = composerText.trim();

    if (composerMode === "decision") {
      setDecisionsByTask((prev) => ({
        ...prev,
        [selectedTask.id]: [...(prev[selectedTask.id] ?? []), content],
      }));
      setComposerText("");
      pushToast(t.decisionAddedToast);
      return;
    }

    if (composerMode === "deadEnd") {
      setDeadEndsByTask((prev) => ({
        ...prev,
        [selectedTask.id]: [...(prev[selectedTask.id] ?? []), content],
      }));
      setComposerText("");
      pushToast(t.deadEndAddedToast);
      return;
    }

    const res = await fetch("/api/events", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        taskId: selectedTask.id,
        harnessId: selectedTask.activeHarnessId,
        content,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { event: UnifiedEvent };
      setEventsByTask((prev) => ({
        ...prev,
        [selectedTask.id]: [...(prev[selectedTask.id] ?? []), data.event],
      }));
      setComposerText("");
    }
  }

  async function handleGenerateHandoff() {
    if (!selectedTask) return;
    setHandoffBusy(true);
    const fromId = selectedTask.activeHarnessId;
    try {
      const res = await fetch("/api/handoff/preview", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          taskId: selectedTask.id,
          fromHarnessId: fromId,
          toHarnessId: targetHarness,
          goal: selectedTask.title,
          decisions: currentDecisions,
          deadEnds: currentDeadEnds,
          handoffNote: handoffNote.trim() || undefined,
          locale,
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          packet: HandoffPacket;
          markdown: string;
          event?: UnifiedEvent;
        };
        setHandoffResult({ packet: data.packet, markdown: data.markdown });
        setTasks((prev) =>
          prev.map((task) =>
            task.id === selectedTask.id ? { ...task, activeHarnessId: targetHarness } : task,
          ),
        );
        if (data.event) {
          setEventsByTask((prev) => ({
            ...prev,
            [selectedTask.id]: [...(prev[selectedTask.id] ?? []), data.event!],
          }));
        }
        setBrowser((prev) => (prev ? { ...prev, attachedHarnessId: targetHarness } : prev));
        pushToast(t.handoffDoneToast(getHarnessLabel(fromId), getHarnessLabel(targetHarness)));
      }
    } finally {
      setHandoffBusy(false);
    }
  }

  async function handleToggleTakeover() {
    if (!browser) return;
    const nextMode = browser.takeoverMode === "agent" ? "human" : "agent";
    const res = await fetch("/api/stage/browser/mode", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ takeoverMode: nextMode }),
    });
    if (res.ok) {
      const data = (await res.json()) as { browser: BrowserStageState };
      setBrowser(data.browser);
      pushToast(nextMode === "human" ? t.takeoverHumanToast : t.takeoverAgentToast);
    }
  }

  async function handleBrowserUrlSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!browserUrlDraft.trim()) return;
    const res = await fetch("/api/stage/browser/mode", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ currentUrl: browserUrlDraft.trim() }),
    });
    if (res.ok) {
      const data = (await res.json()) as { browser: BrowserStageState };
      setBrowser(data.browser);
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      pushToast(t.copiedToast);
    } catch {
      pushToast(t.copiedToast);
    }
  }

  const installedCount = harnesses.filter((h) => h.installed).length;
  const selectedLaunchDescriptor = harnesses.find((h) => h.id === launchHarnessId)?.descriptor;
  const launchCommandString = launchPlan
    ? [launchPlan.command, ...launchPlan.args.map((a) => (a.includes(" ") ? `"${a}"` : a))].join(
        " ",
      )
    : "";

  return (
    <div className="atelier-shell">
      <div className="ambient-glow" aria-hidden="true" />

      <header className="topbar">
        <div className="brand-group">
          <div className="brand-mark" aria-hidden="true">
            <span className="baton-core" />
          </div>
          <div className="brand-text">
            <span className="brand-word">hando</span>
            <span className="brand-divider">/</span>
            <span className="brand-sub">{t.subtitle}</span>
          </div>
        </div>

        <div className="topbar-actions">
          <div className={daemonError ? "status-chip chip-warn" : "status-chip chip-ok"}>
            <span className="pulse-dot" />
            <span>{daemonError ? t.daemonOffline : `${t.daemonOnline} · :4310`}</span>
          </div>

          <div className="status-chip">
            <span>{t.harnessesDetected(installedCount, harnesses.length)}</span>
          </div>

          <button className="icon-pill" onClick={() => setShowGuide(true)}>
            <HelpIcon className="ico" />
            <span>{t.guideBtn}</span>
          </button>

          <button
            className="icon-pill"
            onClick={() => setLocale((prev) => (prev === "zh" ? "en" : "zh"))}
            title="切换语言 / Switch Language"
          >
            <span className={locale === "zh" ? "lang-active" : "lang-muted"}>中</span>
            <span className="lang-sep">/</span>
            <span className={locale === "en" ? "lang-active" : "lang-muted"}>EN</span>
          </button>

          <button
            className="icon-btn"
            onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
            title={theme === "dark" ? t.themeLight : t.themeDark}
            aria-label="Toggle theme"
          >
            {theme === "dark" ? <SunIcon className="ico" /> : <MoonIcon className="ico" />}
          </button>
        </div>
      </header>

      <main
        className="studio-grid"
        style={{
          gridTemplateColumns: `${leftWidth}px 6px minmax(400px, 1fr) 6px ${rightWidth}px`,
        }}
      >
        <aside className="rail-pane">
          <section className="rail-section">
            <div className="section-label-row">
              <h2>{t.tasksHeading}</h2>
              <span className="count-badge">{tasks.length}</span>
            </div>

            <form className="inline-creator" onSubmit={handleCreateTask}>
              <input
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder={t.newTaskPlaceholder}
              />
              <button type="submit" className="subtle-btn" title={t.addTaskBtn}>
                <PlusIcon className="ico" />
              </button>
            </form>

            <ul className="task-stack">
              {tasks.map((task) => {
                const active = task.id === selectedTask?.id;
                return (
                  <li
                    key={task.id}
                    className={active ? "task-card active" : "task-card"}
                    onClick={() => setSelectedTaskId(task.id)}
                  >
                    <div className="task-card-title">{task.title}</div>
                    <div className="task-card-foot">
                      <span className="harness-pill">{getHarnessLabel(task.activeHarnessId)}</span>
                      <span className="branch-pill">
                        <BranchIcon className="ico-xs" />
                        {task.branch ?? "main"}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="rail-section">
            <div className="section-label-row">
              <h2>{t.harnessesHeading}</h2>
              <button
                className="text-action"
                onClick={() => void loadInitialState(true)}
                disabled={loadingHarnesses}
              >
                <RefreshIcon className={loadingHarnesses ? "ico-xs spin" : "ico-xs"} />
                <span>{loadingHarnesses ? t.scanning : t.refresh}</span>
              </button>
            </div>

            <ul className="harness-stack">
              {harnesses.map((item) => (
                <li
                  key={item.id}
                  className={item.installed ? "harness-card installed" : "harness-card"}
                  onClick={() => {
                    setTargetHarness(item.id);
                    setLaunchHarnessId(item.id);
                    if (item.descriptor.supportedTransports[0]) {
                      setLaunchTransport(item.descriptor.supportedTransports[0]);
                    }
                  }}
                >
                  <div className="harness-head">
                    <div className="harness-name">
                      <span className={item.installed ? "status-led on" : "status-led off"} />
                      <strong>{item.descriptor.displayName}</strong>
                    </div>
                    <span className={item.installed ? "state-tag ready" : "state-tag"}>
                      {item.installed ? t.installed : t.notInstalled}
                    </span>
                  </div>
                  <div className="harness-path">
                    {item.installed ? (
                      <code>{item.binaryPath}</code>
                    ) : (
                      <span>{t.notInPath(item.descriptor.binaries.join(" / "))}</span>
                    )}
                  </div>
                  <div className="chip-row">
                    {item.descriptor.supportedTransports.map((tr) => (
                      <span
                        key={tr}
                        className={
                          item.detectedTransports.includes(tr) ? "proto-chip active" : "proto-chip"
                        }
                      >
                        {tr}
                      </span>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </aside>

        <div
          className="splitter"
          onPointerDown={(e) => startResize("left", e)}
          onDoubleClick={() => setLeftWidth(296)}
          title="拖动调整宽度（双击复位）"
        />

        <section className="center-pane">
          <div className="task-banner">
            <div className="task-banner-info">
              <h1>{selectedTask?.title ?? t.emptyTaskTitle}</h1>
              {selectedTask && (
                <div className="task-banner-meta">
                  <span className="meta-badge accent">
                    {t.activeHarnessLabel}：{getHarnessLabel(selectedTask.activeHarnessId)}
                  </span>
                  <span className="meta-mono">{selectedTask.repoPath}</span>
                </div>
              )}
            </div>

            <button
              className="baton-cta"
              onClick={() =>
                setCenterMode((prev) => (prev === "handoff" ? "timeline" : "handoff"))
              }
            >
              <BatonIcon className="ico" />
              <span>{centerMode === "handoff" ? t.tabTimeline : t.startHandoffBtn}</span>
            </button>
          </div>

          <div className="center-mode-bar">
            <button
              className={centerMode === "timeline" ? "seg-btn active" : "seg-btn"}
              onClick={() => setCenterMode("timeline")}
            >
              {t.tabTimeline}
            </button>
            <button
              className={centerMode === "handoff" ? "seg-btn active" : "seg-btn"}
              onClick={() => setCenterMode("handoff")}
            >
              {t.tabHandoff}
            </button>
          </div>

          {centerMode === "timeline" ? (
            <div className="timeline-shell">
              {(currentDecisions.length > 0 || currentDeadEnds.length > 0) && (
                <div className="context-strip">
                  {currentDecisions.length > 0 && (
                    <div className="context-group">
                      <span className="context-title ok">{t.decisionsLabel}</span>
                      <div className="context-pills">
                        {currentDecisions.map((item, idx) => (
                          <span key={`${idx}-${item}`} className="context-pill">
                            {item}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {currentDeadEnds.length > 0 && (
                    <div className="context-group">
                      <span className="context-title warn">{t.deadEndsLabel}</span>
                      <div className="context-pills">
                        {currentDeadEnds.map((item, idx) => (
                          <span key={`${idx}-${item}`} className="context-pill">
                            {item}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="event-stream">
                {currentEvents.map((evt) => {
                  if (evt.type === "handoff_created") {
                    return (
                      <article key={evt.id} className="event-card handoff-event">
                        <div className="event-meta">
                          <span className="event-badge accent">{t.eventHandoff}</span>
                          <span className="mono-time">{formatTime(evt.timestamp)}</span>
                        </div>
                        <div className="baton-route-inline">
                          <span className="route-node">{getHarnessLabel(evt.fromHarnessId)}</span>
                          <span className="route-arrow">
                            <BatonIcon className="ico" />
                          </span>
                          <span className="route-node target">
                            {getHarnessLabel(evt.toHarnessId)}
                          </span>
                          <code className="packet-id">{evt.packetId}</code>
                        </div>
                      </article>
                    );
                  }

                  if (evt.type === "user_message") {
                    return (
                      <article key={evt.id} className="event-card user-event">
                        <div className="event-meta">
                          <span className="event-badge">{t.eventUser}</span>
                          <span className="mono-time">
                            {getHarnessLabel(evt.harnessId)} · {formatTime(evt.timestamp)}
                          </span>
                        </div>
                        <p className="event-body">{evt.content}</p>
                      </article>
                    );
                  }

                  if (evt.type === "system_notice") {
                    return (
                      <article key={evt.id} className="event-card system-event">
                        <div className="event-meta">
                          <span className="event-badge muted">{t.eventSystem}</span>
                          <span className="mono-time">{formatTime(evt.timestamp)}</span>
                        </div>
                        <p className="event-body">{evt.message}</p>
                      </article>
                    );
                  }

                  return null;
                })}
              </div>

              <form className="composer-box" onSubmit={handleComposerSubmit}>
                <div className="composer-modes">
                  <button
                    type="button"
                    className={composerMode === "prompt" ? "mode-pill active" : "mode-pill"}
                    onClick={() => setComposerMode("prompt")}
                  >
                    {t.composerModePrompt}
                  </button>
                  <button
                    type="button"
                    className={composerMode === "decision" ? "mode-pill active ok" : "mode-pill"}
                    onClick={() => setComposerMode("decision")}
                  >
                    {t.composerModeDecision}
                  </button>
                  <button
                    type="button"
                    className={composerMode === "deadEnd" ? "mode-pill active warn" : "mode-pill"}
                    onClick={() => setComposerMode("deadEnd")}
                  >
                    {t.composerModeDeadEnd}
                  </button>
                </div>
                <div className="composer-input-row">
                  <input
                    value={composerText}
                    onChange={(e) => setComposerText(e.target.value)}
                    placeholder={
                      composerMode === "decision"
                        ? t.composerPlaceholderDecision
                        : composerMode === "deadEnd"
                          ? t.composerPlaceholderDeadEnd
                          : t.composerPlaceholderPrompt
                    }
                  />
                  <button type="submit" className="primary-btn">
                    {t.sendBtn}
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <div className="handoff-studio">
              <div className="handoff-hero">
                <div className="hero-eyebrow">HANDOFF / V0.1</div>
                <h2>{t.handoffHeroTitle}</h2>
                <p>{t.handoffHeroDesc}</p>

                <div className="relay-visualizer">
                  <div className="relay-box source">
                    <span className="relay-label">{t.fromLabel}</span>
                    <strong>
                      {selectedTask ? getHarnessLabel(selectedTask.activeHarnessId) : "-"}
                    </strong>
                  </div>
                  <div className="relay-track" aria-hidden="true">
                    <span className="relay-pulse" />
                    <BatonIcon className="ico" />
                  </div>
                  <div className="relay-box target">
                    <span className="relay-label">{t.toLabel}</span>
                    <strong>{getHarnessLabel(targetHarness)}</strong>
                  </div>
                </div>
              </div>

              <div className="target-selector-grid">
                {harnesses.map((h) => {
                  const isTarget = h.id === targetHarness;
                  return (
                    <button
                      key={h.id}
                      type="button"
                      className={isTarget ? "target-tile selected" : "target-tile"}
                      onClick={() => setTargetHarness(h.id)}
                    >
                      <div className="tile-top">
                        <span className={h.installed ? "status-led on" : "status-led off"} />
                        <strong>{h.descriptor.displayName}</strong>
                      </div>
                      <span className="tile-vendor">
                        {h.descriptor.vendor} · {h.installed ? t.installed : t.notInstalled}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="handoff-form-block">
                <label>
                  <span>{t.handoffNoteLabel}</span>
                  <textarea
                    rows={2}
                    value={handoffNote}
                    onChange={(e) => setHandoffNote(e.target.value)}
                    placeholder={t.handoffNotePlaceholder}
                  />
                </label>

                <div className="handoff-action-row">
                  <span className="meta-mono">
                    {t.decisionsLabel} {currentDecisions.length} · {t.deadEndsLabel}{" "}
                    {currentDeadEnds.length} · Git {gitSnapshot?.branch ?? "main"}
                  </span>
                  <button
                    className="baton-cta"
                    disabled={handoffBusy}
                    onClick={() => void handleGenerateHandoff()}
                  >
                    <BatonIcon className="ico" />
                    <span>{handoffBusy ? t.generating : t.generateHandoffBtn}</span>
                  </button>
                </div>
              </div>

              {handoffResult && (
                <div className="packet-sheet">
                  <div className="sheet-head">
                    <div>
                      <strong>{t.packetReady}</strong>
                      <div className="meta-mono">
                        {handoffResult.packet.id} ·{" "}
                        {getHarnessLabel(handoffResult.packet.source.harnessId)} →{" "}
                        {handoffResult.packet.target
                          ? getHarnessLabel(handoffResult.packet.target.harnessId)
                          : "-"}
                      </div>
                    </div>
                    <button
                      className="subtle-btn with-label"
                      onClick={() => void copyText(handoffResult.markdown)}
                    >
                      <CopyIcon className="ico-xs" />
                      <span>{t.copyMarkdown}</span>
                    </button>
                  </div>
                  <pre className="markdown-sheet">{handoffResult.markdown}</pre>
                </div>
              )}
            </div>
          )}
        </section>

        <div
          className="splitter"
          onPointerDown={(e) => startResize("right", e)}
          onDoubleClick={() => setRightWidth(430)}
          title="拖动调整宽度（双击复位）"
        />

        <section
          className={
            stagePanel === "browser" && browser?.takeoverMode === "human"
              ? "stage-pane human-active"
              : "stage-pane"
          }
        >
          <div className="stage-nav">
            <button
              className={stagePanel === "browser" ? "stage-tab active" : "stage-tab"}
              onClick={() => setStagePanel("browser")}
            >
              <BrowserIcon className="ico-xs" />
              <span>{t.stageBrowser}</span>
            </button>
            <button
              className={stagePanel === "diff" ? "stage-tab active" : "stage-tab"}
              onClick={() => {
                setStagePanel("diff");
                void loadGitSnapshot(selectedTask?.repoPath);
              }}
            >
              <DiffIcon className="ico-xs" />
              <span>{t.stageDiff}</span>
              {gitSnapshot && gitSnapshot.changedFiles.length > 0 && (
                <span className="mini-count">{gitSnapshot.changedFiles.length}</span>
              )}
            </button>
            <button
              className={stagePanel === "launch" ? "stage-tab active" : "stage-tab"}
              onClick={() => setStagePanel("launch")}
            >
              <TerminalIcon className="ico-xs" />
              <span>{t.stageLaunch}</span>
            </button>
            <button
              className={stagePanel === "preview" ? "stage-tab active" : "stage-tab"}
              onClick={() => setStagePanel("preview")}
            >
              <EyeIcon className="ico-xs" />
              <span>{t.stagePreview}</span>
            </button>
          </div>

          {stagePanel === "browser" && (
            <div className="stage-content">
              <form className="browser-chrome" onSubmit={handleBrowserUrlSubmit}>
                <div className="traffic-dots" aria-hidden="true">
                  <span />
                  <span />
                  <span />
                </div>
                <input
                  className="url-input"
                  value={browserUrlDraft}
                  onChange={(e) => setBrowserUrlDraft(e.target.value)}
                />
                <button
                  type="button"
                  className={
                    browser?.takeoverMode === "human" ? "takeover-btn human" : "takeover-btn"
                  }
                  onClick={() => void handleToggleTakeover()}
                >
                  <HandIcon className="ico-xs" />
                  <span>
                    {browser?.takeoverMode === "human" ? t.handBackBtn : t.takeOverBtn}
                  </span>
                </button>
              </form>

              <div
                className={
                  browser?.takeoverMode === "human" ? "browser-viewport human" : "browser-viewport"
                }
              >
                <div className="viewport-status-bar">
                  <span
                    className={
                      browser?.takeoverMode === "human" ? "control-pill human" : "control-pill"
                    }
                  >
                    <span className="pulse-dot" />
                    {browser?.takeoverMode === "human"
                      ? t.controlHuman
                      : t.controlAgent(
                          browser?.attachedHarnessId
                            ? getHarnessLabel(browser.attachedHarnessId)
                            : "-",
                        )}
                  </span>
                  <code className="meta-mono">{browser?.sessionId}</code>
                </div>

                {browser?.takeoverMode === "human" ? (
                  <div className="human-takeover-callout">
                    <h3>{t.humanBannerTitle}</h3>
                    <p>{t.humanBannerDesc}</p>
                  </div>
                ) : (
                  <div className="agent-stage-callout">
                    <div className="stage-emblem">CDP · MCP</div>
                    <p>{t.agentStageDesc}</p>
                  </div>
                )}

                <dl className="runtime-kv">
                  <div>
                    <dt>{t.cdpEndpointLabel}</dt>
                    <dd>
                      <code>{browser?.cdpEndpoint ?? "http://127.0.0.1:9222"}</code>
                    </dd>
                  </div>
                  <div>
                    <dt>{t.sharedMcpLabel}</dt>
                    <dd>
                      <code>hando-browser-mcp</code>
                    </dd>
                  </div>
                  <div>
                    <dt>{t.sessionPersistenceLabel}</dt>
                    <dd>{t.sessionPersistenceValue}</dd>
                  </div>
                </dl>
              </div>
            </div>
          )}

          {stagePanel === "diff" && (
            <div className="stage-content">
              <div className="stage-toolbar">
                <div className="chip-row">
                  <span className="branch-pill">
                    <BranchIcon className="ico-xs" />
                    {t.gitBranchLabel}：{gitSnapshot?.branch ?? "-"}
                  </span>
                  <span className="proto-chip">
                    {t.gitHeadLabel}：{gitSnapshot?.headCommit ?? "-"}
                  </span>
                </div>
                <button
                  className="text-action"
                  onClick={() => void loadGitSnapshot(selectedTask?.repoPath)}
                >
                  <RefreshIcon className="ico-xs" />
                  <span>{t.gitRefreshBtn}</span>
                </button>
              </div>

              <div className="stage-card">
                <h3>{t.gitChangedFilesLabel}</h3>
                {gitSnapshot && gitSnapshot.changedFiles.length > 0 ? (
                  <ul className="file-list">
                    {gitSnapshot.changedFiles.map((file) => (
                      <li key={file}>
                        <code>{file}</code>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="muted-copy">{t.gitCleanTree}</p>
                )}
              </div>

              {gitSnapshot?.diffStat && (
                <div className="stage-card">
                  <h3>{t.gitDiffPreviewLabel}</h3>
                  <pre className="code-block">{gitSnapshot.diffStat}</pre>
                </div>
              )}

              {gitSnapshot?.diffPreview && (
                <div className="stage-card">
                  <pre className="code-block diff-block">{gitSnapshot.diffPreview}</pre>
                </div>
              )}
            </div>
          )}

          {stagePanel === "launch" && (
            <div className="stage-content">
              <div className="stage-card">
                <div className="field-stack">
                  <label>
                    <span>{t.launchHarnessLabel}</span>
                    <select
                      value={launchHarnessId}
                      onChange={(e) => {
                        const nextId = e.target.value as HarnessId;
                        setLaunchHarnessId(nextId);
                        const desc = harnesses.find((h) => h.id === nextId)?.descriptor;
                        if (desc?.supportedTransports[0]) {
                          setLaunchTransport(desc.supportedTransports[0]);
                        }
                      }}
                    >
                      {harnesses.map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.descriptor.displayName} ({h.installed ? t.installed : t.notInstalled})
                        </option>
                      ))}
                    </select>
                  </label>

                  <label>
                    <span>{t.launchTransportLabel}</span>
                    <div className="chip-row">
                      {(selectedLaunchDescriptor?.supportedTransports ?? ["pty"]).map((tr) => (
                        <button
                          key={tr}
                          type="button"
                          className={
                            launchTransport === tr ? "mode-pill active" : "mode-pill"
                          }
                          onClick={() => setLaunchTransport(tr)}
                        >
                          {tr}
                        </button>
                      ))}
                    </div>
                  </label>

                  <label>
                    <span>{t.launchPromptLabel}</span>
                    <input
                      value={launchPrompt}
                      onChange={(e) => setLaunchPrompt(e.target.value)}
                      placeholder={t.launchPromptPlaceholder}
                    />
                  </label>
                </div>
              </div>

              {launchPlan && (
                <div className="stage-card">
                  <div className="section-label-row">
                    <h3>{launchPlan.transport.toUpperCase()}</h3>
                    <button
                      className="subtle-btn with-label"
                      onClick={() => void copyText(launchCommandString)}
                    >
                      <CopyIcon className="ico-xs" />
                      <span>{t.launchCopyBtn}</span>
                    </button>
                  </div>
                  <pre className="code-block">$ {launchCommandString}</pre>
                  <div className="meta-mono">cwd: {launchPlan.cwd}</div>
                </div>
              )}
            </div>
          )}

          {stagePanel === "preview" && (
            <div className="stage-content">
              <form
                className="browser-chrome"
                onSubmit={(e) => {
                  e.preventDefault();
                  setActivePreviewUrl(previewUrlDraft.trim());
                }}
              >
                <input
                  className="url-input"
                  value={previewUrlDraft}
                  onChange={(e) => setPreviewUrlDraft(e.target.value)}
                  placeholder={t.previewUrlPlaceholder}
                />
                <button type="submit" className="primary-btn compact">
                  {t.previewLoadBtn}
                </button>
              </form>

              {activePreviewUrl ? (
                <iframe
                  title="Local Preview"
                  src={activePreviewUrl}
                  className="preview-iframe"
                  sandbox="allow-same-origin allow-scripts allow-forms"
                />
              ) : (
                <div className="browser-viewport">
                  <p className="muted-copy">{t.previewHint}</p>
                </div>
              )}
            </div>
          )}
        </section>
      </main>

      {showGuide && (
        <div className="modal-backdrop" onClick={() => setShowGuide(false)}>
          <div className="guide-modal" onClick={(e) => e.stopPropagation()}>
            <div className="guide-head">
              <h2>{t.guideTitle}</h2>
              <button className="subtle-btn with-label" onClick={() => setShowGuide(false)}>
                {t.guideClose}
              </button>
            </div>
            <div className="guide-steps">
              {t.guideSteps.map((step) => (
                <div key={step.title} className="guide-step">
                  <h3>{step.title}</h3>
                  <p>{step.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="toast-rack" aria-live="polite">
        {toasts.map((item) => (
          <div key={item.id} className="toast-pill">
            {item.message}
          </div>
        ))}
      </div>
    </div>
  );
}
