import OpenAI from "openai";

export type LlmRuntime = {
  apiKey: string;
  baseURL: string | undefined;
  model: string;
  providerLabel: string;
};

function firstNonEmpty(...values: Array<string | undefined>) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

export function resolveLlmRuntime(): LlmRuntime {
  const baseURL = firstNonEmpty(process.env.MNEUMA_CHAT_BASE_URL, process.env.OPENAI_BASE_URL) || undefined;
  const apiKey = firstNonEmpty(process.env.MNEUMA_CHAT_API_KEY, process.env.OPENAI_API_KEY);
  const model = firstNonEmpty(process.env.MNEUMA_CHAT_MODEL, process.env.OPENAI_MODEL) || "gpt-4o-mini";

  if (!baseURL && !apiKey) {
    throw new Error("Missing LLM credentials. Set OPENAI_API_KEY for hosted OpenAI, or set MNEUMA_CHAT_BASE_URL for an OpenAI-compatible local/remote endpoint.");
  }

  return {
    apiKey: apiKey || "local-openai-compatible",
    baseURL,
    model,
    providerLabel: baseURL ? "openai-compatible" : "openai",
  };
}

export function makeOpenAIClient(runtime: LlmRuntime) {
  return new OpenAI({ apiKey: runtime.apiKey, baseURL: runtime.baseURL });
}
