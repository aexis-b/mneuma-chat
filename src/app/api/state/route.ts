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

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const sessionId = String(body?.sessionId || "").trim() || undefined;
    const presenceId = String(body?.presenceId || "").trim() || undefined;
    const warmup = normalizeWarmup(body?.warmup);

    if (process.env.NODE_ENV === "production") {
      return NextResponse.json({
        debug: {
          environment: "production",
          internalRedacted: true,
          sessionId: sessionId ?? null,
          presenceId: presenceId ?? null,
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

    const recall = runMemoryTool("memory_recall", {
      presence_id: presenceId,
      person_id: presenceId ? undefined : "primary",
      query: "who is this presence / what do we know about them",
      k: 8,
      session_id: sessionId,
    });

    const presence = presenceId ? runMemoryTool("memory_presence_inspect", { presence_id: presenceId }) : null;

    return NextResponse.json({ inner, lens, mood, recall, presence, warmup, serverTime: Date.now() });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
