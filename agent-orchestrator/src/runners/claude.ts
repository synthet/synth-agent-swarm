import {
  CLAUDE_API_KEY_MISSING_ERROR,
  loadClaudeApiKey,
} from "../services/claudeApiKey.js";
import {
  formatCommandPreview,
  runCommand,
} from "../services/commandRunner.js";
import { evidenceDirectories } from "../services/pathSafety.js";
import {
  blindSnapshot,
  buildSubagentPrompt,
  usesBlindSnapshot,
} from "../services/promptBuilder.js";
import { captureWorkspaceSnapshot } from "../services/workspaceSnapshot.js";
import type {
  AgentDetectionInfo,
  OrchestratorConfig,
  SubagentRequest,
  SubagentResult,
} from "../types.js";
import { applyModel } from "../harness/registry.js";
import { createErrorResult, finalizeResult } from "./base.js";
import { detectClaude } from "./detection.js";

let cachedDetection: AgentDetectionInfo | null = null;

export async function getClaudeDetection(
  config: OrchestratorConfig,
  cwd: string,
): Promise<AgentDetectionInfo> {
  if (!cachedDetection) {
    cachedDetection = await detectClaude(config.detectionTimeoutMs, cwd);
  }
  return cachedDetection;
}

export function clearClaudeDetectionCache(): void {
  cachedDetection = null;
}

/**
 * Without --bare, claude -p runs the hooks in the judged workspace's .claude/settings.json, trusted or not,
 * plus user and plugin hooks. --settings outranks project, local and user settings; only managed settings can override it.
 */
export const CLAUDE_NO_HOOKS = ["--settings", JSON.stringify({ disableAllHooks: true })];

export function buildClaudeArgv(
  prompt: string,
  addDirs: string[] = [],
  model?: string,
  options: { maxBudgetUsd?: number; resumeSessionId?: string; respond?: boolean } = {},
): string[] {
  // json carries result, session_id, total_cost_usd and permission_denials.
  // A responder's prompt quotes remote text, so it goes on stdin instead of the command line.
  const argv = [
    "claude", "-p", ...(options.respond ? [] : [prompt]), "--output-format", "json",
    // Unattended: anything that would prompt is denied, and no user or project MCP server starts.
    // Never --bare: it skips the logged-in account and needs ANTHROPIC_API_KEY.
    "--permission-mode", "dontAsk", "--permission-prompts", "none", "--strict-mcp-config",
    ...CLAUDE_NO_HOOKS,
  ];
  if (options.maxBudgetUsd !== undefined) {
    argv.push("--max-budget-usd", String(options.maxBudgetUsd));
  }
  if (options.resumeSessionId) {
    // Fork: a worker never writes into the transcript of a session that may still be live (ADR 0003).
    argv.push("--resume", options.resumeSessionId, "--fork-session");
  }
  if (options.respond) {
    argv.push("--tools", "Read,Grep,Glob");
  } else if (addDirs.length > 0) {
    argv.push("--tools", "Read");
    for (const dir of addDirs) argv.push("--add-dir", dir);
  }
  return applyModel(argv, "claude", model);
}

export async function runClaude(
  request: SubagentRequest,
  config: OrchestratorConfig,
): Promise<SubagentResult> {
  const startedAt = new Date().toISOString();
  const detection = await getClaudeDetection(config, request.workspaceRoot);

  const snapshot =
    usesBlindSnapshot(request.mode)
      ? blindSnapshot(request.workspaceRoot)
      : await captureWorkspaceSnapshot(request.workspaceRoot, request.files);

  const prompt = buildSubagentPrompt({
    agent: "claude",
    task: request.task,
    workspaceRoot: request.workspaceRoot,
    mode: request.mode ?? "review",
    allowWrites: false,
    files: request.files,
    snapshot,
    extraContext: request.extraContext,
  });

  const argv = buildClaudeArgv(
    prompt,
    request.mode === "judge"
      ? evidenceDirectories(request.workspaceRoot, request.files)
      : [],
    request.model,
    {
      maxBudgetUsd: request.budgetUsd ?? config.claude?.maxBudgetUsd,
      resumeSessionId: request.resumeSessionId,
      respond: request.mode === "respond",
    },
  );
  const commandPreview = formatCommandPreview(argv);

  if (request.dryRun) {
    const finishedAt = new Date().toISOString();
    const unavailable = !detection.available || detection.mode !== "print";
    return {
      agent: "claude",
      ok: !unavailable,
      exitCode: null,
      stdout: `[dry-run] Would run:\n${commandPreview}${
        unavailable
          ? "\n\n[warning] claude -p not detected on PATH; command may fail if run live."
          : ""
      }`,
      stderr: "",
      startedAt,
      finishedAt,
      durationMs: 0,
      commandPreview,
      prompt,
      error: unavailable
        ? "claude is not available or does not support non-interactive -p/--print mode (dry-run preview only)"
        : undefined,
    };
  }

  if (!detection.available) {
    return createErrorResult(
      "claude",
      "claude CLI is not available on PATH",
      commandPreview,
      startedAt,
    );
  }

  if (detection.mode !== "print") {
    return createErrorResult(
      "claude",
      "The installed Claude CLI was found, but no supported non-interactive mode was detected.",
      commandPreview,
      startedAt,
    );
  }

  // Fail closed: without a key, `claude -p` would silently fall back to the subscription quota.
  const apiKey = loadClaudeApiKey();
  if (!apiKey) {
    return {
      ...createErrorResult(
        "claude",
        CLAUDE_API_KEY_MISSING_ERROR,
        commandPreview,
        startedAt,
      ),
      outcome: "auth_required",
    };
  }

  const run = await runCommand({
    argv,
    cwd: request.workspaceRoot,
    timeoutMs: request.timeoutMs ?? config.defaultTimeoutMs,
    env: { ANTHROPIC_API_KEY: apiKey },
    ...(request.mode === "respond" ? { stdin: prompt } : {}),
  });

  const result = finalizeResult("claude", startedAt, commandPreview, run, "claude-json");
  result.prompt = prompt;
  return result;
}
