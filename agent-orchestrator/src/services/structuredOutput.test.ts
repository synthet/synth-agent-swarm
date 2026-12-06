import { describe, expect, it } from "vitest";
import {
  compileDecisionSchema,
  exampleValue,
  providerSchema,
  validateAgainst,
  validateDecision,
  validatePortableSchema,
} from "./structuredOutput.js";

const questions = {
  in_scope: { type: "noul" as const, instructions: "In scope?" },
  action: { type: "choice" as const, criteria: { allow: "Run it", ask: "Ask a human" } },
  risk: { type: "score" as const, criteria: ["low", "med", "high"] },
};

function reply(overrides: Record<string, unknown> = {}) {
  return {
    answers: {
      q0: { p: 0.9, why: "ok" },
      q1: { choice: 1, probs: { o0: 0.2, o1: 0.6 }, why: "unsure" },
      q2: { score: 0, probs: { s0: 0.5, s1: 0.25, s2: 0.25 }, why: "low" },
      ...overrides,
    },
  };
}

describe("compileDecisionSchema", () => {
  it("emits an index-only strict schema whose hash ignores ids and labels", () => {
    const a = compileDecisionSchema(questions);
    const b = compileDecisionSchema({
      other: { type: "noul", instructions: "Different text" },
      pick: { type: "choice", criteria: ["x", "y"] },
      level: { type: "score", criteria: ["1", "2", "3"] },
    });
    expect(a.shapeHash).toBe(b.shapeHash);
    expect(JSON.stringify(a.schema)).not.toContain("allow");
    expect(JSON.stringify(a.schema)).not.toContain("in_scope");
    expect(a.index.map((e) => [e.key, e.id])).toEqual([["q0", "in_scope"], ["q1", "action"], ["q2", "risk"]]);
    expect(validatePortableSchema(a.schema)).toEqual([]);
  });

  it("refuses a choice or score with no criteria", () => {
    expect(() => compileDecisionSchema({ c: { type: "choice" } })).toThrow(/criteria/);
    expect(() => compileDecisionSchema({ s: { type: "score", criteria: [] } })).toThrow(/criteria/);
  });
});

describe("validateDecision", () => {
  const compiled = compileDecisionSchema(questions);

  it("maps indexes back to labels, renormalises probabilities and derives confidence", () => {
    const result = validateDecision(reply(), compiled);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.answers.in_scope).toEqual({ type: "noul", noul: 0.9, explanation: "ok" });
    expect(result.answers.action).toEqual({
      type: "choice",
      choice: "ask",
      confidence: 0.75,
      probabilities: { allow: 0.25, ask: 0.75 },
      explanation: "unsure",
    });
    expect(result.answers.risk).toMatchObject({ type: "score", score: 0, confidence: 0.5 });
  });

  it("gives all the mass to the chosen index when every probability is zero", () => {
    const result = validateDecision(reply({ q1: { choice: 0, probs: { o0: 0, o1: 0 }, why: "" } }), compiled);
    expect(result.ok && result.answers.action).toMatchObject({ choice: "allow", confidence: 1 });
  });

  it.each([
    ["a missing question", { q2: undefined }],
    ["an extra key", { q3: { p: 0.1, why: "" } }],
    ["an index outside the options", { q1: { choice: 2, probs: { o0: 0.5, o1: 0.5 }, why: "" } }],
    ["a label instead of an index", { q1: { choice: "allow", probs: { o0: 1, o1: 0 }, why: "" } }],
    ["a non-integer score", { q2: { score: 1.5, probs: { s0: 0, s1: 1, s2: 0 }, why: "" } }],
    ["a noul above 1", { q0: { p: 95, why: "" } }],
    ["a negative probability", { q1: { choice: 0, probs: { o0: 1.2, o1: -0.2 }, why: "" } }],
    ["a missing why", { q0: { p: 0.5 } }],
    ["the legacy noul alias", { q0: { confidence: 0.5, why: "" } }],
    ["the legacy choice alias", { q1: { decision: 0, probs: { o0: 1, o1: 0 }, why: "" } }],
  ])("rejects %s", (_label, overrides) => {
    const raw = reply(overrides as Record<string, unknown>);
    for (const [k, v] of Object.entries(raw.answers)) if (v === undefined) delete (raw.answers as Record<string, unknown>)[k];
    expect(validateDecision(raw, compiled).ok).toBe(false);
  });

  it("rejects NaN and non-objects", () => {
    expect(validateDecision(reply({ q0: { p: Number.NaN, why: "" } }), compiled).ok).toBe(false);
    expect(validateDecision("yes", compiled).ok).toBe(false);
    expect(validateDecision(null, compiled).ok).toBe(false);
  });
});

describe("portable schema subset", () => {
  const agentDecision = {
    type: "object",
    properties: {
      decision: { type: "string", enum: ["approve", "reject", "escalate"] },
      reason: { type: "string", maxLength: 2000 },
      confidence: { type: "number", minimum: 0, maximum: 1 },
      risks: { type: "array", items: { type: "string" }, maxItems: 10 },
    },
    required: ["decision", "reason", "confidence", "risks"],
    additionalProperties: false,
  };

  it("accepts a strict schema and rejects what providers would not compile", () => {
    expect(validatePortableSchema(agentDecision)).toEqual([]);
    expect(validatePortableSchema({ ...agentDecision, additionalProperties: true })[0]).toMatch(/additionalProperties/);
    expect(validatePortableSchema({ ...agentDecision, required: ["decision"] })[0]).toMatch(/required/);
    expect(validatePortableSchema({ type: "object", properties: { a: { anyOf: [{ type: "string" }] } }, required: ["a"], additionalProperties: false }).join(" ")).toMatch(/anyOf/);
    expect(validatePortableSchema({ type: ["string", "null"] })[0]).toMatch(/one type/);
    expect(validatePortableSchema({ type: "string" }).join(" ")).toMatch(/root must be an object/);
    expect(validatePortableSchema({ type: "object", properties: { a: { type: "string", format: "email" } }, required: ["a"], additionalProperties: false }).join(" ")).toMatch(/format/);
  });

  it("strips range keywords for providers and checks them locally", () => {
    const sent = providerSchema(agentDecision);
    expect(JSON.stringify(sent)).not.toMatch(/minimum|maximum|maxLength|maxItems/);
    const good = { decision: "approve", reason: "fine", confidence: 0.4, risks: [] };
    expect(validateAgainst(agentDecision, good)).toEqual([]);
    expect(validateAgainst(agentDecision, { ...good, confidence: 1.4 })[0]).toMatch(/maximum/);
    expect(validateAgainst(agentDecision, { ...good, decision: "maybe" })[0]).toMatch(/not one of/);
    expect(validateAgainst(agentDecision, { ...good, extra: 1 })[0]).toMatch(/not allowed/);
    expect(validateAgainst(agentDecision, { decision: "approve" }).length).toBeGreaterThan(0);
  });

  it("builds a dry-run example that satisfies its schema", () => {
    expect(validateAgainst(agentDecision, exampleValue(agentDecision))).toEqual([]);
  });
});
