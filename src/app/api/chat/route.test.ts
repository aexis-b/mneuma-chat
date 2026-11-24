import { afterEach, describe, expect, it, vi } from "vitest";

const runMemoryToolMock = vi.fn();
const containsMetaLeakageMock = vi.fn(() => false);
const extractMetaDisclosureAllowedMock = vi.fn(() => false);
const resolveLlmRuntimeMock = vi.fn();
const makeOpenAIClientMock = vi.fn();

vi.mock("@/lib/mneumaMemoryTools", () => ({
  MEMORY_TOOLS: [],
  runMemoryTool: runMemoryToolMock,
}));

vi.mock("@/lib/chatPolicy", () => ({
  containsMetaLeakage: containsMetaLeakageMock,
  extractMetaDisclosureAllowed: extractMetaDisclosureAllowedMock,
}));

vi.mock("@/lib/llmRuntime", () => ({
  makeOpenAIClient: makeOpenAIClientMock,
  resolveLlmRuntime: resolveLlmRuntimeMock,
}));

afterEach(() => {
  runMemoryToolMock.mockReset();
  containsMetaLeakageMock.mockReset();
  containsMetaLeakageMock.mockReturnValue(false);
  extractMetaDisclosureAllowedMock.mockReset();
  extractMetaDisclosureAllowedMock.mockReturnValue(false);
  resolveLlmRuntimeMock.mockReset();
  makeOpenAIClientMock.mockReset();
  vi.resetModules();
});

