import { describe, expect, it, vi } from "vitest";
import { AGY_ARGV_PROMPT_LIMIT, buildAntigravityArgv, runAntigravity } from "./antigravity.js";
import { runCommand } from "../services/commandRunner.js";

vi.mock("../services/commandRunner.js", async (orig) => ({
  ...(await orig<typeof import("../services/commandRunner.js")>()),
  runCommand: vi.fn(async () => ({ exitCode: 0, stdout: "{\"response\":\"OK\"}", stderr: "", timedOut: false })),
}));
vi.mock("./detection.js", async (orig) => ({
  ...(await orig<typeof import("./detection.js")>()),
  detectAntigravity: vi.fn(async () => ({
    available: true, command: "agy", mode: "prompt", version: "1.5.30", notes: [], promptFlag: "-p",
    helpSnippet: "  -p, --print\n  --output-format",
  })),
}));
import type { AgentDetectionInfo } from "../types.js";

describe("buildAntigravityArgv", () => {
  it("uses -p flag by default", () => {
    const detection: AgentDetectionInfo = {
      available: true,
      command: "agy",
      mode: "prompt",
      version: "1.0",
      notes: [],
      promptFlag: "-p",
    };
    const argv = buildAntigravityArgv("hello", detection);
    expect(argv).toEqual(["agy", "-p", "hello"]);
  });

  it("uses --prompt when detected", () => {
    const detection: AgentDetectionInfo = {
      available: true,
      command: "agy",
      mode: "prompt",
      version: "1.0",
      notes: [],
      promptFlag: "--prompt",
    };
    const argv = buildAntigravityArgv("hello", detection);
    expect(argv[1]).toBe("--prompt");
  });

  it("uses --print when detected", () => {
    const detection: AgentDetectionInfo = {
      available: true,
      command: "agy",
      mode: "prompt",
      version: "1.0",
      notes: [],
      promptFlag: "--print",
    };
    const argv = buildAntigravityArgv("hello", detection);
    expect(argv).toEqual(["agy", "--print", "hello"]);
  });

  it("adds evidence directories and no permission-skip flag", () => {
    const detection: AgentDetectionInfo = {
      available: true,
      command: "agy",
      mode: "prompt",
      version: "1.0",
      notes: [],
      promptFlag: "-p",
    };
    const argv = buildAntigravityArgv("hello", detection, ["/repo/blind"]);
    expect(argv).toEqual(["agy", "-p", "hello", "--add-dir", "/repo/blind"]);
    expect(argv.join(" ")).not.toContain("dangerously");
  });

  it("asks for the json envelope only when help shows --output-format", () => {
    const detection: AgentDetectionInfo = {
      available: true,
      command: "agy",
      mode: "prompt",
      version: "1.5.0",
      notes: [],
      promptFlag: "-p",
      helpSnippet: "  -p, --print <prompt>\n  --output-format <text|json|stream-json>",
    };
    expect(buildAntigravityArgv("hello", detection, ["/repo/blind"])).toEqual([
      "agy", "-p", "hello", "--output-format", "json", "--add-dir", "/repo/blind",
    ]);
  });

  it("resumes a conversation by id", () => {
    const detection: AgentDetectionInfo = {
      available: true, command: "agy", mode: "prompt", version: "1.5.0", notes: [], promptFlag: "-p",
    };
    expect(buildAntigravityArgv("hello", detection, [], undefined, "conv-7")).toEqual([
      "agy", "-p", "hello", "--conversation", "conv-7",
    ]);
  });
});

describe("long agy prompts", () => {
  const detection: AgentDetectionInfo = {
    available: true, command: "agy", mode: "prompt", version: "1.5.30", notes: [], promptFlag: "-p",
    helpSnippet: "  -p, --print\n  --output-format",
  };

  it("keeps a prompt over the Windows command-line limit out of argv", () => {
    const long = "x".repeat(AGY_ARGV_PROMPT_LIMIT + 1);
    const argv = buildAntigravityArgv(long, detection, ["/repo/blind"]);
    expect(argv).toEqual(["agy", "--output-format", "json", "--add-dir", "/repo/blind"]);
    expect(argv.join(" ").length).toBeLessThan(1000);
  });

  it("keeps a prompt at the limit on the command line", () => {
    const atLimit = "x".repeat(AGY_ARGV_PROMPT_LIMIT);
    expect(buildAntigravityArgv(atLimit, detection)[2]).toBe(atLimit);
  });

  it("sends an over-limit prompt on stdin", async () => {
    const result = await runAntigravity(
      { agent: "antigravity", task: "t".repeat(AGY_ARGV_PROMPT_LIMIT + 10), workspaceRoot: process.cwd(), mode: "review" },
      { detectionTimeoutMs: 1000, defaultTimeoutMs: 1000 } as never,
    );
    expect(result.ok).toBe(true);
    const call = vi.mocked(runCommand).mock.calls.at(-1)![0];
    expect(call.argv).not.toContain("-p");
    expect(call.stdin?.length).toBeGreaterThan(AGY_ARGV_PROMPT_LIMIT);
  });

  it("does not use stdin for a short prompt", async () => {
    await runAntigravity(
      { agent: "antigravity", task: "short", workspaceRoot: process.cwd(), mode: "review" },
      { detectionTimeoutMs: 1000, defaultTimeoutMs: 1000 } as never,
    );
    const call = vi.mocked(runCommand).mock.calls.at(-1)![0];
    expect(call.argv[1]).toBe("-p");
    expect(call.stdin).toBeUndefined();
  });
});
