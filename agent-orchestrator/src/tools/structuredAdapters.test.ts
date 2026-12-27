import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, rmSync: vi.fn(actual.rmSync) };
});

vi.mock("../services/commandRunner.js", async (original) => {
  const actual = await original<typeof import("../services/commandRunner.js")>();
  return { ...actual, runCommand: vi.fn() };
});

import type { HarnessObservation } from "../harness/registry.js";
import { HARNESS_SPECS } from "../harness/registry.js";
import { runCommand } from "../services/commandRunner.js";
import { wrapWindowsCmdInvocation } from "../services/resolveExecutable.js";
import type { CommandRunResult, HarnessId } from "../types.js";
import {
  buildFastDecisionArgv,
  extractStructuredReply,
  nativeSchemaDisabled,
  resetNativeSchemaCache,
  runStructuredVote,
  swarmDecideTool,
} from "./swarmDecide.js";
import { swarmNoulTool } from "./swarmJev.js";
import { swarmStructuredInputSchema, swarmStructuredTool } from "./swarmStructured.js";

function fixture(name: string): string {
  return readFileSync(new URL(`./__fixtures__/structured/${name}`, import.meta.url), "utf8");
}

function run(stdout: string, exitCode = 0, stderr = ""): CommandRunResult {
  return { exitCode, stdout, stderr, timedOut: false };
}

function observation(id: HarnessId): HarnessObservation {
  const spec = HARNESS_SPECS.find((row) => row.id === id)!;
  return {
    spec, cliOnPath: true, cliHelp: "", version: null, acpOnPath: false, acpArgv: null,
    modelFlag: "--model", transports: ["cli"], available: true, binaryFound: true,
    cliMode: id === "codex" ? "exec" : "print", promptFlag: "-p", supportsCd: id === "codex", notes: [],
  };
}

const expected = { answers: { q0: { choice: 0 } } };

describe("native structured output adapters (live fixtures, 2026-12-06)", () => {
  it("reads claude structured_output", () => {
    const out = extractStructuredReply("claude", "native", run(fixture("claude.json")), 6000);
    expect(out).toMatchObject({ value: expected });
  });

  it("reads Antigravity structured_output from its envelope", () => {
    expect(extractStructuredReply("agy", "native", run(fixture("agy.json")), 6000)).toMatchObject({ value: expected });
  });

  it("reads the ant message text and maps stop_reason max_tokens to truncated", () => {
    expect(extractStructuredReply("ant", "native", run(fixture("ant.json")), 6000)).toMatchObject({ value: expected });
    expect(extractStructuredReply("ant", "native", run(fixture("ant-max-tokens.json")), 6000)).toMatchObject({ failure: "truncated" });
  });

  it("maps a refusal stop_reason", () => {
    const refused = JSON.stringify({ type: "message", content: [], stop_reason: "refusal" });
    expect(extractStructuredReply("ant", "native", run(refused), 6000)).toMatchObject({ failure: "refusal" });
  });

  it("reads codex's -o file", () => {
    const file = new URL("./__fixtures__/structured/codex-last-message.json", import.meta.url);
    const out = extractStructuredReply("codex", "native", run("codex\nnoise"), 6000, file.pathname.replace(/^\/([A-Za-z]:)/, "$1"));
    expect(out).toMatchObject({ value: expected });
  });

  it("treats claude results without structured_output as failures even with subtype success", () => {
    const success = JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "I can't help" });
    expect(extractStructuredReply("claude", "native", run(success), 6000)).toMatchObject({ failure: "refusal" });
    const retries = JSON.stringify({ type: "result", subtype: "error_max_structured_output_retries", is_error: true });
    expect(extractStructuredReply("claude", "native", run(retries), 6000)).toMatchObject({ failure: "invalid_output" });
  });

  it("recognises schema rejections and auth failures", () => {
    expect(extractStructuredReply("codex", "native", run(fixture("codex-schema-rejected.txt"), 1), 6000))
      .toMatchObject({ failure: "schema_unsupported" });
    expect(extractStructuredReply("claude", "native", run(fixture("claude-schema-rejected.txt"), 1), 6000))
      .toMatchObject({ failure: "schema_unsupported" });
    expect(extractStructuredReply("ant", "native", run(fixture("ant-schema-rejected.txt"), 1), 6000))
      .toMatchObject({ failure: "schema_unsupported" });
    expect(extractStructuredReply("grok", "native", run(fixture("grok-not-signed-in.txt"), 1), 6000))
      .toMatchObject({ failure: "auth_required" });
    expect(extractStructuredReply("claude", "native", { ...run("", null as never), timedOut: true }, 6000))
      .toMatchObject({ failure: "timeout" });
  });
});

