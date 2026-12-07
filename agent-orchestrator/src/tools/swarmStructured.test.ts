import { describe, expect, it } from "vitest";
import type { HarnessObservation } from "../harness/registry.js";
import { HARNESS_SPECS } from "../harness/registry.js";
import { agreeStructured, swarmStructuredInputSchema, swarmStructuredTool } from "./swarmStructured.js";

const claude: HarnessObservation = {
  spec: HARNESS_SPECS.find((row) => row.id === "claude")!,
  cliOnPath: true, cliHelp: "", version: null, acpOnPath: false, acpArgv: null, modelFlag: "--model",
  transports: ["cli"], available: true, binaryFound: true, cliMode: "print", promptFlag: "-p", supportsCd: false, notes: [],
};

const agentDecision = {
  type: "object",
  properties: {
    decision: { type: "string", enum: ["approve", "reject", "escalate"] },
    reason: { type: "string" },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    risks: { type: "array", items: { type: "string" } },
    requiresHumanApproval: { type: "boolean" },
  },
  required: ["decision", "reason", "confidence", "risks", "requiresHumanApproval"],
  additionalProperties: false,
};

function parse(input: Record<string, unknown>) {
  const parsed = swarmStructuredInputSchema.safeParse(input);
  if (!parsed.success) throw parsed.error;
  return parsed.data;
}

describe("swarm_structured", () => {
  it("dry-runs a strict caller schema natively on claude", async () => {
    const res = await swarmStructuredTool(
      parse({ state: { cmd: "npm test" }, instructions: "Approve?", schema: agentDecision, dryRun: true }),
      [claude],
    );
    expect(res.ok).toBe(true);
    expect(res.schemaVersion).toBe("swarm-structured/1");
    expect(res.votes[0]).toMatchObject({ harness: "claude", structuredVia: "native", value: { decision: "approve" } });
    expect(res.votes[0].commandPreview).toContain("--json-schema");
    expect(res.votes[0].commandPreview).not.toContain("maximum");
  });

  it("rejects schemas outside the portable subset before any run", async () => {
    const res = await swarmStructuredTool(
      parse({
        state: "x",
        instructions: "Go",
        schema: { type: "object", properties: { a: { anyOf: [{ type: "string" }] } }, required: ["a"], additionalProperties: false },
        dryRun: true,
      }),
      [claude],
    );
    expect(res.ok).toBe(false);
    expect(res.votes).toEqual([]);
    expect(res.error?.message).toMatch(/schema_unsupported.*anyOf/);
  });

  it("agrees on enum and boolean leaves by strict majority only", () => {
    const vote = (decision: string, human: boolean) => ({ decision, reason: "r", confidence: 0.5, risks: [], requiresHumanApproval: human });
    const agreed = agreeStructured(agentDecision, [vote("approve", false), vote("approve", true), vote("reject", true)]);
    expect(agreed.decision).toMatchObject({ value: "approve", disputed: false });
    expect(agreed.requiresHumanApproval).toMatchObject({ value: true, disputed: false });
    expect(agreed.reason).toBeUndefined();
    const tie = agreeStructured(agentDecision, [vote("approve", false), vote("reject", false)]);
    expect(tie.decision).toMatchObject({ value: null, disputed: true });
    expect(agreeStructured(agentDecision, [vote("approve", false)]).decision.disputed).toBe(true);
  });
});
