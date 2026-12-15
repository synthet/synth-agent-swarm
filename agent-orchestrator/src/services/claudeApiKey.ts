import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// src/services or dist/services -> agent-orchestrator -> repo root
export const DEFAULT_ENV_FILE = fileURLToPath(new URL("../../../.env", import.meta.url));

export const CLAUDE_API_KEY_MISSING_ERROR =
  "ANTHROPIC_API_KEY not found in the swarm repo .env or environment; refusing to run on subscription quota.";

export function parseEnvValue(text: string, name: string): string | undefined {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#") || !line.startsWith(`${name}=`)) continue;
    const value = line.slice(name.length + 1).trim().replace(/^(['"])(.*)\1$/, "$2");
    return value || undefined;
  }
  return undefined;
}

/** Key from the swarm repo's git-ignored .env, falling back to the process environment. */
export function loadClaudeApiKey(
  envFile = process.env.SWARM_ENV_FILE?.trim() || DEFAULT_ENV_FILE,
): string | undefined {
  try {
    const fromFile = parseEnvValue(readFileSync(envFile, "utf8"), "ANTHROPIC_API_KEY");
    if (fromFile) return fromFile;
  } catch {
    // missing or unreadable .env: fall through
  }
  return process.env.ANTHROPIC_API_KEY?.trim() || undefined;
}
