import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { detectSubagents } from "./detectSubagents.js";
import { runJudgePanelInputSchema, runJudgePanelTool } from "./runJudgePanel.js";
import { runJudgeSwarmInputSchema, runJudgeSwarmTool } from "./runJudgeSwarm.js";
import { runSubagentInputSchema, runSubagentTool } from "./runSubagent.js";
import { swarmSearch, swarmSearchInputSchema } from "./swarmSearch.js";
import { invalidArguments, swarmRunInputSchema, swarmRunTool } from "./swarmRun.js";
import { swarmDecideInputSchema, swarmDecideTool } from "./swarmDecide.js";
import {
  swarmChoiceInputSchema,
  swarmChoiceTool,
  swarmNoulInputSchema,
  swarmNoulTool,
  swarmScoreInputSchema,
  swarmScoreTool,
  swarmSystemOneInputSchema,
  swarmSystemOneTool,
} from "./swarmJev.js";
import { swarmSessionsInputSchema, swarmSessionsTool } from "./swarmSessions.js";
import { swarmStructuredInputSchema, swarmStructuredTool } from "./swarmStructured.js";

export const TOOL_NAMES = [
  "swarm_search",
  "swarm_run",
  "swarm_sessions",
  "swarm_panel",
  "swarm_decide",
  "swarm_choice",
  "swarm_score",
  "swarm_noul",
  "swarm_system_one",
  "swarm_structured",
  // Compatibility names still used by callers and by run_subagent safety hooks in other repos.
  "run_judge_panel",
  "detect_subagents",
  "run_subagent",
  "run_judge_swarm",
] as const;

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
} as const;

function textResult(payload: unknown, isError = false) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
    isError,
  };
}

