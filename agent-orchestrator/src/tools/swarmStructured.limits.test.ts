import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../services/commandRunner.js", async (original) => {
  const actual = await original<typeof import("../services/commandRunner.js")>();
  return { ...actual, runCommand: vi.fn() };
});

import type { HarnessObservation } from "../harness/registry.js";
import { HARNESS_SPECS } from "../harness/registry.js";
import { runCommand } from "../services/commandRunner.js";
import { resetNativeSchemaCache } from "./swarmDecide.js";
import { swarmStructuredInputSchema, swarmStructuredTool } from "./swarmStructured.js";

const claude: HarnessObservation = {
  spec: HARNESS_SPECS.find((row) => row.id === "claude")!,
  cliOnPath: true, cliHelp: "", version: null, acpOnPath: false, acpArgv: null, modelFlag: "--model",
  transports: ["cli"], available: true, binaryFound: true, cliMode: "print", promptFlag: "-p", supportsCd: false, notes: [],
};

describe("swarm_structured range limits", () => {
  const savedKey = process.env.ANTHROPIC_API_KEY;
  beforeEach(() => {
    resetNativeSchemaCache();
    vi.mocked(runCommand).mockReset();
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-limits-key";
  });
  afterEach(() => {
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = savedKey;
  });

  it("tells the model the limits it is checked against, but keeps them out of the native schema", async () => {
    vi.mocked(runCommand).mockResolvedValueOnce({
      exitCode: 0, timedOut: false, stderr: "",
      stdout: JSON.stringify({ type: "result", subtype: "success", is_error: false, structured_output: { reason: "ok" } }),
    });
    const schema = {
      type: "object",
      properties: { reason: { type: "string", maxLength: 200 } },
      required: ["reason"],
      additionalProperties: false,
    };
    const parsed = swarmStructuredInputSchema.parse({ state: "x", instructions: "Why?", schema, harnesses: ["claude"] });
    const res = await swarmStructuredTool(parsed, [claude]);
    expect(res.votes[0]).toMatchObject({ ok: true, structuredVia: "native" });

    const argv = vi.mocked(runCommand).mock.calls[0][0].argv;
    const prompt = argv[argv.indexOf("-p") + 1];
    const nativeSchema = argv[argv.indexOf("--json-schema") + 1];
    expect(prompt).toContain('"maxLength":200');
    expect(nativeSchema).not.toContain("maxLength");
  });
});
