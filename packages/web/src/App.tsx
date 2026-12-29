import { useEffect, useState } from "react";
import type {
  BrowserStageState,
  HandoffPacket,
  HarnessDetectionResult,
  HarnessId,
  StageTab,
  TaskWorkspace,
} from "@hando/protocol";

const STAGE_TABS: Array<{ id: StageTab; label: string }> = [
  { id: "browser", label: "Live Browser" },
  { id: "diff", label: "Git Diff" },
  { id: "preview", label: "Preview" },
  { id: "terminal", label: "Terminal" },
];

export function App() {
  const [harnesses, setHarnesses] = useState<HarnessDetectionResult[]>([]);
  const [tasks, setTasks] = useState<TaskWorkspace[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string>("");
  const [browser, setBrowser] = useState<BrowserStageState | null>(null);
  const [stageTab, setStageTab] = useState<StageTab>("browser");
  const [daemonError, setDaemonError] = useState<string | null>(null);

  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [targetHarness, setTargetHarness] = useState<HarnessId>("codex");
  const [handoffNote, setHandoffNote] = useState("");
  const [handoffResult, setHandoffResult] = useState<{
    packet: HandoffPacket;
    markdown: string;
  } | null>(null);
  const [loadingHarnesses, setLoadingHarnesses] = useState(false);

  const selectedTask = tasks.find((t) => t.id === selectedTaskId) ?? tasks[0] ?? null;

  async function loadInitialState(refreshHarnesses = false) {
    setLoadingHarnesses(true);
    try {
      const [hRes, tRes, bRes] = await Promise.all([
        fetch(`/api/harnesses${refreshHarnesses ? "?refresh=1" : ""}`),
        fetch("/api/tasks"),
        fetch("/api/stage/browser"),
      ]);
      if (!hRes.ok || !tRes.ok || !bRes.ok) {
        throw new Error("Daemon returned non-OK status");
      }
      const hData = (await hRes.json()) as { harnesses: HarnessDetectionResult[] };
      const tData = (await tRes.json()) as { tasks: TaskWorkspace[] };
      const bData = (await bRes.json()) as { browser: BrowserStageState };

      setHarnesses(hData.harnesses);
      setTasks(tData.tasks);
      setSelectedTaskId((prev) => prev || tData.tasks[0]?.id || "");
      setBrowser(bData.browser);
      setDaemonError(null);
    } catch (err) {
      setDaemonError(err instanceof Error ? err.message : "Unable to connect to local daemon");
    } finally {
      setLoadingHarnesses(false);
    }
  }

  useEffect(() => {
    void loadInitialState();
  }, []);

  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault();
    if (!newTaskTitle.trim()) return;
    const res = await fetch("/api/tasks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: newTaskTitle.trim(),
        activeHarnessId: targetHarness,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { task: TaskWorkspace };
      setTasks((prev) => [data.task, ...prev]);
      setSelectedTaskId(data.task.id);
      setNewTaskTitle("");
    }
  }

  async function handleGenerateHandoff() {
    if (!selectedTask) return;
    const res = await fetch("/api/handoff/preview", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        taskId: selectedTask.id,
        fromHarnessId: selectedTask.activeHarnessId,
        toHarnessId: targetHarness,
        goal: selectedTask.title,
        handoffNote: handoffNote.trim() || undefined,
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { packet: HandoffPacket; markdown: string };
      setHandoffResult(data);
      setTasks((prev) =>
        prev.map((task) =>
          task.id === selectedTask.id ? { ...task, activeHarnessId: targetHarness } : task,
        ),
      );
      setBrowser((prev) => (prev ? { ...prev, attachedHarnessId: targetHarness } : prev));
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
    }
  }

  return (
    <div className="workbench">
      <header className="topbar">
        <div className="brand">
          <span className="brand-dot" />
          <strong>hando</strong>
          <span className="muted">local agent workbench</span>
        </div>
        <div className="topbar-meta">
          {daemonError ? (
            <span className="pill pill-warn">Daemon offline: {daemonError}</span>
          ) : (
            <span className="pill pill-ok">Daemon 127.0.0.1:4310</span>
          )}
          <span className="pill">
            {harnesses.filter((h) => h.installed).length}/{harnesses.length} Harnesses detected
          </span>
        </div>
      </header>

      <main className="panes">
        <aside className="pane sidebar">
          <section className="panel-section">
            <div className="section-head">
              <h2>Tasks &amp; Worktrees</h2>
            </div>
            <form className="task-form" onSubmit={handleCreateTask}>
              <input
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="New task title..."
              />
              <button type="submit">Add</button>
            </form>
            <ul className="task-list">
              {tasks.map((task) => (
                <li
                  key={task.id}
                  className={task.id === selectedTask?.id ? "task-item active" : "task-item"}
                  onClick={() => setSelectedTaskId(task.id)}
                >
                  <div className="task-title">{task.title}</div>
                  <div className="task-meta">
                    <span className="tag">{task.activeHarnessId}</span>
                    <span className="muted">{task.branch ?? "main"}</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section className="panel-section">
            <div className="section-head">
              <h2>Local Harnesses</h2>
              <button
                className="ghost-btn"
                onClick={() => void loadInitialState(true)}
                disabled={loadingHarnesses}
              >
                {loadingHarnesses ? "Scanning..." : "Refresh"}
              </button>
            </div>
            <ul className="harness-list">
              {harnesses.map((item) => (
                <li key={item.id} className="harness-item">
                  <div className="harness-row">
                    <span className={item.installed ? "dot dot-on" : "dot dot-off"} />
                    <strong>{item.descriptor.displayName}</strong>
                    <span className="muted">{item.descriptor.vendor}</span>
                  </div>
                  <div className="harness-sub">
                    {item.installed ? (
                      <code>{item.binaryPath}</code>
                    ) : (
                      <span className="muted">
                        Not in PATH ({item.descriptor.binaries.join(" / ")})
                      </span>
                    )}
                  </div>
                  <div className="transport-row">
                    {item.descriptor.supportedTransports.map((t) => (
                      <span key={t} className="mini-tag">
                        {t}
                      </span>
                    ))}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </aside>

        <section className="pane center-pane">
          <div className="pane-header">
            <div>
              <h1>{selectedTask?.title ?? "No Task Selected"}</h1>
              <div className="muted mono-small">
                Active harness: <strong>{selectedTask?.activeHarnessId ?? "-"}</strong> ·{" "}
                {selectedTask?.repoPath}
              </div>
            </div>
          </div>

          <div className="handoff-card">
            <div className="section-head">
              <h2>Cross-Agent Handoff (handoff/v0.1)</h2>
              <span className="mini-tag">Shared Worktree + Live Browser</span>
            </div>
            <p className="muted">
              Package current task decisions, live git diff snapshot, and shared browser handles to
              hand off cleanly to another harness.
            </p>
            <div className="handoff-controls">
              <label>
                Target Harness
                <select
                  value={targetHarness}
                  onChange={(e) => setTargetHarness(e.target.value as HarnessId)}
                >
                  {harnesses.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.descriptor.displayName} {h.installed ? "(installed)" : "(not detected)"}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grow">
                Handoff Instruction
                <input
                  value={handoffNote}
                  onChange={(e) => setHandoffNote(e.target.value)}
                  placeholder="e.g. Architecture is done — take over unit tests and edge cases"
                />
              </label>
              <button className="primary-btn" onClick={() => void handleGenerateHandoff()}>
                Handoff Now
              </button>
            </div>

            {handoffResult && (
              <div className="packet-preview">
                <div className="section-head">
                  <span className="mono-small">
                    Packet {handoffResult.packet.id} ({handoffResult.packet.source.harnessId} →{" "}
                    {handoffResult.packet.target?.harnessId})
                  </span>
                  <button
                    className="ghost-btn"
                    onClick={() => void navigator.clipboard?.writeText(handoffResult.markdown)}
                  >
                    Copy Markdown
                  </button>
                </div>
                <pre>{handoffResult.markdown}</pre>
              </div>
            )}
          </div>
        </section>

        <section className="pane stage-pane">
          <div className="stage-tabs">
            {STAGE_TABS.map((tab) => (
              <button
                key={tab.id}
                className={stageTab === tab.id ? "tab-btn active" : "tab-btn"}
                onClick={() => setStageTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {stageTab === "browser" ? (
            <div className="stage-body">
              <div className="browser-toolbar">
                <code className="url-box">{browser?.currentUrl ?? "about:blank"}</code>
                <button
                  className={browser?.takeoverMode === "human" ? "warn-btn" : "primary-btn"}
                  onClick={() => void handleToggleTakeover()}
                >
                  {browser?.takeoverMode === "human" ? "Hand Back to Agent" : "Take Over Browser"}
                </button>
              </div>
              <div className="browser-canvas">
                <div className="stage-badge">
                  Control:{" "}
                  <strong>
                    {browser?.takeoverMode === "human"
                      ? "HUMAN TAKEOVER"
                      : `AGENT (${browser?.attachedHarnessId ?? "idle"})`}
                  </strong>
                </div>
                <p className="muted">
                  Managed Chromium CDP stage (<code>{browser?.cdpEndpoint}</code>). All attached
                  harnesses share this authenticated browser session via Hando Browser MCP; click{" "}
                  <strong>Take Over Browser</strong> anytime to handle login, MFA, or visual
                  debugging without breaking agent flow.
                </p>
              </div>
            </div>
          ) : (
            <div className="stage-body">
              <div className="browser-canvas">
                <p className="muted">
                  <code>{stageTab}</code> stage panel scaffolded — ready for live streaming in M1–M3.
                </p>
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
