import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const FILE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const APP_ROOT = path.resolve(FILE_DIR, "..", "..");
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

type Runner = {
  command: string;
  argsPrefix: string[];
  env?: NodeJS.ProcessEnv;
  label: string;
};

function getRoot() {
  return process.env.MNEUMA_ROOT || process.cwd();
}

function getExplicitCli() {
  return (process.env.MNEUMA_CLI || "").trim();
}

function getPythonCommand() {
  return (process.env.MNEUMA_PYTHON || "python3").trim() || "python3";
}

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

function normalizeRetainKindHint(args: Record<string, unknown>) {
  const rawKind = Array.isArray(args.kind_hint) ? args.kind_hint[0] : args.kind_hint;
  const kind = String(rawKind || "").trim().toLowerCase();
  const normalized =
    kind === "world" ||
    kind === "experience" ||
    kind === "opinion" ||
    kind === "observation" ||
    kind === "impression"
      ? kind
      : kind === "identity" || kind === "profile" || kind === "fact"
        ? "world"
        : "opinion";

  return { ...args, kind_hint: normalized };
}

function sanitizeToolArgs(toolName: string, args: Record<string, unknown>) {
  if (toolName === "memory_retain") return normalizeRetainKindHint(coerceRetainRaw(args));
  return args;
}

function isExecutablePath(candidate: string) {
  return candidate.includes(path.sep) || candidate.startsWith(".");
}

function existingRepoRoot(candidate: string | undefined) {
  const value = (candidate || "").trim();
  if (!value) return "";
  const root = path.resolve(value);
  const srcDir = path.join(root, "src");
  const pyproject = path.join(root, "pyproject.toml");
  if (fs.existsSync(srcDir) && fs.existsSync(pyproject)) return root;
  return "";
}

function findRepoFallbackRoot() {
  const explicit = existingRepoRoot(process.env.MNEUMA_REPO_ROOT);
  if (explicit) return explicit;

  const candidates = [
    path.resolve(APP_ROOT, "..", "mneuma-oss"),
    path.resolve(APP_ROOT, "..", "mneuma"),
  ];
  for (const candidate of candidates) {
    const resolved = existingRepoRoot(candidate);
    if (resolved) return resolved;
  }
  return "";
}

export function resolveMneumaRunners(): Runner[] {
  const runners: Runner[] = [];
  const explicitCli = getExplicitCli();
  if (explicitCli) {
    runners.push({
      command: explicitCli,
      argsPrefix: [],
      label: `explicit CLI (${explicitCli})`,
    });
  } else {
    runners.push({
      command: "mneuma",
      argsPrefix: [],
      label: "installed mneuma CLI",
    });
  }

  const repoRoot = findRepoFallbackRoot();
  if (repoRoot) {
    const pythonPathParts = [path.join(repoRoot, "src"), process.env.PYTHONPATH]
      .filter(Boolean)
      .join(path.delimiter);
    runners.push({
      command: getPythonCommand(),
      argsPrefix: ["-m", "mneuma"],
      label: `repo-local python fallback (${repoRoot})`,
      env: {
        ...process.env,
        PYTHONPATH: pythonPathParts,
      },
    });
  }
  return runners;
}

function buildCliArgs(command: string, args: Record<string, unknown>) {
  const cliArgs = ["--root", getRoot()];
  if (INTERACTION_OPS.has(command)) cliArgs.push("--interaction-layer-enabled");
  cliArgs.push(command, "--json", JSON.stringify(args));
  return cliArgs;
}

function formatRunnerError(runner: Runner, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return `${runner.label}: ${message}`;
}

function shouldTryNextRunner(runner: Runner, error: unknown) {
  const explicitCli = getExplicitCli();
  if (explicitCli && runner.command === explicitCli) return false;
  const message = error instanceof Error ? error.message : String(error);
  if (isExecutablePath(runner.command)) {
    return message.includes("ENOENT") || message.includes("spawn");
  }
  return message.includes("ENOENT") || message.includes("spawn") || message.includes("not found");
}

export function runMemoryTool(toolName: string, args: Record<string, unknown> = {}) {
  const command = TOOL_TO_COMMAND[toolName];
  if (!command) throw new Error(`Unknown tool: ${toolName}`);

  const safeArgs = sanitizeToolArgs(toolName, args);
  const cliArgs = buildCliArgs(command, safeArgs);
  const errors: string[] = [];
  const explicitCli = getExplicitCli();

  for (const runner of resolveMneumaRunners()) {
    try {
      const raw = execFileSync(runner.command, [...runner.argsPrefix, ...cliArgs], {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "pipe"],
        env: runner.env ?? process.env,
        cwd: runner.env?.PYTHONPATH ? findRepoFallbackRoot() || undefined : undefined,
      });
      return JSON.parse(raw);
    } catch (error) {
      errors.push(formatRunnerError(runner, error));
      if (!shouldTryNextRunner(runner, error)) break;
    }
  }

  throw new Error(
    [
      `Unable to run Mneuma tool '${toolName}'.`,
      `Checked workspace root: ${getRoot()}`,
      explicitCli
        ? `Configured MNEUMA_CLI=${explicitCli}`
        : "Tried installed `mneuma` CLI and repo-local python fallback if available.",
      "Set MNEUMA_CLI to an installed binary, or set MNEUMA_REPO_ROOT to a local mneuma checkout.",
      ...errors.map((item) => `- ${item}`),
    ].join("\n")
  );
}