describe("chat route", () => {
  it("returns the assistant reply without leaking raw provider payloads", async () => {
    process.env.NODE_ENV = "test";

    runMemoryToolMock.mockImplementation((toolName: string) => {
      if (toolName === "memory_attune") return { interaction_layer_enabled: true };
      if (toolName === "memory_recall") return { items: [] };
      return {};
    });
    resolveLlmRuntimeMock.mockReturnValue({
      apiKey: "sk-test",
      baseURL: undefined,
      model: "gpt-4o-mini",
      providerLabel: "openai",
    });
    makeOpenAIClientMock.mockReturnValue({
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue({
            choices: [{ message: { content: "Hey there.", tool_calls: [] } }],
          }),
        },
      },
    });

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "sess_demo",
        presenceId: "prs_demo",
        threadId: "thr_demo",
        messages: [{ role: "user", content: "Hello" }],
      }),
    });

    const res = await POST(req);
    const data = (await res.json()) as Record<string, unknown>;

    expect(data.message).toBe("Hey there.");
    expect(data).not.toHaveProperty("raw");
    expect(data).toHaveProperty("debug");
  });

  it("hydrates memory tool calls with presence and message defaults", async () => {
    process.env.NODE_ENV = "test";

    runMemoryToolMock.mockImplementation((toolName: string) => {
      if (toolName === "memory_attune") return { interaction_layer_enabled: true };
      if (toolName === "memory_recall") return { items: [] };
      if (toolName === "memory_retain") return { ok: true };
      return {};
    });
    resolveLlmRuntimeMock.mockReturnValue({
      apiKey: "sk-test",
      baseURL: undefined,
      model: "gpt-4o-mini",
      providerLabel: "openai",
    });
    makeOpenAIClientMock.mockReturnValue({
      chat: {
        completions: {
          create: vi
            .fn()
            .mockResolvedValueOnce({
              choices: [
                {
                  message: {
                    content: "",
                    tool_calls: [
                      {
                        id: "call_1",
                        type: "function",
                        function: {
                          name: "memory_retain",
                          arguments: "{}",
                        },
                      },
                    ],
                  },
                },
              ],
            })
            .mockResolvedValueOnce({
              choices: [{ message: { content: "Locked in.", tool_calls: [] } }],
            }),
        },
      },
    });

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "sess_demo",
        presenceId: "prs_demo",
        threadId: "thr_demo",
        messages: [{ role: "user", content: "Please remember that I always order cortados." }],
      }),
    });

    const res = await POST(req);
    const data = (await res.json()) as Record<string, unknown>;

    expect(data.message).toBe("Locked in.");
    expect(runMemoryToolMock).toHaveBeenCalledWith(
      "memory_retain",
      expect.objectContaining({
        presence_id: "prs_demo",
        session_id: "sess_demo",
        thread_id: "thr_demo",
        raw: "Please remember that I always order cortados.",
        kind_hint: "opinion",
        retention_level: 3,
        explicit_remember: true,
      })
    );
  });

  it("maps identity shares to the Mneuma world kind before retaining", async () => {
    process.env.NODE_ENV = "test";

    runMemoryToolMock.mockImplementation((toolName: string) => {
      if (toolName === "memory_attune") return { interaction_layer_enabled: true };
      if (toolName === "memory_recall") return { items: [] };
      if (toolName === "memory_retain") return { ok: true };
      return {};
    });
    resolveLlmRuntimeMock.mockReturnValue({
      apiKey: "sk-test",
      baseURL: undefined,
      model: "gpt-4o-mini",
      providerLabel: "openai",
    });
    makeOpenAIClientMock.mockReturnValue({
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue({
            choices: [{ message: { content: "Hey Brandon.", tool_calls: [] } }],
          }),
        },
      },
    });

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "sess_demo",
        presenceId: "prs_demo",
        threadId: "thr_demo",
        messages: [{ role: "user", content: "Hey, I'm Brandon" }],
      }),
    });

    const res = await POST(req);
    const data = (await res.json()) as Record<string, unknown>;

    expect(data.message).toBe("Hey Brandon.");
    expect(runMemoryToolMock).toHaveBeenCalledWith(
      "memory_retain",
      expect.objectContaining({
        raw: "Hey, I'm Brandon",
        kind_hint: "world",
        retention_level: 3,
        explicit_remember: true,
      })
    );
  });

  it("falls back to deterministic retain for durable preference shares when the model skips tools", async () => {
    process.env.NODE_ENV = "test";

    runMemoryToolMock.mockImplementation((toolName: string) => {
      if (toolName === "memory_attune") return { interaction_layer_enabled: true };
      if (toolName === "memory_recall") return { items: [] };
      if (toolName === "memory_retain") return { ok: true };
      return {};
    });
    resolveLlmRuntimeMock.mockReturnValue({
      apiKey: "sk-test",
      baseURL: undefined,
      model: "gpt-4o-mini",
      providerLabel: "openai",
    });
    makeOpenAIClientMock.mockReturnValue({
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue({
            choices: [{ message: { content: "It's nice to meet you.", tool_calls: [] } }],
          }),
        },
      },
    });

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "sess_demo",
        presenceId: "prs_demo",
        threadId: "thr_demo",
        messages: [{ role: "user", content: "Please remember that I collect fountain pens and prefer quiet cafes." }],
      }),
    });

    const res = await POST(req);
    const data = (await res.json()) as Record<string, unknown>;

    expect(data.message).toBe("It's nice to meet you.");
    expect(runMemoryToolMock).toHaveBeenCalledWith(
      "memory_retain",
      expect.objectContaining({
        presence_id: "prs_demo",
        session_id: "sess_demo",
        thread_id: "thr_demo",
        raw: "Please remember that I collect fountain pens and prefer quiet cafes.",
        retention_level: 3,
        explicit_remember: true,
      })
    );
  });

  it("still applies deterministic retain when the model recalls but does not retain", async () => {
    process.env.NODE_ENV = "test";

    runMemoryToolMock.mockImplementation((toolName: string) => {
      if (toolName === "memory_attune") return { interaction_layer_enabled: true };
      if (toolName === "memory_recall") return { items: [] };
      if (toolName === "memory_retain") return { ok: true };
      return {};
    });
    resolveLlmRuntimeMock.mockReturnValue({
      apiKey: "sk-test",
      baseURL: undefined,
      model: "gpt-4o-mini",
      providerLabel: "openai",
    });
    makeOpenAIClientMock.mockReturnValue({
      chat: {
        completions: {
          create: vi
            .fn()
            .mockResolvedValueOnce({
              choices: [
                {
                  message: {
                    content: "",
                    tool_calls: [
                      {
                        id: "call_1",
                        type: "function",
                        function: {
                          name: "memory_recall",
                          arguments: "{\"query\":\"quiet cafes\"}",
                        },
                      },
                    ],
                  },
                },
              ],
            })
            .mockResolvedValueOnce({
              choices: [{ message: { content: "That fits your vibe.", tool_calls: [] } }],
            }),
        },
      },
    });

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "sess_demo",
        presenceId: "prs_demo",
        threadId: "thr_demo",
        messages: [{ role: "user", content: "Please remember that I adore lapis-blue inks and Sunday matinees." }],
      }),
    });

    const res = await POST(req);
    const data = (await res.json()) as Record<string, unknown>;

    expect(data.message).toBe("That fits your vibe.");
    expect(data).toHaveProperty("debug");
    expect(runMemoryToolMock).toHaveBeenCalledWith(
      "memory_retain",
      expect.objectContaining({
        presence_id: "prs_demo",
        session_id: "sess_demo",
        thread_id: "thr_demo",
        raw: "Please remember that I adore lapis-blue inks and Sunday matinees.",
        retention_level: 3,
        explicit_remember: true,
      })
    );
  });

  it("does not emit first-contact experience when the first turn is an explicit durable memory share", async () => {
    process.env.NODE_ENV = "test";

    runMemoryToolMock.mockImplementation((toolName: string) => {
      if (toolName === "memory_attune") return { interaction_layer_enabled: true };
      if (toolName === "memory_recall") return { items: [] };
      if (toolName === "memory_retain") return { ok: true };
      if (toolName === "memory_experience") return { ok: true };
      return {};
    });
    resolveLlmRuntimeMock.mockReturnValue({
      apiKey: "sk-test",
      baseURL: undefined,
      model: "gpt-4o-mini",
      providerLabel: "openai",
    });
    makeOpenAIClientMock.mockReturnValue({
      chat: {
        completions: {
          create: vi.fn().mockResolvedValue({
            choices: [{ message: { content: "Noted.", tool_calls: [] } }],
          }),
        },
      },
    });

    const { POST } = await import("./route");
    const req = new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: "sess_demo",
        presenceId: "prs_demo",
        threadId: "thr_demo",
        messages: [{ role: "user", content: "Please remember that I prefer cedar pencils and brutalist lamps." }],
      }),
    });

    const res = await POST(req);
    const data = (await res.json()) as Record<string, unknown>;

    expect(data.message).toBe("Noted.");
    expect(runMemoryToolMock).toHaveBeenCalledWith(
      "memory_retain",
      expect.objectContaining({
        raw: "Please remember that I prefer cedar pencils and brutalist lamps.",
      })
    );
    expect(runMemoryToolMock).not.toHaveBeenCalledWith(
      "memory_experience",
      expect.anything()
    );
  });
});
