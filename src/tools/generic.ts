import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { ambiguousMatches, catalog, getOperation, isDestructive, searchOperations, type Operation } from "../catalog.js";
import { executeOperation, type ParamValues } from "../api.js";
import { CONFIRM_DESTRUCTIVE } from "../config.js";
import { jsonResult, text } from "../format.js";

const primitive = z.union([z.string(), z.number(), z.boolean()]);
const paramValues = z.record(z.string(), z.union([primitive, z.array(primitive)]));

function opLine(op: Operation): string {
  const dep = op.deprecated ? " [deprecated]" : "";
  return `- ${op.id} — ${op.method} ${op.path}${dep}\n  ${op.summary}`;
}

function notFound(id: string): string {
  const amb = ambiguousMatches(id);
  if (amb.length > 1) return `"${id}" matches several modules: ${amb.map(o => o.id).join(", ")}. Use the full id.`;
  const near = searchOperations({ query: id.replace(/[.\-_]/g, " "), limit: 5 });
  return `No operation "${id}". Closest matches:\n${near.map(opLine).join("\n")}\nUse ghl_search_operations to find the right id.`;
}

export function registerGenericTools(server: McpServer): void {
  server.registerTool(
    "ghl_list_modules",
    {
      title: "List HighLevel API modules",
      description: `List every HighLevel API module in the catalog (contacts, conversations, calendars, opportunities, invoices, payments, social-media-posting, workflows, locations, users, ...) with operation counts. Catalog set: "${catalog.set}" (${catalog.operations.length} operations). Start here when you don't know which module covers a task.`,
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async () => {
      const lines = Object.entries(catalog.modules)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, m]) => `- ${k} (${m.count}) — ${m.title}`);
      return text(`# HighLevel API modules (${catalog.set} catalog, generated ${catalog.generatedAt.slice(0, 10)})\n${lines.join("\n")}`);
    }
  );

  server.registerTool(
    "ghl_search_operations",
    {
      title: "Search HighLevel API operations",
      description: `Find HighLevel API endpoints by keywords. Returns operation ids you can pass to ghl_describe_operation and ghl_execute_operation. Covers all ${catalog.operations.length} endpoints in the official spec.

Examples:
  - "send sms" -> conversations.send-a-new-message
  - "free slots calendar" -> calendars.get-slots
  - "create invoice" -> invoices.create-invoice
Filter with module ("contacts") or method ("POST") to narrow results.`,
      inputSchema: z.strictObject({
        query: z.string().min(1).max(200).describe("Keywords: what you want to do, e.g. 'add tag to contact', 'list pipelines'"),
        module: z.string().optional().describe("Restrict to one module name from ghl_list_modules"),
        method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional().describe("Restrict to one HTTP method"),
        limit: z.number().int().min(1).max(50).default(10)
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ query, module, method, limit }) => {
      const ops = searchOperations({ query, module, method, limit });
      if (!ops.length) return text(`No operations match "${query}". Try fewer or different words, or ghl_list_modules.`);
      return text(`# Operations matching "${query}"\n${ops.map(opLine).join("\n")}\n\nNext: ghl_describe_operation(operation_id) for parameters and body schema.`);
    }
  );

  server.registerTool(
    "ghl_describe_operation",
    {
      title: "Describe a HighLevel API operation",
      description: `Full contract for one operation: method, path, required Version header, OAuth scopes the token needs, path/query parameters, and the JSON body schema. Call this before ghl_execute_operation for anything non-trivial.`,
      inputSchema: z.strictObject({
        operation_id: z.string().min(1).describe('Operation id from ghl_search_operations, e.g. "contacts.create-contact"')
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ operation_id }) => {
      const op = getOperation(operation_id);
      if (!op) return text(notFound(operation_id), true);
      const params = op.params.length
        ? op.params.map(p => `- ${p.name} (${p.in}${p.required ? ", required" : ""}): ${p.description ?? ""} ${p.schema.enum ? `enum: ${JSON.stringify(p.schema.enum)}` : `type: ${String(p.schema.type ?? "string")}`}`).join("\n")
        : "(none)";
      const sections = [
        `# ${op.id}`,
        `${op.method} ${op.path}${op.deprecated ? "  [DEPRECATED]" : ""}`,
        `Summary: ${op.summary}`,
        op.description ? `Description: ${op.description}` : undefined,
        `Version header: ${op.version}`,
        `Scopes: ${op.scopes.length ? op.scopes.join(", ") : "(none listed)"}`,
        `Destructive: ${isDestructive(op) ? "yes (requires confirm=true)" : "no"}`,
        `\n## Parameters\n${params}`,
        op.body ? `\n## Body (${op.body.contentType}${op.body.required ? ", required" : ""})\n${JSON.stringify(op.body.schema, null, 2)}` : "\n## Body\n(none)",
        op.response ? `\n## Response (200)\n${JSON.stringify(op.response, null, 2)}` : undefined
      ].filter(Boolean);
      let out = sections.join("\n");
      if (out.length > 24_000) {
        // Drop the response schema first, then trim
        const idx = out.indexOf("\n## Response (200)");
        if (idx > 0) out = out.slice(0, idx) + "\n(response schema omitted for length)";
        if (out.length > 24_000) out = out.slice(0, 24_000) + "\n…";
      }
      return text(out);
    }
  );

  server.registerTool(
    "ghl_execute_operation",
    {
      title: "Execute a HighLevel API operation",
      description: `Call any HighLevel API endpoint by operation id. The server adds the Authorization and Version headers and fills in locationId / companyId from the environment when an operation needs one and you didn't pass it.

- path_params: values for {placeholders} in the path
- query_params: query string values (arrays allowed)
- body: JSON body for POST/PUT/PATCH
- confirm: must be true for DELETE and other destructive operations

Use ghl_describe_operation first to see what the operation expects. Prefer the typed ghl_* tools (ghl_search_contacts, ghl_send_message, ...) when one exists; use this for everything else.`,
      inputSchema: z.strictObject({
        operation_id: z.string().min(1).describe('e.g. "contacts.get-contact"'),
        path_params: paramValues.optional(),
        query_params: paramValues.optional(),
        body: z.unknown().optional().describe("JSON request body"),
        headers: z.record(z.string(), z.string()).optional().describe("Extra headers (rarely needed)"),
        confirm: z.boolean().default(false).describe("Set true to run a destructive (DELETE/remove/cancel) operation")
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
    },
    async ({ operation_id, path_params, query_params, body, headers, confirm }, ctx) => {
      const op = getOperation(operation_id);
      if (!op) return text(notFound(operation_id), true);
      if (CONFIRM_DESTRUCTIVE && isDestructive(op) && !confirm) {
        return text(
          `${op.id} is destructive (${op.method} ${op.path}). Nothing was sent. Re-run with confirm=true after the user has approved it.\n` +
            `Would send: path_params=${JSON.stringify(path_params ?? {})} query_params=${JSON.stringify(query_params ?? {})} body=${JSON.stringify(body ?? null)}`,
          true
        );
      }
      const result = await executeOperation({
        op,
        pathParams: path_params as ParamValues | undefined,
        queryParams: query_params as ParamValues | undefined,
        body,
        headers,
        signal: ctx.mcpReq.signal
      });
      return jsonResult(result.data, `${op.method} ${op.path} -> HTTP ${result.status}`);
    }
  );
}
