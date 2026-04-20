"use client";

import { PanelLeft } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Toaster, toast } from "sonner";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

type Msg = {
  role: "user" | "assistant";
  content: string;
};

type ChatSession = {
  id: string;
  presenceId: string;
  threadId: string;
  title: string;
  createdAt: number;
  messages: Msg[];
};

type WarmupState = {
  status: "idle" | "running" | "ready" | "failed";
  startedAt: number | null;
  completedAt: number | null;
  retries: number;
  lastError: string;
};

const RUN_ID = process.env.NEXT_PUBLIC_RUN_ID || "default";
const STORAGE_KEY = `mneumaChat.sessions.v1.${RUN_ID}`;
const IS_PROD = process.env.NODE_ENV === "production";

function makeId() {
  return "sess_" + Math.random().toString(16).slice(2) + "_" + Date.now().toString(16);
}

function clamp01(n: number) {
  return Math.max(0, Math.min(1, n));
}

function escapeMarkdown(s: string) {
  return s.replace(/\\/g, "\\\\").replace(/([*_`~])/g, "\\$1");
}

function toTranscriptMarkdown(session: ChatSession, assistantName: string) {
  const lines: string[] = [];
  lines.push(`# ${session.title || "Chat"} Transcript`);
  lines.push("");
  lines.push(`Session ID: ${session.id}`);
  lines.push(`Created: ${new Date(session.createdAt).toLocaleString()}`);
  lines.push("");

  for (const m of session.messages) {
    lines.push(`${m.role === "user" ? "Me" : assistantName}:`);
    lines.push(escapeMarkdown(m.content));
    lines.push("");
  }

  return lines.join("\n").trim() + "\n";
}

function isAbortError(err: unknown) {
  return err instanceof DOMException && err.name === "AbortError";
}

function Bar({ label, value }: { label: string; value: number }) {
  const v = clamp01(value);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[10px] text-neutral-400">
        <span className="truncate">{label}</span>
        <span className="text-neutral-500">{v.toFixed(2)}</span>
      </div>
      <div className="h-2 w-full rounded bg-neutral-800">
        <div className="h-2 rounded bg-neutral-300" style={{ width: `${v * 100}%` }} />
      </div>
    </div>
  );
}

function DebugCards({ state }: { state: unknown }) {
  const s = state as Record<string, unknown> | null;
  const get = (obj: unknown, path: string[]): unknown => {
    let cur: unknown = obj;
    for (const key of path) {
      if (!cur || typeof cur !== "object") return undefined;
      cur = (cur as Record<string, unknown>)[key];
    }
    return cur;
  };
  const moodMode =
    (get(s, ["mood", "current_mode"]) as string | undefined) ||
    (get(s, ["mood", "mood_state", "mode"]) as string | undefined) ||
    (get(s, ["inner", "mood_state", "mode"]) as string | undefined);

  const lens =
    (get(s, ["lens", "current_lens"]) as Record<string, unknown> | undefined) ||
    (get(s, ["inner", "current_lens"]) as Record<string, unknown> | undefined) ||
    (get(s, ["inner", "lens_parameters"]) as Record<string, unknown> | undefined) ||
    (get(s, ["inner", "lens_snapshot"]) as Record<string, unknown> | undefined);

  const recallItems =
    (get(s, ["recall", "items"]) as unknown[] | undefined) ||
    (get(s, ["recall", "results"]) as unknown[] | undefined) ||
    (get(s, ["recall", "matches"]) as unknown[] | undefined);

  return (
    <div className="mt-3 space-y-3">
      <div className="rounded-lg border border-neutral-800 bg-neutral-950/30 p-2">
        <div className="text-[10px] font-semibold text-neutral-300">Mood</div>
        <div className="mt-1 text-xs text-neutral-100">{moodMode || "(unknown)"}</div>
      </div>

      <div className="rounded-lg border border-neutral-800 bg-neutral-950/30 p-2">
        <div className="text-[10px] font-semibold text-neutral-300">Lens</div>
        {lens ? (
          <div className="mt-2 space-y-2">
            {Object.entries(lens)
              .filter(([, v]) => typeof v === "number")
              .slice(0, 12)
              .map(([k, v]) => (
                <Bar key={k} label={k} value={Number(v)} />
              ))}
          </div>
        ) : (
          <div className="mt-1 text-[10px] text-neutral-500">(no lens data)</div>
        )}
      </div>

      <div className="rounded-lg border border-neutral-800 bg-neutral-950/30 p-2">
        <div className="text-[10px] font-semibold text-neutral-300">Top recall (what memory is surfacing)</div>
        {Array.isArray(recallItems) && recallItems.length ? (
          <div className="mt-2 space-y-2">
            {recallItems.slice(0, 5).map((it, idx: number) => (
              <div key={idx} className="rounded-md bg-neutral-900/40 p-2">
                <div className="text-[10px] text-neutral-400">
                  {String((it as Record<string, unknown>).kind ?? "item")}
                  {(() => {
                    const src = (it as Record<string, unknown>)?.source as Record<string, unknown> | undefined;
                    const p = src?.path;
                    return typeof p === "string" ? ` • ${p.split("/").slice(-2).join("/")}` : "";
                  })()}
                </div>
                <div className="mt-1 text-xs text-neutral-100">
                  {(() => {
                    const obj = it as Record<string, unknown>;
                    const v = obj.content ?? obj.text ?? obj.summary ?? "";
                    return String(v).slice(0, 220);
                  })()}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="mt-1 text-[10px] text-neutral-500">(no recall items yet)</div>
        )}
      </div>
    </div>
  );
}

type SidebarPanelProps = {
  name: string;
  sessions: ChatSession[];
  activeId: string;
  canCreateThread: boolean;
  onSelectSession: (id: string) => void;
  onCreateSession: () => void;
  onCreateThread: () => void;
  debugOpen: boolean;
  onToggleDebug: () => void;
  onRefreshDebug: () => void;
  debugState: unknown;
  warmup: WarmupState;
  isProd: boolean;
  onAfterAction?: () => void;
};

function SidebarPanel({
  name,
  sessions,
  activeId,
  canCreateThread,
  onSelectSession,
  onCreateSession,
  onCreateThread,
  debugOpen,
  onToggleDebug,
  onRefreshDebug,
  debugState,
  warmup,
  isProd,
  onAfterAction,
}: SidebarPanelProps) {
  return (
    <div className="flex h-full flex-col">
      <div className="mb-3">
        <div className="text-sm font-semibold">{name === "..." ? "mneuma-chat" : name}</div>
        <div className="mt-1 text-xs text-neutral-500">local history</div>
      </div>

      <button
        className="mb-2 w-full rounded-lg bg-neutral-200 px-3 py-2 text-xs font-medium text-neutral-950"
        onClick={() => {
          onCreateSession();
          onAfterAction?.();
        }}
      >
        New presence
      </button>

      <button
        className="mb-3 w-full rounded-lg border border-neutral-700 px-3 py-2 text-xs font-medium text-neutral-200 disabled:cursor-not-allowed disabled:opacity-40"
        disabled={!canCreateThread}
        onClick={() => {
          onCreateThread();
          onAfterAction?.();
        }}
      >
        New thread
      </button>

      <ScrollArea className="flex-1 pr-1">
        <div className="space-y-1">
          {sessions.map((s) => (
            <button
              key={s.id}
              onClick={() => {
                onSelectSession(s.id);
                onAfterAction?.();
              }}
              className={
                "w-full rounded-lg px-3 py-2 text-left text-xs " +
                (s.id === activeId ? "bg-neutral-800 text-neutral-50" : "text-neutral-300 hover:bg-neutral-800/60")
              }
            >
              <div className="truncate">{s.title || "Chat"}</div>
              <div className="mt-0.5 text-[10px] text-neutral-500">{new Date(s.createdAt).toLocaleString()}</div>
            </button>
          ))}
        </div>
      </ScrollArea>

      <div className="mt-4 border-t border-neutral-800 pt-3">
        <button
          className={
            "w-full rounded-lg px-3 py-2 text-left text-xs " +
            (debugOpen ? "bg-neutral-800 text-neutral-50" : "text-neutral-300 hover:bg-neutral-800/60")
          }
          onClick={onToggleDebug}
        >
          Debug drawer
        </button>

        {debugOpen ? (
          <div className="mt-2 rounded-lg border border-neutral-800 bg-neutral-950/40 p-2">
            <div className="flex items-center justify-between">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-neutral-300">Debug</div>
              <button
                className="rounded bg-neutral-800 px-2 py-1 text-[10px] text-neutral-200"
                onClick={onRefreshDebug}
              >
                Refresh
              </button>
            </div>

            <div className="mt-2 space-y-1 text-[11px] text-neutral-300">
              <div>
                Warmup: <span className="text-neutral-100">{warmup.status}</span>
              </div>
              <div>
                Retries: <span className="text-neutral-100">{warmup.retries}</span>
              </div>
              {warmup.lastError ? (
                <div className="rounded bg-neutral-900/80 p-1 text-[10px] text-rose-300">{warmup.lastError}</div>
              ) : null}
            </div>

            {!isProd ? (
              <>
                <DebugCards state={debugState} />
                <details className="mt-2">
                  <summary className="cursor-pointer text-[10px] text-neutral-400">raw json</summary>
                  <ScrollArea className="mt-2 h-[28vh] rounded border border-neutral-800 bg-neutral-900/40">
                    <pre className="whitespace-pre-wrap break-words p-2 text-[10px] text-neutral-300">
                      {debugState ? JSON.stringify(debugState, null, 2) : "(empty)"}
                    </pre>
                  </ScrollArea>
                </details>
              </>
            ) : (
              <div className="mt-2 text-[10px] text-neutral-500">
                Production mode: internal cognition details are hidden.
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default function Home() {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [inflightSessionId, setInflightSessionId] = useState<string | null>(null);
  const [name, setName] = useState<string>("...");

  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeId, setActiveId] = useState<string>("");

  const [isHydrated, setIsHydrated] = useState(false);
  const [shouldBootstrapFirstRun, setShouldBootstrapFirstRun] = useState(false);
  const [showFirstRunGlow, setShowFirstRunGlow] = useState(false);

  const active = useMemo(() => sessions.find((s) => s.id === activeId) || null, [sessions, activeId]);
  const messages = active?.messages ?? [];

  // TODO(oss-memory-surface): Graduate key Mneuma state out of the debug drawer into authored
  // product surfaces: recall citations, contradiction/open-loop state, lessons, sparks, and
  // relationship impressions. A generalized companion app should make Mneuma visible and usable,
  // not keep most of its value hidden behind development-only JSON.
  const [debugOpen, setDebugOpen] = useState(false);
  const [debugState, setDebugState] = useState<unknown>(null);
  const [desktopSidebarCollapsed, setDesktopSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [warmup, setWarmup] = useState<WarmupState>({
    status: "idle",
    startedAt: null,
    completedAt: null,
    retries: 0,
    lastError: "",
  });

  const endRef = useRef<HTMLDivElement | null>(null);
  const sessionsRef = useRef<ChatSession[]>([]);
  const runSeqRef = useRef(0);
  const chatAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, busy]);

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  useEffect(() => {
    return () => {
      chatAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as ChatSession[];
        if (Array.isArray(parsed) && parsed.length) {
          const normalized = parsed.map((session) => ({
            ...session,
            presenceId: typeof session.presenceId === "string" ? session.presenceId : "",
            threadId: typeof session.threadId === "string" ? session.threadId : "",
          }));
          setSessions(normalized);
          setActiveId(normalized[0].id);
          const maybeName = (normalized[0].title || "").trim();
          if (maybeName && maybeName !== "New chat") setName(maybeName);
          setIsHydrated(true);
          return;
        }
      }
    } catch {
      // ignore
    }

    const first: ChatSession = {
      id: makeId(),
      presenceId: "",
      threadId: "",
      title: "New chat",
      createdAt: Date.now(),
      messages: [],
    };
    setSessions([first]);
    setActiveId(first.id);
    setShouldBootstrapFirstRun(true);
    setIsHydrated(true);
  }, []);

  useEffect(() => {
    try {
      if (sessions.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
    } catch {
      // ignore
    }
  }, [sessions]);

  useEffect(() => {
    if (!isHydrated || !shouldBootstrapFirstRun) return;

    (async () => {
      setBusy(true);
      setShowFirstRunGlow(true);
      setWarmup({
        status: "running",
        startedAt: Date.now(),
        completedAt: null,
        retries: 0,
        lastError: "",
      });
      try {
        const res = await fetch("/api/bootstrap", { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(String(data?.error || "Bootstrap failed"));

        const n = String(data?.name || "Aevy");
        const presenceId = String(data?.presenceId || "").trim();
        setName(n);

        const greeting = String(data?.greeting || `Hey - I'm ${n}.`);

        setSessions((prev) => {
          const target = prev.find((session) => session.id === activeId && session.messages.length === 0) || prev[0];
          if (!target) return prev;
          return prev.map((s) =>
            s.id === target.id
              ? {
                  ...s,
                  presenceId,
                  threadId: String(data?.threadId || ""),
                  title: n,
                  messages: s.messages.length === 0 ? [{ role: "assistant", content: greeting }] : s.messages,
                }
              : s
          );
        });

        setWarmup((prev) => ({
          ...prev,
          status: "ready",
          completedAt: Date.now(),
          lastError: "",
        }));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setName("Aevy");
        setWarmup((prev) => ({
          ...prev,
          status: "failed",
          completedAt: Date.now(),
          retries: prev.retries + 1,
          lastError: msg,
        }));
        toast.error("Startup failed", {
          description: msg,
          action: {
            label: "Copy errors",
            onClick: async () => {
              await navigator.clipboard.writeText(`Bootstrap error\n${msg}`);
              toast.success("Errors copied");
            },
          },
        });
      } finally {
        setBusy(false);
        setShowFirstRunGlow(false);
        setShouldBootstrapFirstRun(false);
      }
    })();
  }, [activeId, isHydrated, shouldBootstrapFirstRun]);

  const canSend = useMemo(
    () => input.trim().length > 0 && !!activeId && !showFirstRunGlow,
    [input, activeId, showFirstRunGlow]
  );

  async function refreshDebug() {
    if (!activeId) return;
    try {
      const res = await fetch("/api/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: activeId, presenceId: active?.presenceId, warmup }),
      });
      const data = await res.json();
      setDebugState(data);
    } catch {
      // ignore
    }
  }

  function createSession() {
    const s: ChatSession = {
      id: makeId(),
      presenceId: "",
      threadId: "",
      title: "New chat",
      createdAt: Date.now(),
      messages: [],
    };
    setSessions((prev) => [s, ...prev]);
    setActiveId(s.id);
    setShouldBootstrapFirstRun(true);
  }

  async function createThreadFromActive() {
    if (!active?.presenceId) return;
    const baseTitle = (active.title || name || "Presence").split("/")[0].trim() || "Presence";
    const provisionalTitle = `${baseTitle} / New thread`;
    try {
      const res = await fetch("/api/thread", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ presenceId: active.presenceId, title: provisionalTitle }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(String(data?.error || "Thread creation failed"));
      const session: ChatSession = {
        id: makeId(),
        presenceId: active.presenceId,
        threadId: String(data?.threadId || ""),
        title: String(data?.title || provisionalTitle),
        createdAt: Date.now(),
        messages: [],
      };
      setSessions((prev) => [session, ...prev]);
      setActiveId(session.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error("Thread creation failed", { description: message });
    }
  }

  async function copyTranscript() {
    if (!active) return;
    const assistantName = (active.title || name || "Mneuma").trim() || "Mneuma";
    const markdown = toTranscriptMarkdown(active, assistantName);
    await navigator.clipboard.writeText(markdown);
    toast.success("Transcript copied", { description: "Markdown transcript copied to clipboard." });
  }

  async function requestAssistantForSession(sessionId: string) {
    const runId = runSeqRef.current + 1;
    runSeqRef.current = runId;

    if (chatAbortRef.current) chatAbortRef.current.abort();
    const controller = new AbortController();
    chatAbortRef.current = controller;

    setBusy(true);
    setInflightSessionId(sessionId);

    try {
      const currentSession = sessionsRef.current.find((s) => s.id === sessionId);
      if (!currentSession) return;

      // TODO(oss-streaming-regenerate): Move from one-shot request/response into streaming with
      // visible cancel/regenerate states and retryable tool failures. General chat apps are
      // expected to stream tokens, preserve partial output, and let the user retry a turn without
      // losing the surrounding conversation state.
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          sessionId,
          presenceId: currentSession.presenceId,
          threadId: currentSession.threadId,
          messages: currentSession.messages,
        }),
      });
      const data = await res.json();
      if (runSeqRef.current !== runId) return;

      if (!res.ok) {
        const serverError = typeof data?.error === "string" ? data.error : "Request failed";
        throw new Error(`HTTP ${res.status}: ${serverError}`);
      }

      const reply = String(data?.message || "");
      const assistantMsg: Msg = { role: "assistant", content: reply };
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, messages: [...s.messages, assistantMsg] } : s))
      );

      if (debugOpen) await refreshDebug();
    } catch (e) {
      if (runSeqRef.current !== runId) return;
      if (isAbortError(e)) return;

      const msg = e instanceof Error ? e.message : String(e);
      const currentSession = sessionsRef.current.find((s) => s.id === sessionId);
      const userText = currentSession?.messages.filter((m) => m.role === "user").at(-1)?.content ?? "";
      const log = `Chat request failed\nSession: ${sessionId}\nUser text: ${userText}\nError: ${msg}`;
      toast.error("Response failed", {
        description: msg,
        action: {
          label: "Copy errors",
          onClick: async () => {
            await navigator.clipboard.writeText(log);
            toast.success("Errors copied");
          },
        },
      });
    } finally {
      if (runSeqRef.current === runId) {
        setBusy(false);
        setInflightSessionId(null);
        if (chatAbortRef.current === controller) chatAbortRef.current = null;
      }
    }
  }

  async function send() {
    const text = input.trim();
    const userMsg: Msg = { role: "user", content: text };
    const targetSessionId = activeId;
    if (!text || !targetSessionId || showFirstRunGlow) return;
    setInput("");

    setSessions((prev) => {
      const next = prev.map((s) =>
        s.id === targetSessionId ? { ...s, messages: [...s.messages, userMsg] } : s
      );
      sessionsRef.current = next;
      return next;
    });

    void requestAssistantForSession(targetSessionId);
  }

  function toggleSidebar() {
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setMobileSidebarOpen(true);
      return;
    }
    setDesktopSidebarCollapsed((v) => !v);
  }

  const showTypingBubble = busy && !showFirstRunGlow && inflightSessionId === activeId;

  return (
    <main className="h-screen overflow-hidden bg-neutral-950 text-neutral-50">
      <Toaster theme="dark" richColors closeButton position="bottom-right" />

      {showFirstRunGlow ? <div className="first-run-glow" aria-hidden="true" /> : null}

      <div className="mx-auto flex h-full w-full max-w-6xl gap-3 px-3 py-3 md:px-4 md:py-4">
        <aside
          className={cn(
            "hidden h-full shrink-0 overflow-hidden rounded-xl border border-neutral-800 bg-neutral-900/40 transition-all duration-200 md:flex md:flex-col",
            desktopSidebarCollapsed ? "md:w-0 md:border-transparent md:p-0" : "md:w-64 md:p-3"
          )}
        >
          {!desktopSidebarCollapsed ? (
            <SidebarPanel
              name={name}
              sessions={sessions}
              activeId={activeId}
              canCreateThread={Boolean(active?.presenceId)}
              onSelectSession={setActiveId}
              onCreateSession={createSession}
              onCreateThread={() => void createThreadFromActive()}
              debugOpen={debugOpen}
              onToggleDebug={async () => {
                const next = !debugOpen;
                setDebugOpen(next);
                if (next) await refreshDebug();
              }}
              onRefreshDebug={() => void refreshDebug()}
              debugState={debugState}
              warmup={warmup}
              isProd={IS_PROD}
            />
          ) : null}
        </aside>

        <section className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-neutral-800 bg-neutral-900/30 p-3">
          <header className="mb-2 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <button
                  onClick={toggleSidebar}
                  className="rounded-lg border border-neutral-700 bg-neutral-900/70 p-2 text-neutral-200 transition hover:bg-neutral-800/80"
                  aria-label="Toggle sidebar"
                  title="Toggle sidebar"
                >
                  <PanelLeft className="h-4 w-4" />
                </button>
                <h1 className="truncate text-lg font-semibold tracking-tight">{active?.title || "Chat"}</h1>
              </div>
              <p className="mt-1 text-xs text-neutral-500">Session: {activeId.slice(0, 12) || "-"}</p>
            </div>

            <button
              onClick={() => void copyTranscript()}
              disabled={!active || active.messages.length === 0}
              className="rounded-lg border border-neutral-700 bg-neutral-900/70 p-2 text-neutral-200 transition hover:bg-neutral-800/80 disabled:cursor-not-allowed disabled:opacity-40"
              aria-label="Copy transcript as markdown"
              title="Copy transcript"
            >
              <svg
                viewBox="0 0 24 24"
                className="h-4 w-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            </button>
          </header>

          <div className="min-h-0 flex-1 overflow-hidden">
            <ScrollArea
              className={cn(
                "h-full rounded-xl border border-neutral-800 bg-neutral-900/40",
                showTypingBubble && "busy-chat-pulse"
              )}
            >
              <div className="space-y-3 p-4">
                {messages.map((m, idx) => (
                  <div key={idx} className={m.role === "user" ? "text-right" : "text-left"}>
                    <div
                      className={
                        "inline-block max-w-[90%] whitespace-pre-wrap rounded-2xl px-4 py-2 text-sm leading-relaxed " +
                        (m.role === "user" ? "bg-neutral-200 text-neutral-950" : "bg-neutral-800 text-neutral-50")
                      }
                    >
                      {m.content}
                    </div>
                  </div>
                ))}
                {showTypingBubble ? (
                  <div className="text-left">
                    <div className="typing-bubble inline-flex items-center gap-1 px-1 py-1 text-sm text-neutral-200">
                      <span className="typing-dot" />
                      <span className="typing-dot" />
                      <span className="typing-dot" />
                    </div>
                  </div>
                ) : null}
                <div ref={endRef} />
              </div>
            </ScrollArea>
          </div>

          <div className="mt-3 shrink-0 flex items-end gap-2">
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send();
                }
              }}
              placeholder="Message..."
              className="min-h-[52px] flex-1 resize-none rounded-xl border border-neutral-800 bg-neutral-900 px-4 py-3 text-sm outline-none placeholder:text-neutral-500 focus:border-neutral-600"
            />
            <button
              onClick={() => void send()}
              disabled={!canSend}
              className="rounded-xl bg-neutral-200 px-4 py-3 text-sm font-medium text-neutral-950 disabled:opacity-40"
            >
              Send
            </button>
          </div>

          <footer className="mt-3 shrink-0 text-xs text-neutral-600">
            Tip: use <span className="text-neutral-300">New presence</span> to start a fresh identity, or <span className="text-neutral-300">New thread</span> to branch the current one; use{" "}
            <span className="text-neutral-300">Debug drawer</span>
            {!IS_PROD ? " to inspect mood/lens/recall in development." : " for operational status in production."}
          </footer>
        </section>
      </div>

      <Sheet open={mobileSidebarOpen} onOpenChange={setMobileSidebarOpen}>
        <SheetContent side="left" className="w-[320px] p-0">
          <div className="h-full p-3">
            <SidebarPanel
              name={name}
              sessions={sessions}
              activeId={activeId}
              canCreateThread={Boolean(active?.presenceId)}
              onSelectSession={setActiveId}
              onCreateSession={createSession}
              onCreateThread={() => void createThreadFromActive()}
              debugOpen={debugOpen}
              onToggleDebug={async () => {
                const next = !debugOpen;
                setDebugOpen(next);
                if (next) await refreshDebug();
              }}
              onRefreshDebug={() => void refreshDebug()}
              debugState={debugState}
              warmup={warmup}
              isProd={IS_PROD}
              onAfterAction={() => setMobileSidebarOpen(false)}
            />
          </div>
        </SheetContent>
      </Sheet>
    </main>
  );
}