describe("buildFastDecisionArgv", () => {
  const structured = { schema: { type: "object" }, schemaPath: "S.json", outFile: "O.json" };

  it("adds each harness's native schema flag", () => {
    expect(buildFastDecisionArgv("claude", observation("claude"), "P", "W", "haiku", structured).argv)
      .toEqual(["claude", "--model", "haiku", "-p", "P", "--tools", "", "--settings", '{"disableAllHooks":true}', "--output-format", "json", "--json-schema", '{"type":"object"}']);
    expect(buildFastDecisionArgv("claude", observation("claude"), "P", "W", "haiku").argv)
      .toEqual(["claude", "--model", "haiku", "-p", "P", "--tools", "", "--settings", '{"disableAllHooks":true}']);
    const codex = buildFastDecisionArgv("codex", observation("codex"), "P", "W", "m", structured);
    expect(codex.argv).toEqual(expect.arrayContaining(["--output-schema", "S.json", "-o", "O.json", "read-only"]));
    expect(codex.argv.slice(-2)).toEqual(["--", "-"]);
    expect(buildFastDecisionArgv("agy", observation("agy"), "P", "W", "m", structured).argv)
      .toEqual(expect.arrayContaining(["--json-schema", "S.json", "--output-format", "json"]));
    const ant = buildFastDecisionArgv("ant", observation("ant"), "P", "W", "m", structured, 3);
    expect(JSON.parse(ant.stdin!)).toMatchObject({ output_config: { format: { type: "json_schema", schema: { type: "object" } } } });
    expect(ant.argv).not.toContain("--transform");
    expect(ant.argv).toContain("856");
  });

  it("sends the Cursor prompt on stdin, so agent.cmd can start with a multi-line prompt", () => {
    const prompt = 'Line one\nLine "two" & 100% <three>';
    const command = buildFastDecisionArgv("cursor", observation("cursor"), prompt, "W", "composer-2.5");
    expect(command.stdin).toBe(prompt);
    expect(command.argv).toEqual(["agent", "--model", "composer-2.5", "-p", "--mode=ask", "--output-format", "json"]);
    expect(() => wrapWindowsCmdInvocation("agent.cmd", command.argv.slice(1), {})).not.toThrow();
    // The batch guard itself stays: the same prompt as an argument is still refused.
    expect(() => wrapWindowsCmdInvocation("agent.cmd", ["-p", prompt], {})).toThrow(/batch launcher/);
  });

  it("keeps cursor and gemini prompt-only", () => {
    for (const id of ["cursor", "gemini"] as const) {
      const command = buildFastDecisionArgv(id, observation(id), "P", "W", "m", structured);
      expect(command.via).toBe("prompt");
      expect(command.argv).not.toContain("--json-schema");
    }
  });
});

describe("decision time limits", () => {
  it("gives agy and cursor 120 s and the other harnesses 30 s when the caller names no limit", async () => {
    vi.mocked(runCommand).mockReset().mockResolvedValue(run("", 1));
    const observations = [observation("agy"), observation("codex"), observation("cursor")];
    await swarmDecideTool({
      state: "x", questions: { n: { type: "noul" } }, harnesses: ["agy", "codex", "cursor"], dryRun: false,
    }, observations);
    await swarmNoulTool({ state: "x", instructions: "Holds?", harnesses: ["agy"], dryRun: false, question_id: "answer" }, observations);
    const limits = vi.mocked(runCommand).mock.calls.map(([call]) => [call.argv[0], call.timeoutMs]);
    expect(limits).toEqual([["agy", 120000], ["codex", 30000], ["agent", 120000], ["agy", 120000]]);
  });

  it("gives swarm_structured the same limits, and lets the caller's limit win", async () => {
    vi.mocked(runCommand).mockReset().mockResolvedValue(run("", 1));
    const harnesses = ["agy", "codex", "cursor"];
    const observations = [observation("agy"), observation("codex"), observation("cursor")];
    const request = {
      state: "x", instructions: "Holds?", harnesses,
      schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
    };
    // Parsed first, because the MCP server fills in schema defaults before the tool runs.
    await swarmStructuredTool(swarmStructuredInputSchema.parse(request), observations);
    await swarmStructuredTool(swarmStructuredInputSchema.parse({ ...request, timeoutMs: 5000 }), observations);
    const limits = vi.mocked(runCommand).mock.calls.map(([call]) => [call.argv[0], call.timeoutMs]);
    expect(limits).toEqual([
      ["agy", 120000], ["codex", 30000], ["agent", 120000],
      ["agy", 5000], ["codex", 5000], ["agent", 5000],
    ]);
  });
});

