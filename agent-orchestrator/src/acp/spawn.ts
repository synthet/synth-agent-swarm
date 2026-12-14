import { spawn } from "node:child_process";
import { buildChildEnv } from "../services/commandRunner.js";
import { killProcessTree, treeSpawnOptions } from "../services/processTree.js";
import { resolveSpawnTarget } from "../services/resolveExecutable.js";
import { createLineQueue, type AcpIo } from "./client.js";

/** Spawn an ACP peer. Callers must kill the child on timeout. */
export function spawnAcpProcess(
  argv: string[],
  cwd: string,
  extraEnv?: Record<string, string>,
): AcpIo {
  const command = argv[0];
  if (!command) {
    const queue = createLineQueue();
    queue.push(null);
    return {
      write() {},
      read: () => queue.read(),
      kill() {},
    };
  }
  const env = extraEnv ? { ...buildChildEnv(), ...extraEnv } : buildChildEnv();
  const target = resolveSpawnTarget(command, argv.slice(1), env);
  const child = spawn(target.file, target.args, {
    cwd,
    env,
    shell: false,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    ...treeSpawnOptions(),
  });
  const queue = createLineQueue();
  let buffer = "";
  let diagnostics = "";
  const addDiagnostic = (text: string) => { diagnostics = (diagnostics + text).slice(-16384); };
  child.stderr?.on("data", (chunk: Buffer | string) => addDiagnostic(chunk.toString()));
  child.stdout?.on("data", (chunk: Buffer | string) => {
    buffer += chunk.toString();
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      queue.push(buffer.slice(0, index).replace(/\r$/, ""));
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
    }
  });
  const finish = () => {
    if (buffer) queue.push(buffer.replace(/\r$/, ""));
    buffer = "";
    queue.push(null);
  };
  child.on("close", (code, signal) => {
    addDiagnostic(`\nACP process closed (code ${code}, signal ${signal}).`);
    finish();
  });
  child.on("error", (error) => {
    addDiagnostic(`\nACP process error: ${error.message}`);
    finish();
  });
  child.stdin?.on("error", (error) => {
    addDiagnostic(`\nACP stdin error: ${error.message}`);
    finish();
  });
  return {
    write(line) {
      const payload = line.endsWith("\n") ? line : `${line}\n`;
      child.stdin?.write(payload);
    },
    read: () => queue.read(),
    diagnostics: () => diagnostics,
    kill() {
      killProcessTree(child);
      queue.push(null);
    },
  };
}
