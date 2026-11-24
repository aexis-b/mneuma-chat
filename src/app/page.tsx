"use client";

import {
  Archive,
  ArchiveRestore,
  ArrowUp,
  Brain,
  Check,
  ChevronDown,
  Copy,
  GitBranch,
  PanelLeft,
  RefreshCcw,
  SquarePen,
  Trash2,
} from "lucide-react";
import type { CSSProperties } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Toaster, toast } from "sonner";
import spinners from "unicode-animations";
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
  presenceName?: string;
  presenceGradient?: string;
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

type ThinkingStage = {
  label: string;
  spinner: keyof typeof spinners;
};

const THINKING_STAGES: ThinkingStage[] = [
  { label: "Attuning to this turn", spinner: "rain" },
  { label: "Searching memory", spinner: "scan" },
  { label: "Checking persona context", spinner: "cascade" },
  { label: "Shaping the reply", spinner: "helix" },
  { label: "Writing", spinner: "dna" },
];

const PRESENCE_GRADIENTS = [
  ["#ec4899", "#8b5cf6", "#06b6d4"],
  ["#f97316", "#facc15", "#22c55e"],
  ["#14b8a6", "#3b82f6", "#a855f7"],
  ["#fb7185", "#f59e0b", "#84cc16"],
  ["#38bdf8", "#6366f1", "#d946ef"],
  ["#2dd4bf", "#a3e635", "#f472b6"],
  ["#f43f5e", "#c084fc", "#60a5fa"],
  ["#10b981", "#06b6d4", "#f59e0b"],
];

const WARMUP_TIPS = [
  {
    title: "Spawning a presence.",
    body: "Mneuma is setting up a fresh persona, memory lane, and first thread.",
  },
  {
    title: "Continuity starts before the first reply.",
    body: "The presence is being prepared so future turns can carry context forward.",
  },
  {
    title: "Each presence keeps its own memory.",
    body: "Preferences, habits, and constraints stay attached to the persona you are building with.",
  },
  {
    title: "Mneuma listens for durable details.",
    body: "Useful facts can surface later without turning every message into a permanent note.",
  },
  {
    title: "Threads branch without losing the person.",
    body: "Start a new angle while keeping the same presence and continuity behind it.",
  },
  {
    title: "The right panel shows the hidden work.",
    body: "Memory, posture, and next-move signals appear there once the presence is live.",
  },
];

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
  return (
    "sess_" +
    Math.random().toString(16).slice(2) +
    "_" +
    Date.now().toString(16)
  );
}

function makePresenceGradient() {
  const colors =
    PRESENCE_GRADIENTS[Math.floor(Math.random() * PRESENCE_GRADIENTS.length)] ??
    PRESENCE_GRADIENTS[0];
  const angle = 120 + Math.floor(Math.random() * 120);
  return `linear-gradient(${angle}deg, ${colors.join(", ")})`;
}

function gradientFromPresenceId(presenceId: string) {
  if (!presenceId) return makePresenceGradient();
  let hash = 0;
  for (const char of presenceId) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  const colors =
    PRESENCE_GRADIENTS[Math.abs(hash) % PRESENCE_GRADIENTS.length] ??
    PRESENCE_GRADIENTS[0];
  const angle = 120 + (Math.abs(hash) % 120);
  return `linear-gradient(${angle}deg, ${colors.join(", ")})`;
}

function isLegacyPresenceGradient(value: string) {
  const normalized = value.toLowerCase();
  return (
    normalized.includes("#010101") ||
    normalized.includes("rgb(1, 1, 1)") ||
    normalized.includes("#f0f0f0") ||
    normalized.includes("rgb(240, 240, 240)")
  );
}

function normalizePresenceGradient(value: unknown, presenceId: string) {
  if (
    typeof value === "string" &&
    value.trim() &&
    !isLegacyPresenceGradient(value)
  ) {
    return value;
  }
  return presenceId
    ? gradientFromPresenceId(presenceId)
    : makePresenceGradient();
}

