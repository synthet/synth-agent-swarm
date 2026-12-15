import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../services/commandRunner.js", async (original) => {
  const actual = await original<typeof import("../services/commandRunner.js")>();
  return { ...actual, runCommand: vi.fn() };
});

vi.mock("./detection.js", async (original) => {
  const actual = await original<typeof import("./detection.js")>();
  return { ...actual, detectClaude: vi.fn() };
});

import { loadConfig } from "../config.js";
import { runCommand } from "../services/commandRunner.js";
import { buildClaudeArgv, clearClaudeDetectionCache, runClaude } from "./claude.js";
import { detectClaude } from "./detection.js";

describe("buildClaudeArgv", () => {
  it("uses claude -p with the prompt as the next argv", () => {
    const argv = buildClaudeArgv("hello world");
    expect(argv).toEqual([
      "claude", "-p", "hello world", "--output-format", "json",
      "--permission-mode", "dontAsk", "--permission-prompts", "none", "--strict-mcp-config",
      "--settings", '{"disableAllHooks":true}',
    ]);
    expect(argv).not.toContain("--bare");
  });

  it("turns off the judged workspace's hooks on every kind of run", () => {
    const runs = [
      buildClaudeArgv("hi"),
      buildClaudeArgv("hi", ["/repo/blind"]),
      buildClaudeArgv("hi", [], "haiku", { resumeSessionId: "89e4e4be", maxBudgetUsd: 0.25 }),
      buildClaudeArgv("quoted remote text", [], undefined, { respond: true }),
    ];
    for (const argv of runs) {
      const i = argv.indexOf("--settings");
      expect(i).toBeGreaterThan(0);
      expect(JSON.parse(argv[i + 1])).toEqual({ disableAllHooks: true });
    }
  });

  it("adds Read and evidence directories for a judge call", () => {
    const argv = buildClaudeArgv("hello world", ["/repo/blind"]);
    expect(argv).toEqual([
      "claude",
      "-p",
      "hello world",
      "--output-format",
      "json",
      "--permission-mode",
      "dontAsk",
      "--permission-prompts",
      "none",
      "--strict-mcp-config",
      "--settings",
      '{"disableAllHooks":true}',
      "--tools",
      "Read",
      "--add-dir",
      "/repo/blind",
    ]);
  });

  it("caps spend when a budget is configured", () => {
    const argv = buildClaudeArgv("hi", [], undefined, { maxBudgetUsd: 0.25 });
    expect(argv.slice(-2)).toEqual(["--max-budget-usd", "0.25"]);
  });

  it("forks a resumed session instead of writing into it", () => {
    const argv = buildClaudeArgv("hi", [], undefined, { resumeSessionId: "89e4e4be" });
    expect(argv.slice(-3)).toEqual(["--resume", "89e4e4be", "--fork-session"]);
  });
});

describe("runClaude API key auth", () => {
  const savedKey = process.env.ANTHROPIC_API_KEY;
  const savedEnvFile = process.env.SWARM_ENV_FILE;
  const tempDirs: string[] = [];

  beforeEach(() => {
    clearClaudeDetectionCache();
    vi.mocked(runCommand).mockReset();
    vi.mocked(detectClaude).mockResolvedValue({
      available: true,
      binaryFound: true,
      mode: "print",
      command: "claude -p",
      version: "2.1.346",
      notes: [],
    });
  });

  afterEach(() => {
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = savedKey;
    if (savedEnvFile === undefined) delete process.env.SWARM_ENV_FILE;
    else process.env.SWARM_ENV_FILE = savedEnvFile;
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("passes ANTHROPIC_API_KEY from .env in child env and keeps it out of argv and commandPreview", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "swarm-claude-key-"));
    tempDirs.push(dir);
    const envFile = path.join(dir, ".env");
    const secret = "sk-ant-api03-test-secret-value-123456";
    writeFileSync(envFile, `ANTHROPIC_API_KEY=${secret}\n`);
    delete process.env.ANTHROPIC_API_KEY;
    process.env.SWARM_ENV_FILE = envFile;

    vi.mocked(runCommand).mockResolvedValueOnce({
      exitCode: 0,
      stdout: JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "ok" }),
      stderr: "",
      timedOut: false,
    });

    const result = await runClaude(
      { agent: "claude", task: "say ok", workspaceRoot: dir, mode: "judge" },
      loadConfig(dir),
    );

    expect(result.ok).toBe(true);
    expect(result.commandPreview).not.toContain(secret);
    const call = vi.mocked(runCommand).mock.calls[0]?.[0];
    expect(call?.env).toEqual({ ANTHROPIC_API_KEY: secret });
    expect(call?.argv.join(" ")).not.toContain(secret);
  });

  it("fails closed without invoking claude when no API key is configured", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    process.env.SWARM_ENV_FILE = path.join(tmpdir(), "no-such-dir-swarm-claude", ".env");

    const result = await runClaude(
      { agent: "claude", task: "say ok", workspaceRoot: tmpdir(), mode: "judge" },
      loadConfig(tmpdir()),
    );

    expect(result.ok).toBe(false);
    expect(result.outcome).toBe("auth_required");
    expect(result.error).toMatch(/ANTHROPIC_API_KEY/);
    expect(vi.mocked(runCommand)).not.toHaveBeenCalled();
  });

  it("still previews dry runs when no API key is configured", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    process.env.SWARM_ENV_FILE = path.join(tmpdir(), "no-such-dir-swarm-claude", ".env");

    const result = await runClaude(
      { agent: "claude", task: "say ok", workspaceRoot: tmpdir(), mode: "judge", dryRun: true },
      loadConfig(tmpdir()),
    );

    expect(result.ok).toBe(true);
    expect(vi.mocked(runCommand)).not.toHaveBeenCalled();
  });
});
