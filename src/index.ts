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
 * Env: GHL_API_KEY (required), GHL_LOCATION_ID, GHL_COMPANY_ID, GHL_API_VERSION, GHL_CONFIRM_DESTRUCTIVE,
 *      TRANSPORT (stdio|http), HOST, PORT, ALLOWED_HOSTS, MCP_BEARER_TOKEN
 */
import { timingSafeEqual } from "node:crypto";
import { createMcpExpressApp, requireBearerAuth } from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer, OAuthError, OAuthErrorCode, type AuthInfo, type OAuthTokenVerifier } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { catalog } from "./catalog.js";
import { API_KEY, CATALOG_SET, DEFAULT_LOCATION_ID, READ_ONLY } from "./config.js";
import { registerCuratedTools } from "./tools/curated.js";
import { registerGenericTools } from "./tools/generic.js";

if (!API_KEY) console.error("[ghl] warning: GHL_API_KEY is not set; tools will fail until it is.");
if (!DEFAULT_LOCATION_ID) console.error("[ghl] note: GHL_LOCATION_ID is not set; pass location_id on each call.");

function createServer(): McpServer {
  const server = new McpServer(
    { name: "ghl-mcp-server", version: "1.0.0" },
    {
      instructions: `HighLevel (GoHighLevel) API. Catalog set "${CATALOG_SET}" with ${catalog.operations.length} operations. Use the typed ghl_* tools when one fits; otherwise ghl_search_operations -> ghl_describe_operation -> ghl_execute_operation. Destructive operations need confirm=true. Messages sent with ghl_send_message reach real people; confirm with the user first.${READ_ONLY ? " READ ONLY MODE: this server blocks every create, update, send and delete; use reads and searches only." : ""}`
    }
  );
  registerCuratedTools(server);
  registerGenericTools(server);
  return server;
}

if (process.env.TRANSPORT === "http") {
  const handler = createMcpHandler(createServer);
  const host = process.env.HOST ?? "127.0.0.1";
  const allowedHosts = (process.env.ALLOWED_HOSTS ?? "").split(",").map(h => h.trim()).filter(Boolean);
  // Localhost binds get DNS-rebinding protection automatically; a public bind must name the hosts it serves.
  const app = createMcpExpressApp(host === "127.0.0.1" || host === "localhost" ? {} : { host, allowedHosts: allowedHosts.length ? allowedHosts : undefined });
  const nodeHandler = toNodeHandler(handler);

  app.get("/health", (_req, res) => void res.json({ ok: true, catalog: CATALOG_SET, operations: catalog.operations.length }));

  const bearer = process.env.MCP_BEARER_TOKEN;
  if (bearer) {
    // Static shared-secret auth for a hosted deployment. Clients send: Authorization: Bearer <MCP_BEARER_TOKEN>
    const verifier: OAuthTokenVerifier = {
      async verifyAccessToken(token): Promise<AuthInfo> {
        const a = Buffer.from(token);
        const b = Buffer.from(bearer);
        if (a.length !== b.length || !timingSafeEqual(a, b)) throw new OAuthError(OAuthErrorCode.InvalidToken, "Invalid bearer token");
        return { token, clientId: "ghl-mcp-client", scopes: ["mcp"], expiresAt: Math.floor(Date.now() / 1000) + 3600 };
      }
    };
    app.all("/mcp", requireBearerAuth({ verifier, requiredScopes: ["mcp"] }), (req, res) => void nodeHandler(req, res, req.body));
  } else {
    if (host !== "127.0.0.1" && host !== "localhost") console.error("[ghl] warning: HTTP transport bound to a public host with no MCP_BEARER_TOKEN; anyone who can reach it can use your HighLevel token.");
    app.all("/mcp", (req, res) => void nodeHandler(req, res, req.body));
  }

  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, host, () => console.error(`ghl-mcp-server listening on http://${host}:${port}/mcp (${CATALOG_SET} catalog, ${catalog.operations.length} operations, auth ${bearer ? "on" : "off"})`));
} else {
  serveStdio(createServer);
  console.error(`ghl-mcp-server running on stdio (${CATALOG_SET} catalog, ${catalog.operations.length} operations)`);
}