function gradientShadeRgb(gradient: string | undefined) {
  const colors = [...(gradient || "").matchAll(/#([0-9a-f]{6})\b/gi)].map(
    (match) => match[1],
  );
  if (!colors.length) return "240 240 240";

  const totals = colors.reduce(
    (acc, color) => {
      acc.r += Number.parseInt(color.slice(0, 2), 16);
      acc.g += Number.parseInt(color.slice(2, 4), 16);
      acc.b += Number.parseInt(color.slice(4, 6), 16);
      return acc;
    },
    { r: 0, g: 0, b: 0 },
  );
  const count = colors.length;
  const average = {
    r: totals.r / count / 255,
    g: totals.g / count / 255,
    b: totals.b / count / 255,
  };
  const max = Math.max(average.r, average.g, average.b);
  const min = Math.min(average.r, average.g, average.b);
  const lightness = (max + min) / 2;
  const delta = max - min;
  const saturation =
    delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  let hue = 0;

  if (delta !== 0) {
    if (max === average.r) hue = ((average.g - average.b) / delta) % 6;
    else if (max === average.g) hue = (average.b - average.r) / delta + 2;
    else hue = (average.r - average.g) / delta + 4;
    hue *= 60;
    if (hue < 0) hue += 360;
  }

  const boostedSaturation = clamp01(saturation * 1.35);
  const boostedLightness = clamp01(lightness + 0.08);
  const chroma = (1 - Math.abs(2 * boostedLightness - 1)) * boostedSaturation;
  const x = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = boostedLightness - chroma / 2;
  const [r1, g1, b1] =
    hue < 60
      ? [chroma, x, 0]
      : hue < 120
        ? [x, chroma, 0]
        : hue < 180
          ? [0, chroma, x]
          : hue < 240
            ? [0, x, chroma]
            : hue < 300
              ? [x, 0, chroma]
              : [chroma, 0, x];

  return `${Math.round((r1 + m) * 255)} ${Math.round(
    (g1 + m) * 255,
  )} ${Math.round((b1 + m) * 255)}`;
}

function presenceShadeStyle(gradient: string | undefined): CSSProperties {
  return {
    "--presence-shade-rgb": gradientShadeRgb(gradient),
  } as CSSProperties;
}

function getWarmupTip(session: ChatSession | null) {
  const seed = session?.createdAt ?? Date.now();
  return WARMUP_TIPS[Math.abs(seed) % WARMUP_TIPS.length] ?? WARMUP_TIPS[0];
}

function clamp01(n: number) {
  return Math.max(0, Math.min(1, n));
}

function escapeMarkdown(s: string) {
  return s.replace(/\\/g, "\\\\").replace(/([*_`~])/g, "\\$1");
}

function alignGreetingName(messages: Msg[], presenceName?: string) {
  const name = presenceName?.trim();
  if (!name || !messages.length) return messages;
  const [first, ...rest] = messages;
  if (first.role !== "assistant") return messages;
  if (!/\b(?:i['’]?m|i am)\s+[A-Z][A-Za-z'-]*/i.test(first.content)) {
    return messages;
  }
  const nextContent = first.content.replace(
    /\b(I['’]?m|I am)\s+[A-Z][A-Za-z'-]*/i,
    `$1 ${name}`,
  );
  if (nextContent === first.content) return messages;
  return [
    {
      ...first,
      content: nextContent,
    },
    ...rest,
  ];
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

function explainMove(value: string) {
  const normalized = value.toLowerCase().replace(/\s+/g, "_");
  if (normalized.includes("micro_ack_then_answer"))
    return "Acknowledge first, then answer.";
  if (normalized.includes("clarify"))
    return "Ask one clarifying question before answering.";
  if (normalized.includes("answer")) return "Answer directly.";
  return humanize(value);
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
  const content = formatRecallSnippet(
    String(item.content ?? item.text ?? item.summary ?? ""),
  );
  const lowered = content.toLowerCase();

  if (
    /\bprefer\b|\blove\b|\blike\b|\badore\b|\bfavorite\b|\bfavourite\b/.test(
      lowered,
    )
  ) {
    return "Preference";
  }
  if (/\bcollect\b|\balways\b|\busually\b|\btend to\b|\bkeep\b/.test(lowered)) {
    return "Habit";
  }
  if (
    /\bneed\b|\bavoid\b|\bcan'?t\b|\bcannot\b|\bloathe\b|\ballergic\b/.test(
      lowered,
    )
  ) {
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
  const content = String(
    item.content ?? item.text ?? item.summary ?? "",
  ).trim();
  const normalized = content.toLowerCase();
  const personaSignals = [
    '"temperament":',
    '"habits":',
    '"boundaries":',
    '"opinions":',
    "constructed_backstory",
  ];

  if (!content) return false;
  if (
    kind === "world" &&
    (normalized.startsWith("name ") || normalized.startsWith("persona seed"))
  )
    return false;
  if (normalized.includes("persona seed")) return false;
  if (personaSignals.some((signal) => normalized.includes(signal)))
    return false;
  return true;
}

function getProductRecallItems(state: unknown) {
  return getRecallItems(state)
    .filter(
      (item): item is Record<string, unknown> =>
        !!item && typeof item === "object",
    )
    .filter(isProductWorthRecall);
}

function getProductRecallItem(state: unknown) {
  return getProductRecallItems(state)[0] || null;
}

function getLensEntries(state: unknown) {
  const lens =
    (getStateValue(state, ["lens", "current_lens"]) as
      | Record<string, unknown>
      | undefined) ||
    (getStateValue(state, ["inner", "inner_state", "lens_parameters"]) as
      | Record<string, unknown>
      | undefined) ||
    (getStateValue(state, ["inner", "current_lens"]) as
      | Record<string, unknown>
      | undefined) ||
    (getStateValue(state, ["inner", "lens_parameters"]) as
      | Record<string, unknown>
      | undefined) ||
    (getStateValue(state, ["inner", "lens_snapshot"]) as
      | Record<string, unknown>
      | undefined) ||
    {};

  return Object.entries(lens)
    .filter(([key, value]) => !key.startsWith("_") && typeof value === "number")
    .map(([key, value]) => [key, Number(value)] as [string, number])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
}

function getThreadList(state: unknown) {
  return (
    (getStateValue(state, ["threads", "threads"]) as
      | Array<Record<string, unknown>>
      | undefined) || []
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
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([key, entry]) => {
        if (entry == null || entry === false) return [];
        if (typeof entry === "string") {
          const trimmed = entry.trim();
          return trimmed ? [`${humanize(key)}: ${trimmed}`] : [];
        }
        if (typeof entry === "number") return [`${humanize(key)}: ${entry}`];
        if (Array.isArray(entry)) {
          return toListOfStrings(entry).map(
            (line) => `${humanize(key)}: ${line}`,
          );
        }
        return [];
      },
    );
  }

  return [];
}

function collectContinuityNotes(state: unknown) {
  const continuity =
    (getStateValue(state, ["inner", "inner_state", "continuity_ledger"]) as
      | Record<string, unknown>
      | undefined) ||
    (getStateValue(state, ["inner", "continuity_ledger"]) as
      | Record<string, unknown>
      | undefined) ||
    {};
  const latestInteraction =
    (getStateValue(state, [
      "inner",
      "inner_state",
      "latest_interaction_state",
    ]) as Record<string, unknown> | undefined) || {};

  const groups = [
    {
      label: "Open loops",
      sources: [
        continuity.open_loops,
        continuity.openLoop,
        latestInteraction.open_loops,
      ],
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
      lines: group.sources
        .flatMap((source) => toListOfStrings(source))
        .slice(0, 4),
    }))
    .filter((group) => group.lines.length > 0);
}

function getRecallReason(item: Record<string, unknown> | null) {
  if (!item)
    return "A stronger recalled detail will appear here once continuity has more to work with.";

  const label = getRecallBadgeLabel(item);
  if (label === "Constraint")
    return "This surfaced because it can change how the assistant responds or plans next steps.";
  if (label === "Habit")
    return "This surfaced because recurring behavior helps continuity feel earned instead of generic.";
  if (label === "Preference")
    return "This surfaced because taste is one of the fastest ways to make future replies feel personal.";
  if (label === "Identity")
    return "This surfaced because stable identity cues anchor the relationship across threads.";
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
  if (warmup.status === "running")
    return "Mneuma is instantiating the current presence and thread.";
  if (warmup.status === "ready") return "Continuity is live for this session.";
  if (warmup.status === "failed")
    return warmup.lastError || "The presence did not finish booting.";
  return "Start a turn to let continuity settle in.";
}

function buildViewState(
  session: ChatSession | null,
  state: unknown,
  warmup: WarmupState,
): ViewState {
  const presence =
    (getStateValue(state, ["presence", "presence"]) as
      | Record<string, unknown>
      | undefined) ||
    (getStateValue(state, ["presence"]) as
      | Record<string, unknown>
      | undefined) ||
    {};
  const thread =
    (getStateValue(state, ["thread", "thread"]) as
      | Record<string, unknown>
      | undefined) ||
    (getStateValue(state, ["thread"]) as Record<string, unknown> | undefined) ||
    {};
  const latestInteraction =
    (getStateValue(state, [
      "inner",
      "inner_state",
      "latest_interaction_state",
    ]) as Record<string, unknown> | undefined) || {};
  const continuity =
    (getStateValue(state, ["inner", "inner_state", "continuity_ledger"]) as
      | Record<string, unknown>
      | undefined) || {};
  const continuityHands =
    (continuity.hands as Record<string, unknown> | undefined) || {};

  const recall = getProductRecallItem(state);
  const recallSource =
    recall?.source && typeof recall.source === "object"
      ? (recall.source as Record<string, unknown>)
      : null;
  const recallSourcePath =
    typeof recallSource?.path === "string"
      ? recallSource.path.split("/").slice(-2).join("/")
      : "No provenance yet";

  return {
    presenceId: String(
      presence.presence_id ?? session?.presenceId ?? "",
    ).trim(),
    threadId: String(thread.thread_id ?? session?.threadId ?? "").trim(),
    threadTitle: String(thread.title ?? session?.title ?? "Main thread"),
    presenceStatus: humanize(
      String(thread.status ?? presence.status ?? warmup.status ?? "active"),
    ),
    moodMode: humanize(
      String(
        getStateValue(state, ["mood", "current_mode"]) ??
          getStateValue(state, ["mood", "mood_state", "mode"]) ??
          getStateValue(state, ["inner", "mood_state", "mode"]) ??
          "calibrating",
      ),
    ),
    personaMode: humanize(String(latestInteraction.persona_mode ?? "present")),
    recommendedMove: humanize(
      String(
        continuityHands.recommended_move ??
          latestInteraction.recommended_move ??
          "micro_ack_then_answer",
      ),
    ),
    warmth: humanize(
      String(
        continuityHands.warmth_level ??
          latestInteraction.warmth_level ??
          "steady",
      ),
    ),
    directness: humanize(
      String(
        continuityHands.directness_level ??
          latestInteraction.directness_level ??
          "clear",
      ),
    ),
    timeBucket: humanize(
      String(latestInteraction.time_bucket ?? "current turn"),
    ),
    subtextHypothesis:
      typeof latestInteraction.subtext_hypothesis === "string"
        ? latestInteraction.subtext_hypothesis
        : null,
    recall,
    recallText: recall
      ? formatRecallSnippet(
          String(recall.content ?? recall.text ?? recall.summary ?? ""),
        )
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
  const presenceName = session.presenceName?.trim();
  if (presenceName) return presenceName;
  const title = session.title.trim();
  if (!title || title === "New chat")
    return session.presenceId ? "Untitled presence" : "Draft chat";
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
      existing.latestCreatedAt = Math.max(
        existing.latestCreatedAt,
        session.createdAt,
      );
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
    activeGroups: normalized.filter(
      (group) => !archivedKeys.includes(group.key),
    ),
    archivedGroups: normalized.filter((group) =>
      archivedKeys.includes(group.key),
    ),
  };
}

function Surface({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("bg-[color:var(--surface-1)]", className)} {...props}>
      {children}
    </div>
  );
}

function Eyebrow({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "text-[11px] font-medium text-[color:var(--text-muted)]",
        className,
      )}
    >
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
        "inline-flex h-5 items-center rounded-[var(--radius-sm)] px-1.5 text-[10px] font-medium tabular-nums",
        tone === "default" &&
          "bg-[color:var(--surface-2)] text-[color:var(--text-secondary)]",
        tone === "accent" &&
          "bg-[color:var(--surface-accent)] text-[color:var(--background)]",
        tone === "success" && "bg-[#dcebdd] text-[#0b3d17]",
        tone === "error" && "bg-[#f1dede] text-[#6d1010]",
      )}
    >
      {label}
    </span>
  );
}

function useUnicodeSpinner(
  active: boolean,
  name: keyof typeof spinners = "braille",
) {
  const spinner = spinners[name] ?? spinners.braille;
  const [frame, setFrame] = useState(0);

  useEffect(() => {
    setFrame(0);
    if (!active) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const timer = window.setInterval(() => {
      setFrame((current) => (current + 1) % spinner.frames.length);
    }, spinner.interval);

    return () => window.clearInterval(timer);
  }, [active, spinner.frames.length, spinner.interval]);

  return spinner.frames[frame % spinner.frames.length];
}

function useThinkingStage(active: boolean) {
  const [stageIndex, setStageIndex] = useState(0);

  useEffect(() => {
    setStageIndex(0);
    if (!active) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const timer = window.setInterval(() => {
      setStageIndex((current) =>
        Math.min(current + 1, THINKING_STAGES.length - 1),
      );
    }, 1400);

    return () => window.clearInterval(timer);
  }, [active]);

  return THINKING_STAGES[stageIndex] ?? THINKING_STAGES[0];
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
        "inline-flex min-h-8 items-center justify-center gap-1.5 rounded-[var(--radius-sm)] px-2 text-sm font-medium transition-[background-color,color,transform] duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)] focus-visible:ring-offset-0 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-35",
        tone === "default" &&
          "bg-transparent text-[color:var(--text-primary)] hover:bg-[color:var(--surface-2)]",
        tone === "accent" &&
          "bg-[color:var(--surface-accent)] text-[color:var(--background)] hover:bg-[color:var(--surface-accent-strong)]",
        tone === "ghost" &&
          "bg-transparent text-[color:var(--text-secondary)] hover:bg-[color:var(--surface-2)] hover:text-[color:var(--text-primary)]",
        className,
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
        "icon-soft inline-flex size-8 items-center justify-center rounded-[var(--radius-sm)] bg-transparent text-[color:var(--text-secondary)] hover:bg-[color:var(--surface-2)] hover:text-[color:var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)]",
        className,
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
      className="rounded-[var(--radius-panel)] border border-[color:var(--border-soft)] bg-[color:var(--surface-2)]"
      open={defaultOpen}
    >
      <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-3 px-3 py-2 text-sm font-medium text-[color:var(--text-primary)] marker:hidden">
        <span>{label}</span>
        <ChevronDownIcon className="text-[color:var(--text-muted)]" />
      </summary>
      <div className="border-t border-[color:var(--border-soft)] p-3">
        {children}
      </div>
    </details>
  );
}

function EmptyHint({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-[var(--radius-panel)] border border-dashed border-[color:var(--border-soft)] bg-[color:var(--surface-2)] px-4 py-4">
      <div className="text-sm font-medium text-[color:var(--text-primary)]">
        {title}
      </div>
      <p className="mt-1 text-sm leading-6 text-[color:var(--text-secondary)]">
        {body}
      </p>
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
      <IconButton
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label="Open new thread menu"
        title="New"
      >
        <SquarePen className="size-4" />
      </IconButton>

      {open ? (
        <div className="absolute right-0 top-full z-20 mt-2 w-max rounded-[var(--radius-sm)] border border-[color:var(--border-soft)] bg-white p-1 shadow-[0_18px_42px_rgba(1,1,1,0.10)]">
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onCreateSession();
            }}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-md px-2 py-1.5 text-left !text-xs font-normal leading-4 text-[color:var(--text-primary)] hover:bg-[color:var(--surface-2)]"
          >
            <span
              aria-hidden="true"
              className="mneuma-icon-mark size-4 shrink-0 text-[color:var(--text-primary)]"
            />
            New presence
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onCreateThread();
            }}
            disabled={!canCreateThread}
            className="flex w-full items-center gap-2 whitespace-nowrap rounded-md px-2 py-1.5 text-left !text-xs font-normal leading-4 text-[color:var(--text-primary)] hover:bg-[color:var(--surface-2)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            <SquarePen className="size-4 shrink-0" />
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
  activeGradient,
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
  activeGradient?: string;
  reserveCloseSpace?: boolean;
}) {
  const hasDraftGroup = groups.some((group) => group.isDraft);
  const spawnSpinner = useUnicodeSpinner(hasDraftGroup, "cascade");

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className={cn("space-y-2 pt-2.5", reserveCloseSpace && "pr-10")}>
        <div className="app-top-row flex justify-between gap-3">
          <div>
            <h2 className="sr-only">Mneuma</h2>
            <span
              aria-hidden="true"
              className="mneuma-gradient-mark block h-8 w-8"
              style={{
                backgroundImage:
                  activeGradient ||
                  gradientFromPresenceId(activeId || "mneuma"),
              }}
            />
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
        {archivedGroups.length ? (
          <StatusBadge label={`${archivedGroups.length} archived`} />
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        <ScrollArea className="h-full">
          <div className="space-y-1 py-1">
            {groups.map((group) => {
              const isCollapsed = collapsedGroupKeys.includes(group.key);
              const activeInGroup = group.sessions.some(
                (session) => session.id === activeId,
              );
              const firstSession = group.sessions[0];

              if (group.isDraft && firstSession) {
                return (
                  <button
                    key={group.key}
                    type="button"
                    aria-current={activeInGroup ? "page" : undefined}
                    onClick={() => {
                      onSelectSession(firstSession.id);
                      onAfterAction?.();
                    }}
                    className="spawning-presence-row presence-row relative flex w-full items-start gap-3 overflow-hidden rounded-[var(--radius-panel)] border border-[color:var(--border-soft)] px-3 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)]"
                  >
                    <span
                      className="mt-1 inline-flex w-[4ch] shrink-0 justify-start font-mono text-[11px] leading-none text-[color:var(--text-muted)]"
                      aria-hidden="true"
                    >
                      {spawnSpinner}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium text-[color:var(--text-primary)]">
                        Spawning a presence
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] text-[color:var(--text-muted)]">
                        Your chat will start soon...
                      </span>
                    </span>
                  </button>
                );
              }

              return (
                <div
                  key={group.key}
                  className="presence-row rounded-[var(--radius-sm)]"
                >
                  <div className="group flex items-start gap-1.5 px-1.5 py-1.5">
                    <button
                      type="button"
                      onClick={() => onToggleGroup(group.key)}
                      aria-label={
                        isCollapsed
                          ? "Expand presence group"
                          : "Collapse presence group"
                      }
                      className="icon-soft mt-0.5 inline-flex size-7 items-center justify-center rounded-[var(--radius-sm)] text-[color:var(--text-muted)] hover:bg-[color:var(--surface-2)] hover:text-[color:var(--text-primary)]"
                    >
                      <ChevronDown
                        className={cn(
                          "size-4 transition-transform duration-150",
                          isCollapsed && "-rotate-90",
                        )}
                      />
                    </button>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <div className="truncate text-sm font-medium text-[color:var(--text-primary)]">
                          {group.title}
                        </div>
                        {activeInGroup ? (
                          <StatusBadge label="Current" tone="accent" />
                        ) : null}
                      </div>
                      <div className="mt-0.5 flex flex-wrap gap-2 text-[11px] text-[color:var(--text-muted)] tabular-nums">
                        <span>
                          {group.sessions.length} thread
                          {group.sessions.length === 1 ? "" : "s"}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                      {!group.isDraft ? (
                        <IconButton
                          type="button"
                          aria-label="Archive presence"
                          onClick={() => onArchiveGroup(group.key)}
                          className="size-7"
                        >
                          <Archive className="size-3.5" />
                        </IconButton>
                      ) : null}
                    </div>
                  </div>
                  {!isCollapsed ? (
                    <div className="pb-1 pl-9 pr-1">
                      <div className="space-y-0.5">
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
                                "flex w-full items-start justify-between gap-3 rounded-[var(--radius-sm)] px-2 py-2 text-left transition-[background-color,color] duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)]",
                                active
                                  ? "bg-[color:var(--surface-accent)] text-[color:var(--background)] shadow-[inset_0_0_0_1px_rgb(1_1_1_/_10%)]"
                                  : "bg-transparent",
                              )}
                            >
                              <div className="min-w-0">
                                <div
                                  className={cn(
                                    "line-clamp-1 text-sm [overflow-wrap:anywhere]",
                                    active
                                      ? "text-[color:var(--background)]"
                                      : "text-[color:var(--text-primary)]",
                                  )}
                                >
                                  {session.title || "Untitled thread"}
                                </div>
                                <div
                                  className={cn(
                                    "mt-0.5 flex flex-wrap gap-2 text-[11px] tabular-nums",
                                    active
                                      ? "text-[rgb(240_240_240_/_68%)]"
                                      : "text-[color:var(--text-muted)]",
                                  )}
                                >
                                  <span>
                                    {formatSessionStamp(session.createdAt)}
                                  </span>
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
                      className="flex items-start justify-between gap-3 rounded-[var(--radius-panel)] border border-[color:var(--border-soft)] bg-[color:var(--surface-1)] px-3 py-3"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-[color:var(--text-primary)]">
                          {group.title}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-2 text-[11px] text-[color:var(--text-muted)] tabular-nums">
                          <span>{group.subtitle}</span>
                          <span>
                            {group.sessions.length} thread
                            {group.sessions.length === 1 ? "" : "s"}
                          </span>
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
      </div>
    </div>
  );
}

function MemoryCard({ view }: { view: ViewState }) {
  return (
    <InspectCard title="Surfaced memory">
      {view.recall ? (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <StatusBadge
              label={getRecallBadgeLabel(view.recall)}
              tone="accent"
            />
            {view.recallConfidenceLabel ? (
              <StatusBadge label={view.recallConfidenceLabel} />
            ) : null}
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
              <p className="mt-1 tabular-nums [overflow-wrap:anywhere]">
                {view.recallSourcePath}
              </p>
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
  onRefreshDebug: () => void | Promise<void>;
  reserveCloseSpace?: boolean;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const view = buildViewState(session, state, warmup);
  const showContinuity =
    view.continuityNotes.length > 0 || view.threadList.length > 0;
  const warmupTone =
    warmup.status === "failed"
      ? "error"
      : warmup.status === "ready"
        ? "success"
        : "default";
  const hasRecall = Boolean(view.recall);
  const personaName =
    session?.presenceName ||
    (session?.title !== "Greeting" ? session?.title : "") ||
    "Mneuma";
  const presenceGradient =
    session?.presenceGradient ||
    gradientFromPresenceId(session?.presenceId || personaName);

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await Promise.all([
        Promise.resolve(onRefreshDebug()),
        new Promise((resolve) => window.setTimeout(resolve, 1000)),
      ]);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-5">
      <div
        className={cn(
          "app-top-row flex justify-between gap-3",
          reserveCloseSpace && "pr-10",
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="mneuma-gradient-mark size-5 shrink-0"
            style={{ backgroundImage: presenceGradient }}
          />
          <h2 className="truncate text-base font-semibold text-[color:var(--text-primary)]">
            {personaName}
          </h2>
        </div>
        <IconButton
          type="button"
          aria-label="Refresh HUD"
          title="Refresh"
          onClick={() => void handleRefresh()}
        >
          <RefreshCcw
            className={cn(
              "size-4",
              refreshing && "animate-spin [animation-direction:reverse]",
            )}
          />
        </IconButton>
      </div>

      <ScrollArea className="inspect-scroll-area min-h-0 flex-1">
        <div className="space-y-6 pb-1 pr-3">
          <section className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-[color:var(--text-primary)] [overflow-wrap:anywhere]">
                {view.threadTitle || "Main thread"}
              </h3>
              <StatusBadge label={getWarmupLabel(warmup)} tone={warmupTone} />
            </div>
            <p className="text-sm leading-6 text-[color:var(--text-secondary)]">
              {getWarmupDetail(warmup)}
            </p>
          </section>

          <section className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <div className="text-[11px] text-[color:var(--text-muted)]">
                  Mode
                </div>
                <div className="mt-0.5 text-sm font-medium text-[color:var(--text-primary)]">
                  {humanize(view.moodMode)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[color:var(--text-muted)]">
                  Tone
                </div>
                <div className="mt-0.5 text-sm font-medium text-[color:var(--text-primary)]">
                  {humanize(view.warmth)}
                </div>
              </div>
            </div>
            <div className="rounded-[var(--radius-sm)] bg-[color:var(--surface-2)] px-3 py-2">
              <div className="text-[11px] text-[color:var(--text-muted)]">
                Next move
              </div>
              <p className="mt-1 text-sm leading-6 text-[color:var(--text-primary)]">
                {explainMove(view.recommendedMove)}
              </p>
            </div>
            {view.subtextHypothesis ? (
              <p className="text-sm leading-6 text-[color:var(--text-secondary)]">
                {view.subtextHypothesis}
              </p>
            ) : null}
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold text-[color:var(--text-primary)]">
              Memory
            </h3>
            {hasRecall ? (
              <div className="space-y-2">
                <p className="text-sm leading-6 text-[color:var(--text-primary)] [overflow-wrap:anywhere]">
                  {view.recallText}
                </p>
                <p className="text-xs leading-5 text-[color:var(--text-muted)]">
                  {view.recallReason}
                </p>
              </div>
            ) : (
              <p className="text-sm leading-6 text-[color:var(--text-secondary)]">
                Nothing surfaced for this turn yet.
              </p>
            )}
          </section>

          {showContinuity ? (
            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-[color:var(--text-primary)]">
                Continuity
              </h3>
              {view.continuityNotes.length ? (
                <div className="space-y-3">
                  {view.continuityNotes.map((group) => (
                    <div key={group.label} className="space-y-2">
                      <div className="text-xs font-medium text-[color:var(--text-muted)]">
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
                <div className="space-y-1.5">
                  {view.threadList.slice(0, 6).map((item) => {
                    const isCurrent =
                      String(item.thread_id || "") === view.threadId;
                    return (
                      <div
                        key={String(item.thread_id || item.title)}
                        className={cn(
                          "rounded-[var(--radius-sm)] px-3 py-2",
                          isCurrent
                            ? "bg-[color:var(--surface-accent)]"
                            : "bg-[color:var(--surface-2)]",
                        )}
                      >
                        <div
                          className={cn(
                            "text-sm font-medium [overflow-wrap:anywhere]",
                            isCurrent
                              ? "text-[color:var(--background)]"
                              : "text-[color:var(--text-primary)]",
                          )}
                        >
                          {String(item.title || "Untitled thread")}
                        </div>
                        <div
                          className={cn(
                            "mt-1 text-xs tabular-nums [overflow-wrap:anywhere]",
                            isCurrent
                              ? "text-[rgb(240_240_240_/_68%)]"
                              : "text-[color:var(--text-muted)]",
                          )}
                        >
                          {humanize(String(item.status || "active"))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </section>
          ) : null}

          <section className="space-y-2">
            {view.lensEntries.length ? (
              <div className="rounded-[var(--radius-sm)] bg-[color:var(--surface-2)] px-3 py-2">
                <div className="text-[11px] text-[color:var(--text-muted)]">
                  Response lens
                </div>
                <div className="mt-3 space-y-3">
                  {view.lensEntries.map(([key, value]) => (
                    <LensRow key={key} label={key} value={value} />
                  ))}
                </div>
              </div>
            ) : null}
            {warmup.lastError ? (
              <p className="rounded-[var(--radius-sm)] bg-[#f1dede] px-3 py-2 text-sm leading-6 text-[#6d1010]">
                {warmup.lastError}
              </p>
            ) : null}
            {warmup.lastError ? (
              <Disclosure label="Error detail">
                <ScrollArea className="h-[18rem] rounded-[var(--radius-panel)] border border-[color:var(--border-soft)] bg-[color:var(--surface-3)]">
                  <pre className="p-3 text-[11px] leading-5 text-[color:var(--text-secondary)]">
                    {warmup.lastError}
                  </pre>
                </ScrollArea>
              </Disclosure>
            ) : null}
          </section>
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
  messageKey,
  copiedKey,
  onCopy,
  onBranch,
}: {
  role: Msg["role"];
  content: string;
  speaker: string;
  isLatestAssistant?: boolean;
  messageKey: string;
  copiedKey: string | null;
  onCopy: (content: string, key: string) => void;
  onBranch: () => void;
}) {
  const isUser = role === "user";
  const isCopied = copiedKey === messageKey;

  return (
    <div className={cn("flex", isUser ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "group/message flex max-w-[min(88%,44rem)] flex-col gap-1",
          isUser && "items-end",
        )}
      >
        <div
          className={cn(
            "text-[11px] font-medium text-[color:var(--text-muted)]",
            isUser && "sr-only",
          )}
        >
          {speaker}
        </div>
        <div
          className={cn(
            "message-bubble message-bubble-shell rounded-[var(--radius-sm)] px-3 py-2.5 text-sm leading-6 [overflow-wrap:anywhere] max-w-[500px] text-balance",
            isUser
              ? "bg-[color:var(--surface-accent)] text-[color:var(--background)]"
              : "bg-transparent text-[color:var(--text-primary)]",
            isLatestAssistant && "message-bubble-fresh",
          )}
        >
          <div>{content}</div>
          {!isUser ? (
            <div className="message-bubble-actions">
              <div>
                <div className="mt-1 flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={onBranch}
                    className="message-action relative inline-flex size-5 items-center justify-center rounded-[var(--radius-sm)] bg-transparent p-0 text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)]"
                    aria-label="Branch from this response"
                  >
                    <GitBranch className="size-3.5 shrink-0" />
                    <span className="message-action-tooltip" role="tooltip">
                      Branch
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onCopy(content, messageKey)}
                    className="message-action relative inline-flex size-5 items-center justify-center rounded-[var(--radius-sm)] bg-transparent p-0 text-[color:var(--text-muted)] hover:text-[color:var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--accent)]"
                    aria-label={isCopied ? "Response copied" : "Copy response"}
                  >
                    {isCopied ? (
                      <Check className="size-3.5" />
                    ) : (
                      <Copy className="size-3.5" />
                    )}
                    <span className="message-action-tooltip" role="tooltip">
                      Copy
                    </span>
                  </button>
                </div>
              </div>
            </div>
          ) : null}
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
  activeSession,
  copiedMessageKey,
  onCopyMessage,
  onBranchMessage,
  inflightSessionId,
  activeId,
  endRef,
  scrollViewportRef,
}: {
  messages: Msg[];
  assistantName: string;
  busy: boolean;
  showFirstRunGlow: boolean;
  activeSession: ChatSession | null;
  copiedMessageKey: string | null;
  onCopyMessage: (content: string, key: string) => void;
  onBranchMessage: () => void;
  inflightSessionId: string | null;
  activeId: string;
  endRef: React.RefObject<HTMLDivElement | null>;
  scrollViewportRef: React.RefObject<HTMLDivElement | null>;
}) {
  const showTypingBubble =
    busy && !showFirstRunGlow && inflightSessionId === activeId;
  const thinkingStage = useThinkingStage(showTypingBubble);
  const replySpinner = useUnicodeSpinner(
    showTypingBubble,
    thinkingStage.spinner,
  );
  const isBootingPresence =
    showFirstRunGlow || (!activeSession?.presenceId && busy);
  const warmupTip = getWarmupTip(activeSession);
  const isEmpty =
    messages.length === 0 && !showTypingBubble && !isBootingPresence;
  const latestAssistantIndex = [...messages]
    .map((message, index) => ({ message, index }))
    .filter(({ message }) => message.role === "assistant")
    .at(-1)?.index;

  return (
    <div className="min-h-0 h-full overflow-hidden">
      <ScrollArea viewportRef={scrollViewportRef} className="h-full">
        <div
          className="space-y-3 px-3 py-2.5 sm:px-5 sm:py-4"
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
        >
          {isBootingPresence ? (
            <div className="mx-auto flex min-h-[calc(100dvh-12rem)] w-full max-w-[32rem] items-center justify-center text-center">
              <div className="px-4 py-8">
                <div className="text-base font-semibold text-[color:var(--text-primary)]">
                  {warmupTip.title}
                </div>
                <p className="mt-2 text-sm leading-6 text-[color:var(--text-secondary)]">
                  {warmupTip.body}
                </p>
              </div>
            </div>
          ) : null}

          {isEmpty ? (
            <div className="mx-auto flex min-h-[40vh] w-full max-w-[30rem] items-center justify-center">
              <div className="w-full px-2 py-4">
                <div className="text-base font-semibold text-[color:var(--text-primary)]">
                  Ask something real.
                </div>
                <p className="mt-2 text-sm leading-6 text-[color:var(--text-secondary)]">
                  Try a concrete preference, decision, constraint, or open
                  question.
                </p>
                <div className="mt-3 border-l border-[color:var(--border-strong)] pl-3 text-sm leading-6 text-[color:var(--text-primary)]">
                  “I need help deciding whether to switch jobs this year.”
                </div>
              </div>
            </div>
          ) : null}

          {messages.map((message, index) => (
            <MessageBubble
              key={`${message.role}-${index}-${message.content.slice(0, 16)}`}
              messageKey={`${activeId}-${index}`}
              role={message.role}
              content={message.content}
              speaker={
                message.role === "user"
                  ? "You"
                  : assistantName === "..."
                    ? "Mneuma"
                    : assistantName
              }
              isLatestAssistant={index === latestAssistantIndex}
              copiedKey={copiedMessageKey}
              onCopy={onCopyMessage}
              onBranch={onBranchMessage}
            />
          ))}

          {showTypingBubble ? (
            <div className="flex justify-start">
              <div
                className="thinking-status inline-flex items-center gap-1.5 px-0 py-1 text-sm text-[color:var(--text-secondary)]"
                role="status"
                aria-live="polite"
                aria-atomic="true"
              >
                <span
                  className="inline-flex w-[4ch] justify-start font-mono text-[10px] leading-none"
                  aria-hidden="true"
                >
                  {replySpinner}
                </span>
                <span
                  key={thinkingStage.label}
                  className="thinking-status-label"
                >
                  {thinkingStage.label}
                </span>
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
}: {
  input: string;
  setInput: (value: string) => void;
  canSend: boolean;
  onSend: () => void;
}) {
  return (
    <div className="bg-white px-3 py-2.5 sm:px-5">
      <div className="relative">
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
          className="composer-input min-h-[5rem] max-h-40 w-full resize-none rounded-[var(--radius-panel)] border border-foreground/7 bg-white px-3 py-2.5 pr-7 text-balance text-sm leading-6 text-[color:var(--text-primary)] outline-none placeholder:text-[color:var(--text-muted)] [overflow-wrap:anywhere]"
        />
        <div className="absolute bottom-3.5 right-2.5 flex items-center gap-1">
          <ActionButton
            type="button"
            tone="accent"
            onClick={onSend}
            disabled={!canSend}
            aria-label="Send message"
            className="size-8 shrink-0 rounded-full px-0"
          >
            <ArrowUp className="size-4" />
          </ActionButton>
        </div>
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
  historyAlwaysVisible = false,
}: {
  assistantName: string;
  active: ChatSession | null;
  warmup: WarmupState;
  onOpenHistory: () => void;
  onOpenInspect: () => void;
  historyAlwaysVisible?: boolean;
}) {
  const isBootingPresence = warmup.status === "running" && !active?.presenceId;
  const warmupTone =
    warmup.status === "failed"
      ? "error"
      : warmup.status === "ready"
        ? "success"
        : "default";

  return (
    <div className="px-3 py-2.5">
      <div className="app-top-row flex justify-between gap-3">
        {isBootingPresence ? (
          <div className="min-h-7 flex-1" aria-hidden="true" />
        ) : (
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-base font-semibold text-[color:var(--text-primary)]">
                {active?.title || "New chat"}
              </h1>
              <StatusBadge label={getWarmupLabel(warmup)} tone={warmupTone} />
            </div>
            {assistantName === "..." ? (
              <p className="mt-0.5 truncate text-xs text-[color:var(--text-muted)]">
                Preparing presence
              </p>
            ) : null}
          </div>
        )}
        <div className="flex items-center gap-2">
          <IconButton
            type="button"
            aria-label="Open chat history"
            onClick={onOpenHistory}
            className={cn(historyAlwaysVisible && "md:hidden")}
          >
            <PanelLeft className="size-4" />
          </IconButton>
          <IconButton
            type="button"
            aria-label="Open inspect panel"
            onClick={onOpenInspect}
            className="size-7 rounded-[var(--radius-sm)]"
          >
            <Brain className="size-4" />
          </IconButton>
        </div>
      </div>
    </div>
  );
}

function ChevronDownIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn("size-4", className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function Home() {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [inflightSessionId, setInflightSessionId] = useState<string | null>(
    null,
  );
  const [name, setName] = useState<string>("...");

  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeId, setActiveId] = useState<string>("");

  const [isHydrated, setIsHydrated] = useState(false);
  const [shouldBootstrapFirstRun, setShouldBootstrapFirstRun] = useState(false);
  const [showFirstRunGlow, setShowFirstRunGlow] = useState(false);
  const [isDesktopHistoryVisible, setIsDesktopHistoryVisible] = useState(false);

  const active = useMemo(
    () => sessions.find((session) => session.id === activeId) || null,
    [sessions, activeId],
  );
  const messages = active?.messages ?? [];
  const activeAssistantName =
    active?.presenceName ||
    (active?.presenceId && active.title !== "Greeting" ? active.title : "") ||
    name;
  const activeGradient = active
    ? normalizePresenceGradient(active.presenceGradient, active.presenceId)
    : undefined;
  const activeShadeStyle = useMemo(
    () => presenceShadeStyle(activeGradient),
    [activeGradient],
  );

  const [debugState, setDebugState] = useState<unknown>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [inspectOpen, setInspectOpen] = useState(false);
  const [archivedGroupKeys, setArchivedGroupKeys] = useState<string[]>([]);
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<string[]>([]);
  const [notice, setNotice] = useState<InlineNotice | null>(null);
  const [copiedMessageKey, setCopiedMessageKey] = useState<string | null>(null);
  const [warmup, setWarmup] = useState<WarmupState>({
    status: "idle",
    startedAt: null,
    completedAt: null,
    retries: 0,
    lastError: "",
  });
  const chatStageStyle = useMemo(
    () =>
      ({
        gridTemplateColumns: inspectOpen
          ? "minmax(0, 1fr) 17rem"
          : "minmax(0, 1fr) 0rem",
      }) as CSSProperties,
    [inspectOpen],
  );
  const inspectStyle = useMemo(
    () =>
      ({
        opacity: inspectOpen ? 1 : 0,
        transform: inspectOpen ? "translateX(0)" : "translateX(0.5rem)",
        pointerEvents: inspectOpen ? "auto" : "none",
      }) as CSSProperties,
    [inspectOpen],
  );
  const isBootingPresence = warmup.status === "running" && !active?.presenceId;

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
  const bootstrapSeqRef = useRef(0);
  const chatAbortRef = useRef<AbortController | null>(null);
  const shouldAnimateScrollRef = useRef(false);

  const refreshDebug = useCallback(
    async (target?: {
      sessionId?: string;
      presenceId?: string;
      threadId?: string;
    }) => {
      const sessionId = target?.sessionId ?? activeId;
      const presenceId = target?.presenceId ?? active?.presenceId;
      const threadId = target?.threadId ?? active?.threadId;
      if (!sessionId) return;
      try {
        const res = await fetch("/api/state", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sessionId,
            presenceId,
            threadId,
            warmup: warmupRef.current,
          }),
        });
        const data = await res.json();
        setDebugState(data);
      } catch {
        // ignore
      }
    },
    [active?.presenceId, active?.threadId, activeId],
  );

  useEffect(() => {
    const viewport = messageScrollViewportRef.current;
    if (!viewport) return;

    const distanceFromBottom =
      viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
    const nearBottom = distanceFromBottom < 120;
    if (!nearBottom && !shouldAnimateScrollRef.current) return;

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    endRef.current?.scrollIntoView({
      behavior:
        prefersReducedMotion || !shouldAnimateScrollRef.current
          ? "auto"
          : "smooth",
      block: "end",
    });
    shouldAnimateScrollRef.current = false;
  }, [messages.length, busy]);

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  useEffect(() => {
    setSessions((prev) => {
      let changed = false;
      const next = prev.map((session) => {
        const aligned = alignGreetingName(
          session.messages,
          session.presenceName,
        );
        if (aligned === session.messages) return session;
        changed = true;
        return { ...session, messages: aligned };
      });
      return changed ? next : prev;
    });
  }, [sessions]);

  useEffect(() => {
    warmupRef.current = warmup;
  }, [warmup]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const mediaQuery = window.matchMedia("(min-width: 768px)");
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
          const normalized = parsed.map((session) => {
            const presenceId =
              typeof session.presenceId === "string" ? session.presenceId : "";
            const title =
              typeof session.title === "string" ? session.title : "New chat";
            const legacyGreetingTitle =
              presenceId &&
              title &&
              title !== "New chat" &&
              !title.includes("/");

            const presenceName =
              typeof session.presenceName === "string"
                ? session.presenceName
                : legacyGreetingTitle
                  ? title
                  : undefined;

            return {
              ...session,
              presenceId,
              threadId:
                typeof session.threadId === "string" ? session.threadId : "",
              title: legacyGreetingTitle ? "Greeting" : title,
              presenceName,
              presenceGradient: normalizePresenceGradient(
                session.presenceGradient,
                presenceId,
              ),
              messages: alignGreetingName(session.messages || [], presenceName),
            };
          });
          setSessions(normalized);
          setActiveId(normalized[0].id);
          if (!normalized[0].presenceId) setShouldBootstrapFirstRun(true);
          const maybeName = (
            normalized[0].presenceName ||
            normalized[0].title ||
            ""
          ).trim();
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
      presenceGradient: makePresenceGradient(),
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
      if (sessions.length)
        localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
    } catch {
      // ignore
    }
  }, [sessions]);

  useEffect(() => {
    try {
      localStorage.setItem(
        ARCHIVED_PRESENCES_KEY,
        JSON.stringify(archivedGroupKeys),
      );
    } catch {
      // ignore
    }
  }, [archivedGroupKeys]);

  useEffect(() => {
    try {
      localStorage.setItem(
        COLLAPSED_PRESENCES_KEY,
        JSON.stringify(collapsedGroupKeys),
      );
    } catch {
      // ignore
    }
  }, [collapsedGroupKeys]);

  useEffect(() => {
    if (!isHydrated || !shouldBootstrapFirstRun) return;
    const targetSessionId = activeId;
    if (!targetSessionId) return;
    const existingTarget = sessionsRef.current.find(
      (session) => session.id === targetSessionId,
    );
    if (!existingTarget || existingTarget.presenceId) {
      setShouldBootstrapFirstRun(false);
      return;
    }
    const bootstrapId = bootstrapSeqRef.current + 1;
    bootstrapSeqRef.current = bootstrapId;

    (async () => {
      setBusy(true);
      setShowFirstRunGlow(true);
      setNotice({
        tone: "neutral",
        message: "Instantiating a fresh presence and thread.",
      });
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
        const threadId = String(data?.threadId || "");

        const greeting = String(
          data?.greeting || `Hi, I'm ${nextName}—what's your name?`,
        );
        if (bootstrapSeqRef.current !== bootstrapId) return;

        setSessions((prev) => {
          const target = prev.find((session) => session.id === targetSessionId);
          if (!target) return prev;
          const presenceGradient = normalizePresenceGradient(
            target.presenceGradient,
            presenceId,
          );
          return prev.map((session) =>
            session.id === target.id
              ? {
                  ...session,
                  presenceId,
                  threadId,
                  title: "Greeting",
                  presenceName: nextName,
                  presenceGradient,
                  messages:
                    session.messages.length === 0
                      ? alignGreetingName(
                          [{ role: "assistant", content: greeting }],
                          nextName,
                        )
                      : alignGreetingName(session.messages, nextName),
                }
              : session,
          );
        });
        if (activeId === targetSessionId) setName(nextName);

        await refreshDebug({
          sessionId: targetSessionId,
          presenceId,
          threadId,
        });
        setWarmup((prev) => ({
          ...prev,
          status: "ready",
          completedAt: Date.now(),
          lastError: "",
        }));
        setNotice(null);
      } catch (error) {
        if (bootstrapSeqRef.current !== bootstrapId) return;
        const message = error instanceof Error ? error.message : String(error);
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
              await writeTextSafely(
                `Bootstrap error\n${message}`,
                "Errors copied",
              );
            },
          },
        });
      } finally {
        if (bootstrapSeqRef.current === bootstrapId) {
          setBusy(false);
          setTimeout(() => setShowFirstRunGlow(false), 240);
          setShouldBootstrapFirstRun(false);
        }
      }
    })();
  }, [activeId, isHydrated, refreshDebug, shouldBootstrapFirstRun]);

  useEffect(() => {
    if (!isHydrated || !activeId) return;
    void refreshDebug();
  }, [activeId, isHydrated, refreshDebug]);

  const canSend = useMemo(
    () =>
      input.trim().length > 0 &&
      Boolean(active?.presenceId) &&
      Boolean(active?.threadId) &&
      !showFirstRunGlow &&
      !busy,
    [input, active?.presenceId, active?.threadId, showFirstRunGlow, busy],
  );

  const { activeGroups, archivedGroups } = useMemo(
    () => buildPresenceGroups(sessions, archivedGroupKeys),
    [sessions, archivedGroupKeys],
  );

  async function writeTextSafely(text: string, successMessage?: string) {
    try {
      await navigator.clipboard.writeText(text);
      if (successMessage) toast.success(successMessage);
      return true;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Clipboard access was denied.";
      setNotice({ tone: "error", message });
      toast.error("Clipboard unavailable", { description: message });
      return false;
    }
  }

  function toggleGroup(key: string) {
    setCollapsedGroupKeys((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    );
  }

  function archiveGroup(key: string) {
    const remainingVisible = sessions.filter(
      (session) =>
        getPresenceGroupKey(session) !== key &&
        !archivedGroupKeys.includes(getPresenceGroupKey(session)),
    );
    setArchivedGroupKeys((prev) =>
      prev.includes(key) ? prev : [...prev, key],
    );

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
    const remaining = sessions.filter(
      (session) => getPresenceGroupKey(session) !== key,
    );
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
      presenceGradient: makePresenceGradient(),
      createdAt: Date.now(),
      messages: [],
    };
    setNotice({
      tone: "neutral",
      message: "Creating a clean presence with its own continuity.",
    });
    setSessions((prev) => [session, ...prev]);
    setActiveId(session.id);
    setShouldBootstrapFirstRun(true);
  }

  async function createThreadFromActive() {
    if (!active?.presenceId) return;
    const baseTitle =
      (active.presenceName || activeAssistantName || "Presence")
        .split("/")[0]
        .trim() || "Presence";
    const provisionalTitle = `${baseTitle} / New thread`;
    try {
      const res = await fetch("/api/thread", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          presenceId: active.presenceId,
          title: provisionalTitle,
        }),
      });
      const data = await res.json();
      if (!res.ok)
        throw new Error(String(data?.error || "Thread creation failed"));
      const session: ChatSession = {
        id: makeId(),
        presenceId: active.presenceId,
        threadId: String(data?.threadId || ""),
        presenceName: active.presenceName || activeAssistantName,
        presenceGradient:
          active.presenceGradient || gradientFromPresenceId(active.presenceId),
        title: String(data?.title || provisionalTitle),
        createdAt: Date.now(),
        messages: [],
      };
      setSessions((prev) => [session, ...prev]);
      setActiveId(session.id);
      setNotice(null);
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
    const assistantName =
      (
        active.presenceName ||
        active.title ||
        activeAssistantName ||
        "Mneuma"
      ).trim() || "Mneuma";
    const markdown = toTranscriptMarkdown(active, assistantName);
    const copied = await writeTextSafely(markdown);
    if (!copied) return;
    setNotice(null);
    toast.success("Transcript copied", {
      description: "Markdown transcript copied to clipboard.",
    });
  }

  async function copyMessage(content: string, key: string) {
    const copied = await writeTextSafely(content);
    if (!copied) return;
    setCopiedMessageKey(key);
    window.setTimeout(() => {
      setCopiedMessageKey((current) => (current === key ? null : current));
    }, 1100);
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
    setNotice({
      tone: "neutral",
      message: "Mneuma is composing the next reply.",
    });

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
        const serverError =
          typeof data?.error === "string" ? data.error : "Request failed";
        throw new Error(`HTTP ${res.status}: ${serverError}`);
      }

      const reply = String(data?.message || "");
      const assistantMsg: Msg = { role: "assistant", content: reply };
      setSessions((prev) =>
        prev.map((session) =>
          session.id === sessionId
            ? { ...session, messages: [...session.messages, assistantMsg] }
            : session,
        ),
      );

      await refreshDebug({
        sessionId,
        presenceId: sessionSnapshot.presenceId,
        threadId: sessionSnapshot.threadId,
      });
      setNotice(null);
    } catch (error) {
      if (runSeqRef.current !== runId) return;
      if (isAbortError(error)) return;

      const message = error instanceof Error ? error.message : String(error);
      const currentSession = sessionsRef.current.find(
        (session) => session.id === sessionId,
      );
      const userText =
        currentSession?.messages.filter((msg) => msg.role === "user").at(-1)
          ?.content ?? "";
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

    const currentSession = sessionsRef.current.find(
      (session) => session.id === targetSessionId,
    );
    if (!currentSession) return;
    if (!currentSession.presenceId || !currentSession.threadId) {
      setShouldBootstrapFirstRun(true);
      setNotice({
        tone: "neutral",
        message: "Creating this presence before sending.",
      });
      return;
    }

    const nextSession: ChatSession = {
      ...currentSession,
      messages: [...currentSession.messages, userMsg],
    };
    const nextSessions = sessionsRef.current.map((session) =>
      session.id === targetSessionId ? nextSession : session,
    );

    setInput("");
    shouldAnimateScrollRef.current = true;
    sessionsRef.current = nextSessions;
    setSessions(nextSessions);

    await requestAssistantForSession(nextSession);
  }

  async function toggleInspect() {
    const nextOpen = !inspectOpen;
    setInspectOpen(nextOpen);
    if (nextOpen) await refreshDebug();
  }

  return (
    <main
      className="app-shell h-dvh overflow-hidden bg-[color:var(--bg-canvas)] text-[color:var(--text-primary)]"
      style={activeShadeStyle}
    >
      <Toaster theme="light" richColors closeButton position="bottom-right" />

      <div className="desktop-shell mx-auto flex h-dvh w-full max-w-[94rem] grid-cols-1 gap-6 pl-2 pr-3 py-2 sm:pl-3 sm:py-3">
        {isDesktopHistoryVisible ? (
          <aside className="hidden h-[calc(100dvh-1rem)] w-[15rem] shrink-0 overflow-hidden md:block sm:h-[calc(100dvh-1.5rem)]">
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
              activeGradient={activeGradient}
            />
          </aside>
        ) : null}

        <Surface
          className="chat-stage chat-stage-layout grid h-[calc(100dvh-1rem)] min-h-0 w-full flex-1 overflow-hidden rounded-[var(--radius-panel)] sm:h-[calc(100dvh-1.5rem)]"
          data-inspect-open={inspectOpen ? "true" : "false"}
          style={chatStageStyle}
        >
          <div className="grid h-full min-h-0 grid-rows-[auto_minmax(0,1fr)_auto]">
            <ChatHeader
              assistantName={activeAssistantName}
              active={active}
              warmup={warmup}
              onOpenHistory={() => setHistoryOpen(true)}
              onOpenInspect={() => void toggleInspect()}
              historyAlwaysVisible={isDesktopHistoryVisible}
            />

            <TranscriptPanel
              messages={messages}
              assistantName={activeAssistantName}
              busy={busy}
              showFirstRunGlow={showFirstRunGlow}
              activeSession={active}
              copiedMessageKey={copiedMessageKey}
              onCopyMessage={(content, key) => void copyMessage(content, key)}
              onBranchMessage={() => void createThreadFromActive()}
              inflightSessionId={inflightSessionId}
              activeId={activeId}
              endRef={endRef}
              scrollViewportRef={messageScrollViewportRef}
            />

            {isBootingPresence ? null : (
              <ComposerDeck
                input={input}
                setInput={setInput}
                canSend={canSend}
                onSend={() => void send()}
              />
            )}
          </div>
          <aside
            className="inspect-sidebar hidden h-full overflow-hidden  md:block"
            aria-hidden={!inspectOpen}
            inert={!inspectOpen}
            style={inspectStyle}
          >
            <div className="h-full w-[17rem] shrink-0 px-3 py-2.5 pr-2">
              <InspectPanel
                session={active}
                state={debugState}
                warmup={warmup}
                onRefreshDebug={() => refreshDebug()}
              />
            </div>
          </aside>
        </Surface>
      </div>

      <Sheet
        open={isDesktopHistoryVisible ? false : historyOpen}
        onOpenChange={setHistoryOpen}
      >
        <SheetContent
          side="left"
          className="w-[min(92vw,24rem)] p-4"
          title="Chat history"
        >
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
            activeGradient={activeGradient}
            onAfterAction={() => setHistoryOpen(false)}
            reserveCloseSpace
          />
        </SheetContent>
      </Sheet>

      <Sheet
        open={!isDesktopHistoryVisible && inspectOpen}
        onOpenChange={(open) => {
          setInspectOpen(open);
          if (open) void refreshDebug();
        }}
      >
        <SheetContent
          side="right"
          className="w-[min(92vw,28rem)] p-4"
          title="Inspect"
        >
          <InspectPanel
            session={active}
            state={debugState}
            warmup={warmup}
            onRefreshDebug={() => refreshDebug()}
            reserveCloseSpace
          />
        </SheetContent>
      </Sheet>
    </main>
  );
}