export function registerSwarmTools(server: McpServer): void {
  server.registerTool(
    "swarm_search",
    {
      description:
        "List read-only judge harnesses. An optional query matches id, title, command, transport, and notes.",
      inputSchema: swarmSearchInputSchema.shape,
      annotations: READ_ONLY,
    },
    async (input) => {
      const parsed = swarmSearchInputSchema.safeParse(input);
      if (!parsed.success) return textResult(invalidArguments(parsed.error.flatten()), true);
      return textResult(await swarmSearch(parsed.data.query));
    },
  );

  server.registerTool(
    "swarm_run",
    {
      description:
        "Run one read-only task on the selected harnesses. Omit harnesses to use every available harness. Two or more include strict-majority agreement. Votes are not ground truth.",
      inputSchema: swarmRunInputSchema.shape,
      annotations: READ_ONLY,
    },
    async (input) => {
      const parsed = swarmRunInputSchema.safeParse(input);
      if (!parsed.success) return textResult(invalidArguments(parsed.error.flatten()), true);
      const result = await swarmRunTool(parsed.data);
      return textResult(result, !result.ok);
    },
  );

  server.registerTool(
    "swarm_decide",
    {
      description:
        "Fast, zero-tool Jev-compatible structured decision engine (noul, choice, score) over lightweight flash coding models (Haiku 5.5, GPT-6 Luna, Composer 2.5, Gemini 3.8 Flash). One strict JSON Schema per request is passed natively to claude, codex, ant and agy and every reply is validated locally; malformed replies fail instead of being repaired. Choice and score need non-empty criteria.",
      inputSchema: swarmDecideInputSchema.shape,
      annotations: READ_ONLY,
    },
    async (input) => {
      const parsed = swarmDecideInputSchema.safeParse(input);
      if (!parsed.success) return textResult(invalidArguments(parsed.error.flatten()), true);
      const result = await swarmDecideTool(parsed.data);
      return textResult(result, !result.ok);
    },
  );

  server.registerTool(
    "swarm_noul",
    {
      description:
        "One yes/no probability over a local harness. Not the paid Jev service. Optional criteria is an object.",
      inputSchema: swarmNoulInputSchema.shape,
      annotations: READ_ONLY,
    },
    async (input) => {
      const parsed = swarmNoulInputSchema.safeParse(input);
      if (!parsed.success) return textResult(invalidArguments(parsed.error.flatten()), true);
      const result = await swarmNoulTool(parsed.data);
      return textResult(result, !result.ok);
    },
  );

  server.registerTool(
    "swarm_choice",
    {
      description:
        "One choice from a criteria object over a local harness. Not the paid Jev service. Include a no-match option when none may fit.",
      inputSchema: swarmChoiceInputSchema.shape,
      annotations: READ_ONLY,
    },
    async (input) => {
      const parsed = swarmChoiceInputSchema.safeParse(input);
      if (!parsed.success) return textResult(invalidArguments(parsed.error.flatten()), true);
      const result = await swarmChoiceTool(parsed.data);
      return textResult(result, !result.ok);
    },
  );

  server.registerTool(
    "swarm_score",
    {
      description:
        "One score on an ordered low-to-high criteria list over a local harness. Not the paid Jev service. Scores run from 0 to N-1.",
      inputSchema: swarmScoreInputSchema.shape,
      annotations: READ_ONLY,
    },
    async (input) => {
      const parsed = swarmScoreInputSchema.safeParse(input);
      if (!parsed.success) return textResult(invalidArguments(parsed.error.flatten()), true);
      const result = await swarmScoreTool(parsed.data);
      return textResult(result, !result.ok);
    },
  );

  server.registerTool(
    "swarm_system_one",
    {
      description:
        "Several noul, choice, and score questions on one state, over a local harness. Not the paid Jev service. Images and box questions are not accepted.",
      inputSchema: swarmSystemOneInputSchema.shape,
      annotations: READ_ONLY,
    },
    async (input) => {
      const parsed = swarmSystemOneInputSchema.safeParse(input);
      if (!parsed.success) return textResult(invalidArguments(parsed.error.flatten()), true);
      const result = await swarmSystemOneTool(parsed.data);
      return textResult(result, !result.ok);
    },
  );

  server.registerTool(
    "swarm_structured",
    {
      description:
        "One zero-tool judgement whose reply must match your JSON Schema (portable strict subset: one type per node, every property required, additionalProperties false, enum/const/items and range keywords). Passed natively where the harness supports it and validated locally. Votes report structuredVia and a typed failure. Schema-valid output authorizes nothing.",
      inputSchema: swarmStructuredInputSchema.shape,
      annotations: READ_ONLY,
    },
    async (input) => {
      const parsed = swarmStructuredInputSchema.safeParse(input);
      if (!parsed.success) return textResult(invalidArguments(parsed.error.flatten()), true);
      const result = await swarmStructuredTool(parsed.data);
      return textResult(result, !result.ok);
    },
  );

  server.registerTool(
    "swarm_sessions",
    {
      description:
        "List harness runs and sessions: runs in flight in this server, its recent runs, stored results under .agent-runs with their sessionId and outcome, and the harnesses' own sessions where a machine-readable listing exists (claude agents --json). Contains no prompts or replies. Pass a sessionId to swarm_run resume to continue one.",
      inputSchema: swarmSessionsInputSchema.shape,
      annotations: READ_ONLY,
    },
    async (input) => {
      const parsed = swarmSessionsInputSchema.safeParse(input);
      if (!parsed.success) return textResult(invalidArguments(parsed.error.flatten()), true);
      return textResult(await swarmSessionsTool(parsed.data));
    },
  );

  server.registerTool(
    "swarm_panel",
    {
      description:
        "Validate a frozen manifest, run the read-only swarm, and return votes plus a text-only Jev state. Does not call Jev or render images. Blind panels reject extraContext. Votes are not ground truth.",
      inputSchema: runJudgePanelInputSchema.innerType().shape,
      annotations: READ_ONLY,
    },
    async (input) => {
      const parsed = runJudgePanelInputSchema.safeParse(input);
      if (!parsed.success) {
        return textResult({ ok: false, error: parsed.error.flatten() }, true);
      }
      const result = await runJudgePanelTool(parsed.data);
      return textResult(result, !result.ok);
    },
  );

  server.registerTool(
    "run_judge_panel",
    {
      description:
        "Compatibility name for swarm_panel. Validate a frozen manifest, run the read-only swarm, and return votes plus a text-only Jev state. Does not call Jev or render images. Votes are not ground truth.",
      inputSchema: runJudgePanelInputSchema.innerType().shape,
      annotations: READ_ONLY,
    },
    async (input) => {
      const parsed = runJudgePanelInputSchema.safeParse(input);
      if (!parsed.success) {
        return textResult({ ok: false, error: parsed.error.flatten() }, true);
      }
      const result = await runJudgePanelTool(parsed.data);
      return textResult(result, !result.ok);
    },
  );

  server.registerTool(
    "detect_subagents",
    {
      description:
        "Compatibility wrapper. Prefer swarm_search. Returns the legacy codex, antigravity, and claude detection records.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => textResult(await detectSubagents()),
  );

  server.registerTool(
    "run_subagent",
    {
      description:
        "Compatibility wrapper. Prefer swarm_run. Runs one of codex, antigravity, or claude in read-only mode.",
      inputSchema: runSubagentInputSchema.shape,
      annotations: READ_ONLY,
    },
    async (input) => {
      const parsed = runSubagentInputSchema.parse(input);
      const result = await runSubagentTool(parsed);
      return textResult(result, !result.ok);
    },
  );

  server.registerTool(
    "run_judge_swarm",
    {
      description:
        "Compatibility wrapper. Prefer swarm_run. Runs the same read-only judgement on the legacy judges and reports strict-majority agreement.",
      inputSchema: runJudgeSwarmInputSchema.shape,
      annotations: READ_ONLY,
    },
    async (input) => {
      const parsed = runJudgeSwarmInputSchema.parse(input);
      const result = await runJudgeSwarmTool(parsed);
      return textResult(result, !result.ok);
    },
  );
}
