"use client";

import {
  Archive,
  ArchiveRestore,
  ArrowUp,
  Brain,
  ChevronDown,
  Copy,
  GitBranch,
  PanelLeft,
  Plus,
  RefreshCcw,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

type InlineNotice = {
  tone: "neutral" | "success" | "error";
  message: string;
};

type ViewState = {
  presenceId: string;
  threadId: string;
  threadTitle: string;
  presenceStatus: string;
  moodMode: string;
  personaMode: string;
  recommendedMove: string;
  warmth: string;
  directness: string;
  timeBucket: string;
  subtextHypothesis: string | null;
  recall: Record<string, unknown> | null;
  recallText: string;
  recallSourcePath: string;
  recallReason: string;
  recallConfidenceLabel: string | null;
  lensEntries: Array<[string, number]>;
  threadList: Array<Record<string, unknown>>;
  continuityNotes: Array<{ label: string; lines: string[] }>;
  rawAvailable: boolean;
};

const RUN_ID = process.env.NEXT_PUBLIC_RUN_ID || "default";
const STORAGE_KEY = `mneumaChat.sessions.v1.${RUN_ID}`;
const ARCHIVED_PRESENCES_KEY = `mneumaChat.archivedPresences.v1.${RUN_ID}`;
const COLLAPSED_PRESENCES_KEY = `mneumaChat.collapsedPresences.v1.${RUN_ID}`;
const IS_PROD = process.env.NODE_ENV === "production";

type PresenceGroup = {
  key: string;
  title: string;
  subtitle: string;
  presenceId: string;
  sessions: ChatSession[];
  latestCreatedAt: number;
  isDraft: boolean;
};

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

function getStateValue(obj: unknown, path: Array<string | number>) {
  let cur: unknown = obj;
  for (const key of path) {
    if (!cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[String(key)];
  }
  return cur;
}

function shortId(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "unlinked";
  return trimmed.length > 12 ? `${trimmed.slice(0, 12)}…` : trimmed;
}

function humanize(value: string) {
  return value
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function formatPercent(value: number) {
  return `${Math.round(clamp01(value) * 100)}%`;
}

function formatConfidence(value: unknown) {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return null;
  return `${number.toFixed(2)} confidence`;
}

function formatRecallSnippet(value: string) {
  return value
    .replace(/^please remember that\s+/i, "")
    .replace(/^remember that\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function getRecallBadgeLabel(item: Record<string, unknown>) {
  const kind = String(item.kind ?? "").toLowerCase();
  const content = formatRecallSnippet(String(item.content ?? item.text ?? item.summary ?? ""));
  const lowered = content.toLowerCase();

  if (/\bprefer\b|\blove\b|\blike\b|\badore\b|\bfavorite\b|\bfavourite\b/.test(lowered)) {
    return "Preference";
  }
  if (/\bcollect\b|\balways\b|\busually\b|\btend to\b|\bkeep\b/.test(lowered)) {
    return "Habit";
  }
  if (/\bneed\b|\bavoid\b|\bcan'?t\b|\bcannot\b|\bloathe\b|\ballergic\b/.test(lowered)) {
    return "Constraint";
  }

  if (kind === "opinion") return "Preference";
  if (kind === "experience") return "Lived detail";
  if (kind === "identity") return "Identity";
  if (kind === "world") return "Context";
  return "Memory";
}

function getRecallItems(state: unknown) {
  const recallItems =
    (getStateValue(state, ["recall", "items"]) as unknown[] | undefined) ||
    (getStateValue(state, ["recall", "results"]) as unknown[] | undefined) ||
    (getStateValue(state, ["recall", "matches"]) as unknown[] | undefined);

  return Array.isArray(recallItems) ? recallItems : [];
}

function isProductWorthRecall(item: Record<string, unknown>) {
  const kind = String(item.kind ?? "").toLowerCase();
  const content = String(item.content ?? item.text ?? item.summary ?? "").trim();
  const normalized = content.toLowerCase();
  const personaSignals = [
    '"temperament":',
    '"habits":',
    '"boundaries":',
    '"opinions":',
    "constructed_backstory",
  ];

  if (!content) return false;
  if (kind === "world" && (normalized.startsWith("name ") || normalized.startsWith("persona seed"))) return false;
  if (normalized.includes("persona seed")) return false;
  if (personaSignals.some((signal) => normalized.includes(signal))) return false;
  return true;
}

function getProductRecallItems(state: unknown) {
  return getRecallItems(state)
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    .filter(isProductWorthRecall);
}

function getProductRecallItem(state: unknown) {
  return getProductRecallItems(state)[0] || null;
}

function getLensEntries(state: unknown) {
  const lens =
    (getStateValue(state, ["lens", "current_lens"]) as Record<string, unknown> | undefined) ||
    (getStateValue(state, ["inner", "inner_state", "lens_parameters"]) as Record<string, unknown> | undefined) ||
    (getStateValue(state, ["inner", "current_lens"]) as Record<string, unknown> | undefined) ||
    (getStateValue(state, ["inner", "lens_parameters"]) as Record<string, unknown> | undefined) ||
    (getStateValue(state, ["inner", "lens_snapshot"]) as Record<string, unknown> | undefined) ||
    {};

  return Object.entries(lens)
    .filter(([key, value]) => !key.startsWith("_") && typeof value === "number")
    .map(([key, value]) => [key, Number(value)] as [string, number])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
}

function getThreadList(state: unknown) {
  return (
    (getStateValue(state, ["threads", "threads"]) as Array<Record<string, unknown>> | undefined) || []
  );
}

function toListOfStrings(value: unknown): string[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }

  if (Array.isArray(value)) {
    return value.flatMap((item) => toListOfStrings(item));
  }

  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, entry]) => {
      if (entry == null || entry === false) return [];
      if (typeof entry === "string") {
        const trimmed = entry.trim();
        return trimmed ? [`${humanize(key)}: ${trimmed}`] : [];
      }
      if (typeof entry === "number") return [`${humanize(key)}: ${entry}`];
      if (Array.isArray(entry)) {
        return toListOfStrings(entry).map((line) => `${humanize(key)}: ${line}`);
      }
      return [];
    });
  }

  return [];
}

function collectContinuityNotes(state: unknown) {
  const continuity =
    (getStateValue(state, ["inner", "inner_state", "continuity_ledger"]) as Record<string, unknown> | undefined) ||
    (getStateValue(state, ["inner", "continuity_ledger"]) as Record<string, unknown> | undefined) ||
    {};
  const latestInteraction =
    (getStateValue(state, ["inner", "inner_state", "latest_interaction_state"]) as Record<string, unknown> | undefined) ||
    {};

  const groups = [
    {
      label: "Open loops",
      sources: [continuity.open_loops, continuity.openLoop, latestInteraction.open_loops],
    },
    {
      label: "Contradictions",
      sources: [continuity.contradictions, continuity.contradiction_candidates],
    },
    {
      label: "Lessons",
      sources: [continuity.lessons, latestInteraction.lessons],
    },
    {
      label: "Sparks",
      sources: [continuity.sparks, latestInteraction.sparks],
    },
    {
      label: "Relationship impressions",
      sources: [
        continuity.relationship_impressions,
        continuity.relationshipImpressions,
        latestInteraction.relationship_impressions,
        latestInteraction.relationship_impression,
      ],
    },
  ];

  return groups
    .map((group) => ({
      label: group.label,
      lines: group.sources.flatMap((source) => toListOfStrings(source)).slice(0, 4),
    }))
    .filter((group) => group.lines.length > 0);
}

