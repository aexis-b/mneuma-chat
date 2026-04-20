import { afterEach, describe, expect, it } from "vitest";
import { resolveLlmRuntime } from "./llmRuntime";

const ENV_KEYS = [
  "MNEUMA_CHAT_BASE_URL",
  "OPENAI_BASE_URL",
  "MNEUMA_CHAT_API_KEY",
  "OPENAI_API_KEY",
  "MNEUMA_CHAT_MODEL",
  "OPENAI_MODEL",
] as const;

const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

afterEach(() => {
  for (const key of ENV_KEYS) {
    const original = originalEnv[key];
    if (typeof original === "undefined") delete process.env[key];
    else process.env[key] = original;
  }
});

describe("resolveLlmRuntime", () => {
  it("uses hosted OpenAI settings when API key is present", () => {
    process.env.OPENAI_API_KEY = "sk-test";
    process.env.OPENAI_MODEL = "gpt-5.4";
    delete process.env.MNEUMA_CHAT_BASE_URL;
    delete process.env.OPENAI_BASE_URL;

    const runtime = resolveLlmRuntime();
    expect(runtime.providerLabel).toBe("openai");
    expect(runtime.model).toBe("gpt-5.4");
    expect(runtime.baseURL).toBeUndefined();
  });

  it("allows OpenAI-compatible endpoints without a real API key", () => {
    delete process.env.OPENAI_API_KEY;
    process.env.MNEUMA_CHAT_BASE_URL = "http://127.0.0.1:11434/v1";
    process.env.MNEUMA_CHAT_MODEL = "qwen2.5:14b";

    const runtime = resolveLlmRuntime();
    expect(runtime.providerLabel).toBe("openai-compatible");
    expect(runtime.baseURL).toBe("http://127.0.0.1:11434/v1");
    expect(runtime.apiKey).toBe("local-openai-compatible");
  });
});
