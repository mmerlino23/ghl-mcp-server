# ghl-mcp-server

MCP server for the HighLevel (GoHighLevel) REST API. Every endpoint in the official OpenAPI spec is reachable (576 operations in the stable set, 627 in v3), plus 28 typed tools for the everyday work: contacts, conversations, calendars, opportunities, and location setup data.

Built on `@modelcontextprotocol/server` v2. Runs as a hosted Streamable HTTP service (Docker image included) or over stdio for local MCP clients.

## How it works

`scripts/build-catalog.mjs` reads HighLevel's published OpenAPI specs ([GoHighLevel/highlevel-api-docs](https://github.com/GoHighLevel/highlevel-api-docs)), dereferences every `$ref`, and writes `catalog/stable.json` and `catalog/v3.json`. The server loads one catalog at startup and exposes it through four generic tools:

| Tool | What it does |
|---|---|
| `ghl_list_modules` | Every API module with operation counts |
| `ghl_search_operations` | Keyword search over all endpoints, returns operation ids |
| `ghl_describe_operation` | Method, path, Version header, scopes, params, body schema |
| `ghl_execute_operation` | Calls any operation. Auth, Version, and default locationId/companyId are injected |

The typed tools wrap the same engine with proper input schemas: `ghl_search_contacts`, `ghl_get_contact`, `ghl_create_contact`, `ghl_update_contact`, `ghl_add_contact_tags`, `ghl_remove_contact_tags`, `ghl_get_contact_notes`, `ghl_add_contact_note`, `ghl_get_contact_tasks`, `ghl_create_contact_task`, `ghl_add_contact_to_workflow`, `ghl_search_conversations`, `ghl_get_messages`, `ghl_send_message`, `ghl_list_calendars`, `ghl_get_free_slots`, `ghl_list_calendar_events`, `ghl_get_contact_appointments`, `ghl_create_appointment`, `ghl_list_pipelines`, `ghl_search_opportunities`, `ghl_create_opportunity`, `ghl_update_opportunity`, `ghl_get_location`, `ghl_list_tags`, `ghl_list_custom_fields`, `ghl_list_users`, `ghl_list_workflows`.

## Credentials

Get a token: in the HighLevel sub-account, Settings > Private Integrations > create one and tick the scopes you need (contacts, conversations/message, calendars, opportunities, locations, users, workflows at minimum for the typed tools). The token starts with `pit-`. An OAuth access token works too.

## Configuration

| Var | Required | Notes |
|---|---|---|
| `GHL_API_KEY` | yes | Private Integration token or OAuth access token |
| `GHL_LOCATION_ID` | recommended | Default sub-account. Injected wherever an operation needs `locationId` / `location_id` and none was passed |
| `GHL_COMPANY_ID` | no | Same idea for agency-level `companyId` params |
| `GHL_API_VERSION` | no | `stable` (default, Version `2021-07-28`) or `v3` (Version `v3`) |
| `GHL_CONFIRM_DESTRUCTIVE` | no | Default `true`: DELETE/remove/cancel operations refuse to run unless `confirm=true` |
| `TRANSPORT` | no | `stdio` (default) or `http` |
| `HOST` | http | Bind address. `127.0.0.1` default; `0.0.0.0` in a container or behind a proxy |
| `PORT` | http | Default `3000` |
| `ALLOWED_HOSTS` | http | Comma-separated hostnames the server is reached at when `HOST` is not localhost (DNS-rebinding protection) |
| `MCP_BEARER_TOKEN` | http | Shared secret clients send as `Authorization: Bearer <token>`. Required for any non-local deployment |

See `.env.example`.

## Deploy as a web service

### Docker

```bash
docker build -t ghl-mcp-server .
docker run -d --name ghl-mcp -p 3000:3000 \
  -e GHL_API_KEY=pit-... \
  -e GHL_LOCATION_ID=... \
  -e MCP_BEARER_TOKEN=$(openssl rand -hex 32) \
  -e ALLOWED_HOSTS=mcp.example.com \
  ghl-mcp-server
```

