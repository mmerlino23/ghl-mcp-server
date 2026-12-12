# Security review: ghl-mcp-server (Merlino fork)

Reviewed by Dan, 2026-12-11, for Mike. Upstream: misspepperai/ghl-mcp-server (2 stars, no license, created 2026-10-30).
Pinned commit: `ac386d277647a23748eba723f3016fbb1dc4e37a`, tag `pinned-ac386d2`. Use only this tag until a new review.

## Verdict: clean for a read only test

| Check | Finding |
|---|---|
| Where the token goes | Read once from `GHL_API_KEY` (src/config.ts). Sent only as `Authorization: Bearer` on requests to the API host. Never logged, never in error text, never written to disk |
| Outbound calls | One `fetch` in the whole server (src/api.ts). Host is the constant `https://services.leadconnectorhq.com`. Paths come from the bundled catalog (576 ops, all start with `/`, none absolute), path values are URL encoded, so the host cannot change |
| Other network | None. No telemetry, no analytics, no update check. HTTP mode is off by default (stdio), binds 127.0.0.1 if turned on |
| Risky code | No child_process, eval, dynamic import or file writes in the server. `scripts/build-catalog.mjs` writes the catalog only when run by hand |
| Dependencies | 5 runtime: the official `@modelcontextprotocol/*` v2 packages (Anthropic and MCP maintainers), express 5, zod 4. All 127 lockfile entries resolve to registry.npmjs.org. Install scripts: esbuild and fsevents (dev only). We install with `--ignore-scripts` |
| Destructive guard | DELETE and names like delete, remove, cancel need `confirm=true`. It does NOT block POST sends (for example `send-a-new-message`). So the real guard is the token scope: read only tokens for tests |
| Caller headers | `ghl_execute_operation` accepts extra headers that can override Authorization, but only toward the same fixed host. Low risk |
| License | None. Private fork for internal use only. Do not redistribute |

## How we run it
- Stdio only, on HP-Big, from `C:\Users\micha\mcp\ghl-mcp-server` at the pinned tag, `npm ci --ignore-scripts`, `npx tsc`.
- Token by name from Infisical at run time (`run-readtest.ps1`). One instance per sub-account token.
- Offline smoke test: 32 tools, 576 operations, passed.
