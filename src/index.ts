import "dotenv/config";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { TronClassClient } from "./client.js";
import { registerTools } from "./tools.js";

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    console.error(`[yuntech-tronclass] 设定错误：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }

  const client = new TronClassClient(config);
  const server = new McpServer({ name: "yuntech-tronclass", version: "0.1.0" });
  registerTools(server, client);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[yuntech-tronclass] ready, base=${config.baseUrl}, rpm=${config.rpm}`);
}

main().catch((error) => {
  console.error("[yuntech-tronclass] fatal:", error);
  process.exit(1);
});
