import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  aggregateVotes,
  decideTimeoutMs,
  DECIDE_PREFERRED_ORDER,
  buildDecisionPrompt,
  extractJsonObject,
  LIGHTWEIGHT_MODELS,
  normalizeAnswers,
  resolveLightweightModel,
  swarmDecideInputSchema,
  swarmDecideTool,
} from "./swarmDecide.js";
import { classifyObservation, HARNESS_SPECS, type HarnessObservation } from "../harness/registry.js";
import type { HarnessId } from "../types.js";

describe("swarmDecide", () => {
  it("maps each harness to its lightweight model by default", () => {
    expect(resolveLightweightModel("claude")).toBe("haiku");
    expect(resolveLightweightModel("codex", "lightweight")).toBe("gpt-6-luna");
    expect(resolveLightweightModel("cursor", "flash")).toBe("composer-2.5");
    expect(resolveLightweightModel("agy", "auto")).toBe("gemini-4-hydrogen-medium");
    expect(resolveLightweightModel("grok")).toBe("grok-build-0.1");
    expect(resolveLightweightModel("ant")).toBe("claude-haiku-5-5");
    expect(resolveLightweightModel("claude", "claude-sonnet-5-6")).toBe("claude-sonnet-5-6");
    expect(Object.keys(LIGHTWEIGHT_MODELS)).toContain("claude");
  });

  it("extracts JSON objects from plain text, fenced blocks, and Cursor JSON wrappers", () => {
    expect(extractJsonObject('{"answers":{"q1":{"type":"noul","noul":0.95}}}')).toEqual({
      answers: { q1: { type: "noul", noul: 0.95 } },
    });
    expect(
      extractJsonObject('Here is the decision:\n```json\n{"answers":{"q1":{"type":"noul","noul":0.88}}}\n```'),
    ).toEqual({
      answers: { q1: { type: "noul", noul: 0.88 } },
    });
    expect(
      extractJsonObject(JSON.stringify({ result: '{"answers":{"q1":{"type":"noul","noul":0.91}}}' })),
    ).toEqual({
      answers: { q1: { type: "noul", noul: 0.91 } },
    });
  });

  it("normalizes indexed answers and aggregates multi-harness votes", () => {
    const questions = {
      in_scope: { type: "noul" as const, instructions: "In scope?" },
      action: { type: "choice" as const, criteria: ["allow", "ask"] },
      risk: { type: "score" as const, criteria: ["low", "med", "high"] },
    };

    const parsed1 = {
      answers: {
        q0: { p: 0.9, why: "ok" },
        q1: { choice: 0, probs: { o0: 0.85, o1: 0.15 }, why: "safe" },
        q2: { score: 0, probs: { s0: 0.9, s1: 0.1, s2: 0 }, why: "low" },
      },
    };
    const parsed2 = {
      answers: {
        q0: { p: 0.96, why: "safe" },
        q1: { choice: 0, probs: { o0: 0.95, o1: 0.05 }, why: "safe" },
        q2: { score: 0, probs: { s0: 0.8, s1: 0.2, s2: 0 }, why: "low" },
      },
    };

    const norm1 = normalizeAnswers(parsed1, questions);
    const norm2 = normalizeAnswers(parsed2, questions);
    expect(norm1).not.toBeNull();
    expect(norm2).not.toBeNull();
    expect(normalizeAnswers({ answers: { in_scope: { noul: 0.9 } } }, questions)).toBeNull();

    const agg = aggregateVotes(
      [
        { harness: "claude", model: "haiku", ok: true, durationMs: 100, commandPreview: "claude", structuredVia: "native", answers: norm1! },
        { harness: "codex", model: "gpt-6-luna", ok: true, durationMs: 120, commandPreview: "codex", structuredVia: "native", answers: norm2! },
      ],
      questions,
    );

    expect(agg.in_scope).toEqual({ type: "noul", noul: 0.93, explanation: "ok | safe" });
    expect((agg.action as { choice: string }).choice).toBe("allow");
    expect((agg.risk as { score: number }).score).toBe(0);
  });

  it("aggregates scores to a weighted-median integer index", () => {
    const questions = { risk: { type: "score" as const, criteria: ["0", "1", "2", "3"] } };
    const vote = (score: number, probabilities: Record<string, number>) => ({
      harness: "claude" as const, model: "m", ok: true, durationMs: 0, commandPreview: "", structuredVia: "native" as const,
      answers: { risk: { type: "score" as const, score, confidence: probabilities[String(score)], probabilities } },
    });
    const agg = aggregateVotes(
      [vote(1, { "0": 0, "1": 1, "2": 0, "3": 0 }), vote(2, { "0": 0, "1": 0, "2": 1, "3": 0 })],
      questions,
    );
    const risk = agg.risk as { score: number; confidence: number };
    expect(Number.isInteger(risk.score)).toBe(true);
    expect(risk.score).toBe(1);
    expect(risk.confidence).toBe(0.5);
  });

  it("pins the default harness order: free CLIs before the paid ant API", () => {
    expect(DECIDE_PREFERRED_ORDER).toEqual(["claude", "codex", "ant", "agy", "cursor", "grok", "gemini"]);
  });

  it("defaults to 30 s, and to 120 s for agy and cursor, which answer later", () => {
    const parsed = swarmDecideInputSchema.parse({ state: "x", questions: { n: { type: "noul" } } });
    expect(parsed.timeoutMs).toBeUndefined();
    expect(decideTimeoutMs("claude", parsed.timeoutMs)).toBe(30000);
    expect(decideTimeoutMs("agy", parsed.timeoutMs)).toBe(120000);
    expect(decideTimeoutMs("agy", 5000)).toBe(5000);
    expect(decideTimeoutMs("cursor", parsed.timeoutMs)).toBe(120000);
    expect(decideTimeoutMs("cursor", 5000)).toBe(5000);
    expect(swarmDecideInputSchema.safeParse({ ...parsed, timeoutMs: 120000 }).success).toBe(true);
    expect(swarmDecideInputSchema.safeParse({ ...parsed, timeoutMs: 120001 }).success).toBe(false);
  });

  it("documents the default model of every harness it lists", () => {
    const docs = readFileSync(new URL("../../../docs/api.md", import.meta.url), "utf8");
    const listed = [...docs.matchAll(/`(\w+)` \$\\to\$ `([^`]+)`/g)].map(([, harness, model]) => [harness, model]);
    expect(listed.length).toBeGreaterThan(0);
    for (const [harness, model] of listed) expect([harness, model]).toEqual([harness, LIGHTWEIGHT_MODELS[harness as HarnessId]]);
  });

  it("requires criteria for choice and score questions", () => {
    expect(swarmDecideInputSchema.safeParse({ state: "x", questions: { c: { type: "choice" } } }).success).toBe(false);
    expect(swarmDecideInputSchema.safeParse({ state: "x", questions: { s: { type: "score", criteria: [] } } }).success).toBe(false);
    expect(swarmDecideInputSchema.safeParse({ state: "x", questions: { n: { type: "noul" } } }).success).toBe(true);
  });

  it("prompts with the same indexes the schema uses", () => {
    const prompt = buildDecisionPrompt("{}", { pick: { type: "choice", criteria: { allow: "Run", deny: "Stop" } } });
    expect(prompt).toContain('q0 (question "pick", choice)');
    expect(prompt).toContain("0 = allow: Run");
    expect(prompt).toContain('"probs":{"o0":<number 0..1>,"o1":<number 0..1>}');
  });

  it("shows number fields without quotes, and still rejects quoted numbers", () => {
    // A live Cursor reply copied the quotes of the example shape ("p":"1.0") and failed validation.
    const questions = {
      n: { type: "noul" as const },
      c: { type: "choice" as const, criteria: ["one", "two", "three"] },
      s: { type: "score" as const, criteria: ["low", "high"] },
    };
    const shape = buildDecisionPrompt("{}", questions).split("\n").find((line) => line.startsWith('{"answers":'))!;
    expect(shape).toBe(
      '{"answers":{"q0":{"p":<number 0..1>,"why":"<short reason>"},'
        + '"q1":{"choice":<integer 0..2>,"probs":{"o0":<number 0..1>,"o1":<number 0..1>,"o2":<number 0..1>},"why":"<short reason>"},'
        + '"q2":{"score":<integer 0..1>,"probs":{"s0":<number 0..1>,"s1":<number 0..1>},"why":"<short reason>"}}}',
    );
    const filled = shape.replace(/<(?:number|integer) [^>]*>/g, "1");
    expect(normalizeAnswers(JSON.parse(filled), questions)).not.toBeNull();
    const quoted = shape.replace(/<(?:number|integer) [^>]*>/g, '"1"');
    expect(normalizeAnswers(JSON.parse(quoted), questions)).toBeNull();
  });

  it("gets a validated answer through a real agent launcher with a multi-line prompt", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "swarm-cursor-"));
    const savedPath = process.env.PATH;
    try {
      // Stands in for the Cursor CLI: a batch launcher on Windows, a shell script elsewhere. It answers
      // in the CLI's documented json shape, and only when the whole prompt arrived on stdin.
      const script = path.join(dir, "agent.mjs");
      writeFileSync(script, `
        let prompt = "";
        for await (const chunk of process.stdin) prompt += chunk;
        const whole = prompt.startsWith("You are") && prompt.includes('100% & <b>') && prompt.trimEnd().endsWith("prose.");
        const answer = { answers: { q0: { p: whole ? 0.9 : 0.1, why: process.argv.slice(2).join(" ") } } };
        console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: JSON.stringify(answer) }));
      `);
      if (process.platform === "win32") {
        writeFileSync(path.join(dir, "agent.cmd"), `@echo off\r\n"${process.execPath}" "%~dp0agent.mjs" %*\r\n`);
      } else {
        const launcher = path.join(dir, "agent");
        writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
        chmodSync(launcher, 0o755);
      }
      process.env.PATH = `${dir}${path.delimiter}${savedPath}`;
      const cursor = classifyObservation({
        spec: HARNESS_SPECS.find((spec) => spec.id === "cursor")!,
        cliOnPath: true, cliHelp: "-p --model", version: "test", acpOnPath: false,
      });
      const result = await swarmDecideTool({
        state: { note: 'Line one\nLine "two": 100% & <b>' },
        questions: { ok: { type: "noul", instructions: "Holds?" } },
        harnesses: ["cursor"], timeoutMs: 30000, dryRun: false,
      }, [cursor]);
      expect(result.votes[0].error).toBeUndefined();
      expect(result).toMatchObject({ ok: true, model: "cursor:composer-2.5", answers: { ok: { type: "noul", noul: 0.9 } } });
      expect(result.votes[0].answers!.ok).toMatchObject({ explanation: "--model composer-2.5 -p --mode=ask --output-format json" });
    } finally {
      process.env.PATH = savedPath;
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);

  it("supports dryRun execution across mocked observations", async () => {
    const mockObs: HarnessObservation[] = [
      {
        spec: {
          id: "claude",
          title: "Claude Code",
          command: "claude -p",
          cliArgv: ["claude", "-p"],
          acpArgv: null,
          notes: [],
        },
        cliOnPath: true,
        cliHelp: "--model -p",
        version: "2.1.293",
        acpOnPath: false,
        acpArgv: null,
        modelFlag: "--model",
        transports: ["cli"],
        available: true,
        binaryFound: true,
        cliMode: "print",
        promptFlag: "-p",
        supportsCd: false,
        notes: [],
      },
    ];

    const prompt = buildDecisionPrompt('{"command":"npm test"}', {
      in_scope: { type: "noul", instructions: "In scope" },
    });
    expect(prompt).toContain("npm test");

    const res = await swarmDecideTool(
      {
        state: { command: "npm test" },
        questions: {
          in_scope: { type: "noul", instructions: "In scope" },
          local_effects: { type: "noul", instructions: "Local effects" },
          recoverable: { type: "noul", instructions: "Recoverable" },
        },
        dryRun: true,
        timeoutMs: 4000,
      },
      mockObs,
    );

    expect(res.ok).toBe(true);
    expect(res.model).toBe("claude:haiku");
    expect(res.schemaVersion).toBe("swarm-decide/2");
    expect(res.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.votes[0]).toMatchObject({ structuredVia: "native" });
    expect(res.votes[0].commandPreview).toContain("--json-schema");
    expect((res.answers.in_scope as { noul: number }).noul).toBeGreaterThan(0.9);
  });
});