describe("runStructuredVote fallback", () => {
  const savedKey = process.env.ANTHROPIC_API_KEY;
  const savedEnvFile = process.env.SWARM_ENV_FILE;

  beforeEach(() => {
    resetNativeSchemaCache();
    vi.mocked(runCommand).mockReset();
    process.env.SWARM_ENV_FILE = path.join(tmpdir(), "no-such-dir-swarm-structured", ".env");
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-structured-key";
  });

  afterEach(() => {
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = savedKey;
    if (savedEnvFile === undefined) delete process.env.SWARM_ENV_FILE;
    else process.env.SWARM_ENV_FILE = savedEnvFile;
  });

  it("retries once in prompt mode after a schema rejection and remembers it", async () => {
    vi.mocked(runCommand)
      .mockResolvedValueOnce(run(fixture("claude-schema-rejected.txt"), 1))
      .mockResolvedValueOnce(run('{"answers":{"q0":{"p":0.4,"why":"x"}}}'))
      .mockResolvedValueOnce(run('{"answers":{"q0":{"p":0.5,"why":"y"}}}'));
    const input = {
      harness: "claude" as const, observation: observation("claude"), prompt: "P",
      schema: { type: "object" }, shapeHash: "test", model: "haiku", timeoutMs: 6000, workspaceRoot: ".",
    };
    const first = await runStructuredVote(input);
    expect(first).toMatchObject({ ok: true, via: "prompt", value: { answers: { q0: { p: 0.4 } } } });
    expect(vi.mocked(runCommand).mock.calls[0][0].argv).toContain("--json-schema");
    expect(vi.mocked(runCommand).mock.calls[1][0].argv).not.toContain("--json-schema");
    expect(nativeSchemaDisabled("claude", "test")).toBe(true);
    expect(nativeSchemaDisabled("claude", "other-shape")).toBe(false);

    await runStructuredVote(input);
    expect(vi.mocked(runCommand)).toHaveBeenCalledTimes(3);
    expect(vi.mocked(runCommand).mock.calls[2][0].argv).not.toContain("--json-schema");
  });

  it("disables native output for every schema only when the flag itself is unknown", async () => {
    vi.mocked(runCommand)
      .mockResolvedValueOnce(run("error: unexpected argument '--json-schema' found", 2))
      .mockResolvedValueOnce(run('{"answers":{"q0":{"p":0.4,"why":"x"}}}'));
    await runStructuredVote({
      harness: "grok", observation: observation("grok"), prompt: "P",
      schema: { type: "object" }, shapeHash: "a", model: "m", timeoutMs: 6000, workspaceRoot: ".",
    });
    expect(nativeSchemaDisabled("grok", "any-shape")).toBe(true);
  });

  it("keeps the vote when the output file cannot be deleted (Windows EBUSY)", async () => {
    vi.mocked(runCommand).mockResolvedValueOnce(run(fixture("claude.json")));
    vi.mocked(rmSync).mockImplementationOnce(() => {
      throw Object.assign(new Error("EBUSY: resource busy or locked, unlink 'x.json'"), { code: "EBUSY" });
    });
    const vote = await runStructuredVote({
      harness: "claude", observation: observation("claude"), prompt: "P",
      schema: { type: "object" }, shapeHash: "test", model: "haiku", timeoutMs: 6000, workspaceRoot: ".",
    });
    expect(vote).toMatchObject({ ok: true, via: "native" });
    expect(vi.mocked(rmSync)).toHaveBeenCalled();
  });

  it("does not retry other failures", async () => {
    vi.mocked(runCommand).mockResolvedValueOnce({ ...run(""), exitCode: null, timedOut: true });
    const vote = await runStructuredVote({
      harness: "codex", observation: observation("codex"), prompt: "P",
      schema: { type: "object" }, shapeHash: "test", model: "m", timeoutMs: 6000, workspaceRoot: ".",
    });
    expect(vote).toMatchObject({ ok: false, failure: "timeout", via: "native" });
    expect(vi.mocked(runCommand)).toHaveBeenCalledTimes(1);
  });

  it("passes ANTHROPIC_API_KEY in child env for claude and omits it from argv and preview", async () => {
    vi.mocked(runCommand).mockResolvedValueOnce(run(fixture("claude.json")));
    const vote = await runStructuredVote({
      harness: "claude", observation: observation("claude"), prompt: "P",
      schema: { type: "object" }, shapeHash: "test", model: "haiku", timeoutMs: 6000, workspaceRoot: ".",
    });
    expect(vote.ok).toBe(true);
    expect(vote.commandPreview).not.toContain("sk-ant-test-structured-key");
    const call = vi.mocked(runCommand).mock.calls[0]?.[0];
    expect(call?.env?.ANTHROPIC_API_KEY).toBe("sk-ant-test-structured-key");
    expect(call?.argv.join(" ")).not.toContain("sk-ant-test-structured-key");
  });

  it("fails closed for claude structured votes when no API key is configured", async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const vote = await runStructuredVote({
      harness: "claude", observation: observation("claude"), prompt: "P",
      schema: { type: "object" }, shapeHash: "test", model: "haiku", timeoutMs: 6000, workspaceRoot: ".",
    });
    expect(vote).toMatchObject({ ok: false, failure: "auth_required" });
    expect(vote.error).toMatch(/ANTHROPIC_API_KEY/);
    expect(vi.mocked(runCommand)).not.toHaveBeenCalled();
  });
});
