import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const execFileSyncMock = vi.fn();

vi.mock("node:child_process", () => ({
  execFileSync: execFileSyncMock,
}));

const ENV_KEYS = ["MNEUMA_ROOT", "MNEUMA_CLI", "MNEUMA_PYTHON", "MNEUMA_REPO_ROOT", "PYTHONPATH"] as const;
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

beforeEach(() => {
  execFileSyncMock.mockReset();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = originalEnv[key];
    if (typeof value === "undefined") delete process.env[key];
    else process.env[key] = value;
  }
});

describe("mneumaMemoryTools", () => {
  it("discovers a repo-local python fallback", async () => {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mneuma-chat-test-"));
    fs.mkdirSync(path.join(repoRoot, "src"));
    fs.writeFileSync(path.join(repoRoot, "pyproject.toml"), "[project]\nname='mneuma'\n");
    process.env.MNEUMA_REPO_ROOT = repoRoot;

    const { resolveMneumaRunners } = await import("./mneumaMemoryTools");
    const runners = resolveMneumaRunners();

    expect(runners).toHaveLength(2);
    expect(runners[0]?.command).toBe("mneuma");
    expect(runners[1]?.command).toBe("python3");
    expect(runners[1]?.argsPrefix).toEqual(["-m", "mneuma"]);
    expect(runners[1]?.env?.PYTHONPATH).toContain(path.join(repoRoot, "src"));
  });

  it("adds the interaction-layer flag for interaction commands", async () => {
    execFileSyncMock.mockReturnValueOnce(JSON.stringify({ ok: true }));
    process.env.MNEUMA_ROOT = "/tmp/mneuma-chat-workspace";
    process.env.MNEUMA_CLI = "/tmp/mneuma";

    const { runMemoryTool } = await import("./mneumaMemoryTools");
    runMemoryTool("memory_mood", { presence_id: "prs_demo", mode: "read" });

    expect(execFileSyncMock).toHaveBeenCalledWith(
      "/tmp/mneuma",
      [
        "--root",
        "/tmp/mneuma-chat-workspace",
        "--interaction-layer-enabled",
        "mood",
        "--json",
        JSON.stringify({ presence_id: "prs_demo", mode: "read" }),
      ],
      expect.objectContaining({ encoding: "utf-8" })
    );
  });

  it("falls back from missing installed cli to repo-local python", async () => {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mneuma-chat-test-"));
    fs.mkdirSync(path.join(repoRoot, "src"));
    fs.writeFileSync(path.join(repoRoot, "pyproject.toml"), "[project]\nname='mneuma'\n");
    process.env.MNEUMA_REPO_ROOT = repoRoot;

    execFileSyncMock
      .mockImplementationOnce(() => {
        throw new Error("spawn mneuma ENOENT");
      })
      .mockReturnValueOnce(JSON.stringify({ items: [] }));

    const { runMemoryTool } = await import("./mneumaMemoryTools");
    const result = runMemoryTool("memory_recall", { query: "coffee", presence_id: "prs_demo" }) as {
      items: unknown[];
    };

    expect(result.items).toEqual([]);
    expect(execFileSyncMock).toHaveBeenNthCalledWith(
      2,
      "python3",
      [
        "-m",
        "mneuma",
        "--root",
        process.cwd(),
        "recall",
        "--json",
        JSON.stringify({ query: "coffee", presence_id: "prs_demo" }),
      ],
      expect.objectContaining({
        env: expect.objectContaining({
          PYTHONPATH: expect.stringContaining(path.join(repoRoot, "src")),
        }),
      })
    );
  });
});