function getRecallReason(item: Record<string, unknown> | null) {
  if (!item) return "A stronger recalled detail will appear here once continuity has more to work with.";

  const label = getRecallBadgeLabel(item);
  if (label === "Constraint") return "This surfaced because it can change how the assistant responds or plans next steps.";
  if (label === "Habit") return "This surfaced because recurring behavior helps continuity feel earned instead of generic.";
  if (label === "Preference") return "This surfaced because taste is one of the fastest ways to make future replies feel personal.";
  if (label === "Identity") return "This surfaced because stable identity cues anchor the relationship across threads.";
  return "This surfaced because it appears relevant to the current thread and likely matters for tone or follow-through.";
}

function formatSessionStamp(value: number) {
  const date = new Date(value);
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function getWarmupLabel(warmup: WarmupState) {
  if (warmup.status === "running") return "Warming up";
  if (warmup.status === "ready") return "Ready";
  if (warmup.status === "failed") return "Needs attention";
  return "Idle";
}

function getWarmupDetail(warmup: WarmupState) {
  if (warmup.status === "running") return "Mneuma is instantiating the current presence and thread.";
  if (warmup.status === "ready") return "Continuity is live for this session.";
  if (warmup.status === "failed") return warmup.lastError || "The presence did not finish booting.";
  return "Start a turn to let continuity settle in.";
}

function buildViewState(session: ChatSession | null, state: unknown, warmup: WarmupState): ViewState {
  const presence =
    (getStateValue(state, ["presence", "presence"]) as Record<string, unknown> | undefined) ||
    (getStateValue(state, ["presence"]) as Record<string, unknown> | undefined) ||
    {};
  const thread =
    (getStateValue(state, ["thread", "thread"]) as Record<string, unknown> | undefined) ||
    (getStateValue(state, ["thread"]) as Record<string, unknown> | undefined) ||
    {};
  const latestInteraction =
    (getStateValue(state, ["inner", "inner_state", "latest_interaction_state"]) as Record<string, unknown> | undefined) ||
    {};
  const continuity =
    (getStateValue(state, ["inner", "inner_state", "continuity_ledger"]) as Record<string, unknown> | undefined) ||
    {};
  const continuityHands =
    (continuity.hands as Record<string, unknown> | undefined) || {};

  const recall = getProductRecallItem(state);
  const recallSource = recall?.source && typeof recall.source === "object"
    ? (recall.source as Record<string, unknown>)
    : null;
  const recallSourcePath = typeof recallSource?.path === "string"
    ? recallSource.path.split("/").slice(-2).join("/")
    : "No provenance yet";

  return {
    presenceId: String(presence.presence_id ?? session?.presenceId ?? "").trim(),
    threadId: String(thread.thread_id ?? session?.threadId ?? "").trim(),
    threadTitle: String(thread.title ?? session?.title ?? "Main thread"),
    presenceStatus: humanize(String(thread.status ?? presence.status ?? warmup.status ?? "active")),
    moodMode: humanize(
      String(
        getStateValue(state, ["mood", "current_mode"]) ??
          getStateValue(state, ["mood", "mood_state", "mode"]) ??
          getStateValue(state, ["inner", "mood_state", "mode"]) ??
          "calibrating"
      )
    ),
    personaMode: humanize(String(latestInteraction.persona_mode ?? "present")),
    recommendedMove: humanize(
      String(continuityHands.recommended_move ?? latestInteraction.recommended_move ?? "micro_ack_then_answer")
    ),
    warmth: humanize(
      String(continuityHands.warmth_level ?? latestInteraction.warmth_level ?? "steady")
    ),
    directness: humanize(
      String(continuityHands.directness_level ?? latestInteraction.directness_level ?? "clear")
    ),
    timeBucket: humanize(String(latestInteraction.time_bucket ?? "current turn")),
    subtextHypothesis:
      typeof latestInteraction.subtext_hypothesis === "string"
        ? latestInteraction.subtext_hypothesis
        : null,
    recall,
    recallText: recall
      ? formatRecallSnippet(String(recall.content ?? recall.text ?? recall.summary ?? ""))
      : "",
    recallSourcePath,
    recallReason: getRecallReason(recall),
    recallConfidenceLabel: recall ? formatConfidence(recall.confidence) : null,
    lensEntries: getLensEntries(state).slice(0, 8),
    threadList: getThreadList(state),
    continuityNotes: collectContinuityNotes(state),
    rawAvailable: Boolean(state) && !IS_PROD,
  };
}

function getPresenceGroupKey(session: ChatSession) {
  const presenceId = session.presenceId.trim();
  return presenceId ? `presence:${presenceId}` : `draft:${session.id}`;
}

function getPresenceGroupTitle(session: ChatSession) {
  const title = session.title.trim();
  if (!title || title === "New chat") return session.presenceId ? "Untitled presence" : "Draft chat";
  return title.split("/")[0]?.trim() || title;
}

function buildPresenceGroups(
  sessions: ChatSession[],
  archivedKeys: string[],
): { activeGroups: PresenceGroup[]; archivedGroups: PresenceGroup[] } {
  const groups = new Map<string, PresenceGroup>();

  for (const session of sessions) {
    const key = getPresenceGroupKey(session);
    const existing = groups.get(key);
    if (existing) {
      existing.sessions.push(session);
      existing.latestCreatedAt = Math.max(existing.latestCreatedAt, session.createdAt);
      continue;
    }

    groups.set(key, {
      key,
      title: getPresenceGroupTitle(session),
      subtitle: session.presenceId ? shortId(session.presenceId) : "Draft",
      presenceId: session.presenceId,
      sessions: [session],
      latestCreatedAt: session.createdAt,
      isDraft: !session.presenceId,
    });
  }

  const normalized = Array.from(groups.values())
    .map((group) => ({
      ...group,
      sessions: [...group.sessions].sort((a, b) => b.createdAt - a.createdAt),
    }))
    .sort((a, b) => b.latestCreatedAt - a.latestCreatedAt);

  return {
    activeGroups: normalized.filter((group) => !archivedKeys.includes(group.key)),
    archivedGroups: normalized.filter((group) => archivedKeys.includes(group.key)),
  };
}

function Surface({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return <div className={cn("rounded-2xl border border-[color:var(--border-soft)] bg-[color:var(--surface-1)]", className)}>{children}</div>;
}

function Eyebrow({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("text-[11px] font-medium tracking-[0.02em] text-[color:var(--text-muted)]", className)}>
      {children}
    </div>
  );
}

function StatusBadge({
  label,
  tone = "default",
}: {
  label: string;
  tone?: "default" | "accent" | "success" | "error";
}) {
  return (
    <span
      className={cn(
        "inline-flex h-7 items-center rounded-md border px-2.5 text-[11px] font-medium tabular-nums",
        tone === "default" &&
          "border-[color:var(--border-soft)] bg-[color:var(--surface-2)] text-[color:var(--text-secondary)]",
        tone === "accent" &&
          "border-[color:var(--accent-border)] bg-[color:var(--surface-accent)] text-[color:var(--text-primary)]",
        tone === "success" &&
          "border-emerald-500/20 bg-emerald-500/10 text-emerald-200",
        tone === "error" &&
          "border-rose-500/20 bg-rose-500/10 text-rose-200"
      )}
    >
      {label}
    </span>
  );
}

function ActionButton({
  children,
  className,
  tone = "default",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: "default" | "accent" | "ghost";
}) {
  return (
    <button
      className={cn(
        "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border px-3 text-sm font-medium transition-[background-color,border-color,color,transform] duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)] focus-visible:ring-offset-0 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45",
        tone === "default" &&
          "border-[color:var(--border-soft)] bg-[color:var(--surface-2)] text-[color:var(--text-primary)] hover:border-[color:var(--border-strong)] hover:bg-[color:var(--surface-3)]",
        tone === "accent" &&
          "border-[color:var(--accent-border)] bg-[color:var(--surface-accent)] text-[color:var(--text-primary)] hover:border-[color:var(--accent)] hover:bg-[color:var(--surface-accent-strong)]",
        tone === "ghost" &&
          "border-transparent bg-transparent text-[color:var(--text-secondary)] hover:border-[color:var(--border-soft)] hover:bg-[color:var(--surface-2)] hover:text-[color:var(--text-primary)]",
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
}

function IconButton({
  children,
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={cn(
        "inline-flex size-10 items-center justify-center rounded-lg border border-[color:var(--border-soft)] bg-[color:var(--surface-2)] text-[color:var(--text-secondary)] transition-[background-color,border-color,color,transform] duration-150 ease-out hover:border-[color:var(--border-strong)] hover:bg-[color:var(--surface-3)] hover:text-[color:var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)] active:scale-[0.98]",
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
}

function Disclosure({
  label,
  children,
  defaultOpen = false,
}: {
  label: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  return (
    <details
      className="rounded-xl border border-[color:var(--border-soft)] bg-[color:var(--surface-2)]"
      open={defaultOpen}
    >
      <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-sm font-medium text-[color:var(--text-primary)] marker:hidden">
        <span>{label}</span>
        <ChevronDownIcon className="text-[color:var(--text-muted)]" />
      </summary>
      <div className="border-t border-[color:var(--border-soft)] p-3">{children}</div>
    </details>
  );
}

function EmptyHint({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-xl border border-dashed border-[color:var(--border-soft)] bg-[color:var(--surface-2)] px-4 py-4">
      <div className="text-sm font-medium text-[color:var(--text-primary)]">{title}</div>
      <p className="mt-1 text-sm leading-6 text-[color:var(--text-secondary)]">{body}</p>
    </div>
  );
}

function InspectCard({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <Surface className="p-4">
      <Eyebrow>{title}</Eyebrow>
      <div className="mt-3">{children}</div>
    </Surface>
  );
}

function LensRow({ label, value }: { label: string; value: number }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-3 text-xs tabular-nums text-[color:var(--text-secondary)]">
        <span className="truncate">{humanize(label)}</span>
        <span>{formatPercent(value)}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-[color:var(--surface-3)]">
        <div
          className="h-full rounded-full bg-[color:var(--accent)]"
          style={{ width: `${clamp01(value) * 100}%` }}
        />
      </div>
    </div>
  );
}

function HistoryCreateMenu({
  canCreateThread,
  onCreateSession,
  onCreateThread,
}: {
  canCreateThread: boolean;
  onCreateSession: () => void;
  onCreateThread: () => void;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="relative shrink-0">
      <ActionButton
        type="button"
        tone="accent"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label="Open new menu"
        className="min-h-9 px-2.5 text-xs"
      >
        <Plus className="size-3.5" />
        New
        <ChevronDown className={cn("size-3.5 transition-transform duration-150", open && "rotate-180")} />
      </ActionButton>

      {open ? (
        <div className="absolute right-0 top-full z-20 mt-2 w-44 rounded-xl border border-[color:var(--border-soft)] bg-[color:var(--surface-1)] p-1 shadow-[0_14px_34px_rgba(0,0,0,0.22)]">
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onCreateSession();
            }}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-[color:var(--text-primary)] hover:bg-[color:var(--surface-2)]"
          >
            <Plus className="size-4" />
            New presence
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onCreateThread();
            }}
            disabled={!canCreateThread}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-[color:var(--text-primary)] hover:bg-[color:var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <GitBranch className="size-4" />
            New thread
          </button>
        </div>
      ) : null}
    </div>
  );
}

function HistoryPanel({
  groups,
  archivedGroups,
  activeId,
  canCreateThread,
  onSelectSession,
  onCreateSession,
  onCreateThread,
  onArchiveGroup,
  onRestoreGroup,
  onDeleteGroup,
  collapsedGroupKeys,
  onToggleGroup,
  onAfterAction,
  reserveCloseSpace = false,
}: {
  groups: PresenceGroup[];
  archivedGroups: PresenceGroup[];
  activeId: string;
  canCreateThread: boolean;
  onSelectSession: (id: string) => void;
  onCreateSession: () => void;
  onCreateThread: () => void;
  onArchiveGroup: (key: string) => void;
  onRestoreGroup: (key: string) => void;
  onDeleteGroup: (key: string) => void;
  collapsedGroupKeys: string[];
  onToggleGroup: (key: string) => void;
  onAfterAction?: () => void;
  reserveCloseSpace?: boolean;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className={cn("space-y-3", reserveCloseSpace && "pr-12")}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <Eyebrow>Chats</Eyebrow>
            <h2 className="mt-1 text-sm font-semibold text-[color:var(--text-primary)]">Presences and threads</h2>
          </div>
          <HistoryCreateMenu
            canCreateThread={canCreateThread}
            onCreateSession={() => {
              onCreateSession();
              onAfterAction?.();
            }}
            onCreateThread={() => {
              onCreateThread();
              onAfterAction?.();
            }}
          />
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge label={`${groups.length} active`} />
          {archivedGroups.length ? <StatusBadge label={`${archivedGroups.length} archived`} /> : null}
        </div>
      </div>

      <Surface className="min-h-0 flex-1 overflow-hidden">
        <div className="border-b border-[color:var(--border-soft)] px-4 py-3">
          <div className="text-sm font-medium text-[color:var(--text-primary)]">History</div>
          <p className="mt-1 text-xs leading-5 text-[color:var(--text-secondary)]">
            Threads stay grouped by presence and sort by recent activity.
          </p>
        </div>
        <ScrollArea className="h-full">
          <div className="space-y-3 p-3">
            {groups.map((group) => {
              const isCollapsed = collapsedGroupKeys.includes(group.key);
              const activeInGroup = group.sessions.some((session) => session.id === activeId);

              return (
                <div key={group.key} className="rounded-xl border border-[color:var(--border-soft)] bg-[color:var(--surface-1)]">
                  <div className="flex items-start gap-2 px-3 py-3">
                    <button
                      type="button"
                      onClick={() => onToggleGroup(group.key)}
                      aria-label={isCollapsed ? "Expand presence group" : "Collapse presence group"}
                      className="mt-0.5 inline-flex size-7 items-center justify-center rounded-md border border-[color:var(--border-soft)] bg-[color:var(--surface-2)] text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)]"
                    >
                      <ChevronDown className={cn("size-4 transition-transform duration-150", isCollapsed && "-rotate-90")} />
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <div className="truncate text-sm font-medium text-[color:var(--text-primary)]">
                          {group.title}
                        </div>
                        {activeInGroup ? <StatusBadge label="Current" tone="accent" /> : null}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-2 text-[11px] text-[color:var(--text-muted)] tabular-nums">
                        <span>{group.subtitle}</span>
                        <span>{group.sessions.length} thread{group.sessions.length === 1 ? "" : "s"}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      {!group.isDraft ? (
                        <IconButton
                          type="button"
                          aria-label="Archive presence"
                          onClick={() => onArchiveGroup(group.key)}
                          className="size-8"
                        >
                          <Archive className="size-3.5" />
                        </IconButton>
                      ) : null}
                      <IconButton
                        type="button"
                        aria-label="Delete presence"
                        onClick={() => onDeleteGroup(group.key)}
                        className="size-8"
                      >
                        <Trash2 className="size-3.5" />
                      </IconButton>
                    </div>
                  </div>
                  {!isCollapsed ? (
                    <div className="border-t border-[color:var(--border-soft)] px-2 pb-2 pt-2">
                      <div className="space-y-1.5">
                        {group.sessions.map((session) => {
                          const active = session.id === activeId;
                          return (
                            <button
                              key={session.id}
                              type="button"
                              aria-current={active ? "page" : undefined}
                              onClick={() => {
                                onSelectSession(session.id);
                                onAfterAction?.();
                              }}
                              className={cn(
                                "flex w-full items-start justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition-[background-color,border-color,color] duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)]",
                                active
                                  ? "border-[color:var(--accent-border)] bg-[color:var(--surface-accent)]"
                                  : "border-transparent bg-transparent hover:border-[color:var(--border-soft)] hover:bg-[color:var(--surface-2)]"
                              )}
                            >
                              <div className="min-w-0">
                                <div className="line-clamp-1 text-sm text-[color:var(--text-primary)] [overflow-wrap:anywhere]">
                                  {session.title || "Untitled thread"}
                                </div>
                                <div className="mt-1 flex flex-wrap gap-2 text-[11px] text-[color:var(--text-muted)] tabular-nums">
                                  <span>{formatSessionStamp(session.createdAt)}</span>
                                  <span>{session.messages.length} msgs</span>
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}

            {archivedGroups.length ? (
              <Disclosure label={`Archived (${archivedGroups.length})`}>
                <div className="space-y-2">
                  {archivedGroups.map((group) => (
                    <div
                      key={group.key}
                      className="flex items-start justify-between gap-3 rounded-lg border border-[color:var(--border-soft)] bg-[color:var(--surface-1)] px-3 py-3"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-[color:var(--text-primary)]">
                          {group.title}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-2 text-[11px] text-[color:var(--text-muted)] tabular-nums">
                          <span>{group.subtitle}</span>
                          <span>{group.sessions.length} thread{group.sessions.length === 1 ? "" : "s"}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <IconButton
                          type="button"
                          aria-label="Restore archived presence"
                          onClick={() => onRestoreGroup(group.key)}
                          className="size-8"
                        >
                          <ArchiveRestore className="size-3.5" />
                        </IconButton>
                        <IconButton
                          type="button"
                          aria-label="Delete archived presence"
                          onClick={() => onDeleteGroup(group.key)}
                          className="size-8"
                        >
                          <Trash2 className="size-3.5" />
                        </IconButton>
                      </div>
                    </div>
                  ))}
                </div>
              </Disclosure>
            ) : null}
          </div>
        </ScrollArea>
      </Surface>
    </div>
  );
}

function MemoryCard({ view }: { view: ViewState }) {
  return (
    <InspectCard title="Surfaced memory">
      {view.recall ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <StatusBadge label={getRecallBadgeLabel(view.recall)} tone="accent" />
            {view.recallConfidenceLabel ? <StatusBadge label={view.recallConfidenceLabel} /> : null}
          </div>
          <p className="text-sm leading-6 text-[color:var(--text-primary)] [overflow-wrap:anywhere]">
            {view.recallText}
          </p>
          <div className="space-y-3 text-sm leading-6 text-[color:var(--text-secondary)]">
            <div>
              <div className="text-[11px] font-medium tracking-[0.02em] text-[color:var(--text-muted)]">
                Why it surfaced
              </div>
              <p className="mt-1">{view.recallReason}</p>
            </div>
            <div>
              <div className="text-[11px] font-medium tracking-[0.02em] text-[color:var(--text-muted)]">
                Provenance
              </div>
              <p className="mt-1 tabular-nums [overflow-wrap:anywhere]">{view.recallSourcePath}</p>
            </div>
          </div>
        </div>
      ) : (
        <EmptyHint
          title="No memory surfaced yet"
          body="A preference, habit, or constraint will appear here once the thread gives continuity more to hold onto."
        />
      )}
    </InspectCard>
  );
}

function InspectPanel({
  session,
  state,
  warmup,
  onRefreshDebug,
  reserveCloseSpace = false,
}: {
  session: ChatSession | null;
  state: unknown;
  warmup: WarmupState;
  onRefreshDebug: () => void;
  reserveCloseSpace?: boolean;
}) {
  const view = buildViewState(session, state, warmup);
  const showContinuity = view.continuityNotes.length > 0 || view.threadList.length > 0;
  const warmupTone =
    warmup.status === "failed" ? "error" : warmup.status === "ready" ? "success" : "default";

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className={cn("flex items-start justify-between gap-3", reserveCloseSpace && "pr-12")}>
        <div>
          <Eyebrow>Inspect</Eyebrow>
          <h2 className="mt-1 text-base font-semibold text-[color:var(--text-primary)]">Thread state</h2>
        </div>
        <ActionButton type="button" tone="ghost" onClick={onRefreshDebug}>
          <RefreshCcw className="size-4" />
          Refresh
        </ActionButton>
      </div>

      <ScrollArea className="min-h-0 flex-1 pr-1">
        <div className="space-y-4 pb-1">
          <InspectCard title="Presence">
            <div className="space-y-3">
              <div>
                <div className="text-sm font-medium text-[color:var(--text-primary)] [overflow-wrap:anywhere]">
                  {view.threadTitle || "Main thread"}
                </div>
                <p className="mt-1 text-sm text-[color:var(--text-secondary)]">
                  {view.presenceStatus}
                </p>
                <p className="mt-2 text-sm leading-6 text-[color:var(--text-secondary)]">
                  {getWarmupDetail(warmup)}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <StatusBadge label={`Warmup ${getWarmupLabel(warmup)}`} tone={warmupTone} />
                <StatusBadge label={`Presence ${shortId(view.presenceId)}`} />
                <StatusBadge label={`Thread ${shortId(view.threadId)}`} />
              </div>
              {view.lensEntries.length ? (
                <Disclosure label="Lens values">
                  <div className="space-y-3">
                    {view.lensEntries.map(([key, value]) => (
                      <LensRow key={key} label={key} value={value} />
                    ))}
                  </div>
                </Disclosure>
              ) : null}
            </div>
          </InspectCard>

          <InspectCard title="Conversation posture">
            <div className="flex flex-wrap gap-2">
              <StatusBadge label={`Mood ${view.moodMode}`} />
              <StatusBadge label={`Move ${view.recommendedMove}`} tone="accent" />
              <StatusBadge label={`Warmth ${view.warmth}`} />
              <StatusBadge label={`Directness ${view.directness}`} />
              <StatusBadge label={`Time ${view.timeBucket}`} />
            </div>
            <div className="mt-3 space-y-2 text-sm leading-6 text-[color:var(--text-secondary)]">
              <p>{view.personaMode}</p>
              {view.subtextHypothesis ? (
                <p className="rounded-lg bg-[color:var(--surface-2)] px-3 py-2 text-[color:var(--text-primary)]">
                  “{view.subtextHypothesis}”
                </p>
              ) : null}
            </div>
          </InspectCard>

          <MemoryCard view={view} />

          {showContinuity ? (
            <InspectCard title="Continuity">
              <div className="space-y-4">
                {view.continuityNotes.length ? (
                  <div className="space-y-4">
                    {view.continuityNotes.map((group) => (
                      <div key={group.label} className="space-y-2">
                        <div className="text-sm font-medium text-[color:var(--text-primary)]">
                          {group.label}
                        </div>
                        {group.lines.map((line) => (
                          <p
                            key={line}
                            className="text-sm leading-6 text-[color:var(--text-secondary)] [overflow-wrap:anywhere]"
                          >
                            {line}
                          </p>
                        ))}
                      </div>
                    ))}
                  </div>
                ) : null}

                {view.threadList.length ? (
                  <div className="space-y-2 border-t border-[color:var(--border-soft)] pt-4">
                    <div className="text-sm font-medium text-[color:var(--text-primary)]">Recent threads</div>
                    {view.threadList.slice(0, 6).map((item) => {
                      const isCurrent = String(item.thread_id || "") === view.threadId;
                      return (
                        <div
                          key={String(item.thread_id || item.title)}
                          className={cn(
                            "rounded-lg border px-3 py-3",
                            isCurrent
                              ? "border-[color:var(--accent-border)] bg-[color:var(--surface-accent)]"
                              : "border-[color:var(--border-soft)] bg-[color:var(--surface-2)]"
                          )}
                        >
                          <div className="text-sm font-medium text-[color:var(--text-primary)] [overflow-wrap:anywhere]">
                            {String(item.title || "Untitled thread")}
                          </div>
                          <div className="mt-1 text-xs tabular-nums text-[color:var(--text-muted)] [overflow-wrap:anywhere]">
                            {humanize(String(item.status || "active"))} · {shortId(String(item.thread_id || ""))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </InspectCard>
          ) : null}

          <InspectCard title="Diagnostics">
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <StatusBadge label={`Warmup ${humanize(warmup.status)}`} tone={warmupTone} />
                <StatusBadge label={`Retries ${warmup.retries}`} />
              </div>
              {warmup.lastError ? (
                <p className="rounded-lg border border-rose-500/20 bg-rose-500/10 px-3 py-2 text-sm leading-6 text-rose-200">
                  {warmup.lastError}
                </p>
              ) : null}
              <Disclosure label={view.rawAvailable ? "Raw debug payload" : "Redacted production state"}>
                <ScrollArea className="h-[18rem] rounded-lg border border-[color:var(--border-soft)] bg-[color:var(--surface-3)]">
                  <pre className="p-3 text-[11px] leading-5 text-[color:var(--text-secondary)]">
                    {state ? JSON.stringify(state, null, 2) : "(empty)"}
                  </pre>
                </ScrollArea>
              </Disclosure>
            </div>
          </InspectCard>
        </div>
      </ScrollArea>
    </div>
  );
}

function MessageBubble({
  role,
  content,
  speaker,
  isLatestAssistant = false,
}: {
  role: Msg["role"];
  content: string;
  speaker: string;
  isLatestAssistant?: boolean;
}) {
  const isUser = role === "user";

  return (
    <div className={cn("flex", isUser ? "justify-end" : "justify-start")}>
      <div className={cn("flex max-w-[min(88%,44rem)] flex-col gap-1", isUser && "items-end")}>
        <div className={cn("text-[11px] font-medium text-[color:var(--text-muted)]", isUser && "sr-only")}>
          {speaker}
        </div>
        <div
          className={cn(
            "message-bubble rounded-xl border px-3.5 py-3 text-sm leading-6 [overflow-wrap:anywhere]",
            isUser
              ? "border-[color:var(--accent-border)] bg-[color:var(--surface-accent)] text-[color:var(--text-primary)]"
              : "border-[color:var(--border-soft)] bg-[color:var(--surface-2)] text-[color:var(--text-primary)]",
            isLatestAssistant && "message-bubble-fresh"
          )}
        >
          {content}
        </div>
      </div>
    </div>
  );
}

function TranscriptPanel({
  messages,
  assistantName,
  busy,
  showFirstRunGlow,
  inflightSessionId,
  activeId,
  endRef,
  scrollViewportRef,
}: {
  messages: Msg[];
  assistantName: string;
  busy: boolean;
  showFirstRunGlow: boolean;
  inflightSessionId: string | null;
  activeId: string;
  endRef: React.RefObject<HTMLDivElement | null>;
  scrollViewportRef: React.RefObject<HTMLDivElement | null>;
}) {
  const showTypingBubble = busy && !showFirstRunGlow && inflightSessionId === activeId;
  const isEmpty = messages.length === 0 && !showTypingBubble;
  const latestAssistantIndex = [...messages]
    .map((message, index) => ({ message, index }))
    .filter(({ message }) => message.role === "assistant")
    .at(-1)?.index;

  return (
    <div className="min-h-0">
      <ScrollArea viewportRef={scrollViewportRef} className="h-full">
        <div className="space-y-4 px-4 py-4 sm:px-5 sm:py-5" role="log" aria-live="polite" aria-relevant="additions text">
          {isEmpty ? (
            <div className="mx-auto flex min-h-[40vh] w-full max-w-[30rem] items-center justify-center">
              <div className="w-full rounded-2xl border border-[color:var(--border-soft)] bg-[color:var(--surface-2)] px-5 py-5">
                <Eyebrow>Start here</Eyebrow>
                <div className="mt-2 text-base font-semibold text-[color:var(--text-primary)]">
                  Ask something real.
                </div>
                <p className="mt-2 text-sm leading-6 text-[color:var(--text-secondary)]">
                  Try a concrete preference, decision, constraint, or open question.
                </p>
                <div className="mt-3 rounded-lg border border-[color:var(--border-soft)] bg-[color:var(--surface-1)] px-3 py-3 text-sm leading-6 text-[color:var(--text-primary)]">
                  “I need help deciding whether to switch jobs this year.”
                </div>
              </div>
            </div>
          ) : null}

          {messages.map((message, index) => (
            <MessageBubble
              key={`${message.role}-${index}-${message.content.slice(0, 16)}`}
              role={message.role}
              content={message.content}
              speaker={message.role === "user" ? "You" : assistantName === "..." ? "Mneuma" : assistantName}
              isLatestAssistant={index === latestAssistantIndex}
            />
          ))}

          {showTypingBubble ? (
            <div className="flex justify-start">
              <div
                className="rounded-full border border-[color:var(--border-soft)] bg-[color:var(--surface-2)] px-3 py-2 text-sm text-[color:var(--text-primary)]"
                role="status"
                aria-live="polite"
                aria-atomic="true"
              >
                <div className="typing-bubble inline-flex items-center gap-1" aria-label="Assistant is typing">
                  <span className="typing-dot" />
                  <span className="typing-dot" />
                  <span className="typing-dot" />
                </div>
              </div>
            </div>
          ) : null}

          <div ref={endRef} />
        </div>
      </ScrollArea>
    </div>
  );
}

function ComposerDeck({
  input,
  setInput,
  canSend,
  onSend,
  onCreateThread,
  onCopyTranscript,
  canCreateThread,
  canCopyTranscript,
  busy,
  warmup,
  notice,
}: {
  input: string;
  setInput: (value: string) => void;
  canSend: boolean;
  onSend: () => void;
  onCreateThread: () => void;
  onCopyTranscript: () => void;
  canCreateThread: boolean;
  canCopyTranscript: boolean;
  busy: boolean;
  warmup: WarmupState;
  notice: InlineNotice | null;
}) {
  const statusTone =
    notice?.tone === "error"
      ? "text-rose-200"
      : notice?.tone === "success"
        ? "text-emerald-200"
        : "text-[color:var(--text-secondary)]";

  const statusMessage =
    notice?.message ||
    (busy
      ? "Mneuma is answering."
      : warmup.status === "running"
        ? "Preparing the current presence."
        : warmup.status === "failed"
          ? "Warmup failed. Open inspect for details."
          : "Enter sends. Shift+Enter adds a new line.");

  return (
    <div className="border-t border-[color:var(--border-soft)] bg-[color:var(--surface-1)] px-4 py-3 sm:px-5 sm:py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={cn("text-xs leading-5", statusTone)} role="status" aria-live="polite">
          {statusMessage}
        </p>
        <div className="flex flex-wrap gap-2">
          <ActionButton type="button" onClick={onCreateThread} disabled={!canCreateThread} className="min-h-9 px-2.5 text-xs">
            <GitBranch className="size-3.5" />
            Branch
          </ActionButton>
          <ActionButton type="button" onClick={onCopyTranscript} disabled={!canCopyTranscript} className="min-h-9 px-2.5 text-xs">
            <Copy className="size-3.5" />
            Copy
          </ActionButton>
        </div>
      </div>

      <div className="mt-3 flex items-end gap-3">
        <label htmlFor="message-input" className="sr-only">
          Message Mneuma
        </label>
        <textarea
          id="message-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              onSend();
            }
          }}
          placeholder="Write a message"
          aria-label="Message Mneuma"
          className="min-h-[3.5rem] max-h-40 flex-1 resize-none rounded-xl border border-[color:var(--border-soft)] bg-[color:var(--surface-2)] px-3.5 py-3 text-sm leading-6 text-[color:var(--text-primary)] outline-none placeholder:text-[color:var(--text-muted)] focus:border-[color:var(--accent)] focus-visible:ring-2 focus-visible:ring-[color:var(--accent)] [overflow-wrap:anywhere]"
        />
        <ActionButton
          type="button"
          tone="accent"
          onClick={onSend}
          disabled={!canSend}
          aria-label="Send message"
          className="size-10 shrink-0 px-0"
        >
          <ArrowUp className="size-4" />
        </ActionButton>
      </div>
    </div>
  );
}

function ChatHeader({
  assistantName,
  active,
  warmup,
  onOpenHistory,
  onOpenInspect,
  onCreateSession,
  historyAlwaysVisible = false,
}: {
  assistantName: string;
  active: ChatSession | null;
  warmup: WarmupState;
  onOpenHistory: () => void;
  onOpenInspect: () => void;
  onCreateSession: () => void;
  historyAlwaysVisible?: boolean;
}) {
  const warmupTone =
    warmup.status === "failed" ? "error" : warmup.status === "ready" ? "success" : "default";

  return (
    <div className="border-b border-[color:var(--border-soft)] px-4 py-3 sm:px-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Eyebrow>Conversation</Eyebrow>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h1 className="truncate text-base font-semibold text-[color:var(--text-primary)]">
              {active?.title || "New chat"}
            </h1>
            <StatusBadge label={getWarmupLabel(warmup)} tone={warmupTone} />
          </div>
          <p className="mt-1 truncate text-sm text-[color:var(--text-secondary)]">
            {assistantName === "..." ? "Preparing presence" : assistantName}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <IconButton
            type="button"
            aria-label="Open chat history"
            onClick={onOpenHistory}
            className={cn(historyAlwaysVisible && "xl:hidden")}
          >
            <PanelLeft className="size-4" />
          </IconButton>
          <IconButton type="button" aria-label="Open inspect panel" onClick={onOpenInspect}>
            <Brain className="size-4" />
          </IconButton>
          <ActionButton type="button" tone="ghost" onClick={onCreateSession} className="hidden sm:inline-flex">
            <Plus className="size-4" />
            New
          </ActionButton>
        </div>
      </div>
    </div>
  );
}

function ChevronDownIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-4", className)} fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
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
  const [isDesktopHistoryVisible, setIsDesktopHistoryVisible] = useState(false);

  const active = useMemo(() => sessions.find((session) => session.id === activeId) || null, [sessions, activeId]);
  const messages = active?.messages ?? [];

  const [debugState, setDebugState] = useState<unknown>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [archivedGroupKeys, setArchivedGroupKeys] = useState<string[]>([]);
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<string[]>([]);
  const [notice, setNotice] = useState<InlineNotice | null>(null);
  const [warmup, setWarmup] = useState<WarmupState>({
    status: "idle",
    startedAt: null,
    completedAt: null,
    retries: 0,
    lastError: "",
  });

  const endRef = useRef<HTMLDivElement | null>(null);
  const messageScrollViewportRef = useRef<HTMLDivElement | null>(null);
  const sessionsRef = useRef<ChatSession[]>([]);
  const warmupRef = useRef<WarmupState>({
    status: "idle",
    startedAt: null,
    completedAt: null,
    retries: 0,
    lastError: "",
  });
  const runSeqRef = useRef(0);
  const chatAbortRef = useRef<AbortController | null>(null);
  const shouldAnimateScrollRef = useRef(false);

  const refreshDebug = useCallback(
    async (target?: { sessionId?: string; presenceId?: string; threadId?: string }) => {
      const sessionId = target?.sessionId ?? activeId;
      const presenceId = target?.presenceId ?? active?.presenceId;
      const threadId = target?.threadId ?? active?.threadId;
      if (!sessionId) return;
      try {
        const res = await fetch("/api/state", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, presenceId, threadId, warmup: warmupRef.current }),
        });
        const data = await res.json();
        setDebugState(data);
      } catch {
        // ignore
      }
    },
    [active?.presenceId, active?.threadId, activeId]
  );

  useEffect(() => {
    const viewport = messageScrollViewportRef.current;
    if (!viewport) return;

    const distanceFromBottom = viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    const nearBottom = distanceFromBottom < 120;
    if (!nearBottom && !shouldAnimateScrollRef.current) return;

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    endRef.current?.scrollIntoView({
      behavior: prefersReducedMotion || !shouldAnimateScrollRef.current ? "auto" : "smooth",
      block: "end",
    });
    shouldAnimateScrollRef.current = false;
  }, [messages.length, busy]);

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  useEffect(() => {
    warmupRef.current = warmup;
  }, [warmup]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const mediaQuery = window.matchMedia("(min-width: 1280px)");
    const syncDesktopHistory = () => {
      setIsDesktopHistoryVisible(mediaQuery.matches);
      if (mediaQuery.matches) setHistoryOpen(false);
    };

    syncDesktopHistory();
    mediaQuery.addEventListener("change", syncDesktopHistory);
    return () => mediaQuery.removeEventListener("change", syncDesktopHistory);
  }, []);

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
      const raw = localStorage.getItem(ARCHIVED_PRESENCES_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as string[];
      if (Array.isArray(parsed)) setArchivedGroupKeys(parsed);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(COLLAPSED_PRESENCES_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as string[];
      if (Array.isArray(parsed)) setCollapsedGroupKeys(parsed);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    try {
      if (sessions.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
    } catch {
      // ignore
    }
  }, [sessions]);

  useEffect(() => {
    try {
      localStorage.setItem(ARCHIVED_PRESENCES_KEY, JSON.stringify(archivedGroupKeys));
    } catch {
      // ignore
    }
  }, [archivedGroupKeys]);

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_PRESENCES_KEY, JSON.stringify(collapsedGroupKeys));
    } catch {
      // ignore
    }
  }, [collapsedGroupKeys]);

  useEffect(() => {
    if (!isHydrated || !shouldBootstrapFirstRun) return;

    (async () => {
      setBusy(true);
      setShowFirstRunGlow(true);
      setNotice({ tone: "neutral", message: "Instantiating a fresh presence and thread." });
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

        const nextName = String(data?.name || "Aevy");
        const presenceId = String(data?.presenceId || "").trim();
        setName(nextName);

        const greeting = String(data?.greeting || `Hey - I'm ${nextName}.`);

        setSessions((prev) => {
          const target = prev.find((session) => session.id === activeId && session.messages.length === 0) || prev[0];
          if (!target) return prev;
          return prev.map((session) =>
            session.id === target.id
              ? {
                  ...session,
                  presenceId,
                  threadId: String(data?.threadId || ""),
                  title: nextName,
                  messages: session.messages.length === 0 ? [{ role: "assistant", content: greeting }] : session.messages,
                }
              : session
          );
        });

        await refreshDebug({ sessionId: activeId, presenceId, threadId: String(data?.threadId || "") });
        setWarmup((prev) => ({
          ...prev,
          status: "ready",
          completedAt: Date.now(),
          lastError: "",
        }));
        setNotice({ tone: "success", message: "Presence ready. Continuity is live for this session." });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setName("Aevy");
        setWarmup((prev) => ({
          ...prev,
          status: "failed",
          completedAt: Date.now(),
          retries: prev.retries + 1,
          lastError: message,
        }));
        setNotice({ tone: "error", message });
        toast.error("Startup failed", {
          description: message,
          action: {
            label: "Copy errors",
            onClick: async () => {
              await writeTextSafely(`Bootstrap error\n${message}`, "Errors copied");
            },
          },
        });
      } finally {
        setBusy(false);
        setTimeout(() => setShowFirstRunGlow(false), 240);
        setShouldBootstrapFirstRun(false);
      }
    })();
  }, [activeId, isHydrated, refreshDebug, shouldBootstrapFirstRun]);

  useEffect(() => {
    if (!isHydrated || !activeId) return;
    void refreshDebug();
  }, [activeId, isHydrated, refreshDebug]);

  const canSend = useMemo(
    () => input.trim().length > 0 && !!activeId && !showFirstRunGlow && !busy,
    [input, activeId, showFirstRunGlow, busy]
  );

  const { activeGroups, archivedGroups } = useMemo(
    () => buildPresenceGroups(sessions, archivedGroupKeys),
    [sessions, archivedGroupKeys]
  );

  async function writeTextSafely(text: string, successMessage?: string) {
    try {
      await navigator.clipboard.writeText(text);
      if (successMessage) toast.success(successMessage);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Clipboard access was denied.";
      setNotice({ tone: "error", message });
      toast.error("Clipboard unavailable", { description: message });
      return false;
    }
  }

  function toggleGroup(key: string) {
    setCollapsedGroupKeys((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    );
  }

  function archiveGroup(key: string) {
    const remainingVisible = sessions.filter(
      (session) => getPresenceGroupKey(session) !== key && !archivedGroupKeys.includes(getPresenceGroupKey(session))
    );
    setArchivedGroupKeys((prev) => (prev.includes(key) ? prev : [...prev, key]));

    if (remainingVisible.length === 0) {
      createSession();
      return;
    }

    if (active && getPresenceGroupKey(active) === key) {
      const nextSession = remainingVisible[0] ?? null;
      setActiveId(nextSession?.id || "");
    }
  }

  function restoreGroup(key: string) {
    setArchivedGroupKeys((prev) => prev.filter((item) => item !== key));
  }

  function deleteGroup(key: string) {
    const remaining = sessions.filter((session) => getPresenceGroupKey(session) !== key);
    setSessions(remaining);
    setArchivedGroupKeys((prev) => prev.filter((item) => item !== key));
    setCollapsedGroupKeys((prev) => prev.filter((item) => item !== key));

    if (!remaining.length) {
      createSession();
      return;
    }

    if (active && getPresenceGroupKey(active) === key) {
      setActiveId(remaining[0].id);
    }
  }

  function createSession() {
    const session: ChatSession = {
      id: makeId(),
      presenceId: "",
      threadId: "",
      title: "New chat",
      createdAt: Date.now(),
      messages: [],
    };
    setNotice({ tone: "neutral", message: "Creating a clean presence with its own continuity." });
    setSessions((prev) => [session, ...prev]);
    setActiveId(session.id);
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
      setNotice({ tone: "success", message: "New thread created for the active presence." });
      await refreshDebug({
        sessionId: session.id,
        presenceId: active.presenceId,
        threadId: String(data?.threadId || ""),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setNotice({ tone: "error", message });
      toast.error("Thread creation failed", { description: message });
    }
  }

  async function copyTranscript() {
    if (!active) return;
    const assistantName = (active.title || name || "Mneuma").trim() || "Mneuma";
    const markdown = toTranscriptMarkdown(active, assistantName);
    const copied = await writeTextSafely(markdown);
    if (!copied) return;
    setNotice({ tone: "success", message: "Transcript copied as Markdown." });
    toast.success("Transcript copied", { description: "Markdown transcript copied to clipboard." });
  }

  async function requestAssistantForSession(sessionSnapshot: ChatSession) {
    const sessionId = sessionSnapshot.id;
    const runId = runSeqRef.current + 1;
    runSeqRef.current = runId;

    if (chatAbortRef.current) chatAbortRef.current.abort();
    const controller = new AbortController();
    chatAbortRef.current = controller;

    setBusy(true);
    setInflightSessionId(sessionId);
    setNotice({ tone: "neutral", message: "Mneuma is composing the next reply." });

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          sessionId,
          presenceId: sessionSnapshot.presenceId,
          threadId: sessionSnapshot.threadId,
          messages: sessionSnapshot.messages,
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
        prev.map((session) =>
          session.id === sessionId ? { ...session, messages: [...session.messages, assistantMsg] } : session
        )
      );

      await refreshDebug({
        sessionId,
        presenceId: sessionSnapshot.presenceId,
        threadId: sessionSnapshot.threadId,
      });
      setNotice({ tone: "success", message: "Reply received and continuity refreshed." });
    } catch (error) {
      if (runSeqRef.current !== runId) return;
      if (isAbortError(error)) return;

      const message = error instanceof Error ? error.message : String(error);
      const currentSession = sessionsRef.current.find((session) => session.id === sessionId);
      const userText = currentSession?.messages.filter((msg) => msg.role === "user").at(-1)?.content ?? "";
      const log = `Chat request failed\nSession: ${sessionId}\nUser text: ${userText}\nError: ${message}`;
      setNotice({ tone: "error", message });
      toast.error("Response failed", {
        description: message,
        action: {
          label: "Copy errors",
          onClick: async () => {
            await writeTextSafely(log, "Errors copied");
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
    if (!text || !targetSessionId || showFirstRunGlow || busy) return;

    const currentSession = sessionsRef.current.find((session) => session.id === targetSessionId);
    if (!currentSession) return;

    const nextSession: ChatSession = {
      ...currentSession,
      messages: [...currentSession.messages, userMsg],
    };
    const nextSessions = sessionsRef.current.map((session) =>
      session.id === targetSessionId ? nextSession : session
    );

    setInput("");
    shouldAnimateScrollRef.current = true;
    sessionsRef.current = nextSessions;
    setSessions(nextSessions);

    await requestAssistantForSession(nextSession);
  }

  async function openInspect() {
    setInspectOpen(true);
    await refreshDebug();
  }

  return (
    <main className="app-shell min-h-dvh bg-[color:var(--bg-canvas)] text-[color:var(--text-primary)]">
      <Toaster theme="dark" richColors closeButton position="bottom-right" />

      <div className="mx-auto flex min-h-dvh w-full max-w-[94rem] gap-4 px-3 py-3 sm:px-4 sm:py-4">
        {isDesktopHistoryVisible ? (
          <aside className="hidden min-h-[calc(100dvh-2rem)] w-[18.5rem] shrink-0 xl:block">
            <HistoryPanel
              groups={activeGroups}
              archivedGroups={archivedGroups}
              activeId={activeId}
              canCreateThread={Boolean(active?.presenceId)}
              onSelectSession={setActiveId}
              onCreateSession={createSession}
              onCreateThread={() => void createThreadFromActive()}
              onArchiveGroup={archiveGroup}
              onRestoreGroup={restoreGroup}
              onDeleteGroup={deleteGroup}
              collapsedGroupKeys={collapsedGroupKeys}
              onToggleGroup={toggleGroup}
            />
          </aside>
        ) : null}

        <Surface className="chat-stage grid min-h-[calc(100dvh-1.5rem)] w-full flex-1 grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:min-h-[calc(100dvh-2rem)]">
          <ChatHeader
            assistantName={name}
            active={active}
            warmup={warmup}
            onOpenHistory={() => setHistoryOpen(true)}
            onOpenInspect={() => void openInspect()}
            onCreateSession={createSession}
            historyAlwaysVisible={isDesktopHistoryVisible}
          />

          <TranscriptPanel
            messages={messages}
            assistantName={name}
            busy={busy}
            showFirstRunGlow={showFirstRunGlow}
            inflightSessionId={inflightSessionId}
            activeId={activeId}
            endRef={endRef}
            scrollViewportRef={messageScrollViewportRef}
          />

          <ComposerDeck
            input={input}
            setInput={setInput}
            canSend={canSend}
            onSend={() => void send()}
            onCreateThread={() => void createThreadFromActive()}
            onCopyTranscript={() => void copyTranscript()}
            canCreateThread={Boolean(active?.presenceId)}
            canCopyTranscript={Boolean(active && active.messages.length > 0)}
            busy={busy}
            warmup={warmup}
            notice={notice}
          />
        </Surface>
      </div>

      <Sheet open={isDesktopHistoryVisible ? false : historyOpen} onOpenChange={setHistoryOpen}>
        <SheetContent side="left" className="w-[min(92vw,24rem)] p-4" title="Chat history">
          <HistoryPanel
            groups={activeGroups}
            archivedGroups={archivedGroups}
            activeId={activeId}
            canCreateThread={Boolean(active?.presenceId)}
            onSelectSession={setActiveId}
            onCreateSession={createSession}
            onCreateThread={() => void createThreadFromActive()}
            onArchiveGroup={archiveGroup}
            onRestoreGroup={restoreGroup}
            onDeleteGroup={deleteGroup}
            collapsedGroupKeys={collapsedGroupKeys}
            onToggleGroup={toggleGroup}
            onAfterAction={() => setHistoryOpen(false)}
            reserveCloseSpace
          />
        </SheetContent>
      </Sheet>

      <Sheet
        open={inspectOpen}
        onOpenChange={(open) => {
          setInspectOpen(open);
          if (open) void refreshDebug();
        }}
      >
        <SheetContent side="right" className="w-[min(92vw,28rem)] p-4" title="Inspect">
          <InspectPanel
            session={active}
            state={debugState}
            warmup={warmup}
            onRefreshDebug={() => void refreshDebug()}
            reserveCloseSpace
          />
        </SheetContent>
      </Sheet>
    </main>
  );
}
