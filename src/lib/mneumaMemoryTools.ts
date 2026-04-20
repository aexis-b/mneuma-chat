import { execFileSync } from "node:child_process";

const ROOT = process.env.MNEUMA_ROOT || process.cwd();
// TODO(oss-cli-portability): Replace the hard dependency on a locally installed `mneuma`
// binary with portable resolution logic (repo-local Python module fallback, explicit health
// check, and clearer setup errors). This app should work for fresh OSS users without assuming
// a preinstalled global CLI in the same shell environment as Next.js.
const CLI = process.env.MNEUMA_CLI || "mneuma";

const INTERACTION_OPS = new Set([
  "attune",
  "ruminate",
  "reframe",
  "experience",
  "simulate",
  "lens",
  "mood",
  "loop",
]);

export type ChatCompletionTool = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

const TOOL_SPECS = [
  { name: "memory_presence_create", description: "Create one named presence" },
  { name: "memory_presence_list", description: "List presences" },
  { name: "memory_presence_inspect", description: "Inspect one presence" },
  { name: "memory_thread_create", description: "Create one thread within a presence" },
  { name: "memory_thread_list", description: "List threads for a presence" },
  { name: "memory_thread_inspect", description: "Inspect one thread" },
  { name: "memory_retain", description: "Store new memory" },
  { name: "memory_recall", description: "Retrieve memory with provenance" },
  { name: "memory_reflect", description: "Run reflection updates" },
  { name: "memory_inspect", description: "Inspect record or inner state" },
  { name: "memory_edit", description: "Edit memory record" },
  { name: "memory_forget", description: "Forget memory record(s)" },
  { name: "memory_attune", description: "Infer interaction posture" },
  { name: "memory_ruminate", description: "Generate bounded proactive sparks" },
  { name: "memory_reframe", description: "Run paradigm reframing" },
  { name: "memory_experience", description: "Create experience object" },
  { name: "memory_simulate", description: "Run bounded simulation" },
  { name: "memory_lens", description: "Read/propose lens changes" },
  { name: "memory_mood", description: "Read/set bounded mood" },
  { name: "memory_loop", description: "Run sense/lens/impression loop artifact pass" },
] as const;

export const MEMORY_TOOLS: ChatCompletionTool[] = TOOL_SPECS.map((t) => ({
  type: "function",
  function: {
    name: t.name,
    description: t.description,
    parameters: { type: "object", properties: {}, additionalProperties: true },
  },
}));

const TOOL_TO_COMMAND: Record<string, string> = {
  memory_presence_create: "presence-create",
  memory_presence_list: "presence-list",
  memory_presence_inspect: "presence-inspect",
  memory_thread_create: "thread-create",
  memory_thread_list: "thread-list",
  memory_thread_inspect: "thread-inspect",
  memory_retain: "retain",
  memory_recall: "recall",
  memory_reflect: "reflect",
  memory_inspect: "inspect",
  memory_edit: "edit",
  memory_forget: "forget",
  memory_attune: "attune",
  memory_ruminate: "ruminate",
  memory_reframe: "reframe",
  memory_experience: "experience",
  memory_simulate: "simulate",
  memory_lens: "lens",
  memory_mood: "mood",
  memory_loop: "loop",
};

function coerceRetainRaw(args: Record<string, unknown>) {
  const raw = typeof args.raw === "string" ? args.raw.trim() : "";
  if (raw) return args;

  const candidates = [
    args.message,
    args.content,
    args.text,
    args.context_summary,
    args.lesson_candidate,
    [args.action_taken, args.outcome].filter(Boolean).join(" -> "),
  ]
    .map((v) => (typeof v === "string" ? v.trim() : ""))
    .filter(Boolean);

  const nextRaw = candidates[0] || `fallback retain payload: ${JSON.stringify(args)}`;
  return { ...args, raw: nextRaw };
}

function sanitizeToolArgs(toolName: string, args: Record<string, unknown>) {
  if (toolName === "memory_retain") return coerceRetainRaw(args);
  return args;
}

export function runMemoryTool(toolName: string, args: Record<string, unknown> = {}) {
  const command = TOOL_TO_COMMAND[toolName];
  if (!command) throw new Error(`Unknown tool: ${toolName}`);

  const safeArgs = sanitizeToolArgs(toolName, args);

  const cliArgs = ["--root", ROOT];
  if (INTERACTION_OPS.has(command)) cliArgs.push("--interaction-layer-enabled");
  cliArgs.push(command, "--json", JSON.stringify(safeArgs));

  const raw = execFileSync(CLI, cliArgs, {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  return JSON.parse(raw);
}
