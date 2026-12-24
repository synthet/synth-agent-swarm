#!/usr/bin/env node
import { runCli } from "./cli.js";

async function startMcpServer(): Promise<void> {
  // Loaded here, because the MCP library is most of the start time and the commands don't use it.
  const [{ McpServer }, { StdioServerTransport }, { registerSwarmTools }] = await Promise.all([
    import("@modelcontextprotocol/sdk/server/mcp.js"),
    import("@modelcontextprotocol/sdk/server/stdio.js"),
    import("./tools/register.js"),
  ]);
  const server = new McpServer({
    name: "synthet-agent-swarm",
    version: "0.1.1",
  });
  registerSwarmTools(server);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.length === 0 || args[0] === "mcp") {
    await startMcpServer();
    return;
  }

  const code = await runCli(args);
  process.exitCode = code;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
