# ghl-mcp-server

MCP server for the HighLevel (GoHighLevel) REST API. Every endpoint in the official OpenAPI spec is reachable (576 operations in the stable set, 627 in v3), plus 28 typed tools for the everyday work: contacts, conversations, calendars, opportunities, and location setup data.

Built on `@modelcontextprotocol/server` v2. Runs over stdio (default) or Streamable HTTP.

## How it works

`scripts/build-catalog.mjs` reads HighLevel's published OpenAPI specs ([GoHighLevel/highlevel-api-docs](https://github.com/GoHighLevel/highlevel-api-docs)), dereferences every `$ref`, and writes `catalog/stable.json` and `catalog/v3.json`. The server loads one catalog at startup and exposes it through four generic tools:

| Tool | What it does |
|---|---|
| `ghl_list_modules` | Every API module with operation counts |
| `ghl_search_operations` | Keyword search over all endpoints, returns operation ids |
| `ghl_describe_operation` | Method, path, Version header, scopes, params, body schema |
| `ghl_execute_operation` | Calls any operation. Auth, Version, and default locationId/companyId are injected |

The typed tools wrap the same engine with proper input schemas: `ghl_search_contacts`, `ghl_get_contact`, `ghl_create_contact`, `ghl_update_contact`, `ghl_add_contact_tags`, `ghl_remove_contact_tags`, `ghl_get_contact_notes`, `ghl_add_contact_note`, `ghl_get_contact_tasks`, `ghl_create_contact_task`, `ghl_add_contact_to_workflow`, `ghl_search_conversations`, `ghl_get_messages`, `ghl_send_message`, `ghl_list_calendars`, `ghl_get_free_slots`, `ghl_list_calendar_events`, `ghl_get_contact_appointments`, `ghl_create_appointment`, `ghl_list_pipelines`, `ghl_search_opportunities`, `ghl_create_opportunity`, `ghl_update_opportunity`, `ghl_get_location`, `ghl_list_tags`, `ghl_list_custom_fields`, `ghl_list_users`, `ghl_list_workflows`.

## Setup

```bash
npm install
npm run build
npm run smoke        # offline self-check; add GHL_API_KEY + GHL_LOCATION_ID for two live read calls
```

Get a token: in the sub-account, Settings > Private Integrations > create one and tick the scopes you need (contacts, conversations/message, calendars, opportunities, locations, users, workflows at minimum for the typed tools). The token starts with `pit-`. An OAuth access token works too.

### Environment

| Var | Required | Notes |
|---|---|---|
| `GHL_API_KEY` | yes | Private Integration token or OAuth access token |
| `GHL_LOCATION_ID` | recommended | Default sub-account. Injected wherever an operation needs `locationId` / `location_id` and none was passed |
| `GHL_COMPANY_ID` | no | Same idea for agency-level `companyId` params |
| `GHL_API_VERSION` | no | `stable` (default, Version `2021-07-28`) or `v3` (Version `v3`) |
| `GHL_CONFIRM_DESTRUCTIVE` | no | Default `true`: DELETE/remove/cancel operations refuse to run unless `confirm=true` |
| `TRANSPORT` | no | `stdio` (default) or `http` |
| `PORT` | no | HTTP port, default 3000 |

### Claude Desktop / Claude Code (stdio)

```json
{
  "mcpServers": {
    "ghl": {
      "command": "node",
      "args": ["C:\\Users\\danku\\Documents\\GitHub\\ghl-mcp-server\\dist\\index.js"],
      "env": {
        "GHL_API_KEY": "pit-...",
        "GHL_LOCATION_ID": "..."
      }
    }
  }
}
```

Claude Code: `claude mcp add ghl -e GHL_API_KEY=pit-... -e GHL_LOCATION_ID=... -- node C:\Users\danku\Documents\GitHub\ghl-mcp-server\dist\index.js`

### Multiple sub-accounts

One server instance = one token = one default location. For several client sub-accounts, register the server once per account under different names (`ghl-acme`, `ghl-saxon`), each with its own `GHL_API_KEY` and `GHL_LOCATION_ID`. That keeps client data siloed at the credential level.

### HTTP

```bash
TRANSPORT=http PORT=3000 npm start    # http://127.0.0.1:3000/mcp
```

Binds to localhost only. Put `requireBearerAuth` in front before exposing it anywhere else.

## Safety behavior

- Destructive operations (any DELETE, plus remove/cancel/revoke/bulk-update ids) return a preview and `isError` until called with `confirm=true`.
- `ghl_send_message` reaches real contacts. The tool description tells the model to confirm with the user first; nothing in the server auto-sends.
- Responses are capped at 25,000 characters. Arrays are trimmed item-by-item with a note rather than cutting JSON mid-stream.
- 401/403/404/429 come back as plain-language errors that say what to fix (token, scopes, id, wait).

## Updating when HighLevel changes the API

```bash
git clone --depth 1 https://github.com/GoHighLevel/highlevel-api-docs /tmp/ghl-docs
npm run catalog -- /tmp/ghl-docs
npm run build
```

Nothing else changes. Typed tools look up their operations by id at startup; if a future spec drops one, that tool disables itself with a stderr note and `ghl_execute_operation` keeps working.

## Notes on the spec

- Operation ids are `module.operationId` (`contacts.get-contact`) because HighLevel reuses operationIds across modules (`update-custom-field` exists in both `locations` and `custom-fields`). Bare ids resolve when unique.
- The `contacts.search-contacts-advanced` body is an empty object in HighLevel's spec; the `locationId / query / filters / sort / page / pageLimit` shape in `ghl_search_contacts` follows their external search documentation linked from the spec, not the spec itself.
- Base URL is `https://services.leadconnectorhq.com` for both catalog sets; v3 differs only by the `Version: v3` header per the spec files.

## Layout

```
catalog/            generated operation catalogs (stable.json, v3.json)
scripts/build-catalog.mjs   spec -> catalog generator
scripts/smoke.ts    self-check client
src/index.ts        server factory + transport
src/api.ts          request builder: auth, Version, locationId injection, error mapping
src/catalog.ts      catalog loading, lookup, search
src/format.ts       response capping
src/tools/generic.ts   the 4 catalog tools
src/tools/curated.ts   the 28 typed tools
```
