/**
 * Self-check: starts the built server over stdio and exercises the catalog tools.
 * Offline checks always run. If GHL_API_KEY and GHL_LOCATION_ID are set, it also makes
 * two read-only live calls (get location, list pipelines).
 *
 * Run: npm run build && npm run smoke
 */
import { strict as assert } from "node:assert";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const env = {
  ...getDefaultEnvironment(),
  GHL_API_KEY: process.env.GHL_API_KEY ?? "smoke-test-no-key",
  GHL_LOCATION_ID: process.env.GHL_LOCATION_ID ?? "",
  GHL_API_VERSION: process.env.GHL_API_VERSION ?? "stable"
};

const client = new Client({ name: "smoke-test", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: "node", args: ["dist/index.js"], env }));

const textOf = (r: { content: unknown }) => (r.content as Array<{ type: string; text?: string }>).map(c => c.text ?? "").join("\n");

const { tools } = await client.listTools();
const names = tools.map(t => t.name);
console.error(`tools: ${names.length}`);
for (const required of ["ghl_list_modules", "ghl_search_operations", "ghl_describe_operation", "ghl_execute_operation", "ghl_search_contacts", "ghl_send_message", "ghl_list_pipelines"]) {
  assert.ok(names.includes(required), `missing tool ${required}`);
}

const modules = await client.callTool({ name: "ghl_list_modules", arguments: {} });
assert.ok(!modules.isError && textOf(modules).includes("contacts"), "list_modules should mention contacts");

const search = await client.callTool({ name: "ghl_search_operations", arguments: { query: "send sms message", limit: 5 } });
assert.ok(!search.isError && textOf(search).includes("conversations.send-a-new-message"), `search miss: ${textOf(search)}`);

const describe = await client.callTool({ name: "ghl_describe_operation", arguments: { operation_id: "contacts.create-contact" } });
const desc = textOf(describe);
assert.ok(!describe.isError && desc.includes("POST /contacts/") && desc.includes("Version header:") && desc.includes("locationId"), `describe miss: ${desc.slice(0, 300)}`);

const bare = await client.callTool({ name: "ghl_describe_operation", arguments: { operation_id: "get-contact" } });
assert.ok(!bare.isError, "bare unique operationId should resolve");

const ambiguous = await client.callTool({ name: "ghl_describe_operation", arguments: { operation_id: "update-custom-field" } });
assert.equal(ambiguous.isError, true, "ambiguous bare id should error with suggestions");
assert.ok(textOf(ambiguous).includes("several modules"), textOf(ambiguous));

const unknown = await client.callTool({ name: "ghl_describe_operation", arguments: { operation_id: "nope.nothing" } });
assert.equal(unknown.isError, true);

const destructive = await client.callTool({ name: "ghl_execute_operation", arguments: { operation_id: "contacts.delete-contact", path_params: { contactId: "abc" } } });
assert.equal(destructive.isError, true, "delete without confirm must not send");
assert.ok(textOf(destructive).includes("confirm=true"), textOf(destructive));

const missingPath = await client.callTool({ name: "ghl_execute_operation", arguments: { operation_id: "contacts.get-contact" } });
assert.equal(missingPath.isError, true);
assert.ok(textOf(missingPath).includes("contactId"), textOf(missingPath));

const invalid = await client.callTool({ name: "ghl_search_contacts", arguments: { page_limit: 500 } });
assert.equal(invalid.isError, true, "page_limit over max should be rejected");

// Read only mode: a second server with GHL_READ_ONLY=true must refuse a send before any network call.
const roClient = new Client({ name: "smoke-ro", version: "1.0.0" });
await roClient.connect(new StdioClientTransport({ command: "node", args: ["dist/index.js"], env: { ...env, GHL_API_KEY: "smoke-test-no-key", GHL_READ_ONLY: "true" } }));
const roSend = await roClient.callTool({ name: "ghl_execute_operation", arguments: { operation_id: "conversations.send-a-new-message", body: { type: "SMS", contactId: "x", message: "x" } } });
assert.equal(roSend.isError, true, "read only mode must block sends");
assert.ok(textOf(roSend).includes("Read only mode"), textOf(roSend));
const roCreate = await roClient.callTool({ name: "ghl_execute_operation", arguments: { operation_id: "contacts.create-contact", body: { firstName: "x" } } });
assert.ok(roCreate.isError && textOf(roCreate).includes("Read only mode"), textOf(roCreate));
const roDelete = await roClient.callTool({ name: "ghl_execute_operation", arguments: { operation_id: "contacts.delete-contact", path_params: { contactId: "abc" }, confirm: true } });
assert.ok(roDelete.isError && textOf(roDelete).includes("Read only mode"), textOf(roDelete));
await roClient.close();
console.error("read only checks passed");

if (process.env.GHL_API_KEY && process.env.GHL_LOCATION_ID) {
  const loc = await client.callTool({ name: "ghl_get_location", arguments: {} });
  assert.ok(!loc.isError, `live get_location failed: ${textOf(loc)}`);
  const pipelines = await client.callTool({ name: "ghl_list_pipelines", arguments: {} });
  assert.ok(!pipelines.isError, `live list_pipelines failed: ${textOf(pipelines)}`);
  console.error("live checks passed");
} else {
  console.error("live checks skipped (set GHL_API_KEY and GHL_LOCATION_ID to run them)");
}

await client.close();
console.error("Smoke test passed");