The image sets `TRANSPORT=http HOST=0.0.0.0 PORT=3000`, runs as a non-root user, and exposes `GET /health` for load balancers. Put TLS in front of it (Caddy, nginx, your platform's ingress). Any container platform that runs a Dockerfile works: Fly.io, Railway, Render, Cloud Run, ECS, a plain VPS.

### Without Docker

```bash
npm ci && npm run build
TRANSPORT=http HOST=0.0.0.0 PORT=3000 MCP_BEARER_TOKEN=... ALLOWED_HOSTS=mcp.example.com GHL_API_KEY=pit-... GHL_LOCATION_ID=... node dist/index.js
```

### Connecting a client

MCP endpoint: `https://mcp.example.com/mcp`, Streamable HTTP, header `Authorization: Bearer <MCP_BEARER_TOKEN>`. Stateless, so it scales horizontally with no sticky sessions.

Claude Code:

```bash
claude mcp add --transport http ghl https://mcp.example.com/mcp --header "Authorization: Bearer <MCP_BEARER_TOKEN>"
```

### Auth model

The server holds one HighLevel token. `MCP_BEARER_TOKEN` gates who can use it. For stronger multi-tenant auth, replace the static verifier in `src/index.ts` with JWT verification or token introspection against your identity provider; the `requireBearerAuth` wiring stays the same. Nothing is in front of `/mcp` when `MCP_BEARER_TOKEN` is unset, and the server logs a warning if you bind a public host that way.

### Multiple sub-accounts

One server instance = one token = one default location. For several sub-accounts, run one instance per account (separate containers or separate env files) and give each its own `MCP_BEARER_TOKEN`. That keeps each account's data siloed at the credential level.

## Local use over stdio

For a desktop MCP client that launches the server as a subprocess:

```json
{
  "mcpServers": {
    "ghl": {
      "command": "node",
      "args": ["/path/to/ghl-mcp-server/dist/index.js"],
      "env": { "GHL_API_KEY": "pit-...", "GHL_LOCATION_ID": "..." }
    }
  }
}
```

## Development

```bash
npm install
npm run build
npm run smoke        # offline self-check; add GHL_API_KEY + GHL_LOCATION_ID for two live read calls
npm run dev          # tsx watch, stdio
```

## Safety behavior

- Destructive operations (any DELETE, plus remove/cancel/revoke/bulk-update ids) return a preview and `isError` until called with `confirm=true`.
- `ghl_send_message` reaches real contacts. The tool description tells the model to confirm with the user first; nothing in the server auto-sends.
- Responses are capped at 25,000 characters. Arrays are trimmed item-by-item with a note rather than cutting JSON mid-stream.
- 401/403/404/429 come back as plain-language errors that say what to fix (token, scopes, id, wait).

## Updating when HighLevel changes the API

```bash
git clone --depth 1 https://github.com/GoHighLevel/highlevel-api-docs ./specs
npm run catalog -- ./specs
npm run build
```

Nothing else changes. Typed tools look up their operations by id at startup; if a future spec drops one, that tool disables itself with a stderr note and `ghl_execute_operation` keeps working.

## Notes on the spec

- Operation ids are `module.operationId` (`contacts.get-contact`) because HighLevel reuses operationIds across modules (`update-custom-field` exists in both `locations` and `custom-fields`). Bare ids resolve when unique.
- The `contacts.search-contacts-advanced` body is an empty object in HighLevel's spec; the `locationId / query / filters / sort / page / pageLimit` shape in `ghl_search_contacts` follows their external search documentation linked from the spec, not the spec itself.
- Base URL is `https://services.leadconnectorhq.com` for both catalog sets; v3 differs only by the `Version: v3` header per the spec files.

## Layout

```
catalog/                    generated operation catalogs (stable.json, v3.json)
scripts/build-catalog.mjs   spec -> catalog generator
scripts/smoke.ts            self-check client
src/index.ts                server factory, transports, bearer auth, /health
src/api.ts                  request builder: auth, Version, locationId injection, error mapping
src/catalog.ts              catalog loading, lookup, search
src/format.ts               response capping
src/tools/generic.ts        the 4 catalog tools
src/tools/curated.ts        the 28 typed tools
Dockerfile                  production image (http transport)
```
