import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_ENV_FILE, loadClaudeApiKey, parseEnvValue } from "./claudeApiKey.js";

const tempDirs: string[] = [];

const tmp = (text: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "swarm-env-"));
  tempDirs.push(dir);
  const file = path.join(dir, ".env");
  writeFileSync(file, text);
  return file;
};

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("parseEnvValue", () => {
  it("reads plain, quoted, export and CRLF lines", () => {
    expect(parseEnvValue("ANTHROPIC_API_KEY=abc", "ANTHROPIC_API_KEY")).toBe("abc");
    expect(parseEnvValue('ANTHROPIC_API_KEY="abc"', "ANTHROPIC_API_KEY")).toBe("abc");
    expect(parseEnvValue("export ANTHROPIC_API_KEY='abc'\r\n", "ANTHROPIC_API_KEY")).toBe("abc");
  });

  it("ignores comments, other keys and empty values", () => {
    expect(parseEnvValue("# ANTHROPIC_API_KEY=x\nOTHER=y", "ANTHROPIC_API_KEY")).toBeUndefined();
    expect(parseEnvValue("ANTHROPIC_API_KEY=", "ANTHROPIC_API_KEY")).toBeUndefined();
    expect(parseEnvValue('ANTHROPIC_API_KEY=""', "ANTHROPIC_API_KEY")).toBeUndefined();
  });
});

describe("loadClaudeApiKey", () => {
  const savedKey = process.env.ANTHROPIC_API_KEY;
  const savedEnvFile = process.env.SWARM_ENV_FILE;

  afterEach(() => {
    if (savedKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = savedKey;
    if (savedEnvFile === undefined) delete process.env.SWARM_ENV_FILE;
    else process.env.SWARM_ENV_FILE = savedEnvFile;
  });

  it("resolves DEFAULT_ENV_FILE to the repo root .env", () => {
    const expected = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..", ".env");
    expect(path.resolve(DEFAULT_ENV_FILE)).toBe(expected);
  });

  it("prefers the .env file over the environment", () => {
    process.env.ANTHROPIC_API_KEY = "from-env";
    expect(loadClaudeApiKey(tmp("ANTHROPIC_API_KEY=from-file\n"))).toBe("from-file");
  });

  it("honors SWARM_ENV_FILE when no explicit path is passed", () => {
    process.env.ANTHROPIC_API_KEY = "from-env";
    process.env.SWARM_ENV_FILE = tmp("ANTHROPIC_API_KEY=from-override\n");
    expect(loadClaudeApiKey()).toBe("from-override");
  });

  it("falls back to the environment when the file is missing", () => {
    process.env.ANTHROPIC_API_KEY = "from-env";
    expect(loadClaudeApiKey(path.join(tmpdir(), "no-such-dir-swarm-env", ".env"))).toBe("from-env");
  });

  it("returns undefined when neither has a key", () => {
    delete process.env.ANTHROPIC_API_KEY;
    expect(loadClaudeApiKey(path.join(tmpdir(), "no-such-dir-swarm-env", ".env"))).toBeUndefined();
  });
});
