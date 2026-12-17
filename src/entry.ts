import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer, SERVER_VERSION } from "./server.js";

export async function main(): Promise<void> {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stdout is reserved for JSON-RPC; log only to stderr.
  console.error(`[thai-check] MCP server running over stdio (v${SERVER_VERSION})`);
}

export function handleFatal(error: unknown): void {
  console.error("[thai-check] Fatal error:", error);
  process.exit(1);
}

export function run(start: () => Promise<void>): void {
  start().catch((error: unknown) => {
    handleFatal(error);
  });
}
