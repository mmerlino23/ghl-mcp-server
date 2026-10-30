#!/usr/bin/env node
/**
 * ghl-mcp-server: MCP server for the HighLevel (GoHighLevel) REST API.
 *
 * Tools:
 *   - 4 generic tools that cover every endpoint in the official OpenAPI spec
 *     (ghl_list_modules, ghl_search_operations, ghl_describe_operation, ghl_execute_operation)
 *   - ~30 typed tools for the everyday work: contacts, conversations, calendars,
 *     opportunities, and location setup data
 *
 * Env: GHL_API_KEY (required), GHL_LOCATION_ID, GHL_COMPANY_ID, GHL_API_VERSION, GHL_CONFIRM_DESTRUCTIVE, TRANSPORT, PORT
 */
import { createMcpExpressApp } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { catalog } from "./catalog.js";
import { API_KEY, CATALOG_SET, DEFAULT_LOCATION_ID } from "./config.js";
import { registerCuratedTools } from "./tools/curated.js";
import { registerGenericTools } from "./tools/generic.js";

if (!API_KEY) console.error("[ghl] warning: GHL_API_KEY is not set; tools will fail until it is.");
if (!DEFAULT_LOCATION_ID) console.error("[ghl] note: GHL_LOCATION_ID is not set; pass location_id on each call.");

function createServer(): McpServer {
  const server = new McpServer(
    { name: "ghl-mcp-server", version: "1.0.0" },
    {
      instructions: `HighLevel (GoHighLevel) API. Catalog set "${CATALOG_SET}" with ${catalog.operations.length} operations. Use the typed ghl_* tools when one fits; otherwise ghl_search_operations -> ghl_describe_operation -> ghl_execute_operation. Destructive operations need confirm=true. Messages sent with ghl_send_message reach real people; confirm with the user first.`
    }
  );
  registerCuratedTools(server);
  registerGenericTools(server);
  return server;
}

if (process.env.TRANSPORT === "http") {
  const handler = createMcpHandler(createServer);
  const app = createMcpExpressApp();
  const nodeHandler = toNodeHandler(handler);
  app.all("/mcp", (req, res) => void nodeHandler(req, res, req.body));
  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, "127.0.0.1", () => console.error(`ghl-mcp-server listening on http://127.0.0.1:${port}/mcp`));
} else {
  serveStdio(createServer);
  console.error(`ghl-mcp-server running on stdio (${CATALOG_SET} catalog, ${catalog.operations.length} operations)`);
}
