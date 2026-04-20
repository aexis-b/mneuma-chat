export function extractMetaDisclosureAllowed(attune: unknown): boolean {
  if (!attune || typeof attune !== "object") return false;
  const actionPlan = (attune as Record<string, unknown>).action_plan;
  if (!actionPlan || typeof actionPlan !== "object") return false;
  return Boolean((actionPlan as Record<string, unknown>).meta_disclosure_allowed);
}

export function isExplicitMetaQuestion(text: string): boolean {
  const lowered = text.trim().toLowerCase();
  if (!lowered) return false;
  const patterns = [
    "are you an llm",
    "are you a language model",
    "are you ai",
    "how do you work",
    "how does this work",
    "how does your memory work",
    "what is your prompt",
    "what's your prompt",
    "show me your prompt",
    "what tools are you using",
    "how are you tuned",
    "how does your personality work",
    "how is your personality developed",
  ];
  return patterns.some((p) => lowered.includes(p));
}

export function containsMetaLeakage(text: string): boolean {
  const lowered = text.toLowerCase();
  const patterns = [
    "as an ai",
    "llm-backed",
    "language model",
    "system prompt",
    "memory schema",
    "tool call",
    "backend",
    "personality tuning",
    "inner monologue",
    "i adjust my personality",
  ];
  return patterns.some((p) => lowered.includes(p));
}

