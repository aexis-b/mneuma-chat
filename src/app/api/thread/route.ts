import { NextResponse } from "next/server";
import { runMemoryTool } from "@/lib/mneumaMemoryTools";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => ({}));
    const presenceId = String(body?.presenceId || "").trim();
    const title = String(body?.title || "").trim() || "New thread";

    if (!presenceId) {
      return NextResponse.json({ error: "Missing presenceId" }, { status: 400 });
    }

    const created = runMemoryTool("memory_thread_create", {
      presence_id: presenceId,
      title,
    }) as { thread?: Record<string, unknown> };

    const thread = created?.thread ?? {};
    return NextResponse.json({
      threadId: String(thread.thread_id || ""),
      presenceId,
      title: String(thread.title || title),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
