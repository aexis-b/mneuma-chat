import { afterEach, describe, expect, it, vi } from "vitest";

const runMemoryToolMock = vi.fn();
const resolveLlmRuntimeMock = vi.fn();

vi.mock("@/lib/mneumaMemoryTools", () => ({
  runMemoryTool: runMemoryToolMock,
}));

vi.mock("@/lib/llmRuntime", () => ({
  makeOpenAIClient: vi.fn(),
  resolveLlmRuntime: resolveLlmRuntimeMock,
}));

afterEach(() => {
  runMemoryToolMock.mockReset();
  resolveLlmRuntimeMock.mockReset();
  vi.resetModules();
});

describe("bootstrap route", () => {
  it("returns presence and initial thread even without llm credentials", async () => {
    runMemoryToolMock.mockImplementation((toolName: string) => {
      if (toolName === "memory_presence_create") {
        return { presence: { presence_id: "prs_demo", name: "Aevy" } };
      }
      if (toolName === "memory_thread_create") {
        return { thread: { thread_id: "thr_main" } };
      }
      if (toolName === "memory_attune") {
        return { interaction_layer_enabled: true };
      }
      return {};
    });
    resolveLlmRuntimeMock.mockImplementation(() => {
      throw new Error("Missing LLM credentials");
    });

    const { POST } = await import("./route");
    const res = await POST();
    const data = (await res.json()) as Record<string, unknown>;

    expect(data).toMatchObject({
      presenceId: "prs_demo",
      threadId: "thr_main",
      name: "Aevy",
    });
    expect(runMemoryToolMock).toHaveBeenCalledWith(
      "memory_thread_create",
      expect.objectContaining({ presence_id: "prs_demo", title: "Main thread" })
    );
  });
});
