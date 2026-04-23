import { afterEach, describe, expect, it, vi } from "vitest";

const runMemoryToolMock = vi.fn();

vi.mock("@/lib/mneumaMemoryTools", () => ({
  runMemoryTool: runMemoryToolMock,
}));

afterEach(() => {
  runMemoryToolMock.mockReset();
  vi.resetModules();
});

describe("thread route", () => {
  it("creates a thread for the supplied presence", async () => {
    runMemoryToolMock.mockReturnValue({
      thread: {
        thread_id: "thr_demo",
        title: "Clara / Night work thread",
      },
    });

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/thread", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        presenceId: "prs_demo",
        title: "Clara / Night work thread",
      }),
    });

    const res = await POST(req);
    const data = (await res.json()) as Record<string, unknown>;

    expect(data).toMatchObject({
      threadId: "thr_demo",
      presenceId: "prs_demo",
      title: "Clara / Night work thread",
    });
    expect(runMemoryToolMock).toHaveBeenCalledWith("memory_thread_create", {
      presence_id: "prs_demo",
      title: "Clara / Night work thread",
    });
  });
});
