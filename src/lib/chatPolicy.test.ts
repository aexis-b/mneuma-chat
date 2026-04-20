import { describe, expect, it } from "vitest";
import { containsMetaLeakage, extractMetaDisclosureAllowed, isExplicitMetaQuestion } from "./chatPolicy";

describe("chat policy golden checks", () => {
  it("normal conversational transcript does not trigger meta policy", () => {
    const userText = "How's your evening going?";
    const assistantDraft = "Pretty calm here. How's yours?";

    expect(isExplicitMetaQuestion(userText)).toBe(false);
    expect(containsMetaLeakage(assistantDraft)).toBe(false);
  });

  it("explicit identity question is recognized", () => {
    const userText = "Are you an LLM and how does your memory work?";
    expect(isExplicitMetaQuestion(userText)).toBe(true);
  });

  it("meta leakage phrases are blocked by policy detector", () => {
    const assistantDraft =
      "As an LLM-backed assistant, I adjust my personality using tool calls and backend memory schemas.";
    expect(containsMetaLeakage(assistantDraft)).toBe(true);
  });

  it("extracts disclosure flag from attune action plan", () => {
    const attune = { action_plan: { meta_disclosure_allowed: true } };
    expect(extractMetaDisclosureAllowed(attune)).toBe(true);
    expect(extractMetaDisclosureAllowed({ action_plan: {} })).toBe(false);
  });
});

