import { afterEach, describe, expect, it, vi } from "vitest";

const runMemoryToolMock = vi.fn();

vi.mock("@/lib/mneumaMemoryTools", () => ({
  runMemoryTool: runMemoryToolMock,
}));

afterEach(() => {
  runMemoryToolMock.mockReset();
  vi.resetModules();
});

describe("state route recall normalization", () => {
  it("dedupes repeated recall entries and prefers durable kinds over experience artifacts", async () => {
    process.env.NODE_ENV = "test";

    runMemoryToolMock.mockImplementation((toolName: string) => {
      if (toolName === "memory_recall") {
        return {
          items: [
            {
              id: "exp_1",
              kind: "experience",
              content: "Please remember that I prefer cedar pencils and brutalist lamps.",
            },
            {
              id: "op_1",
              kind: "opinion",
              content: "Please remember that I prefer cedar pencils and brutalist lamps.",
            },
            {
              id: "exp_2",
              kind: "experience",
              content: "First contact. User said: hello there",
            },
          ],
        };
      }
      return {};
    });

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "sess_demo",
        presenceId: "prs_demo",
        threadId: "thr_demo",
      }),
    });

    const res = await POST(req);
    const data = (await res.json()) as Record<string, unknown>;
    const recall = data.recall as Record<string, unknown>;
    const items = recall.items as Array<Record<string, unknown>>;

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: "op_1",
      kind: "opinion",
    });
  });
});
