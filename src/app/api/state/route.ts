import { NextResponse } from "next/server";
import { runMemoryTool } from "@/lib/mneumaMemoryTools";

export const runtime = "nodejs";

function normalizeWarmup(value: unknown) {
  const base = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    status: typeof base.status === "string" ? base.status : "unknown",
    startedAt: typeof base.startedAt === "number" ? base.startedAt : null,
    completedAt: typeof base.completedAt === "number" ? base.completedAt : null,
    retries: typeof base.retries === "number" ? base.retries : 0,
    lastError: typeof base.lastError === "string" ? base.lastError : "",
  };
}

function normalizeRecallText(value: unknown) {
  return String(value || "")
    .replace(/^please remember that\s+/i, "")
    .replace(/^remember that\s+/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function recallKindRank(value: unknown) {
  const kind = String(value || "").toLowerCase();
  switch (kind) {
    case "preference":
    case "opinion":
    case "habit":
    case "constraint":
    case "identity":
      return 0;
    case "world":
      return 1;
    case "experience":
      return 2;
    default:
      return 3;
  }
}

function normalizeRecallPayload(recall: unknown) {
  if (!recall || typeof recall !== "object") return recall;

  const base = { ...(recall as Record<string, unknown>) };
  const items = Array.isArray(base.items) ? (base.items as Array<Record<string, unknown>>) : null;
  if (!items) return recall;

  const ranked = new Map<string, { rank: number; item: Record<string, unknown> }>();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const content = normalizeRecallText(item.content ?? item.text ?? item.summary ?? "");
    if (!content) continue;
    if (content.startsWith("first contact. user said:")) continue;

    const key = content;
    const nextRank = recallKindRank(item.kind);
    const current = ranked.get(key);
    if (!current || nextRank < current.rank) {
      ranked.set(key, { rank: nextRank, item });
    }
  }

  base.items = [...ranked.values()].map(({ item }) => item);
  return base;
}

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const sessionId = String(body?.sessionId || "").trim() || undefined;
    const presenceId = String(body?.presenceId || "").trim() || undefined;
    const threadId = String(body?.threadId || "").trim() || undefined;
    const warmup = normalizeWarmup(body?.warmup);

    if (process.env.NODE_ENV === "production") {
      return NextResponse.json({
        debug: {
          environment: "production",
          internalRedacted: true,
          sessionId: sessionId ?? null,
          presenceId: presenceId ?? null,
          threadId: threadId ?? null,
        },
        warmup,
        serverTime: Date.now(),
      });
    }

    const inner = runMemoryTool("memory_inspect", {
      presence_id: presenceId,
      person_id: presenceId ? undefined : "primary",
      inner_state: true,
      session_id: sessionId,
    });

    const lens = runMemoryTool("memory_lens", {
      presence_id: presenceId,
      person_id: presenceId ? undefined : "primary",
      mode: "read",
      session_id: sessionId,
    });

    const mood = runMemoryTool("memory_mood", {
      presence_id: presenceId,
      person_id: presenceId ? undefined : "primary",
      mode: "read",
      session_id: sessionId,
    });

    const recall = normalizeRecallPayload(runMemoryTool("memory_recall", {
      presence_id: presenceId,
      person_id: presenceId ? undefined : "primary",
      query: "prefer prefers likes dislikes habits tastes opinions constraints remember this person",
      k: 12,
      session_id: sessionId,
    }));

    const presence = presenceId ? runMemoryTool("memory_presence_inspect", { presence_id: presenceId }) : null;
    const thread = threadId ? runMemoryTool("memory_thread_inspect", { thread_id: threadId }) : null;
    const threads = presenceId ? runMemoryTool("memory_thread_list", { presence_id: presenceId }) : null;

    return NextResponse.json({
      inner,
      lens,
      mood,
      recall,
      presence,
      thread,
      threads,
      warmup,
      serverTime: Date.now(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
