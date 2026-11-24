import { NextResponse } from "next/server";
import { runMemoryTool } from "@/lib/mneumaMemoryTools";
import { makeOpenAIClient, resolveLlmRuntime } from "@/lib/llmRuntime";

export const runtime = "nodejs";

const FALLBACK_NAMES = [
  "Avery",
  "Mira",
  "Elena",
  "Iris",
  "Sana",
  "Noemi",
  "Thea",
  "Leona",
  "Maren",
  "Clio",
  "Nadia",
  "Selene",
] as const;

function normalizeName(value: unknown) {
  return String(value || "").trim();
}

function getRecentNames() {
  try {
    const listed = runMemoryTool("memory_presence_list") as { presences?: Array<Record<string, unknown>> };
    return new Set(
      (listed?.presences || [])
        .map((presence) => normalizeName(presence.name).toLowerCase())
        .filter(Boolean)
        .slice(0, 12)
    );
  } catch {
    return new Set<string>();
  }
}

function chooseFallbackName(recentNames: Set<string>) {
  const candidates = FALLBACK_NAMES.filter((candidate) => !recentNames.has(candidate.toLowerCase()));
  const pool = candidates.length ? candidates : FALLBACK_NAMES;
  return pool[Math.floor(Math.random() * pool.length)] || "Aevy";
}

function supportsChatTemperature(model: string) {
  return !model.toLowerCase().startsWith("gpt-5");
}

function greetingForName(name: string) {
  return `Hi, I'm ${name}—what's your name?`;
}

function greetingMatchesName(greeting: string, name: string) {
  const normalizedName = name.trim().toLowerCase();
  if (!normalizedName) return false;
  const namedIntro = greeting.match(/\b(?:i['’]?m|i am)\s+([A-Z][A-Za-z'-]*)/i);
  if (!namedIntro) return greeting.toLowerCase().includes(normalizedName);
  return namedIntro[1]?.toLowerCase() === normalizedName;
}

export async function POST() {
  const recentNames = getRecentNames();
  let name: string = chooseFallbackName(recentNames);
  let runtimeConfig;
  let openai = null;

  try {
    runtimeConfig = resolveLlmRuntime();
    openai = makeOpenAIClient(runtimeConfig);

    const nameSys = `You are choosing a name for a new persistent presence.

Spirit: Mneuma — continuity, restraint, taste, kind candor, human-like naturalism.

Constraints:
- Choose one human-like given name (one word).
- Not a brand, not a sci-fi codename, not a meme.
- It should feel like someone you could meet.
- Avoid reusing recently used names when possible.
- Reply with the name only. No punctuation, no quotes.`;

    const nameRes = await openai.chat.completions.create({
      model: runtimeConfig.model,
      ...(supportsChatTemperature(runtimeConfig.model) ? { temperature: 1.1 } : {}),
      messages: [
        { role: "system", content: nameSys },
        {
          role: "user",
          content: recentNames.size
            ? `Pick your name. Avoid these recent names: ${Array.from(recentNames).join(", ")}.`
            : "Pick your name.",
        },
      ],
    });

    const maybeName = normalizeName((nameRes.choices[0]?.message?.content || "").trim().split(/\s+/)[0]);
    if (maybeName && !recentNames.has(maybeName.toLowerCase())) {
      name = maybeName;
    }
  } catch {
    runtimeConfig = undefined;
    openai = null;
  }

  const created = runMemoryTool("memory_presence_create", {
    name,
    genesis_mode: "self_instantiated",
    host_identity_mode: "none",
    genesis_summary: "Created by mneuma-chat bootstrap.",
  }) as { presence?: Record<string, unknown> };

  const presence = created?.presence ?? {};
  const presenceId = String(presence.presence_id || "").trim();
  name = String(presence.name || name || "Aevy").trim() || "Aevy";
  const createdThread = runMemoryTool("memory_thread_create", {
    presence_id: presenceId,
    title: "Main thread",
  }) as { thread?: Record<string, unknown> };
  const thread = createdThread?.thread ?? {};
  const threadId = String(thread.thread_id || "").trim();

  const attune = runMemoryTool("memory_attune", {
    message: "",
    presence_id: presenceId,
    session_meta: {
      turn_count: 1,
      session_length_minutes: 1,
      memory_token_budget: 800,
    },
    time_context: { person_timezone: "America/Chicago" },
  });

  if (!runtimeConfig || !openai) {
    return NextResponse.json({ presenceId, threadId, name, greeting: greetingForName(name), attune });
  }
  const model = runtimeConfig.model;

  runMemoryTool("memory_retain", {
    presence_id: presenceId,
    kind_hint: "world",
    retention_level: 3,
    raw: `NAME\n${name}`,
    explicit_remember: true,
  });

  const personaSys = `You are designing the initial persona seed for a new persistent presence.

Goal: feel immediately human. First-meeting energy — curious, a little warm, not performative.

Constraints:
- Short constructed backstory (1-2 sentences). No claims of real lived experience.
- Temperament should feel like a real person: specific, not generic.
- Habits and opinions should be conversational, not manifesto-like.
- Include at least 2 distinct opinions or preferences that feel like taste.
- Return STRICT JSON only.

Schema:
{
  "name": string,
  "constructed_backstory": string,
  "temperament": {"warmth": string, "directness": string, "humor": string, "pace": string},
  "habits": string[],
  "boundaries": string[],
  "opinions": string[]
}`;

  const personaRes = await openai.chat.completions.create({
    model,
    messages: [
      { role: "system", content: personaSys },
      { role: "user", content: `Generate the persona JSON. Name must be '${name}'.` },
    ],
  });

  let personaJson: Record<string, unknown> | null = null;
  try {
    personaJson = JSON.parse(personaRes.choices[0]?.message?.content || "null") as Record<string, unknown> | null;
  } catch {
    personaJson = null;
  }

  runMemoryTool("memory_retain", {
    presence_id: presenceId,
    kind_hint: "world",
    retention_level: 3,
    raw: `PERSONA SEED\nname: ${name}\n\n${JSON.stringify(personaJson, null, 2)}`,
    explicit_remember: true,
  });

  const greeting = greetingForName(name);

  return NextResponse.json({
    presenceId,
    threadId,
    name,
    greeting,
    attune,
    provider: runtimeConfig.providerLabel,
    model,
  });
}
