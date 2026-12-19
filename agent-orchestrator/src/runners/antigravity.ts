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
import { applyModel, helpHasFlag } from "../harness/registry.js";
import { createErrorResult, finalizeResult } from "./base.js";
import { detectAntigravity, getAntigravityCommand } from "./detection.js";

let cachedDetection: AgentDetectionInfo | null = null;

export async function getAntigravityDetection(
  config: OrchestratorConfig,
  cwd: string,
): Promise<AgentDetectionInfo> {
  if (!cachedDetection) {
    cachedDetection = await detectAntigravity(config.detectionTimeoutMs, cwd);
  }
  return cachedDetection;
}

export function clearAntigravityDetectionCache(): void {
  cachedDetection = null;
}

/**
 * Windows caps a whole command line at 32,767 characters, so a longer one fails with spawn ENAMETOOLONG.
 * Past this many characters, counted after Windows quoting and leaving room for a full executable path,
 * the prompt goes to agy on stdin instead: with no -p, agy reads a piped prompt in print mode.
 */
export const AGY_COMMAND_LINE_LIMIT = 30_000;

/**
 * Length of one argument once Node (libuv) quotes it for CreateProcess: an argument with a space, tab or
 * quote is wrapped in quotes, each quote becomes \", and backslashes before a quote or the closing quote double.
 */
export function windowsArgLength(arg: string): number {
  if (arg === "") return 2;
  if (!/[ \t"]/.test(arg)) return arg.length;
  let n = 2;
  let slashes = 0;
  for (let i = 0; i < arg.length; i++) {
    const ch = arg[i];
    if (ch === "\\") {
      slashes++;
      continue;
    }
    n += ch === '"' ? slashes * 2 + 2 : slashes + 1;
    slashes = 0;
  }
  return n + slashes * 2;
}

function windowsCommandLineLength(argv: string[]): number {
  return argv.reduce((sum, arg) => sum + windowsArgLength(arg), argv.length - 1);
}

export function buildAntigravityArgv(
  prompt: string,
  detection: AgentDetectionInfo,
  addDirs: string[] = [],
  model?: string,
  resumeSessionId?: string,
): string[] {
  const flag = detection.promptFlag ?? "-p";
  const command = detection.command || getAntigravityCommand();
  const rest: string[] = [];
  const help = detection.helpSnippet ?? "";
  if (helpHasFlag(help, "--sandbox")) {
    rest.push("--sandbox");
  }
  if (helpHasFlag(help, "--disable-slash-commands")) {
    rest.push("--disable-slash-commands");
  }
  if (helpHasFlag(help, "--output-format")) {
    rest.push("--output-format", "json");
  }
  if (resumeSessionId) rest.push("--conversation", resumeSessionId);
  for (const dir of addDirs) rest.push("--add-dir", dir);
  const withPrompt = applyModel([command, flag, prompt, ...rest], "agy", model);
  if (windowsCommandLineLength(withPrompt) <= AGY_COMMAND_LINE_LIMIT) return withPrompt;
  return applyModel([command, ...rest], "agy", model);
}

export async function runAntigravity(
  request: SubagentRequest,
  config: OrchestratorConfig,
): Promise<SubagentResult> {
  const startedAt = new Date().toISOString();
  const detection = await getAntigravityDetection(config, request.workspaceRoot);

  const snapshot =
    usesBlindSnapshot(request.mode)
      ? blindSnapshot(request.workspaceRoot)
      : await captureWorkspaceSnapshot(request.workspaceRoot, request.files);

  const prompt = buildSubagentPrompt({
    agent: "antigravity",
    task: request.task,
    workspaceRoot: request.workspaceRoot,
    mode: request.mode ?? "review",
    allowWrites: false,
    files: request.files,
    snapshot,
    extraContext: request.extraContext,
  });

  const argv = buildAntigravityArgv(
    prompt,
    detection,
    request.mode === "judge"
      ? evidenceDirectories(request.workspaceRoot, request.files)
      : [],
    request.model,
    request.resumeSessionId,
  );
  const commandPreview = formatCommandPreview(argv);

  if (request.dryRun) {
    const finishedAt = new Date().toISOString();
    const unavailable =
      !detection.available || detection.mode !== "prompt";
    return {
      agent: "antigravity",
      ok: !unavailable,
      exitCode: null,
      stdout: `[dry-run] Would run:\n${commandPreview}${
        unavailable
          ? "\n\n[warning] agy -p/--prompt/--print not detected on PATH; command may fail if run live."
          : ""
      }`,
      stderr: "",
      startedAt,
      finishedAt,
      durationMs: 0,
      commandPreview,
      prompt,
      error: unavailable
        ? "antigravity is not available or does not support non-interactive -p/--prompt/--print mode (dry-run preview only)"
        : undefined,
    };
  }

  if (!detection.available || detection.mode !== "prompt") {
    return createErrorResult(
      "antigravity",
      "antigravity is not available or does not support non-interactive -p/--prompt/--print mode",
      commandPreview,
      startedAt,
    );
  }

  const run = await runCommand({
    argv,
    cwd: request.workspaceRoot,
    timeoutMs: request.timeoutMs ?? config.defaultTimeoutMs,
    ...(argv.includes(prompt) ? {} : { stdin: prompt }),
  });

  const result = finalizeResult(
    "antigravity",
    startedAt,
    commandPreview,
    run,
    argv.includes("--output-format") ? "agy-json" : undefined,
  );
  result.prompt = prompt;
  return result;
}
