import { describe, expect, it } from "vitest";
import { buildClaudeArgv } from "./claude.js";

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
